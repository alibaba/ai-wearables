/**
 * SSE 协议解析：EOF 只表示连接结束，不表示业务完成
 * @date 2026-11-25
 */
import { createParser } from 'eventsource-parser';

import { PortalError } from './client.js';

export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

export interface SseReadOptions {
  signal?: AbortSignal;
  idleTimeoutMs?: number;
  onIdleTimeout?: () => void;
}

export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  options: SseReadOptions = {},
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const events: SseEvent[] = [];
  let id: string | undefined;
  let lastCharacter = '';
  let checkingTail = false;
  let truncated = false;
  let failure: PortalError | undefined;
  const parser = createParser({
    onEvent(message) {
      if (checkingTail) {
        truncated = true;
        return;
      }
      if (message.id !== undefined) id = message.id;
      events.push({ event: message.event || 'message', data: message.data, ...(id === undefined ? {} : { id }) });
    },
  });
  const cancelRead = () => {
    failure = options.signal?.reason instanceof PortalError
      ? options.signal.reason
      : new PortalError('STREAM_ABORTED', '事件流已被取消');
    void reader.cancel(failure).catch(() => {});
  };
  if (options.signal?.aborted) cancelRead();
  else options.signal?.addEventListener('abort', cancelRead, { once: true });
  try {
    while (true) {
      if (failure) throw failure;
      const timer = options.idleTimeoutMs === undefined ? undefined : setTimeout(() => {
        failure = new PortalError('STREAM_IDLE_TIMEOUT', '事件流长时间未收到数据，已中断');
        options.onIdleTimeout?.();
        void reader.cancel(failure).catch(() => {});
      }, options.idleTimeoutMs);
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } finally {
        clearTimeout(timer);
      }
      if (failure) throw failure;
      const text = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      if (text) {
        lastCharacter = text.at(-1)!;
        parser.feed(text);
      }
      if (chunk.done && lastCharacter === '\r') parser.feed('\n');
      for (const event of events) {
        if (failure) throw failure;
        yield event;
      }
      events.length = 0;
      if (chunk.done) {
        if (lastCharacter && lastCharacter !== '\n' && lastCharacter !== '\r') {
          throw new PortalError('STREAM_TRUNCATED', '事件流未完整结束');
        }
        // 只探测待完成的 data，不将库在 EOF 补出的事件当成正常帧。
        checkingTail = true;
        parser.feed('\n\n');
        if (truncated) throw new PortalError('STREAM_TRUNCATED', '事件流未完整结束');
        return;
      }
    }
  } finally {
    options.signal?.removeEventListener('abort', cancelRead);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
