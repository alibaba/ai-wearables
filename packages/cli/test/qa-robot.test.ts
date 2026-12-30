/**
 * 开放平台互动答疑 SSE 消费、wire 契约与命令行为测试
 * @date 2026-11-27
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PortalError, type SseEvent } from '../src/client.js';
import { consumeQaAnswer } from '../src/qa/robot.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

function sseResponse(text: string): Response {
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function* eventsOf(...events: SseEvent[]): AsyncGenerator<SseEvent> {
  for (const event of events) yield event;
}

const ANSWER_STREAM = 'event: message\ndata: 你好\n\nevent: complete\ndata: \n\n';

test('答疑提问固定路由与 query 正文，trim 后发送且带 CSRF 不带 skillSlug', async () => {
  await withPortalFixture(
    () => sseResponse(ANSWER_STREAM),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['qa', 'ask', '  怎么接入插件  ', '--json'], {
        stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls[0].endpoint, '/api/qwDevice/qa-robot/query');
      assert.deepEqual(calls[0].body, { query: '怎么接入插件' });
      assert.equal(calls[0].headers.skillslug, undefined);
      assert.ok(calls[0].headers['x-csrf-token'], 'POST 须带 CSRF 头');
      assert.equal(JSON.parse(out.at(-1) as string).data.answer, '你好');
    },
  );
});

test('空 query 与超过 1000 字零请求退出 2，恰好 1000 字放行', async () => {
  await withPortalFixture(
    () => sseResponse(ANSWER_STREAM),
    async (portal, calls) => {
      for (const query of ['   ', 'x'.repeat(1001)]) {
        const out: string[] = [];
        const code = await runCli(['qa', 'ask', query, '--json'], {
          stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(JSON.parse(out.join('')).error.code, 'USAGE_ERROR');
      }
      assert.equal(calls.length, 0);
      const out: string[] = [];
      const code = await runCli(['qa', 'ask', 'x'.repeat(1000), '--json'], {
        stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
    },
  );
});

test('message 增量累加，complete 返回完整回答且忽略其 data', async () => {
  const emitted: unknown[] = [];
  const result = await consumeQaAnswer(
    eventsOf(
      { event: 'message', data: '前半' },
      { event: 'message', data: '后半' },
      { event: 'complete', data: '不该被采用' },
    ),
    data => emitted.push(data),
  );
  assert.deepEqual(result, { answer: '前半后半', completed: true });
  assert.equal(emitted.length, 2);
  assert.deepEqual(emitted[0], { event: 'message', data: '前半' });
});

test('error 帧返回 QA_FAILED 并保留服务端文案', async () => {
  await assert.rejects(
    () => consumeQaAnswer(eventsOf({ event: 'error', data: '答疑服务繁忙' }), () => {}),
    (error: unknown) => error instanceof PortalError && error.code === 'QA_FAILED' && error.message === '答疑服务繁忙',
  );
  await assert.rejects(
    () => consumeQaAnswer(eventsOf({ event: 'error', data: '' }), () => {}),
    (error: unknown) => error instanceof PortalError && error.message === '答疑服务出错',
  );
});

test('无 complete 即断流是失败', async () => {
  await assert.rejects(
    () => consumeQaAnswer(eventsOf({ event: 'message', data: '半截回答' }), () => {}),
    (error: unknown) => error instanceof PortalError && error.code === 'STREAM_INCOMPLETE',
  );
});

test('非 message 事件不计入回答', async () => {
  const result = await consumeQaAnswer(
    eventsOf(
      { event: 'ping', data: '噪声' },
      { event: 'message', data: '正文' },
      { event: 'complete', data: '' },
    ),
    () => {},
  );
  assert.equal(result.answer, '正文');
});

test('qa ask cancels its live stream on SIGINT and cleans process listeners', async () => {
  const sigintCount = process.listenerCount('SIGINT');
  const sigtermCount = process.listenerCount('SIGTERM');
  let arrived!: () => void;
  const requestArrived = new Promise<void>(resolve => { arrived = resolve; });
  await withPortalFixture(() => {
    arrived();
    return new Response(new ReadableStream<Uint8Array>(), { headers: { 'Content-Type': 'text/event-stream' } });
  }, async portal => {
    const output: string[] = [];
    const pending = runCli(['qa', 'ask', '怎么接入', '--json'], {
      stdout: text => output.push(text), stderr: () => {}, createApi: () => portal,
    });
    await requestArrived;
    assert.equal(process.listenerCount('SIGINT'), sigintCount + 1);
    process.emit('SIGINT');
    assert.equal(await pending, 1);
    assert.equal(JSON.parse(output.at(-1)!).error.code, 'STREAM_ABORTED');
  });
  assert.equal(process.listenerCount('SIGINT'), sigintCount);
  assert.equal(process.listenerCount('SIGTERM'), sigtermCount);
});