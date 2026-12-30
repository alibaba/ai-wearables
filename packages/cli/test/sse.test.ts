/**
 * SSE 协议解析：UTF-8 分块、CRLF、comment、id 与不完整尾帧
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';

import { PortalError, type SseEvent } from '../src/client.js';
import { parseSse } from '../src/sse.js';

function streamOf(bytes: Uint8Array, chunkSize = 2): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
      }
      controller.close();
    },
  });
}

test('中文分块保留完整 SSE data', async () => {
  const bytes = new TextEncoder().encode(': heartbeat\r\nid: 9\r\nevent: delta\r\ndata: 中文\r\ndata: 第二行\r\n\r\n');
  const events = [];
  for await (const event of parseSse(streamOf(bytes))) events.push(event);
  assert.deepEqual(events, [{ event: 'delta', data: '中文\n第二行', id: '9' }]);
});

test('多事件与缺省 event 名', async () => {
  const bytes = new TextEncoder().encode('data: a\n\nevent: complete\ndata: \n\n');
  const events = [];
  for await (const event of parseSse(streamOf(bytes, 3))) events.push(event);
  assert.deepEqual(events, [
    { event: 'message', data: 'a' },
    { event: 'complete', data: '' },
  ]);
});

test('不完整尾帧报 STREAM_TRUNCATED，EOF 不当业务完成', async () => {
  const bytes = new TextEncoder().encode('data: partial');
  await assert.rejects(
    async () => {
      for await (const _event of parseSse(streamOf(bytes))) {
        // 消费直到失败
      }
    },
    (error: unknown) => error instanceof PortalError && error.code === 'STREAM_TRUNCATED',
  );
});

test('空流不产生事件', async () => {
  const events = [];
  for await (const event of parseSse(streamOf(new Uint8Array(0)))) events.push(event);
  assert.deepEqual(events, []);
});

test('CR-only 分块和空 data 事件由标准 SSE 解析器处理', async () => {
  const bytes = new TextEncoder().encode('id: 9\revent: delta\rdata: 中文\r\revent: complete\rdata:\r\r');
  const events = [];
  for await (const event of parseSse(streamOf(bytes, 1))) events.push(event);
  assert.deepEqual(events, [
    { event: 'delta', data: '中文', id: '9' },
    { event: 'complete', data: '', id: '9' },
  ]);
});

test('SSE EOF 保留完整前帧但拒绝未终结的数据帧和尾行', async () => {
  for (const tail of ['data: partial', 'data: partial\n', ': unfinished', 'event: partial']) {
    const events: SseEvent[] = [];
    const bytes = new TextEncoder().encode(`data: complete\n\n${tail}`);
    await assert.rejects(async () => {
      for await (const event of parseSse(streamOf(bytes, 3))) events.push(event);
    }, error => error instanceof PortalError && error.code === 'STREAM_TRUNCATED');
    assert.deepEqual(events, [{ event: 'message', data: 'complete' }]);
  }
});

test('换行结束的 comment 和无 data 的 event 不被误判为截断', async () => {
  const events = [];
  const bytes = new TextEncoder().encode(': heartbeat\nevent: no-data\nunknown: ignored\n');
  for await (const event of parseSse(streamOf(bytes, 1))) events.push(event);
  assert.deepEqual(events, []);
});

test('parseSse abort cancels a custom pending reader and releases its lock', async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const iterator = parseSse(body, { signal: controller.signal });
  const reading = iterator.next();
  controller.abort();
  await assert.rejects(reading, error => error instanceof PortalError && error.code === 'STREAM_ABORTED');
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('parseSse idle timeout releases a pending reader even without a fetch controller', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const iterator = parseSse(body, { idleTimeoutMs: 20 });
  await assert.rejects(iterator.next(), error => error instanceof PortalError && error.code === 'STREAM_IDLE_TIMEOUT');
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});