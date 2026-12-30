/**
 * CLI 只读环境自检：版本与目标环境、Node、凭据与登录态、AIUI 预览器、安装与可升级状态
 * @date 2026-12-03
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { inspectCredentials, type CredentialInspection, type PortalEnv } from './auth/credentials.js';
import { inspectAiuiReadiness, type AiuiReadiness } from './aiui/readiness.js';
import { PortalError, type PortalGateway } from './client.js';
import { buildUpgradeInfo } from './upgrade.js';

export type DoctorStatus = 'ok' | 'warn' | 'missing';

export type DoctorCheckId = 'cli' | 'node' | 'credential' | 'auth' | 'aiuiEngine' | 'aiuiBrowser' | 'install';

export interface DoctorCheck {
  id: DoctorCheckId;
  /** ok 已确认就绪；warn 可用但有风险或未能确认；missing 缺失或已确认失效，必须用户动作 */
  status: DoctorStatus;
  summary: string;
  hint?: string;
  details?: Record<string, unknown>;
}

export interface DoctorReport {
  /** 无 missing 即通过；warn 不阻断 */
  ok: boolean;
  current: string;
  env: PortalEnv;
  origin: string;
  offline: boolean;
  checks: DoctorCheck[];
}

export interface InstallFacts {
  entryPath: string;
  packageDir: string;
  installKind: 'global' | 'linked' | 'source';
}

export interface DoctorInput {
  env: PortalEnv;
  origin: string;
  current: string;
  nodeRequirement: string;
  offline: boolean;
  createPortal: (origin: string, env: PortalEnv) => PortalGateway;
  fetchLatestVersion: () => Promise<string>;
  credentials?: (env: PortalEnv) => CredentialInspection;
  aiui?: () => Promise<AiuiReadiness>;
  install?: () => InstallFacts;
  nodeVersion?: string;
}

function buildCheck(
  id: DoctorCheckId,
  status: DoctorStatus,
  summary: string,
  hint?: string,
  details?: Record<string, unknown>,
): DoctorCheck {
  return { id, status, summary, ...(hint ? { hint } : {}), ...(details ? { details } : {}) };
}

/** requirement 已在构建期校验为 >=x.y.z，此处逐段数值比较，避免字典序误判。 */
export function satisfiesNodeRequirement(actual: string, requirement: string): boolean {
  const minimum = requirement.replace(/^>=/, '').split('.').map(Number);
  const current = actual.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== minimum[index]) return current[index] > minimum[index];
  }
  return true;
}

function checkCli(input: DoctorInput): DoctorCheck {
  const details = { current: input.current, env: input.env, origin: input.origin };
  if (input.env === 'prod') {
    return buildCheck('cli', 'ok', `CLI ${input.current}（正式环境 ${input.origin}）`, undefined, details);
  }
  return buildCheck(
    'cli', 'warn', `CLI ${input.current} 指向预发环境 ${input.origin}`,
    '正式使用请安装发布版 CLI；预发目标只用于联调', details,
  );
}

function checkNode(input: DoctorInput): DoctorCheck {
  const current = input.nodeVersion ?? process.versions.node;
  const details = { current, required: input.nodeRequirement };
  if (satisfiesNodeRequirement(current, input.nodeRequirement)) {
    return buildCheck('node', 'ok', `Node.js ${current}（要求 ${input.nodeRequirement}）`, undefined, details);
  }
  return buildCheck(
    'node', 'missing', `Node.js ${current} 低于要求 ${input.nodeRequirement}`,
    '升级 Node.js 后重跑自检', details,
  );
}

