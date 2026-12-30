/**
 * 已核实业务 HTTP 的通用请求契约及传输生命周期测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';

import { CLI_USER_AGENT, PortalError, decodeResult } from '../src/client.js';
import { withPortalFixture } from './support/portal-fixture.js';

const TOOL_SAVE = 'hsf/toolFacade/saveToolBaseInfo';
const CREATOR_MESSAGES = 'skill-creator/messages';
const CREATOR_CANCEL = 'skill-creator/cancel-chat';
const COMMUNITY_THEMES = 'community/communityReceptionThemeService/listCommunityThemePage';

function hasPortalCode(code: string): (error: unknown) => boolean {
  return error => error instanceof PortalError && error.code === code;
}

/** 正文先发 headers 和 JSON 前缀，延后完成以区分正常消费与取消/超时。 */
function pendingJsonBody(onCancel: () => void): Response {
  let completion: ReturnType<typeof setTimeout>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"success":true,"data":'));
      completion = setTimeout(() => {
        controller.enqueue(new TextEncoder().encode('[]}'));
        controller.close();
      }, 500);
    },
    cancel() {
      clearTimeout(completion);
      onCancel();
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'application/json' } });
}

/** 缺少正文释放事件时给出断言失败，而不是让本地 HTTP 服务器无限等待。 */
async function assertBodyReleased(released: Promise<void>): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      released,
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('响应正文未在成功或取消后释放')), 1000);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}

test('工具保存复用 ticket、Cookie、CSRF 并原样发送前端 POST JSON', async () => {
  await withPortalFixture(() => ({ success: true, data: true }), async (portal, calls) => {
    const result = await portal.request<boolean>('POST', TOOL_SAVE, {
      payload: [{ unionCode: 'p.t', name: '工具' }],
    });
    assert.equal(result, true);
    assert.equal(calls.length, 1, 'user/info 不计入业务请求');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/saveToolBaseInfo');
    assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.t', name: '工具' }] });
    assert.equal(calls[0].headers['x-qwen-ticket'], 'test-ticket');
    assert.equal(calls[0].headers.cookie, 'ctoken=test-csrf');
    assert.equal(calls[0].headers['x-csrf-token'], 'test-csrf');
    assert.equal(calls[0].headers['content-type'], 'application/json');
    assert.equal(calls[0].headers['user-agent'], CLI_USER_AGENT);
  });
});

test('既有 query 仍发送同一 HTTP 路径与 payload 数组', async () => {
  await withPortalFixture(() => ({ success: true, data: false }), async (portal, calls) => {
    const result = await portal.query('toolFacade', 'saveToolBaseInfo', { unionCode: 'p.t', name: '工具' });
    assert.equal(result, false);
    assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/saveToolBaseInfo');
    assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.t', name: '工具' }] });
    assert.equal(calls[0].headers['x-csrf-token'], 'test-csrf');
  });
});

test('调用方显式提供的 HTTP timeout 字段不被传输 timeoutMs 改写', async () => {
  await withPortalFixture(() => ({ success: true }), async (portal, calls) => {
    await portal.request<void>('POST', TOOL_SAVE, {
      payload: [{ unionCode: 'p.t', name: '工具' }], timeout: 5000,
    }, { timeoutMs: 1000 });
    assert.deepEqual(calls[0].body, {
      payload: [{ unionCode: 'p.t', name: '工具' }], timeout: 5000,
    });
  });
});

test('Creator GET 按前端编码 query、保留 0、忽略 undefined 且不发送 JSON body', async () => {
  await withPortalFixture(() => ({ success: true, data: { records: [] } }), async (portal, calls) => {
    const result = await portal.request('GET', CREATOR_MESSAGES, {
      sessionId: '会话 a&b/?', page: 0, pageSize: 20, omitted: undefined,
    });
    assert.deepEqual(result, { records: [] });
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].endpoint,
      '/api/qwDevice/skill-creator/messages?sessionId=%E4%BC%9A%E8%AF%9D+a%26b%2F%3F&page=0&pageSize=20');
    assert.equal(calls[0].body, undefined);
    assert.equal(calls[0].headers['content-type'], undefined);
    assert.equal(calls[0].headers['x-csrf-token'], undefined);
    assert.equal(calls[0].headers['x-qwen-ticket'], 'test-ticket');
    assert.equal(calls[0].headers.cookie, 'ctoken=test-csrf');
    assert.doesNotMatch(calls[0].endpoint, /ticket|ctoken|test-csrf/);
  });
});

