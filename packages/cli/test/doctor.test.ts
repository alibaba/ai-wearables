/**
 * doctor 只读自检：状态口径、凭据与登录态分流、离线跳过、脱敏与 CLI 输出契约
 * @date 2026-12-03
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { inspectCredentials, type CredentialBackend } from '../src/auth/credentials.js';
import type { AiuiReadiness } from '../src/aiui/readiness.js';
import { runCli } from '../src/cli.js';
import { PortalError, type PortalGateway } from '../src/client.js';
import {
  formatDoctorSummary,
  inspectInstall,
  runDoctor,
  satisfiesNodeRequirement,
  type DoctorCheck,
  type DoctorCheckId,
  type DoctorInput,
  type DoctorReport,
} from '../src/doctor.js';

const CHECK_ORDER: DoctorCheckId[] = ['cli', 'node', 'credential', 'auth', 'aiuiEngine', 'aiuiBrowser', 'install'];

const GREEN_READINESS: AiuiReadiness = {
  engine: { ready: true, version: '0.2.11', wasmSha256: 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12' },
  browser: {
    status: 'ok',
    source: 'system',
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    candidates: 1,
  },
};

function greenPortal(): PortalGateway {
  return {
    async identity() {
      return { isLogin: true, nickname: '枭奇' };
    },
    async query() {
      return null;
    },
  };
}

function greenDoctorInput(overrides: Partial<DoctorInput> = {}): DoctorInput {
  return {
    env: 'prod',
    origin: 'https://device.qianwen.com',
    current: '0.0.5',
    nodeRequirement: '>=18.17.0',
    offline: false,
    createPortal: greenPortal,
    fetchLatestVersion: async () => '0.0.5',
    credentials: () => ({ source: 'keychain', backend: 'keychain', envVarPresent: false, storedTicketPresent: true }),
    aiui: async () => GREEN_READINESS,
    install: () => ({
      entryPath: '/usr/local/bin/qianwen-device-cli',
      packageDir: '/usr/local/lib/node_modules/qianwen-device-cli',
      installKind: 'global',
    }),
    nodeVersion: '22.0.0',
    ...overrides,
  };
}

function findCheck(report: DoctorReport, id: DoctorCheckId): DoctorCheck {
  const found = report.checks.find(item => item.id === id);
  assert.ok(found, `缺少检查项 ${id}`);
  return found;
}

test('Node 门槛逐段数值比较：相等放行、低一位拒绝、高版本放行', () => {
  assert.equal(satisfiesNodeRequirement('18.17.0', '>=18.17.0'), true);
  assert.equal(satisfiesNodeRequirement('18.16.9', '>=18.17.0'), false);
  assert.equal(satisfiesNodeRequirement('18.17.1', '>=18.17.0'), true);
  assert.equal(satisfiesNodeRequirement('19.0.0', '>=18.17.0'), true);
  assert.equal(satisfiesNodeRequirement('26.3.0', '>=18.17.0'), true);
  assert.equal(satisfiesNodeRequirement('18.2.0', '>=18.17.0'), false, '须按数值而非字典序比较 minor');
});

test('全绿时 ok=true 且七项检查顺序固定', async () => {
  const report = await runDoctor(greenDoctorInput());
  assert.equal(report.ok, true);
  assert.deepEqual(report.checks.map(item => item.id), CHECK_ORDER);
  assert.deepEqual(report.checks.map(item => item.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
  assert.equal(report.current, '0.0.5');
  assert.equal(report.env, 'prod');
  assert.equal(report.offline, false);
});

test('无票据时 credential 与 auth 均 missing，且不创建门户客户端', async () => {
  let portalCalls = 0;
  const report = await runDoctor(greenDoctorInput({
    credentials: () => ({ source: 'none', backend: 'keychain', envVarPresent: false, storedTicketPresent: false }),
    createPortal: () => {
      portalCalls += 1;
      return greenPortal();
    },
  }));
  assert.equal(portalCalls, 0, 'PortalClient 构造即抛 AUTH_REQUIRED，无票据时不得建客户端');
  assert.equal(report.ok, false);
  assert.equal(findCheck(report, 'credential').status, 'missing');
  assert.equal(findCheck(report, 'auth').status, 'missing');
  assert.match(findCheck(report, 'credential').hint ?? '', /zshrc/, '须提示非交互 shell 与 .zshrc 差异');
});

test('凭据库损坏收敛为 credential missing，整份报告仍完整', async () => {
  const report = await runDoctor(greenDoctorInput({
    credentials: () => ({
      source: 'none', backend: 'file', envVarPresent: false, storedTicketPresent: false,
      problem: '本地加密密钥已丢失，请重新执行 auth login',
    }),
  }));
  const credential = findCheck(report, 'credential');
  assert.equal(credential.status, 'missing');
  assert.match(credential.summary, /本地加密密钥已丢失/);
  assert.equal(report.checks.length, CHECK_ORDER.length);
});

test('环境变量票据命中时不读凭据库，credential 记 warn', async () => {
  const untouchedBackend: CredentialBackend = {
    kind: 'file',
    load: () => { throw new Error('环境变量命中时不应读取凭据库'); },
    save: () => { throw new Error('只读自检不应写入'); },
    delete: () => { throw new Error('只读自检不应删除'); },
  };
  const previous = process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = 'env-ticket';
  try {
    const inspection = inspectCredentials('prod', untouchedBackend);
    assert.equal(inspection.source, 'env');
    assert.equal(inspection.envVarPresent, true);
    assert.equal(inspection.storedTicketPresent, undefined, '未探测凭据库时不得谎报存量');
    const report = await runDoctor(greenDoctorInput({ credentials: () => inspection }));
    assert.equal(findCheck(report, 'credential').status, 'warn');
    assert.equal(report.ok, true, 'warn 不阻断');
  } finally {
    if (previous === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = previous;
  }
});

test('门户明确拒绝记 missing，网络异常记 warn 且不当作已登录', async () => {
  const rejected = await runDoctor(greenDoctorInput({
    createPortal: () => ({
      async identity(): Promise<never> {
        throw new PortalError('AUTH_REQUIRED', '登录状态已失效', { status: 401, traceId: 'tr-doctor' });
      },
      async query() { return null; },
    }),
  }));
  const authMissing = findCheck(rejected, 'auth');
  assert.equal(authMissing.status, 'missing');
  assert.equal(authMissing.details?.code, 'AUTH_REQUIRED');
  assert.equal(authMissing.details?.traceId, 'tr-doctor');
  assert.equal(rejected.ok, false);

  const unreachable = await runDoctor(greenDoctorInput({
    createPortal: () => ({
      async identity(): Promise<never> {
        throw new PortalError('NETWORK_ERROR', '连接开放平台失败');
      },
      async query() { return null; },
    }),
  }));
  assert.equal(findCheck(unreachable, 'auth').status, 'warn');
  assert.equal(unreachable.ok, true, '网络抖动不得判成未登录');
});

test('--offline 跳过两处联网探测并标记 skipped', async () => {
  let portalCalls = 0;
  let registryCalls = 0;
  const report = await runDoctor(greenDoctorInput({
    offline: true,
    createPortal: () => {
      portalCalls += 1;
      return greenPortal();
    },
    fetchLatestVersion: async () => {
      registryCalls += 1;
      return '0.0.5';
    },
  }));
  assert.equal(portalCalls, 0);
  assert.equal(registryCalls, 0);
  assert.equal(report.offline, true);
  for (const id of ['auth', 'install'] as const) {
    const item = findCheck(report, id);
    assert.equal(item.status, 'warn');
    assert.equal(item.details?.skipped, true);
  }
});

test('registry 异常只降级 install 为 warn；有新版本时给出升级命令', async () => {
  const unreachable = await runDoctor(greenDoctorInput({
    fetchLatestVersion: async () => { throw new PortalError('UPGRADE_CHECK_FAILED', '无法访问 npm registry'); },
  }));
  assert.equal(findCheck(unreachable, 'install').status, 'warn');
  assert.equal(unreachable.ok, true);

  const outdated = await runDoctor(greenDoctorInput({ fetchLatestVersion: async () => '0.0.6' }));
  const install = findCheck(outdated, 'install');
  assert.equal(install.status, 'warn');
  assert.equal(install.details?.upgradeAvailable, true);
  const upgradeCommand = 'npm install -g qianwen-device-cli --registry=https://registry.npmjs.org';
  assert.equal(install.details?.upgradeCommand, upgradeCommand);
  assert.ok(install.hint?.includes(upgradeCommand));
  assert.equal(outdated.ok, true);
});

test('预发目标环境记 warn，正式环境记 ok', async () => {
  const pre = await runDoctor(greenDoctorInput({ env: 'pre', origin: 'https://pre-device.qianwen.com' }));
  const cli = findCheck(pre, 'cli');
  assert.equal(cli.status, 'warn');
  assert.equal(cli.details?.env, 'pre');
  assert.equal(cli.details?.origin, 'https://pre-device.qianwen.com');
  assert.equal(pre.ok, true);

  const prod = await runDoctor(greenDoctorInput());
  assert.equal(findCheck(prod, 'cli').status, 'ok');
});

test('内核资源缺失记 missing，浏览器仅通道候选记 warn、显式路径损坏记 missing', async () => {
  const brokenEngine = await runDoctor(greenDoctorInput({
    aiui: async () => ({ ...GREEN_READINESS, engine: { ready: false, problem: 'SDK build-info version / wasm hash stamp 校验失败' } }),
  }));
  assert.equal(findCheck(brokenEngine, 'aiuiEngine').status, 'missing');
  assert.equal(brokenEngine.ok, false);

  const channelOnly = await runDoctor(greenDoctorInput({
    aiui: async () => ({
      ...GREEN_READINESS,
      browser: { status: 'warn', source: 'channel', candidates: 0, problem: '未探测到本机 Chrome/Chromium/Edge' },
    }),
  }));
  assert.equal(findCheck(channelOnly, 'aiuiBrowser').status, 'warn');
  assert.equal(channelOnly.ok, true);

  const brokenEnvPath = await runDoctor(greenDoctorInput({
    aiui: async () => ({
      ...GREEN_READINESS,
      browser: { status: 'missing', source: 'env', executablePath: '/nope/chrome', candidates: 0, problem: 'QIANWEN_DEVICE_CLI_BROWSER_PATH 指向的文件不存在或不可执行' },
    }),
  }));
  assert.equal(findCheck(brokenEnvPath, 'aiuiBrowser').status, 'missing');
  assert.equal(brokenEnvPath.ok, false);
});

test('报告与摘要都不泄漏票据值', async () => {
  const ticketBackend: CredentialBackend = {
    kind: 'file',
    load: () => 'secret-ticket-value',
    save: () => {},
    delete: () => false,
  };
  const previous = process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  try {
    const report = await runDoctor(greenDoctorInput({
      credentials: env => inspectCredentials(env, ticketBackend),
    }));
    const serialized = JSON.stringify(report) + formatDoctorSummary(report);
    assert.equal(findCheck(report, 'credential').details?.source, 'file');
    assert.equal(serialized.includes('secret-ticket-value'), false);
  } finally {
    if (previous === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = previous;
  }
});

test('安装形态判定：源码运行、全局安装、npm link 软链', () => {
  const source = inspectInstall();
  assert.equal(source.installKind, 'source', '仓库内运行不得报全局安装');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-doctor-install-'));
  try {
    const globalPackage = path.join(tempDir, 'lib', 'node_modules', 'qianwen-device-cli');
    const globalDist = path.join(globalPackage, 'dist');
    fs.mkdirSync(globalDist, { recursive: true });
    fs.writeFileSync(path.join(globalPackage, 'package.json'), '{"name":"qianwen-device-cli"}');
    assert.equal(inspectInstall(globalDist).installKind, 'global');

    const linkedTarget = path.join(tempDir, 'workspace');
    fs.mkdirSync(linkedTarget, { recursive: true });
    fs.writeFileSync(path.join(linkedTarget, 'package.json'), '{"name":"qianwen-device-cli"}');
    const linkPath = path.join(tempDir, 'lib', 'node_modules', 'linked-cli');
    fs.symlinkSync(linkedTarget, linkPath, 'dir');
    const linked = inspectInstall(path.join(linkPath, 'dist'));
    assert.equal(linked.installKind, 'linked');
    assert.equal(linked.packageDir, fs.realpathSync(linkedTarget));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('--json doctor 输出统一成功 envelope，ok:false 仍退出 0', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(['--json', 'doctor'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    createPortal: greenPortal,
    fetchLatestVersion: async () => '0.0.5',
    inspectCredentials: () => ({ source: 'none', backend: 'file', envVarPresent: false, storedTicketPresent: false }),
    inspectAiui: async () => GREEN_READINESS,
  });
  assert.equal(code, 0, '只读诊断沿用 skill validate status 口径，结论由 data.ok 表达');
  assert.deepEqual(err, [], '--json 模式不得往 stderr 写摘要');
  assert.equal(out.length, 1, '只输出一行 envelope');
  const payload = JSON.parse(out[0]);
  assert.equal(payload.success, true);
  assert.equal(payload.data.ok, false);
  assert.deepEqual(payload.data.checks.map((item: DoctorCheck) => item.id), CHECK_ORDER);
});

test('非 --json 模式 stdout 仍是 JSON，逐行摘要只走 stderr', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(['doctor'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    createPortal: greenPortal,
    fetchLatestVersion: async () => '0.0.5',
    inspectCredentials: () => ({ source: 'keychain', backend: 'keychain', envVarPresent: false, storedTicketPresent: true }),
    inspectAiui: async () => GREEN_READINESS,
  });
  assert.equal(code, 0);
  const payload = JSON.parse(out.join(''));
  assert.equal(payload.ok, true);
  assert.equal('success' in payload, false, '非 --json 模式不包 envelope');
  const summary = err.join('');
  assert.match(summary, /^(ok|warn)\s+cli\s+/m, '首行须是 cli 检查（测试构建为预发时记 warn）');
  assert.match(summary, /^ok\s+node\s+/m);
  assert.match(summary, /自检通过/);
  assert.equal(summary.includes('{'), false, '摘要不得混入 JSON');
});