function checkCredential(inspection: CredentialInspection): DoctorCheck {
  const details: Record<string, unknown> = {
    source: inspection.source,
    backend: inspection.backend,
    envVarPresent: inspection.envVarPresent,
  };
  if (inspection.storedTicketPresent !== undefined) {
    details.storedTicketPresent = inspection.storedTicketPresent;
  }
  if (inspection.problem) {
    return buildCheck(
      'credential', 'missing', `本机凭据库异常：${inspection.problem}`,
      '按提示恢复或移除损坏密钥后重新执行 auth login', details,
    );
  }
  if (inspection.source === 'none') {
    return buildCheck(
      'credential', 'missing', '本机没有可用票据',
      '执行 auth login。注意非交互 shell 不加载 ~/.zshrc：若票据只在该文件里 export，助手进程读不到，请改用 auth login 存入本机凭据库',
      details,
    );
  }
  if (inspection.source === 'env') {
    return buildCheck(
      'credential', 'warn', '票据来自环境变量，优先于本机凭据库',
      '脚本/CI 之外的日常使用建议 auth login；unset 该变量后才会改用本机凭据', details,
    );
  }
  const backendLabel = inspection.backend === 'keychain' ? 'macOS Keychain' : '本机加密文件';
  return buildCheck('credential', 'ok', `票据来自 ${backendLabel}`, undefined, details);
}

async function checkAuth(input: DoctorInput, inspection: CredentialInspection): Promise<DoctorCheck> {
  // 无票据时 PortalClient 构造即抛 AUTH_REQUIRED，必须先判定再决定是否建客户端
  if (inspection.source === 'none') {
    return buildCheck('auth', 'missing', '未校验登录态：没有可用票据', '先执行 auth login');
  }
  if (input.offline) {
    return buildCheck('auth', 'warn', '已跳过联网身份校验', '去掉 --offline 可确认登录态', { skipped: true });
  }
  try {
    const portal = input.createPortal(input.origin, input.env);
    const identity = await portal.identity();
    const nicknameSuffix = identity.nickname ? `：${identity.nickname}` : '';
    return buildCheck('auth', 'ok', `门户确认已登录${nicknameSuffix}`, undefined, { identity });
  } catch (err) {
    const code = err instanceof PortalError ? err.code : 'INTERNAL_ERROR';
    const details: Record<string, unknown> = { code };
    if (err instanceof PortalError && err.details && typeof err.details === 'object') {
      Object.assign(details, err.details);
    }
    const rejected = code === 'AUTH_REQUIRED' || code === 'ACCESS_DENIED' || code === 'CSRF_MISSING';
    if (rejected) {
      return buildCheck(
        'auth', 'missing', `门户拒绝当前会话（${code}）`,
        '重新执行 auth login；仍被拒绝时核查平台权限', details,
      );
    }
    return buildCheck('auth', 'warn', `未能确认登录态（${code}）`, '核查网络后重跑，不当作已登录', details);
  }
}

function checkAiuiEngine(readiness: AiuiReadiness): DoctorCheck {
  const engine = readiness.engine;
  if (engine.ready) {
    return buildCheck('aiuiEngine', 'ok', `Waft-Lite 内核 ${engine.version} 就绪`, undefined, {
      version: engine.version,
      wasmSha256: engine.wasmSha256,
    });
  }
  return buildCheck(
    'aiuiEngine', 'missing', `Waft-Lite 内核资源不可用：${engine.problem}`,
    '重新安装 CLI 以补齐内核依赖；不要手工下载浏览器或内核', { problem: engine.problem },
  );
}

function checkAiuiBrowser(readiness: AiuiReadiness): DoctorCheck {
  const browser = readiness.browser;
  const details: Record<string, unknown> = { source: browser.source, candidates: browser.candidates };
  if (browser.executablePath) {
    details.executablePath = browser.executablePath;
  }
  if (browser.status === 'ok') {
    return buildCheck('aiuiBrowser', 'ok', `本机浏览器可用（${browser.source}）`, undefined, details);
  }
  if (browser.status === 'missing') {
    return buildCheck(
      'aiuiBrowser', 'missing', browser.problem!,
      '修正 QIANWEN_DEVICE_CLI_BROWSER_PATH 指向已安装浏览器的可执行文件', details,
    );
  }
  return buildCheck(
    'aiuiBrowser', 'warn', browser.problem!,
    '安装 Chrome/Chromium/Edge，或用 QIANWEN_DEVICE_CLI_BROWSER_PATH / --browser-path 指定；CLI 不自动安装浏览器', details,
  );
}