test('社区 raw 返回已解析 retCode/retValue，默认 standard 不误解该 envelope', async () => {
  await withPortalFixture(() => ({ retCode: 1, retValue: [] }), async (portal, calls) => {
    const result = await portal.request('POST', COMMUNITY_THEMES, {
      payload: [{ tenant: 'wow_agent', source: 'wow_pc' }],
    }, { envelope: 'raw' });
    assert.deepEqual(result, { retCode: 1, retValue: [] });
    assert.equal(calls[0].endpoint,
      '/api/qwDevice/community/communityReceptionThemeService/listCommunityThemePage');
    assert.deepEqual(calls[0].body, { payload: [{ tenant: 'wow_agent', source: 'wow_pc' }] });
    await assert.rejects(
      () => portal.request('POST', COMMUNITY_THEMES, {
        payload: [{ tenant: 'wow_agent', source: 'wow_pc' }],
      }),
      hasPortalCode('INVALID_RESPONSE'),
    );
  });
});

test('standard Void 成功允许缺 data 并保留所有 falsy 数据', () => {
  assert.equal(decodeResult({ success: true }), undefined);
  for (const value of [null, false, 0, '']) {
    assert.equal(decodeResult({ success: true, data: value }), value);
  }
});

test('业务拒绝沿用前端安全字符串错误字段而不携带整个响应', async () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ errorCode: 301, errorMessage: '工具名称已存在' }, '工具名称已存在'],
    [{ bizCode: 302, message: '请先完成认证' }, '请先完成认证'],
    [{ errorCode: 303, errorMessage: { deviceSecret: 'body-secret' }, message: '参数无效' }, '参数无效'],
    [{ errorCode: 304, errorMessage: '', message: '名称不能为空' }, '名称不能为空'],
  ];
  for (const [fields, message] of cases) {
    await withPortalFixture(() => ({ success: false, ...fields, deviceSecret: 'body-secret' }), async portal => {
      await assert.rejects(() => portal.request('POST', TOOL_SAVE, { payload: [{}] }), (error: unknown) => {
        assert.ok(error instanceof PortalError);
        assert.equal(error.code, 'BUSINESS_ERROR');
        assert.equal(error.message, message);
        assert.equal(error.details, undefined);
        assert.doesNotMatch(JSON.stringify(error), /body-secret/);
        return true;
      });
    });
  }
  assert.throws(
    () => decodeResult({ success: false, errorCode: { deviceSecret: 'body-secret' }, errorMessage: {} }),
    (error: unknown) => {
      assert.ok(error instanceof PortalError);
      assert.equal(error.code, 'BUSINESS_ERROR');
      assert.doesNotMatch(error.message, /body-secret|\[object Object\]/);
      return true;
    },
  );
});

test('默认及 raw JSON 模式保持 HTTP 200 契约，不能以 2xx 绕过解析', async () => {
  for (const envelope of ['standard', 'raw'] as const) {
    for (const status of [201, 204]) {
      await withPortalFixture(() => new Response(status === 204 ? null : '{"success":true}', { status }),
        async portal => {
          await assert.rejects(
            () => portal.request('POST', TOOL_SAVE, { payload: [{}] }, { envelope }),
            hasPortalCode('HTTP_ERROR'),
          );
        });
    }
    await withPortalFixture(() => new Response('<html>not JSON</html>'), async portal => {
      await assert.rejects(
        () => portal.request('GET', CREATOR_MESSAGES, { sessionId: 's' }, { envelope }),
        hasPortalCode('INVALID_RESPONSE'),
      );
    });
  }
});

test('Creator cancel 明确 empty 接受 200/202/204 且不要求 JSON envelope', async () => {
  for (const status of [200, 202, 204]) {
    await withPortalFixture(() => new Response(status === 204 ? null : 'accepted', { status }),
      async (portal, calls) => {
        const result = await portal.request<void>('POST', CREATOR_CANCEL, { reqId: 'req-1' }, { response: 'empty' });
        assert.equal(result, undefined);
        assert.equal(calls[0].endpoint, '/api/qwDevice/skill-creator/cancel-chat');
        assert.deepEqual(calls[0].body, { reqId: 'req-1' });
        assert.equal(calls[0].headers['x-csrf-token'], 'test-csrf');
      });
  }
});

test('Creator cancel empty 的非 2xx 保留权限错误且不跟随重定向', async () => {
  const cases: Array<[number, string]> = [
    [401, 'AUTH_REQUIRED'], [403, 'ACCESS_DENIED'], [302, 'HTTP_ERROR'], [500, 'HTTP_ERROR'],
  ];
  for (const [status, code] of cases) {
    await withPortalFixture(() => new Response('rejected', {
      status, headers: { Location: '/api/qwDevice/skill-creator/messages?sessionId=redirect' },
    }), async (portal, calls) => {
      await assert.rejects(
        () => portal.request('POST', CREATOR_CANCEL, { reqId: 'req-1' }, { response: 'empty' }),
        hasPortalCode(code),
      );
      assert.equal(calls.length, 1, '重定向目标没有收到请求');
    });
  }
});

