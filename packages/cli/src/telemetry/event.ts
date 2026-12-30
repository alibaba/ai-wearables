/**
 * 命令事件构造、参数白名单、调用方归因与 AEM 事件选项（字段口径 v2.0，wire 编码交给 vendored Tracker）
 * @date 2026-12-25
 */
import { randomBytes } from 'node:crypto';
import type { Command } from 'commander';

import { buildConfig } from '../build-config.js';

export interface CommandOutcome { exitCode: number; errorCode?: string; httpStatus?: number; traceId?: string }
export interface TelemetryEvent extends CommandOutcome {
  schemaVersion: number; eventId: string; ts: string; event: 'qianwen_device_cli_command';
  cliVersion: string; env: string; command: string; durationMs: number;
  callerType: string; callerName?: string; skillVersion?: string;
  os: string; nodeMajor: number; uid?: string; deviceId?: string;
  params?: Record<string, string | number | boolean>;
}
type ParamRule = { kind: 'boolean' | 'number' } | { kind: 'enum'; values: string[] };
const PARAM_ALLOWLIST: Record<string, Record<string, ParamRule>> = {
  '*': { json: { kind: 'boolean' } },
  doctor: { offline: { kind: 'boolean' } },
  'skill list': { page: { kind: 'number' }, pageSize: { kind: 'number' } },
  'plugin list': { page: { kind: 'number' }, pageSize: { kind: 'number' } },
  'skill aiui preview': { mode: { kind: 'enum', values: ['local', 'sandbox', 'hybrid'] } },
  // 其余写操作 yes 按各 registerXxxCommands 实际 option 名逐条登记，未登记即丢弃
};
export function extractAllowedParams(command: string, options: Record<string, unknown>) {
  // preview.mode 仅按 --xml/--slug 存在性派生枚举，原始路径与 slug 绝不进事件
  if (command === 'skill aiui preview') {
    const hasXml = typeof options.xml === 'string' && options.xml.length > 0;
    const hasSlug = typeof options.slug === 'string' && options.slug.length > 0;
    options = { ...options, mode: hasXml && hasSlug ? 'hybrid' : hasSlug ? 'sandbox' : 'local' };
  }
  const allowed: Record<string, string | number | boolean> = {};
  for (const [key, rule] of Object.entries({ ...PARAM_ALLOWLIST['*'], ...PARAM_ALLOWLIST[command] })) {
    const value = options[key];
    if (rule.kind === 'boolean' && typeof value === 'boolean') allowed[key] = value;
    else if (rule.kind === 'number' && typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100000) allowed[key] = value;
    else if (rule.kind === 'enum' && typeof value === 'string' && rule.values.includes(value)) allowed[key] = value;
  }
  return Object.keys(allowed).length > 0 ? allowed : undefined;
}
const CALLER_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function readCallerAttribution(env: NodeJS.ProcessEnv = process.env) {
  // callerType 必填：仅 agent/script 归一（大小写不敏感），其余一律 unknown；callerName 仅 agent/script 有效；skillVersion 仅 agent
  const rawType = (env.QIANWEN_DEVICE_CLI_CALLER_TYPE || '').trim().toLowerCase();
  const callerType = rawType === 'agent' || rawType === 'script' ? rawType : 'unknown';
  if (callerType === 'unknown') return { callerType };
  const rawName = env.QIANWEN_DEVICE_CLI_CALLER_NAME;
  const callerName = rawName && CALLER_TOKEN.test(rawName) ? rawName : 'unknown';
  const rawSkillVersion = env.QIANWEN_DEVICE_CLI_SKILL_VERSION;
  const skillVersion = callerType === 'agent' && rawSkillVersion && CALLER_TOKEN.test(rawSkillVersion) ? rawSkillVersion : undefined;
  return { callerType, callerName, ...(skillVersion ? { skillVersion } : {}) };
}
export function commandPath(action: Command): string {
  const names: string[] = [];
  for (let cmd: Command | null = action; cmd && cmd.parent; cmd = cmd.parent) names.unshift(cmd.name());
  return names.join(' ');
}
export function buildCommandEvent(input: {
  command: string; startedAt: number; outcome: CommandOutcome;
  params?: Record<string, string | number | boolean>; uid?: string; now?: () => number;
}): TelemetryEvent {
  const now = (input.now ?? Date.now)();
  return {
    schemaVersion: 1, eventId: randomBytes(16).toString('hex'), ts: new Date(now).toISOString(),
    event: 'qianwen_device_cli_command', cliVersion: buildConfig.version, env: buildConfig.env,
    command: input.command, durationMs: now - input.startedAt, ...readCallerAttribution(),
    os: process.platform, nodeMajor: Number(process.versions.node.split('.')[0]),
    ...(input.uid ? { uid: input.uid } : {}), ...(input.params ? { params: input.params } : {}),
    ...input.outcome,
  };
}
export function buildRemoteAemOptions(event: TelemetryEvent): Record<string, unknown> {
  // 字段口径保持 v2.0；ext 传对象，vendored Tracker d() 自动 JSON.stringify；et=EXP 经 EventPlugin 映射 p4
  const ext = {
    durationMs: event.durationMs, os: event.os, nodeMajor: event.nodeMajor,
    eventId: event.eventId, schemaVersion: event.schemaVersion,
    ...(event.traceId ? { traceId: event.traceId } : {}),
    ...(event.callerName ? { callerName: event.callerName } : {}),
    ...(event.skillVersion ? { skillVersion: event.skillVersion } : {}),
    ...(event.params ? { params: event.params } : {}),
  };
  const opts: Record<string, unknown> = {
    et: 'EXP', ext,
    c1: event.cliVersion, c2: event.exitCode === 0 ? 'success' : 'failure',
    c4: event.callerType, c5: event.exitCode,
  };
  if (event.httpStatus !== undefined) opts.c3 = String(event.httpStatus);
  if (event.errorCode) opts.c6 = event.errorCode;
  return opts;
}