async function checkInstall(input: DoctorInput): Promise<DoctorCheck> {
  const inspect = input.install ?? inspectInstall;
  const facts = inspect();
  const details: Record<string, unknown> = { ...facts };
  if (input.offline) {
    return buildCheck('install', 'warn', '已跳过最新版本检测', '去掉 --offline 可检测升级', { ...details, skipped: true });
  }
  try {
    const latest = await input.fetchLatestVersion();
    const upgrade = buildUpgradeInfo(input.current, latest);
    Object.assign(details, upgrade);
    if (upgrade.upgradeAvailable) {
      return buildCheck(
        'install', 'warn', `发现新版本 ${upgrade.latest}（当前 ${upgrade.current}）`,
        `征得用户确认后执行：${upgrade.upgradeCommand}`, details,
      );
    }
    return buildCheck('install', 'ok', `已是最新版本 ${upgrade.current}（${facts.installKind}）`, undefined, details);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return buildCheck(
      'install', 'warn', `未能检测最新版本：${message}`,
      '核查网络后重跑 upgrade，不当作已最新', details,
    );
  }
}

/** 向上找最近的 package.json 定位包根；同时兼容 dist/ 与 dist-test/src/ 两套产物目录。 */
function findPackageRoot(startDir: string): string | undefined {
  let dir = startDir;
  for (;;) {
    const manifest = path.join(dir, 'package.json');
    if (fs.existsSync(manifest)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** 只读判定安装形态：包目录自身是软链 → npm link；位于 node_modules 内 → 全局安装；否则源码运行。 */
export function inspectInstall(startDir?: string): InstallFacts {
  const modulePath = fileURLToPath(import.meta.url);
  const entryPath = process.argv[1] ?? modulePath;
  const moduleDir = startDir ?? path.dirname(modulePath);
  const packageDir = findPackageRoot(moduleDir) ?? path.dirname(entryPath);
  const realPackageDir = fs.realpathSync(packageDir);
  // 只看包目录自身是否软链：macOS /var 等祖先软链不代表 npm link
  const linked = fs.lstatSync(packageDir).isSymbolicLink();
  const insideNodeModules = realPackageDir.includes(`${path.sep}node_modules${path.sep}`);
  const installKind = linked ? 'linked' : insideNodeModules ? 'global' : 'source';
  return { entryPath, packageDir: realPackageDir, installKind };
}

/** 执行七项只读检查；每项自行收敛异常，单项失败不影响整份报告。 */
export async function runDoctor(input: DoctorInput): Promise<DoctorReport> {
  const inspectCredentialSource = input.credentials ?? inspectCredentials;
  const inspection = inspectCredentialSource(input.env);
  const inspectPreview = input.aiui ?? inspectAiuiReadiness;
  const readiness = await inspectPreview();
  // 两处联网探测互不依赖且各自收敛异常，并行把最坏等待从 40s 压到 30s
  const [auth, install] = await Promise.all([checkAuth(input, inspection), checkInstall(input)]);
  const checks = [
    checkCli(input),
    checkNode(input),
    checkCredential(inspection),
    auth,
    checkAiuiEngine(readiness),
    checkAiuiBrowser(readiness),
    install,
  ];
  const ok = !checks.some(item => item.status === 'missing');
  return { ok, current: input.current, env: input.env, origin: input.origin, offline: input.offline, checks };
}

/** 人读摘要走 stderr，不污染 stdout 的 JSON。 */
export function formatDoctorSummary(report: DoctorReport): string {
  const lines = report.checks.map(item => `${item.status.padEnd(7)} ${item.id.padEnd(12)} ${item.summary}`);
  const missing = report.checks.filter(item => item.status === 'missing').length;
  const warn = report.checks.filter(item => item.status === 'warn').length;
  const verdict = report.ok ? `自检通过（${warn} 项提醒）` : `自检未通过：${missing} 项缺失、${warn} 项提醒`;
  lines.push(verdict);
  return `${lines.join('\n')}\n`;
}