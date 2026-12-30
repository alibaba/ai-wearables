/**
 * Portal 客户端 HTTP 契约与响应解码测试
 * @date 2026-11-24
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';

import { PortalClient, PortalError, decodeResult } from '../src/client.js';
import { runCli } from '../src/cli.js';
import { createLogger } from '../src/logger.js';
import { withPortalFixture } from './support/portal-fixture.js';

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

test('authenticated skill page sends ticket, captures csrf cookie, and posts HSF payload', async () => {
  const calls: Array<unknown> = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') {
      calls.push([req.url, req.headers['x-qwen-ticket'], req.headers['user-agent']]);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'ctoken=test-csrf; Path=/',
      });
      res.end(JSON.stringify({ retCode: 0, retValue: { isLogin: true, nickname: 'dev' } }));
      return;
    }
    const raw = await readBody(req);
    calls.push([req.url, req.headers.cookie, req.headers['x-csrf-token'], req.headers['user-agent'], JSON.parse(raw)]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: { list: [], total: 0 } }));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
    const result = await portal.query('skillFacade', 'pageSkill', { current: 2 });
    assert.deepEqual(result, { list: [], total: 0 });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const expectedUserAgent = `qianwen-device-cli/${manifest.version}`;
  assert.deepEqual(calls, [
    ['/api/qwDevice/user/info', 'test-ticket', expectedUserAgent],
    ['/api/qwDevice/hsf/skillFacade/pageSkill', 'ctoken=test-csrf', 'test-csrf', expectedUserAgent, { payload: [{ current: 2 }] }],
  ]);
});

test('decodeResult rejects invalid envelopes and preserves falsy values', () => {
  for (const invalid of [{ success: false, errorCode: 301 }, {}, [], { statusCode: 500 }]) {
    assert.throws(() => decodeResult(invalid), PortalError);
  }
  for (const value of [false, 0, [], '']) {
    assert.deepEqual(decodeResult({ statusCode: 200, result: value }), value);
  }
});

test('missing csrf cookie stops query before posting', async () => {
  const methods: string[] = [];
  const server = http.createServer((req, res) => {
    methods.push(req.method || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ retCode: 0, retValue: { isLogin: true, identityCard: 'private' } }));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
    const identity = await portal.identity();
    assert.deepEqual(identity, { isLogin: true });
    await assert.rejects(
      () => portal.query('skillFacade', 'pageSkill', {}),
      (err: unknown) => err instanceof PortalError && err.code === 'CSRF_MISSING',
    );
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  assert.deepEqual(methods, ['GET', 'GET']);
});

test('身份摘要只增加数值开发者类型，不输出完整账号资料', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async portal => {
      const identity = await portal.identity();
      assert.deepEqual(identity, {
        isLogin: true,
        nickname: 'dev',
        accreditStatus: 1,
        developerType: 2,
      });
      assert.doesNotMatch(JSON.stringify(identity), /private-phone|private-id/);
    },
    {
      developerType: 2,
      accreditStatus: 1,
      phoneNumber: 'private-phone',
      identityCard: 'private-id',
    },
  );
});

for (const developerType of [undefined, '2']) {
  test(`身份摘要忽略非数值类型 ${String(developerType)}`, async () => {
    await withPortalFixture(
      () => ({ success: true, data: true }),
      async portal => {
        assert.deepEqual(await portal.identity(), {
          isLogin: true,
          nickname: 'dev',
        });
      },
      { developerType },
    );
  });
}

test('登记二维码复用身份 Cookie 与 CSRF 不重复查询账号', async t => {
  const pagePath = join(tmpdir(), 'qianwen-device-cli-device-qr-qr-session.html');
  fs.rmSync(pagePath, { force: true });
  t.after(() => fs.rmSync(pagePath, { force: true }));
  const requests: Array<{
    method: string;
    endpoint: string;
    headers: http.IncomingHttpHeaders;
    body?: unknown;
  }> = [];
  const server = http.createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/api/qwDevice/user/info') {
      requests.push({ method: 'GET', endpoint: request.url, headers: request.headers });
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': 'ctoken=test-csrf; Path=/',
      });
      response.end(JSON.stringify({
        retCode: 0,
        retValue: { isLogin: true, developerType: 2 },
      }));
      return;
    }
    const rawBody = await readBody(request);
    requests.push({
      method: request.method || '',
      endpoint: request.url || '',
      headers: request.headers,
      body: JSON.parse(rawBody),
    });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ success: true, data: {
      qrCodeId: 'qr-session', qrCodeStatus: 'pending', developerId: 268980,
    } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
    const exitCode = await runCli(['device', 'qr', 'start', '--json'], {
      createApi: () => portal,
      stdout: () => {},
      stderr: () => {},
    });
    assert.equal(exitCode, 0);
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  assert.deepEqual(requests.map(request => [request.method, request.endpoint]), [
    ['GET', '/api/qwDevice/user/info'],
    ['POST', '/api/qwDevice/hsf/deviceManageFacade/generateQrCode'],
  ]);
  assert.deepEqual(requests[1].body, { payload: [] });
  assert.equal(requests[1].headers.cookie, 'ctoken=test-csrf');
  assert.equal(requests[1].headers['x-csrf-token'], 'test-csrf');
  assert.equal(requests[1].headers['x-qwen-ticket'], 'test-ticket');
});

test('maps 401, 403, and 302 responses without following redirects', async () => {
  const cases: Array<[number, string]> = [
    [401, 'AUTH_REQUIRED'],
    [403, 'ACCESS_DENIED'],
    [302, 'HTTP_ERROR'],
  ];

  for (const [statusCode, expectedCode] of cases) {
    const server = http.createServer((_req, res) => {
      res.writeHead(statusCode, statusCode === 302 ? { Location: 'https://example.invalid/' } : {});
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');

    try {
      const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
      await assert.rejects(
        () => portal.identity(),
        (err: unknown) => err instanceof PortalError && err.code === expectedCode,
      );
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});

test('SSE uses the package version in its User-Agent', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  await withPortalFixture(() => new Response('data: fixture\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  }), async (portal, calls) => {
    const events = [];
    for await (const event of portal.stream('POST', 'sandbox/chat', {})) events.push(event);
    assert.deepEqual(events, [{ event: 'message', data: 'fixture' }]);
    assert.equal(calls[0].headers['user-agent'], `qianwen-device-cli/${manifest.version}`);
  });
});

async function withinDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('SSE operation did not settle')), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function pendingSse(initial = '', onCancel: () => void = () => {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (initial) controller.enqueue(new TextEncoder().encode(initial));
    },
    cancel: onCancel,
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

test('SSE external signal remains attached after yielding and is cleaned on early return', async () => {
  const controller = new AbortController();
  await withPortalFixture(() => pendingSse('data: first\n\n'), async portal => {
    const iterator = portal.stream('POST', 'sandbox/chat', { slug: 's', query: 'q' }, { signal: controller.signal })[Symbol.asyncIterator]();
    try {
      assert.deepEqual((await iterator.next()).value, { event: 'message', data: 'first' });
      assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
    } finally {
      await iterator.return?.();
    }
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});

test('SSE external cancellation interrupts a pending body read after headers', async () => {
  const controller = new AbortController();
  let opened!: () => void;
  const headersReceived = new Promise<void>(resolve => { opened = resolve; });
  let released!: () => void;
  const bodyReleased = new Promise<void>(resolve => { released = resolve; });
  await withPortalFixture(() => pendingSse('', released), async portal => {
    const events = portal.stream('POST', 'sandbox/chat', {}, { signal: controller.signal, onOpen: opened });
    const reading = (async () => {
      for await (const _event of events) assert.fail('silent body must not yield');
    })();
    const rejection = assert.rejects(withinDeadline(reading), error => error instanceof PortalError && error.code === 'STREAM_ABORTED');
    await headersReceived;
    controller.abort();
    await rejection;
    await withinDeadline(bodyReleased);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});

test('SSE pre-aborted signals send no business request', async () => {
  const controller = new AbortController();
  controller.abort();
  await withPortalFixture(() => pendingSse(), async (portal, calls) => {
    await assert.rejects(async () => {
      for await (const _event of portal.stream('POST', 'sandbox/chat', {}, { signal: controller.signal })) {
        assert.fail('pre-aborted stream must not yield');
      }
    }, error => error instanceof PortalError && error.code === 'STREAM_ABORTED');
    assert.equal(calls.length, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});

test('SSE read idle timeout cancels both silent and partial-frame bodies', async () => {
  for (const initial of ['', 'data: partial']) {
    const controller = new AbortController();
    let released!: () => void;
    const bodyReleased = new Promise<void>(resolve => { released = resolve; });
    await withPortalFixture(() => pendingSse(initial, released), async portal => {
      const options = { signal: controller.signal, idleTimeoutMs: 30 };
      const reading = (async () => {
        for await (const _event of portal.stream('POST', 'sandbox/chat', {}, options)) {
          assert.fail('partial/silent body must not yield');
        }
      })();
      await assert.rejects(withinDeadline(reading), error => error instanceof PortalError && error.code === 'STREAM_IDLE_TIMEOUT');
      await withinDeadline(bodyReleased);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('SSE heartbeat bytes reset the read idle timer even without message events', async () => {
  let heartbeat: ReturnType<typeof setInterval>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let count = 0;
      heartbeat = setInterval(() => {
        count++;
        const text = count < 9 ? ': heartbeat\n\n' : 'event: complete\ndata:\n\n';
        controller.enqueue(new TextEncoder().encode(text));
        if (count === 9) {
          clearInterval(heartbeat);
          controller.close();
        }
      }, 20);
    },
    cancel() { clearInterval(heartbeat); },
  });
  await withPortalFixture(() => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }), async portal => {
    const events = [];
    const options = { idleTimeoutMs: 80, signal: new AbortController().signal };
    for await (const event of portal.stream('POST', 'sandbox/chat', {}, options)) events.push(event);
    assert.deepEqual(events, [{ event: 'complete', data: '' }]);
  });
});

test('SSE success, HTTP failure, protocol failure and truncated EOF all clean abort listeners', async () => {
  const cases: Array<[Response, string | undefined]> = [
    [new Response('data: ok\n\n', { headers: { 'Content-Type': 'text/event-stream' } }), undefined],
    [new Response('denied', { status: 401 }), 'AUTH_REQUIRED'],
    [new Response('denied', { status: 403 }), 'ACCESS_DENIED'],
    [new Response('failed', { status: 500 }), 'HTTP_ERROR'],
    [new Response('not SSE'), 'INVALID_RESPONSE'],
    [new Response('data: partial\n', { headers: { 'Content-Type': 'text/event-stream' } }), 'STREAM_TRUNCATED'],
  ];
  for (const [response, code] of cases) {
    const controller = new AbortController();
    await withPortalFixture(() => response, async portal => {
      const reading = (async () => {
        for await (const _event of portal.stream('POST', 'sandbox/chat', {}, { signal: controller.signal })) {}
      })();
      if (code) await assert.rejects(reading, error => error instanceof PortalError && error.code === code);
      else await reading;
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('non-200 HTTP and SSE responses include valid eagleeye-traceid in PortalError.details', async () => {
  for (const [status, expectedCode, headers, expectedDetails] of [
    [401, 'AUTH_REQUIRED', { 'EagleEye-TraceId': 'trace-401' }, { status: 401, traceId: 'trace-401' }],
    [403, 'ACCESS_DENIED', { 'x-trace-id': 'trace-403' }, { status: 403, traceId: 'trace-403' }],
    [500, 'HTTP_ERROR', { 'EagleEye-TraceId': 'trace-500' }, { status: 500, traceId: 'trace-500' }],
    [502, 'HTTP_ERROR', { 'EagleEye-TraceId': '-' }, undefined],
    [503, 'HTTP_ERROR', {}, undefined],
  ] as const) {
    await withPortalFixture(() => new Response('err', { status, headers }), async portal => {
      await assert.rejects(
        () => portal.request('POST', 'hsf/skillFacade/pageSkill', { payload: [{}] }),
        (err: unknown) => {
          assert.ok(err instanceof PortalError);
          assert.equal(err.code, expectedCode);
          assert.deepEqual(err.details, expectedDetails);
          return true;
        },
      );
      await assert.rejects(async () => {
        for await (const _event of portal.stream('POST', 'sandbox/chat', {})) {}
      }, (err: unknown) => {
        assert.ok(err instanceof PortalError);
        assert.equal(err.code, expectedCode);
        assert.deepEqual(err.details, expectedDetails);
        return true;
      });
    });
  }
});

test('重复 traceId 响应头只取首段，不污染日志与错误 details', async () => {
  const headers = new Headers();
  headers.append('EagleEye-TraceId', 'trace-dup');
  headers.append('EagleEye-TraceId', 'trace-dup');
  await withPortalFixture(() => new Response('err', { status: 500, headers }), async portal => {
    await assert.rejects(
      () => portal.request('POST', 'hsf/skillFacade/pageSkill', { payload: [{}] }),
      (err: unknown) => {
        assert.ok(err instanceof PortalError);
        assert.deepEqual(err.details, { status: 500, traceId: 'trace-dup' });
        return true;
      },
    );
  });
});

test('PortalClient distinguishes AbortError timeout from ordinary network failure', async () => {
  const slowServer = http.createServer((req, res) => {
    if (req.url?.endsWith('/user/info')) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'ctoken=t; Path=/' });
      res.end(JSON.stringify({ retCode: 0, retValue: { isLogin: true } }));
      return;
    }
    // intentionally stall to trigger timeout
  });
  await new Promise<void>(resolve => slowServer.listen(0, '127.0.0.1', resolve));
  const address = slowServer.address();
  assert.ok(address && typeof address === 'object');
  try {
    const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
    await assert.rejects(
      () => portal.request('GET', 'slow/endpoint', {}, { timeoutMs: 40 }),
      (err: unknown) => err instanceof PortalError && err.code === 'NETWORK_ERROR' && err.message.includes('超时') && err.message.includes('40ms'),
    );
  } finally {
    slowServer.closeAllConnections?.();
    await new Promise<void>(resolve => slowServer.close(() => resolve()));
  }

  const deadPort = address.port;
  const portal = new PortalClient(`http://127.0.0.1:${deadPort}`, 'test-ticket');
  await assert.rejects(
    () => portal.identity(),
    (err: unknown) => err instanceof PortalError && err.code === 'NETWORK_ERROR' && err.message === '连接开放平台失败',
  );
});

test('PortalClient reuses verified identity across multiple POST requests in one instance', async () => {
  let identityCalls = 0;
  let postCalls = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/qwDevice/user/info') {
      identityCalls += 1;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'ctoken=reuse-csrf; Path=/' });
      res.end(JSON.stringify({ retCode: 0, retValue: { isLogin: true } }));
      return;
    }
    postCalls += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, data: { call: postCalls } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
    assert.deepEqual(await portal.request('POST', 'hsf/a/op', { payload: [{}] }), { call: 1 });
    assert.deepEqual(await portal.request('POST', 'hsf/a/op', { payload: [{}] }), { call: 2 });
    assert.deepEqual(await portal.request('POST', 'hsf/a/op', { payload: [{}] }), { call: 3 });
    assert.equal(identityCalls, 1);
    assert.equal(postCalls, 3);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('logger QIANWEN_DEVICE_CLI_LOG_LEVEL whitelist overrides prod default silent while keeping redaction', () => {
  const previous = process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL;
  try {
    delete process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL;
    const silentLines: string[] = [];
    createLogger('portal', { env: 'prod', stderr: text => silentLines.push(text) }).warn('response_error', { status: 500 });
    assert.deepEqual(silentLines, []);

    process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = 'WARN';
    const warnLines: string[] = [];
    const prodLogger = createLogger('portal', { env: 'prod', stderr: text => warnLines.push(text) });
    prodLogger.debug('ignored', { status: 200 });
    prodLogger.warn('response_error', { status: 500, ticket: 'secret-ticket-123' });
    assert.equal(warnLines.length, 1);
    assert.match(warnLines[0], /^\[prod\]\[warn\]\[portal\] event=response_error status=500 ticket=\[REDACTED\]\n$/);

    // Invalid values outside strict whitelist fall back to env default
    process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = 'verbose';
    const fallbackLines: string[] = [];
    createLogger('portal', { env: 'prod', stderr: text => fallbackLines.push(text) }).error('network_error', { reason: 'fail' });
    assert.deepEqual(fallbackLines, []);
  } finally {
    if (previous === undefined) delete process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL;
    else process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = previous;
  }
});
