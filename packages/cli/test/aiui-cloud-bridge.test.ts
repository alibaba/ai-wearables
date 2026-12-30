/**
 * AIUI 云端宿主桥接层单元测试：会话收敛、模板归一化、直调载荷、TTS 令牌音频、ASR 与 OSS STS 上传
 * @date 2026-12-17
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { InvalidArgumentError } from 'commander';

import { buildConfig } from '../src/build-config.js';
import {
  PortalError,
  type PortalApi,
  type PortalIdentitySummary,
  type RequestOptions,
  type SseEvent,
  type StreamOptions,
} from '../src/client.js';
import {
  buildDirectInvokePayload,
  createAiuiCloudBridge,
  endpointToOssRegion,
  normalizeTemplateSummaries,
} from '../src/aiui/cloud-bridge.js';

interface RequestCall {
  method: 'GET' | 'POST';
  endpoint: string;
  input?: Record<string, unknown>;
  options?: RequestOptions;
}

interface QueryCall {
  service: string;
  operation: string;
  fields: Record<string, unknown>;
}

interface StreamCall {
  method: 'GET' | 'POST';
  endpoint: string;
  input: Record<string, unknown>;
  options?: StreamOptions;
}

interface FakePortalHandlers {
  identity?: () => Promise<PortalIdentitySummary>;
  request?: (call: RequestCall) => Promise<unknown>;
  query?: (call: QueryCall) => Promise<unknown>;
  stream?: (call: StreamCall) => AsyncIterable<SseEvent>;
}

function createFakePortal(handlers: FakePortalHandlers = {}) {
  const calls = {
    identityCount: 0,
    requests: [] as RequestCall[],
    queries: [] as QueryCall[],
    streams: [] as StreamCall[],
  };
  const portal: PortalApi = {
    identity: async () => {
      calls.identityCount += 1;
      return handlers.identity ? handlers.identity() : { isLogin: true };
    },
    query: async (service, operation, fields) => {
      const call: QueryCall = { service, operation, fields };
      calls.queries.push(call);
      return handlers.query ? handlers.query(call) : undefined;
    },
    request: async <T>(
      method: 'GET' | 'POST',
      endpoint: string,
      input?: Record<string, unknown>,
      options?: RequestOptions,
    ): Promise<T> => {
      const call: RequestCall = { method, endpoint, input, options };
      calls.requests.push(call);
      return (handlers.request ? await handlers.request(call) : undefined) as T;
    },
    stream: (method, endpoint, input, options) => {
      const call: StreamCall = { method, endpoint, input, options };
      calls.streams.push(call);
      return handlers.stream ? handlers.stream(call) : eventsOf();
    },
  };
  return { portal, calls };
}

async function* eventsOf(...events: SseEvent[]): AsyncGenerator<SseEvent> {
  for (const event of events) yield event;
}

async function collect(events: AsyncIterable<SseEvent>): Promise<SseEvent[]> {
  const collected: SseEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

function isPortalError(code: string) {
  return (error: unknown) => error instanceof PortalError && error.code === code;
}

// ============ getSession ============

test('getSession: getPortal 为 null 时收敛未登录并给出 auth login 指引', async () => {
  const bridge = createAiuiCloudBridge({ slug: 's-bound', orgId: 7, getPortal: () => null });
  const session = await bridge.getSession();
  assert.equal(session.authenticated, false);
  assert.match(session.authHint ?? '', /qianwen-device-cli auth login/);
  assert.equal(session.slug, 's-bound');
  assert.equal(session.orgId, 7);
  assert.equal(session.env, buildConfig.env);
  assert.equal(session.origin, buildConfig.origin);
});

test('getSession: identity 抛 AUTH_REQUIRED 时收敛未登录而不抛出', async () => {
  const { portal } = createFakePortal({
    identity: async () => {
      throw new PortalError('AUTH_REQUIRED', '登录状态已失效');
    },
  });
  const bridge = createAiuiCloudBridge({ slug: 's-bound', getPortal: () => portal });
  const session = await bridge.getSession();
  assert.equal(session.authenticated, false);
  assert.match(session.authHint ?? '', /qianwen-device-cli auth login/);
});

test('getSession: 已登录返回 authenticated 与 nickname', async () => {
  const { portal } = createFakePortal({
    identity: async () => ({ isLogin: true, nickname: '开发者' }),
  });
  const bridge = createAiuiCloudBridge({ getPortal: () => portal });
  const session = await bridge.getSession();
  assert.equal(session.authenticated, true);
  assert.equal(session.nickname, '开发者');
  assert.equal(session.slug, null);
  assert.equal(session.authHint, undefined);
});

test('getSession: 非鉴权错误（网络异常）原样上抛', async () => {
  const { portal } = createFakePortal({
    identity: async () => {
      throw new PortalError('NETWORK_ERROR', '连接开放平台失败');
    },
  });
  const bridge = createAiuiCloudBridge({ getPortal: () => portal });
  await assert.rejects(() => bridge.getSession(), isPortalError('NETWORK_ERROR'));
});

test('getSession: 默认凭据解析无票据时不触网收敛未登录', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-bridge-'));
  const saved = {
    ticket: process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET,
    backend: process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND,
    dir: process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR,
  };
  delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND = 'file';
  process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = directory;
  try {
    const bridge = createAiuiCloudBridge({ slug: 's-bound' });
    const session = await bridge.getSession();
    assert.equal(session.authenticated, false);
    assert.match(session.authHint ?? '', /qianwen-device-cli auth login/);
  } finally {
    if (saved.ticket === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = saved.ticket;
    if (saved.backend === undefined) delete process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND;
    else process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND = saved.backend;
    if (saved.dir === undefined) delete process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR;
    else process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = saved.dir;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('默认 getPortal 缓存单一 PortalClient：identity 只确认一次且 CSRF Cookie 跨请求复用', async () => {
  const savedTicket = process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  const savedFetch = globalThis.fetch;
  process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = 'unit-ticket';
  const seen: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ url, headers, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.endsWith('/api/qwDevice/user/info')) {
      return new Response(JSON.stringify({ retCode: 0, retValue: { isLogin: true, nickname: 'dev' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Set-Cookie': 'ctoken=test-csrf; Path=/' },
      });
    }
    return new Response(JSON.stringify({ success: true, data: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const bridge = createAiuiCloudBridge({ slug: 's-cache' });
    const session = await bridge.getSession();
    assert.equal(session.authenticated, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].headers['x-qwen-ticket'], 'unit-ticket');

    assert.deepEqual(await bridge.listTemplates(), { templates: [], defaultTemplateId: null });
    assert.deepEqual(await bridge.listTemplates(), { templates: [], defaultTemplateId: null });
    // 缓存命中：两次 listTemplates 都不再触发 identity，且复用首请求下发的 ctoken。
    assert.equal(seen.length, 3);
    for (const index of [1, 2]) {
      assert.equal(seen[index].url, `${buildConfig.origin}/api/qwDevice/hsf/uiTemplateFacade/listTemplates`);
      assert.equal(seen[index].headers['x-csrf-token'], 'test-csrf');
      assert.match(seen[index].headers.Cookie ?? '', /ctoken=test-csrf/);
      assert.deepEqual(JSON.parse(seen[index].body ?? ''), { payload: [{ skillSlug: 's-cache' }] });
    }
  } finally {
    globalThis.fetch = savedFetch;
    if (savedTicket === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = savedTicket;
  }
});

// ============ 模板归一化与 listTemplates ============

test('normalizeTemplateSummaries: 对齐前端 DTO 归一化（id/meta 回退、flags、templateXml、dataSourceMock）', () => {
  const summaries = normalizeTemplateSummaries([
    {
      id: 11,
      name: 'first',
      uri: 'waft://lite/dsl/app/first',
      pageType: 'waft',
      flags: 0,
      templateXml: '<page/>',
      dataSourceMock: { a: 1 },
    },
    { meta: { templateId: 33, uri: 'waft://lite/dsl/app/m', pageType: 'webview' }, name: 'm', templateXml: '' },
    null,
  ]);
  assert.deepEqual(summaries[0], {
    templateId: 11,
    name: 'first',
    uri: 'waft://lite/dsl/app/first',
    pageType: 'waft',
    flags: 0,
    isHomepage: false,
    templateXml: '<page/>',
    dataSourceMock: { a: 1 },
  });
  assert.deepEqual(summaries[1], {
    templateId: 33,
    name: 'm',
    uri: 'waft://lite/dsl/app/m',
    pageType: 'webview',
    flags: null,
    isHomepage: false,
    templateXml: null,
    dataSourceMock: {},
  });
  assert.equal(summaries[2].templateId, 0);
  assert.deepEqual(normalizeTemplateSummaries(undefined), []);
});

test('listTemplates: flags 命中 HOMEPAGE 的模板优先于首项成为默认', async () => {
  const { portal, calls } = createFakePortal({
    query: async () => [
      { id: 11, name: 'first', flags: 0 },
      { id: 22, name: 'home', flags: 3 },
    ],
  });
  const bridge = createAiuiCloudBridge({ slug: 's-bound', getPortal: () => portal });
  const result = await bridge.listTemplates();
  assert.equal(result.defaultTemplateId, 22);
  assert.equal(result.templates.length, 2);
  assert.equal(result.templates[1].isHomepage, true);
  assert.deepEqual(calls.queries[0], {
    service: 'uiTemplateFacade',
    operation: 'listTemplates',
    fields: { skillSlug: 's-bound' },
  });
});

test('listTemplates: 无首页回退首项，空数组 defaultTemplateId 为 null', async () => {
  const noHomepage = createFakePortal({ query: async () => [{ id: 11 }, { id: 22, flags: 2 }] });
  const bridge = createAiuiCloudBridge({ slug: 's-bound', getPortal: () => noHomepage.portal });
  assert.equal((await bridge.listTemplates()).defaultTemplateId, 11);

  const empty = createFakePortal({ query: async () => [] });
  const emptyBridge = createAiuiCloudBridge({ slug: 's-bound', getPortal: () => empty.portal });
  assert.deepEqual(await emptyBridge.listTemplates(), { templates: [], defaultTemplateId: null });
});

test('listTemplates: slugOverride 优先于绑定 slug，无 slug 抛 InvalidArgumentError', async () => {
  const { portal, calls } = createFakePortal({ query: async () => [] });
  const bridge = createAiuiCloudBridge({ slug: 's-bound', getPortal: () => portal });
  await bridge.listTemplates('s-override');
  assert.deepEqual(calls.queries[0].fields, { skillSlug: 's-override' });

  const unbound = createAiuiCloudBridge({ getPortal: () => portal });
  await assert.rejects(() => unbound.listTemplates(), InvalidArgumentError);
});

test('getSkillName: 读 getSkillBySlug 的 name，详情缺省返回 null，无 slug 抛错', async () => {
  const { portal, calls } = createFakePortal({ query: async () => ({ name: 'V60 手冲咖啡助手' }) });
  const bridge = createAiuiCloudBridge({ slug: 's-bound', getPortal: () => portal });
  assert.equal(await bridge.getSkillName(), 'V60 手冲咖啡助手');
  assert.deepEqual(calls.queries[0], {
    service: 'skillFacade',
    operation: 'getSkillBySlug',
    fields: { slug: 's-bound' },
  });

  const missing = createFakePortal({ query: async () => null });
  assert.equal(await createAiuiCloudBridge({ slug: 's-bound', getPortal: () => missing.portal }).getSkillName(), null);

  const unbound = createAiuiCloudBridge({ getPortal: () => portal });
  await assert.rejects(() => unbound.getSkillName(), InvalidArgumentError);
});

// ============ 直调载荷与沙箱流 ============

test('buildDirectInvokePayload: 剥离身份字段并注入 skillSlug 与 ____production____', () => {
  const payload = buildDirectInvokePayload(
    {
      toolCode: 'p.weather',
      params: { userId: 9, deviceId: 'd-1', uuid: 'u-1', toolCode: 'p.evil', city: '杭州' },
      deviceId: 'device-9',
      slug: null,
    },
    'bound-slug',
  );
  assert.deepEqual(payload, {
    toolCode: 'p.weather',
    params: { city: '杭州', skillSlug: 'bound-slug', ____production____: false },
    deviceId: 'device-9',
    slug: 'bound-slug',
  });
});

test('buildDirectInvokePayload: 显式 slug 覆盖绑定值，params 缺省仍可注入', () => {
  const payload = buildDirectInvokePayload({ toolCode: 'p.t', slug: 'override' }, 'bound-slug');
  assert.deepEqual(payload, {
    toolCode: 'p.t',
    params: { skillSlug: 'override', ____production____: false },
    slug: 'override',
  });
});

test('buildDirectInvokePayload: 缺 toolCode 或无任何 slug 抛 InvalidArgumentError', () => {
  assert.throws(() => buildDirectInvokePayload({ params: {} }, 'bound-slug'), InvalidArgumentError);
  assert.throws(() => buildDirectInvokePayload({ toolCode: 'p.t' }, null), InvalidArgumentError);
});

test('streamDirectInvoke: 清洗后的 wire 与 skillSlug 头，SSE 原样透传不消费 chatSessionId', async () => {
  const raw: SseEvent[] = [
    { event: 'message', data: '{"chatSessionId":99,"rawResponse":{}}' },
    { event: 'message', data: '{"rawResponse":{"data":{}}}' },
  ];
  const { portal, calls } = createFakePortal({ stream: () => eventsOf(...raw) });
  const bridge = createAiuiCloudBridge({ slug: 'bound-slug', getPortal: () => portal });
  const controller = new AbortController();
  const events = await collect(bridge.streamDirectInvoke(
    { toolCode: 'p.t', params: { userId: 1, city: '杭州' }, slug: null },
    controller.signal,
  ));
  assert.deepEqual(events, raw);
  assert.equal(calls.streams.length, 1);
  assert.equal(calls.streams[0].method, 'POST');
  assert.equal(calls.streams[0].endpoint, 'sandbox/direct/invoke');
  assert.deepEqual(calls.streams[0].input, {
    toolCode: 'p.t',
    params: { city: '杭州', skillSlug: 'bound-slug', ____production____: false },
  });
  assert.equal(calls.streams[0].options?.skillSlug, 'bound-slug');
  assert.equal(calls.streams[0].options?.signal, controller.signal);
});

test('streamDirectInvoke: 缺 toolCode 抛 InvalidArgumentError 且零请求', () => {
  const { portal, calls } = createFakePortal();
  const bridge = createAiuiCloudBridge({ slug: 'bound-slug', getPortal: () => portal });
  assert.throws(() => bridge.streamDirectInvoke({ params: {} }), InvalidArgumentError);
  assert.equal(calls.streams.length, 0);
});

test('streamChat: slug/orgId 回退绑定值，SSE 原样透传', async () => {
  const raw: SseEvent[] = [{ event: 'message', data: '{"chatSessionId":12}' }];
  const { portal, calls } = createFakePortal({ stream: () => eventsOf(...raw) });
  const bridge = createAiuiCloudBridge({ slug: 'bound-slug', orgId: 5, getPortal: () => portal });
  const controller = new AbortController();
  const events = await collect(bridge.streamChat({ query: '你好' }, controller.signal));
  assert.deepEqual(events, raw);
  assert.equal(calls.streams[0].endpoint, 'sandbox/chat');
  assert.deepEqual(calls.streams[0].input, { slug: 'bound-slug', query: '你好', orgId: 5 });
  assert.equal(calls.streams[0].options?.skillSlug, 'bound-slug');
  assert.equal(calls.streams[0].options?.signal, controller.signal);
});

test('streamChat: 显式入参覆盖绑定值并透传 sessionId/requestContext', async () => {
  const { portal, calls } = createFakePortal();
  const bridge = createAiuiCloudBridge({ slug: 'bound-slug', orgId: 5, getPortal: () => portal });
  await collect(bridge.streamChat({
    slug: 'override',
    query: 'q',
    orgId: 9,
    sessionId: 12,
    requestContext: { latitude: '30.1', captureImageUrl: 'https://x/y.png' },
  }));
  assert.deepEqual(calls.streams[0].input, {
    slug: 'override',
    query: 'q',
    orgId: 9,
    sessionId: 12,
    requestContext: { latitude: '30.1', captureImageUrl: 'https://x/y.png' },
  });
  assert.equal(calls.streams[0].options?.skillSlug, 'override');
});

test('streamChat: 无任何 slug 抛 InvalidArgumentError 且零请求', () => {
  const { portal, calls } = createFakePortal();
  const bridge = createAiuiCloudBridge({ getPortal: () => portal });
  assert.throws(() => bridge.streamChat({ query: 'q' }), InvalidArgumentError);
  assert.equal(calls.streams.length, 0);
});

// ============ TTS 令牌音频 ============

const MP3_BYTES = Buffer.from('id3-fake-mp3-bytes');

function ttsBridge(audioUrl: unknown, fetchFn?: typeof fetch) {
  const { portal, calls } = createFakePortal({ request: async () => ({ audioUrl }) });
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const bridge = createAiuiCloudBridge({
    slug: 's-bound',
    getPortal: () => portal,
    fetchFn: fetchFn ?? (async (input, init) => {
      fetchCalls.push({ url: String(input), init });
      return new Response(MP3_BYTES, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
    }),
  });
  return { bridge, calls, fetchCalls };
}

test('synthesizeTts: 折叠多行空白、35s 超时、32 位十六进制令牌；fetchTtsAudio 代拉服务端返回的 MP3', async () => {
  const { bridge, calls, fetchCalls } = ttsBridge('https://oss.example.com/a.mp3');
  const controller = new AbortController();
  const { token } = await bridge.synthesizeTts('  你好\n\t世界  ', undefined, controller.signal);
  assert.match(token, /^[0-9a-f]{32}$/);
  assert.equal(calls.requests[0].method, 'POST');
  assert.equal(calls.requests[0].endpoint, 'tts/synthesis');
  assert.deepEqual(calls.requests[0].input, { text: '你好 世界' });
  assert.equal(calls.requests[0].options?.timeoutMs, 35_000);
  assert.equal(calls.requests[0].options?.signal, controller.signal);

  const audio = await bridge.fetchTtsAudio(token, controller.signal);
  assert.equal(audio.mime, 'audio/mpeg');
  assert.deepEqual(audio.body, MP3_BYTES);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://oss.example.com/a.mp3');
  assert.equal(fetchCalls[0].init?.signal, controller.signal);
});

test('synthesizeTts: ttsVoiceTemplateId 透传，空文本抛 InvalidArgumentError 且零请求', async () => {
  const { bridge, calls } = ttsBridge('https://oss.example.com/a.mp3');
  await bridge.synthesizeTts('你好', 5);
  assert.deepEqual(calls.requests[0].input, { text: '你好', ttsVoiceTemplateId: 5 });
  await assert.rejects(() => bridge.synthesizeTts(' \n '), InvalidArgumentError);
  assert.equal(calls.requests.length, 1);
});

test('fetchTtsAudio: 未知令牌抛 NOT_FOUND，且绝不接受调用方自带 URL', async () => {
  const { bridge, fetchCalls } = ttsBridge('https://oss.example.com/a.mp3');
  await assert.rejects(() => bridge.fetchTtsAudio('f'.repeat(32)), isPortalError('NOT_FOUND'));
  assert.equal(fetchCalls.length, 0);
});

test('TTS 令牌表上限 64 条：第 65 次合成淘汰最旧令牌', async () => {
  const { bridge } = ttsBridge('https://oss.example.com/a.mp3');
  const tokens: string[] = [];
  for (let index = 0; index < 65; index++) {
    tokens.push((await bridge.synthesizeTts(`文本 ${index}`)).token);
  }
  await assert.rejects(() => bridge.fetchTtsAudio(tokens[0]), isPortalError('NOT_FOUND'));
  assert.deepEqual((await bridge.fetchTtsAudio(tokens[1])).body, MP3_BYTES);
  assert.deepEqual((await bridge.fetchTtsAudio(tokens[64])).body, MP3_BYTES);
});

test('fetchTtsAudio: 超过 16MiB 的音频抛 INVALID_RESPONSE', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < 17; index++) controller.enqueue(chunk);
      controller.close();
    },
  });
  const { bridge } = ttsBridge('https://oss.example.com/big.mp3', async () => new Response(oversized, {
    status: 200,
    headers: { 'Content-Type': 'audio/mpeg' },
  }));
  const { token } = await bridge.synthesizeTts('大声');
  await assert.rejects(() => bridge.fetchTtsAudio(token), isPortalError('INVALID_RESPONSE'));
});

test('synthesizeTts: 服务端未返回 http(s) 音频地址时抛 INVALID_RESPONSE 且不登记令牌', async () => {
  for (const audioUrl of ['', 'ftp://oss.example.com/a.mp3', undefined]) {
    const { bridge, calls } = ttsBridge(audioUrl);
    await assert.rejects(() => bridge.synthesizeTts('你好'), isPortalError('INVALID_RESPONSE'));
    assert.equal(calls.requests.length, 1);
  }
});

// ============ ASR ============

test('recognizeAsr: 按 wav/16000 契约上行并返回 text/taskId，超时走 30s 默认', async () => {
  const { portal, calls } = createFakePortal({
    request: async () => ({ text: '今天天气怎么样', taskId: 'task-1' }),
  });
  const bridge = createAiuiCloudBridge({ getPortal: () => portal });
  const controller = new AbortController();
  const result = await bridge.recognizeAsr('QUJDRA==', controller.signal);
  assert.deepEqual(result, { text: '今天天气怎么样', taskId: 'task-1' });
  assert.equal(calls.requests[0].method, 'POST');
  assert.equal(calls.requests[0].endpoint, 'asr/recognize');
  assert.deepEqual(calls.requests[0].input, { audio: 'QUJDRA==', format: 'wav', sampleRate: 16000 });
  assert.equal(calls.requests[0].options?.timeoutMs, undefined);
  assert.equal(calls.requests[0].options?.signal, controller.signal);
});

test('recognizeAsr: 空音频或超过 8MiB base64 抛 InvalidArgumentError 且零请求', async () => {
  const { portal, calls } = createFakePortal();
  const bridge = createAiuiCloudBridge({ getPortal: () => portal });
  await assert.rejects(() => bridge.recognizeAsr(''), InvalidArgumentError);
  await assert.rejects(() => bridge.recognizeAsr('   '), InvalidArgumentError);
  await assert.rejects(() => bridge.recognizeAsr('A'.repeat(8 * 1024 * 1024 + 1)), InvalidArgumentError);
  assert.equal(calls.requests.length, 0);
});

// ============ OSS STS 上传 ============

test('endpointToOssRegion: STS VPC 与 OSS endpoint 均归一化为 oss-<region>', () => {
  assert.equal(endpointToOssRegion('sts-vpc.cn-zhangjiakou.aliyuncs.com'), 'oss-cn-zhangjiakou');
  assert.equal(endpointToOssRegion('https://oss-cn-beijing.aliyuncs.com'), 'oss-cn-beijing');
  assert.equal(endpointToOssRegion('oss-cn-hangzhou.aliyuncs.com/'), 'oss-cn-hangzhou');
});

const STS_FIXTURE = {
  accessKeyId: 'STS.ak',
  accessKeySecret: 'secret',
  securityToken: 'token-1',
  bucketName: 'bkt',
  endpoint: 'sts-vpc.cn-zhangjiakou.aliyuncs.com',
  filePath: 'pre/ai-coding-file/123/dir',
};

function uploadBridge(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  const { portal, calls } = createFakePortal({
    request: async call => {
      if (call.endpoint === 'hsf/ossFileFacade/getStsToken') return STS_FIXTURE;
      if (call.endpoint === 'hsf/ossFileFacade/getOssUrl') return 'https://bkt.oss-cn-zhangjiakou.aliyuncs.com/signed?sig=1';
      throw new Error(`unexpected endpoint: ${call.endpoint}`);
    },
  });
  const putCalls: Array<{ url: string; init: RequestInit }> = [];
  const bridge = createAiuiCloudBridge({
    getPortal: () => portal,
    fetchFn: (async (input, init) => {
      const url = String(input);
      putCalls.push({ url, init: init ?? {} });
      return fetchImpl(url, init ?? {});
    }) as typeof fetch,
  });
  return { bridge, calls, putCalls };
}

test('uploadImage: STS(AI_CODING/bizPath) → OSS V1 签名 PUT → getOssUrl 签名 URL', async () => {
  const { bridge, calls, putCalls } = uploadBridge(async () => new Response(null, { status: 200 }));
  const bytes = Buffer.from('png-bytes');
  const controller = new AbortController();
  const result = await bridge.uploadImage(
    { fileName: 'shot 1..png', mimeType: 'image/png', bytes, sessionId: 'sess-1' },
    controller.signal,
  );
  const objectKey = 'pre/ai-coding-file/123/dir/shot_1.png';
  assert.deepEqual(result, {
    objectKey,
    captureImageUrl: 'https://bkt.oss-cn-zhangjiakou.aliyuncs.com/signed?sig=1',
  });
  assert.deepEqual(calls.requests[0].input, { payload: [{ stsScene: 'AI_CODING', bizPath: 'sess-1' }] });
  assert.equal(calls.requests[0].endpoint, 'hsf/ossFileFacade/getStsToken');
  assert.deepEqual(calls.requests[1].input, { payload: [{ ossKey: objectKey }] });
  assert.equal(calls.requests[1].endpoint, 'hsf/ossFileFacade/getOssUrl');

  assert.equal(putCalls.length, 1);
  assert.equal(putCalls[0].url, `https://bkt.oss-cn-zhangjiakou.aliyuncs.com/${objectKey}`);
  assert.equal(putCalls[0].init.method, 'PUT');
  assert.deepEqual(putCalls[0].init.body, new Uint8Array(bytes));
  assert.equal(putCalls[0].init.signal, controller.signal);
  const headers = putCalls[0].init.headers as Record<string, string>;
  assert.equal(headers['x-oss-security-token'], 'token-1');
  assert.equal(headers['Content-Type'], 'image/png');
  assert.ok(headers.Date, 'PUT 必须携带 Date 头参与签名');
  const stringToSign = `PUT\n\nimage/png\n${headers.Date}\nx-oss-security-token:token-1\n/bkt/${objectKey}`;
  const expected = createHmac('sha1', 'secret').update(stringToSign, 'utf8').digest('base64');
  assert.equal(headers.Authorization, `OSS STS.ak:${expected}`);
});

test('uploadImage: 无 sessionId 时 getStsToken 不带 bizPath', async () => {
  const { bridge, calls } = uploadBridge(async () => new Response(null, { status: 200 }));
  await bridge.uploadImage({ fileName: 'a.png', mimeType: 'image/png', bytes: Buffer.from('x') });
  assert.deepEqual(calls.requests[0].input, { payload: [{ stsScene: 'AI_CODING' }] });
});

test('uploadImage: 非图片 MIME 或超过 10MiB 抛 InvalidArgumentError 且零请求', async () => {
  const { bridge, calls, putCalls } = uploadBridge(async () => new Response(null, { status: 200 }));
  await assert.rejects(
    () => bridge.uploadImage({ fileName: 'a.txt', mimeType: 'text/plain', bytes: Buffer.from('x') }),
    InvalidArgumentError,
  );
  await assert.rejects(
    () => bridge.uploadImage({ fileName: 'a.png', mimeType: 'image/png', bytes: Buffer.alloc(10 * 1024 * 1024 + 1) }),
    InvalidArgumentError,
  );
  assert.equal(calls.requests.length, 0);
  assert.equal(putCalls.length, 0);
});

test('uploadImage: PUT 非 2xx 抛 HTTP_ERROR 且不再请求 getOssUrl', async () => {
  const { bridge, calls } = uploadBridge(async () => new Response('denied', { status: 403 }));
  await assert.rejects(
    () => bridge.uploadImage({ fileName: 'a.png', mimeType: 'image/png', bytes: Buffer.from('x') }),
    isPortalError('HTTP_ERROR'),
  );
  assert.equal(calls.requests.length, 1);
});