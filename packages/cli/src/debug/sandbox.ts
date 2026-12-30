/**
 * 沙箱多轮聊天与工具直调：complete 事件或流关闭收尾（对齐前端共用消费器），零事件断流仍失败
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi, type SseEvent } from '../client.js';

export interface SandboxRequest {
  slug: string;
  query: string;
  orgId?: number;
  sessionId?: number;
  requestContext?: Record<string, string>;
}

export interface SandboxResult {
  sessionId?: number;
  completed: true;
}

export interface SandboxDirectRequest {
  toolCode: string;
  params: Record<string, unknown>;
  deviceId?: string;
  slug?: string;
}

export async function consumeSandbox(
  events: AsyncIterable<SseEvent>,
  emit: (data: unknown) => void,
  options: { signal?: AbortSignal } = {},
): Promise<SandboxResult> {
  let sessionId: number | undefined;
  let sawMessage = false;
  if (options.signal?.aborted) throw new PortalError('STREAM_ABORTED', '事件流已被取消');
  for await (const event of events) {
    if (options.signal?.aborted) throw new PortalError('STREAM_ABORTED', '事件流已被取消');
    if (event.event === 'error') {
      throw new PortalError('SANDBOX_FAILED', event.data || '沙箱执行失败');
    }
    if (event.event === 'complete') {
      return { completed: true, ...(sessionId === undefined ? {} : { sessionId }) };
    }
    let data: unknown;
    try {
      data = JSON.parse(event.data);
    } catch {
      throw new PortalError('INVALID_RESPONSE', '沙箱事件不是合法 JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new PortalError('INVALID_RESPONSE', '沙箱事件结构异常');
    }
    const record = data as Record<string, unknown>;
    if (record.chatSessionId !== undefined && record.chatSessionId !== null) {
      if (typeof record.chatSessionId !== 'number') {
        throw new PortalError('INVALID_RESPONSE', '沙箱会话 ID 不是数字');
      }
      sessionId = record.chatSessionId;
    }
    emit(data);
    sawMessage = true;
  }
  // 前端共用消费器对 sandbox/chat 与 direct/invoke 均以流关闭收尾；直调 wire 不发 complete 事件。
  if (!sawMessage) throw new PortalError('STREAM_INCOMPLETE', '沙箱未返回完成事件');
  return { completed: true, ...(sessionId === undefined ? {} : { sessionId }) };
}

function validateContext(context: Record<string, unknown>): Record<string, string> {
  for (const value of Object.values(context)) {
    if (typeof value !== 'string') {
      throw new InvalidArgumentError('requestContext 每个值必须是字符串');
    }
  }
  return context as Record<string, string>;
}

export function streamSandboxChat(
  portal: PortalApi,
  input: SandboxRequest,
  options: { signal?: AbortSignal } = {},
): AsyncIterable<SseEvent> {
  if (typeof input.slug !== 'string' || !input.slug.trim()) {
    throw new InvalidArgumentError('slug 不能为空');
  }
  if (typeof input.query !== 'string' || !input.query.trim()) {
    throw new InvalidArgumentError('query 不能为空');
  }
  for (const key of ['orgId', 'sessionId'] as const) {
    if (input[key] !== undefined && !Number.isInteger(input[key])) {
      throw new InvalidArgumentError(`${key} 必须是整数`);
    }
  }
  const body: Record<string, unknown> = { slug: input.slug, query: input.query };
  if (input.orgId !== undefined) body.orgId = input.orgId;
  if (input.sessionId !== undefined) body.sessionId = input.sessionId;
  if (input.requestContext !== undefined) body.requestContext = validateContext(input.requestContext);
  return portal.stream('POST', 'sandbox/chat', body, { skillSlug: input.slug, signal: options.signal });
}

export function streamSandboxDirect(
  portal: PortalApi,
  input: SandboxDirectRequest,
  options: { signal?: AbortSignal } = {},
): AsyncIterable<SseEvent> {
  if (typeof input.toolCode !== 'string' || !input.toolCode.trim()) {
    throw new InvalidArgumentError('toolCode 不能为空');
  }
  if (!input.params || typeof input.params !== 'object' || Array.isArray(input.params)) {
    throw new InvalidArgumentError('params 必须是 JSON 对象');
  }
  const body: Record<string, unknown> = { toolCode: input.toolCode, params: input.params };
  if (input.deviceId !== undefined) {
    if (typeof input.deviceId !== 'string' || !input.deviceId.trim()) {
      throw new InvalidArgumentError('deviceId 必须是非空字符串');
    }
    body.deviceId = input.deviceId;
  }
  return portal.stream('POST', 'sandbox/direct/invoke', body, {
    ...(input.slug ? { skillSlug: input.slug } : {}),
    signal: options.signal,
  });
}