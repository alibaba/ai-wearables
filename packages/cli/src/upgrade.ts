/**
 * CLI 自身版本检测：npm registry 只读查询与升级信息构建（不执行安装）
 * @date 2026-11-27
 */
import { buildConfig } from './build-config.js';
import { PortalError } from './client.js';

// registry 单一来源：由构建脚本从 package.json publishConfig.registry 注入，换 registry 只改一处
export const REGISTRY = buildConfig.registry;
export const PACKAGE = buildConfig.packageName;
export const UPGRADE_COMMAND = `npm install -g ${PACKAGE} --registry=${REGISTRY}`;

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

interface ParsedVersion {
  core: [number, number, number];
  prerelease: string[];
}

function parseVersion(version: string): ParsedVersion {
  if (typeof version !== 'string') {
    throw new Error(`非法版本号格式（须为 x.y.z 或 x.y.z-prerelease）：${version}`);
  }
  const match = VERSION_PATTERN.exec(version);
  if (!match) {
    throw new Error(`非法版本号格式（须为 x.y.z 或 x.y.z-prerelease）：${version}`);
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  };
}
const FETCH_TIMEOUT_MS = 10_000;

export interface UpgradeInfo {
  current: string;
  latest: string;
  upgradeAvailable: boolean;
  registry: string;
  upgradeCommand: string;
}

/** 仅接受 x.y.z 或 x.y.z-prerelease，按 SemVer 优先级比较；a<b 返回负数，a>b 返回正数，相等返回 0。 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] - right.core[i];
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const maxLength = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < maxLength; i += 1) {
    const leftId = left.prerelease[i];
    const rightId = right.prerelease[i];
    if (leftId === undefined) return -1;
    if (rightId === undefined) return 1;
    if (leftId === rightId) continue;
    const leftIsNum = /^\d+$/.test(leftId);
    const rightIsNum = /^\d+$/.test(rightId);
    if (leftIsNum && rightIsNum) return Number(leftId) - Number(rightId);
    if (leftIsNum) return -1;
    if (rightIsNum) return 1;
    return leftId < rightId ? -1 : 1;
  }
  return 0;
}

export function buildUpgradeInfo(current: string, latest: string): UpgradeInfo {
  return {
    current,
    latest,
    upgradeAvailable: compareVersions(current, latest) < 0,
    registry: REGISTRY,
    upgradeCommand: UPGRADE_COMMAND,
  };
}

/** 查询 npm registry 的 latest 端点；网络/非 200/非 JSON/版本格式异常统一 UPGRADE_CHECK_FAILED。 */
export async function fetchLatestVersionFromRegistry(
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = `${REGISTRY}/${PACKAGE}/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetchImpl(url, { signal: controller.signal });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new PortalError('UPGRADE_CHECK_FAILED', `无法访问 npm registry：${message}`);
    }
    if (response.status !== 200) {
      throw new PortalError('UPGRADE_CHECK_FAILED', `npm registry 返回非 200 状态：${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      const message = controller.signal.aborted
        ? `npm registry 响应读取超时（${FETCH_TIMEOUT_MS}ms）`
        : 'npm registry 响应不是合法 JSON';
      throw new PortalError('UPGRADE_CHECK_FAILED', message);
    }
    const version = (body as { version?: unknown } | null)?.version;
    if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
      throw new PortalError('UPGRADE_CHECK_FAILED', 'npm registry 返回的 version 缺失或格式异常');
    }
    return version;
  } finally {
    clearTimeout(timer);
  }
}
