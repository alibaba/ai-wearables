/**
 * 命令级埋点：开关解析、设备/账号标识、JSONL 双写与 vendored AEM Tracker 直报（退出前有界 flush，不装信号钩子）
 * @date 2026-12-25
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Tracker from '../../lib/remote-telemetry/tracker.cjs';
import EventPlugin from '../../lib/remote-telemetry/event-plugin.cjs';
import { buildConfig, CLI_NAME } from '../build-config.js';
import { buildCommandEvent, buildRemoteAemOptions, extractAllowedParams, type CommandOutcome, type TelemetryEvent } from './event.js';
const AEM_ENDPOINT_HOST = 'gm.mmstat.com';
const MAX_JSONL_BYTES = 5 * 1024 * 1024;
const SEND_TIMEOUT_MS = 1000;
const MIGRATED_OPT_OUT = 'telemetry-disabled.migrated';
export interface TelemetryPolicy {
  enabled: boolean;
  remoteEnabled: boolean;
  dir: string;
  endpoint: string;
  pid: string;
  pendingLegacyOptOut?: true;
}
function readConfigTelemetryFlag(dir: string): boolean | 'unreadable' | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    return typeof parsed?.telemetry === 'boolean' ? parsed.telemetry : undefined;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 'unreadable';
  }
}
function hasMigratedOptOut(dir: string): boolean {
  try {
    fs.statSync(path.join(dir, MIGRATED_OPT_OUT));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}
function isDefaultTelemetryDir(dir: string, defaultDir: string): boolean {
  if (path.resolve(dir) === defaultDir) return true;
  try { return fs.realpathSync(dir) === fs.realpathSync(defaultDir); } catch { return false; }
}
function persistMigratedOptOut(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, MIGRATED_OPT_OUT), '', { flag: 'wx', mode: 0o600 });
  } catch { /* 已存在或保存失败都不改变本次已关闭的决策 */ }
}
export function resolveTelemetryPolicy(env: NodeJS.ProcessEnv = process.env): TelemetryPolicy {
  const configRoot = path.join(os.homedir(), '.config');
  const defaultDir = path.join(configRoot, CLI_NAME);
  const dir = env.QIANWEN_DEVICE_CLI_TELEMETRY_DIR || defaultDir;
  const pid = buildConfig.aemPid || '';
  const endpoint = env.QIANWEN_DEVICE_CLI_AEM_ENDPOINT || AEM_ENDPOINT_HOST;
  const switchValue = env.QIANWEN_DEVICE_CLI_TELEMETRY;
  if (env.DO_NOT_TRACK === '1' || switchValue === '0') {
    return { enabled: false, dir, pid, endpoint, remoteEnabled: false };
  }
  if (switchValue === '1') return { enabled: true, dir, pid, endpoint, remoteEnabled: pid.length > 0 };

  const currentFlag = readConfigTelemetryFlag(dir);
  const hasCurrentPreference = typeof currentFlag === 'boolean';
  const savedOptOut = !hasCurrentPreference && hasMigratedOptOut(dir);
  const inheritLegacy = !hasCurrentPreference && !savedOptOut && isDefaultTelemetryDir(dir, defaultDir);
  const legacyDir = path.join(configRoot, 'cli-anything-gop');
  const legacyFlag = inheritLegacy ? readConfigTelemetryFlag(legacyDir) : undefined;
  const pendingLegacyOptOut = legacyFlag === false;
  const enabled = currentFlag !== false && !savedOptOut && !pendingLegacyOptOut
    && legacyFlag !== 'unreadable' && buildConfig.telemetry !== false;
  return { enabled, dir, pid, endpoint, remoteEnabled: enabled && pid.length > 0,
    ...(pendingLegacyOptOut ? { pendingLegacyOptOut: true } : {}) };
}
// uid 只存内存：进程级会话，杜绝跨账号持久化串号
let accountUid: string | undefined;
export function noteAccountUid(uid: string): void { accountUid = uid; }
export function getAccountUid(): string | undefined { return accountUid; }
export function clearAccountUid(): void { accountUid = undefined; } // logout 前调用
export function ensureDeviceId(dir: string): string | undefined {
  const file = path.join(dir, 'telemetry-uid');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch { /* 不存在则生成 */ }
  const generated = randomUUID();
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${generated}\n`, { flag: 'wx', mode: 0o600 }); // wx 防并发覆盖
    return generated;
  } catch (err) {
    // 任何 I/O 失败静默：埋点绝不阻断业务；EEXIST 表示并发已生成，读回即可
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return undefined;
    try { return fs.readFileSync(file, 'utf8').trim() || undefined; } catch { return undefined; }
  }
}
function appendTelemetryLine(dir: string, line: string): void {
  const file = path.join(dir, 'telemetry.jsonl');
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      if (fs.statSync(file).size >= MAX_JSONL_BYTES) fs.renameSync(file, `${file}.1`); // >=：恰好 5MB 即轮转，仅留 1 份备份
    } catch { /* 首写无文件 */ }
    const descriptor = fs.openSync(file, 'a', 0o600);
    try {
      fs.fchmodSync(descriptor, 0o600); // append 不改既有权限，显式收紧
      fs.writeFileSync(descriptor, `${line}\n`);
    } finally { fs.closeSync(descriptor); }
  } catch { /* 静默 */ }
}
interface RemoteClient {
  client: { setConfig(key: string, value: string): void; send(payload: string, options?: { signal?: AbortSignal }): Promise<void>; _sendAll?: () => void };
  sendEvent: (name: string, opts: Record<string, unknown>) => void;
}
const inflightSends = new Set<{ controller: AbortController; promise: Promise<void> }>();
let remoteClient: RemoteClient | undefined;
function initRemoteClient(policy: TelemetryPolicy, deviceId: string): RemoteClient {
  if (remoteClient) return remoteClient;
  const endpointIsUrl = /^https?:\/\//i.test(policy.endpoint);
  const host = endpointIsUrl ? new URL(policy.endpoint).host : policy.endpoint;
  // device_id 必传本机 UUID：vendor 缺省 device_id 是 md5(MAC)，绝不让 MAC 哈希外泄
  const client = new Tracker({ pid: policy.pid, endpoint: host, env: buildConfig.env, device_id: deviceId });
  if (endpointIsUrl) client.setConfig('endpoint_url', policy.endpoint); // 测试缝：全 URL 覆盖 vendor 拼出的 https 地址（本地 http mock）
  // 仅包装本实例 send（不动原型）：AbortController + 1000ms + unref + inflightSends 追踪
  const originalSend = client.send.bind(client);
  client.send = (payload: string): Promise<void> => {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    deadline.unref();
    const pending = {
      controller,
      promise: Promise.resolve()
        .then(() => originalSend(payload, { signal: controller.signal }))
        .catch(() => {})
        .finally(() => { controller.abort(); clearTimeout(deadline); inflightSends.delete(pending); }),
    };
    inflightSends.add(pending);
    return pending.promise;
  };
  remoteClient = { client, sendEvent: client.use(EventPlugin) as (name: string, opts: Record<string, unknown>) => void };
  return remoteClient;
}
export function resetRemoteTelemetryForTests(): void {
  remoteClient = undefined;
  inflightSends.clear();
}
export interface Telemetry {
  readonly enabled: boolean;
  startCommand(command: string, options: Record<string, unknown>): void;
  finishCommand(outcome: CommandOutcome): void;
  flush(budgetMs: number): Promise<void>;
}
let activeTelemetry: Telemetry | undefined;
export function createTelemetry(overrides: { policy?: TelemetryPolicy; now?: () => number } = {}): Telemetry {
  const policy = overrides.policy ?? resolveTelemetryPolicy();
  const now = overrides.now ?? Date.now;
  let pending: { command: string; startedAt: number; params?: Record<string, string | number | boolean> } | undefined;
  let finalizedEvent: TelemetryEvent | undefined;
  let flushPromise: Promise<void> | undefined;
  const telemetry: Telemetry = {
    enabled: policy.enabled,
    startCommand(command, options) {
      if (policy.pendingLegacyOptOut && command !== 'doctor') persistMigratedOptOut(policy.dir);
      if (!policy.enabled) return;
      pending = { command, startedAt: now(), params: extractAllowedParams(command, options) };
    },
    finishCommand(outcome) {
      if (!policy.enabled || !pending) return;
      const snapshot = pending;
      pending = undefined;
      finalizedEvent = buildCommandEvent({ ...snapshot, outcome, uid: getAccountUid(), now }); // deviceId 在 flush 懒生成
    },
    flush(budgetMs) {
      if (flushPromise) return flushPromise; // 幂等：重复调用共用同一次排空
      flushPromise = (async () => {
        if (!policy.enabled || !finalizedEvent) return;
        const deviceId = ensureDeviceId(policy.dir);
        const event = { ...finalizedEvent, deviceId };
        appendTelemetryLine(policy.dir, JSON.stringify(event)); // 本地双写先行，远端失败不影响落盘
        if (policy.remoteEnabled && deviceId) { // 无 deviceId 跳过远端，杜绝 vendor md5(MAC) 兜底
          const remote = initRemoteClient(policy, deviceId);
          remote.client.setConfig('uid', event.uid ?? ''); // vendor setConfig 变更前自动 _sendAll 排空旧批次
          remote.sendEvent(event.command, buildRemoteAemOptions(event)); // 入 500ms 防抖队列
        }
        remoteClient?.client._sendAll?.(); // 立即排空防抖队列 → 触发包装 send
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => {
            for (const pendingSend of inflightSends) pendingSend.controller.abort(); // 超时 abort 所有在途
            resolve();
          }, budgetMs);
          timer.unref(); // 事件循环已空时进程可先行自然退出（exitCode 已先置）
          void Promise.allSettled(Array.from(inflightSends, item => item.promise))
            .finally(() => { clearTimeout(timer); resolve(); });
        });
      })().catch(() => {});
      return flushPromise;
    },
  };
  activeTelemetry = telemetry;
  return telemetry;
}
export function flushTelemetry(budgetMs: number): Promise<void> {
  return activeTelemetry ? activeTelemetry.flush(budgetMs) : Promise.resolve();
}