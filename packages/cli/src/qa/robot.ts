/**
 * 开放平台互动答疑：纯文本 SSE 增量累加，complete 才算成功
 * @date 2026-11-27
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi, type SseEvent } from '../client.js';

const MAX_QUERY_LENGTH = 1000;

export interface QaAnswer {
  answer: string;
  completed: true;
}

/** 镜像前端 UI 门禁（interactive-qa.tsx:26,144-149），非服务端契约；先 trim 后判长。 */
export function validateQaQuery(query: string): string {
  const text = typeof query === 'string' ? query.trim() : '';
  if (!text) {
    throw new InvalidArgumentError('query 不能为空');
  }
  if (text.length > MAX_QUERY_LENGTH) {
    throw new InvalidArgumentError(`问题最长限制 ${MAX_QUERY_LENGTH} 字`);
  }
  return text;
}

export function streamQaQuery(
  portal: PortalApi,
  query: string,
  options: { signal?: AbortSignal } = {},
): AsyncIterable<SseEvent> {
  return portal.stream('POST', 'qa-robot/query', { query }, options);
}

export async function consumeQaAnswer(
  events: AsyncIterable<SseEvent>,
  emit: (data: unknown) => void,
  options: { signal?: AbortSignal } = {},
): Promise<QaAnswer> {
  let answer = '';
  if (options.signal?.aborted) throw new PortalError('STREAM_ABORTED', '事件流已被取消');
  for await (const event of events) {
    if (options.signal?.aborted) throw new PortalError('STREAM_ABORTED', '事件流已被取消');
    if (event.event === 'error') {
      throw new PortalError('QA_FAILED', event.data || '答疑服务出错');
    }
    if (event.event === 'complete') {
      return { answer, completed: true };
    }
    if (event.event !== 'message') continue;
    answer += event.data;
    emit({ event: 'message', data: event.data });
  }
  throw new PortalError('STREAM_INCOMPLETE', '答疑未返回完成事件');
}