test('cancel empty 在成功 headers 后立即释放未结束正文', { timeout: 2000 }, async () => {
  let released!: () => void;
  const bodyReleased = new Promise<void>(resolve => { released = resolve; });
  await withPortalFixture(() => pendingJsonBody(released), async portal => {
    const result = await portal.request<void>('POST', CREATOR_CANCEL, { reqId: 'req-1' }, {
      response: 'empty', timeoutMs: 300,
    });
    assert.equal(result, undefined);
    await assertBodyReleased(bodyReleased);
  });
});

test('超时覆盖 headers 之后的正文消费并释放未结束响应', { timeout: 2000 }, async () => {
  let released!: () => void;
  const bodyReleased = new Promise<void>(resolve => { released = resolve; });
  await withPortalFixture(() => pendingJsonBody(released), async portal => {
    await assert.rejects(
      () => portal.request('GET', CREATOR_MESSAGES, { sessionId: 's' }, { timeoutMs: 40 }),
      hasPortalCode('NETWORK_ERROR'),
    );
    await assertBodyReleased(bodyReleased);
  });
});

test('外部 signal 取消进行中的真实 HTTP 请求并在 finally 清理 listener', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  let arrived!: () => void;
  const requestArrived = new Promise<void>(resolve => { arrived = resolve; });
  await withPortalFixture(() => {
    arrived();
    return pendingJsonBody(() => {});
  }, async portal => {
    const pending = portal.request('GET', CREATOR_MESSAGES, { sessionId: 's' }, {
      signal: controller.signal, timeoutMs: 1000,
    });
    const rejected = assert.rejects(pending, hasPortalCode('NETWORK_ERROR'));
    await requestArrived;
    controller.abort();
    await rejected;
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});

test('已取消的外部 signal 不发送业务请求也不遗留 listener', async () => {
  const controller = new AbortController();
  controller.abort();
  await withPortalFixture(() => ({ success: true, data: [] }), async (portal, calls) => {
    await assert.rejects(
      () => portal.request('GET', CREATOR_MESSAGES, { sessionId: 's' }, { signal: controller.signal }),
      hasPortalCode('NETWORK_ERROR'),
    );
    assert.equal(calls.length, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});

test('成功、HTTP 错误和解析错误都清理外部 signal listener', async () => {
  const cases: Array<[unknown, string | undefined]> = [
    [{ success: true, data: [] }, undefined],
    [new Response('rejected', { status: 500 }), 'HTTP_ERROR'],
    [new Response('not JSON'), 'INVALID_RESPONSE'],
  ];
  for (const [response, code] of cases) {
    const controller = new AbortController();
    await withPortalFixture(() => response, async portal => {
      const pending = portal.request('GET', CREATOR_MESSAGES, { sessionId: 's' }, { signal: controller.signal });
      if (code) {
        await assert.rejects(pending, hasPortalCode(code));
      } else {
        assert.deepEqual(await pending, []);
      }
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    });
  }
});

test('正文超时的 finally 同样清理未取消的外部 signal listener', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  await withPortalFixture(() => pendingJsonBody(() => {}), async portal => {
    await assert.rejects(
      () => portal.request('GET', CREATOR_MESSAGES, { sessionId: 's' }, {
        signal: controller.signal, timeoutMs: 40,
      }),
      hasPortalCode('NETWORK_ERROR'),
    );
    assert.equal(controller.signal.aborted, false);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});

test('非 200 日志只保留安全元信息，正文秘密不进入 stderr 或错误', async context => {
  let stderr = '';
  const output = context.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  });
  try {
    await withPortalFixture(() => new Response('{"deviceSecret":"body-secret-7f4b"}', {
      status: 500, headers: { 'EagleEye-TraceId': 'fixture-trace' },
    }), async portal => {
      await assert.rejects(() => portal.request('POST', TOOL_SAVE, { payload: [{}] }), (error: unknown) => {
        assert.ok(error instanceof PortalError);
        assert.equal(error.code, 'HTTP_ERROR');
        assert.doesNotMatch(error.message, /body-secret-7f4b/);
        return true;
      });
    });
    assert.match(stderr, /event=response_error.*status=500.*traceId=fixture-trace/);
    assert.doesNotMatch(stderr, /body-secret-7f4b|deviceSecret|body=/);
  } finally {
    output.mock.restore();
  }
});
