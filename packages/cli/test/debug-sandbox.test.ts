/**
 * 沙箱多轮/直调 SSE 消费、wire 契约与命令行为测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { PortalError, type SseEvent } from '../src/client.js';
import { consumeSandbox, streamSandboxChat, streamSandboxDirect } from '../src/debug/sandbox.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

function sseResponse(text: string): Response {
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function* eventsOf(...events: SseEvent[]): AsyncGenerator<SseEvent> {
  for (const event of events) yield event;
}

test('消息后流关闭按前端共用消费器契约收尾', async () => {
  async function* events() {
    yield {
      event: 'message',
      data: JSON.stringify({ chatSessionId: 12, rawResponse: { data: { messages: [{ content: '回复', status: 'complete' }] } } }),
    };
  }
  const result = await consumeSandbox(events(), () => {});
  assert.deepEqual(result, { completed: true, sessionId: 12 });
});

test('零事件断流仍报 STREAM_INCOMPLETE', async () => {
  await assert.rejects(
    () => consumeSandbox(eventsOf(), () => {}),
    (error: unknown) => error instanceof PortalError && error.code === 'STREAM_INCOMPLETE',
  );
});

test('直调真实 wire：chatSessionId 为 null 忽略、无 complete 事件流关闭即成功', async () => {
  const emitted: unknown[] = [];
  async function* events() {
    yield {
      event: 'message',
      data: JSON.stringify({ chatSessionId: null, rawResponse: { data: { messages: [{ role: 'plugin', mime_type: 'plugin/call' }] } } }),
    };
    yield {
      event: 'message',
      data: JSON.stringify({ rawResponse: { data: { messages: [{ role: 'plugin', mime_type: 'plugin/result', content: '{"output":{}}' }] } } }),
    };
  }
  const result = await consumeSandbox(events(), data => emitted.push(data));
  assert.deepEqual(result, { completed: true });
  assert.equal(emitted.length, 2);
});

test('complete 事件返回完成与会话 ID，消息逐条 emit', async () => {
  const emitted: unknown[] = [];
  const result = await consumeSandbox(
    eventsOf(
      { event: 'message', data: JSON.stringify({ chatSessionId: 12, rawResponse: '{"data":{}}' }) },
      { event: 'complete', data: '' },
    ),
    data => emitted.push(data),
  );
  assert.deepEqual(result, { completed: true, sessionId: 12 });
  assert.equal(emitted.length, 1);
  assert.equal((emitted[0] as { chatSessionId: number }).chatSessionId, 12);
});

test('error 事件优先返回业务失败', async () => {
  await assert.rejects(
    () => consumeSandbox(eventsOf({ event: 'error', data: '技能被占用' }), () => {}),
    (error: unknown) => error instanceof PortalError && error.code === 'SANDBOX_FAILED' && error.message === '技能被占用',
  );
});

test('非法 JSON 事件在解析边界报错', async () => {
  await assert.rejects(
    () => consumeSandbox(eventsOf({ event: 'message', data: '{broken' }), () => {}),
    PortalError,
  );
});

test('普通聊天按前端 body 与 skillSlug 头发送，不套 payload', async () => {
  await withPortalFixture(
    () => sseResponse('data: {"chatSessionId":12}\n\nevent: complete\ndata: \n\n'),
    async (portal, calls) => {
      const result = await consumeSandbox(
        streamSandboxChat(portal, {
          slug: 'abcde-s', query: '你好', orgId: 5, sessionId: 12,
          requestContext: { latitude: '30.1', longitude: '120.2' },
        }),
        () => {},
      );
      assert.deepEqual(result, { completed: true, sessionId: 12 });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'POST');
      assert.equal(calls[0].endpoint, '/api/qwDevice/sandbox/chat');
      assert.deepEqual(calls[0].body, {
        slug: 'abcde-s', query: '你好', orgId: 5, sessionId: 12,
        requestContext: { latitude: '30.1', longitude: '120.2' },
      });
      assert.equal(calls[0].headers.skillslug, 'abcde-s');
      assert.ok(calls[0].headers['x-csrf-token']);
    },
  );
});

test('直调 slug 仅进请求头，body 只有 toolCode/params/deviceId', async () => {
  await withPortalFixture(
    () => sseResponse('event: complete\ndata: \n\n'),
    async (portal, calls) => {
      const result = await consumeSandbox(
        streamSandboxDirect(portal, {
          toolCode: 'p.weather', params: { city: '杭州' }, deviceId: 'uuid-1', slug: 'abcde-s',
        }),
        () => {},
      );
      assert.equal(result.completed, true);
      assert.equal(calls[0].endpoint, '/api/qwDevice/sandbox/direct/invoke');
      assert.deepEqual(calls[0].body, { toolCode: 'p.weather', params: { city: '杭州' }, deviceId: 'uuid-1' });
      assert.equal(calls[0].headers.skillslug, 'abcde-s');
    },
  );
  await withPortalFixture(
    () => sseResponse('event: complete\ndata: \n\n'),
    async (portal, calls) => {
      await consumeSandbox(streamSandboxDirect(portal, { toolCode: 'p.t', params: {} }), () => {});
      assert.deepEqual(calls[0].body, { toolCode: 'p.t', params: {} });
      assert.equal(calls[0].headers.skillslug, undefined);
    },
  );
});

test('提前 break 关闭连接，非 SSE 响应报错', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"chatSessionId":1}\n\n'));
    },
    cancel() {
      cancelled = true;
    },
  });
  await withPortalFixture(
    () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    async (portal) => {
      for await (const _event of streamSandboxChat(portal, { slug: 's', query: 'q' })) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(cancelled, true);
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal) => {
      await assert.rejects(
        async () => {
          for await (const _event of streamSandboxChat(portal, { slug: 's', query: 'q' })) {
            // 消费直到失败
          }
        },
        (error: unknown) => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
      );
    },
  );
});

test('debug chat 命令逐行事件 envelope 与最终成功 envelope', async () => {
  await withPortalFixture(
    () => sseResponse('data: {"chatSessionId":12}\n\nevent: complete\ndata: \n\n'),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['debug', 'chat', 'abcde-s', '--query', '你好', '--session-id', '12', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const lines = out.join('').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(lines[0], { success: true, data: { type: 'event', event: { chatSessionId: 12 } } });
      assert.deepEqual(lines[1], { success: true, data: { completed: true, sessionId: 12 } });
    },
  );
});

test('debug chat 上下文值必须字符串，非法时零请求', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-debug-'));
  const file = path.join(directory, 'context.json');
  fs.writeFileSync(file, JSON.stringify({ latitude: 30.1 }));
  try {
    await withPortalFixture(
      () => sseResponse('event: complete\ndata: \n\n'),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['debug', 'chat', 's', '--query', 'q', '--context', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(calls.length, 0);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('debug invoke 命令 params 来自文件，toolCode 来自位置参数', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-debug-'));
  const file = path.join(directory, 'params.json');
  fs.writeFileSync(file, JSON.stringify({ city: '杭州' }));
  try {
    await withPortalFixture(
      () => sseResponse('event: complete\ndata: \n\n'),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['debug', 'invoke', 'p.weather', '--input', file, '--slug', 'abcde-s', '--device-id', 'uuid-1', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.deepEqual(calls[0].body, { toolCode: 'p.weather', params: { city: '杭州' }, deviceId: 'uuid-1' });
        assert.equal(calls[0].headers.skillslug, 'abcde-s');
        const lines = out.join('').trim().split('\n').map(line => JSON.parse(line));
        assert.equal(lines[lines.length - 1].data.completed, true);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('debug chat/invoke wire SIGINT/SIGTERM to stream cancellation and remove both listeners', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-debug-cancel-'));
  const input = path.join(directory, 'params.json');
  fs.writeFileSync(input, '{}');
  try {
    const cases: Array<{ args: string[]; signal: NodeJS.Signals }> = [
      { args: ['debug', 'chat', 's', '--query', 'q', '--json'], signal: 'SIGINT' },
      { args: ['debug', 'invoke', 'p.t', '--input', input, '--json'], signal: 'SIGTERM' },
    ];
    for (const { args, signal } of cases) {
      const sigintCount = process.listenerCount('SIGINT');
      const sigtermCount = process.listenerCount('SIGTERM');
      let arrived!: () => void;
      const requestArrived = new Promise<void>(resolve => { arrived = resolve; });
      await withPortalFixture(() => {
        arrived();
        return new Response(new ReadableStream<Uint8Array>(), { headers: { 'Content-Type': 'text/event-stream' } });
      }, async portal => {
        const output: string[] = [];
        const pending = runCli(args, { stdout: text => output.push(text), stderr: () => {}, createApi: () => portal });
        await requestArrived;
        assert.equal(process.listenerCount('SIGINT'), sigintCount + 1);
        assert.equal(process.listenerCount('SIGTERM'), sigtermCount + 1);
        process.emit(signal);
        assert.equal(await pending, 1);
        assert.equal(JSON.parse(output.at(-1)!).error.code, 'STREAM_ABORTED');
      });
      assert.equal(process.listenerCount('SIGINT'), sigintCount);
      assert.equal(process.listenerCount('SIGTERM'), sigtermCount);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});