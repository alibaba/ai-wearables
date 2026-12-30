/**
 * @date 2026-12-01
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { createAiuiCloudBridge, type AiuiCloudBridge } from '../src/aiui/cloud-bridge.js';
import { buildConfig } from '../src/build-config.js';
import { PortalError, type PortalApi, type SseEvent } from '../src/client.js';
import { startAiuiRuntime, type WorkbenchRuntimeOptions } from '../src/aiui/runtime.js';
import { resolveWaftAssetPath, WAFT_ASSET_SPECS } from '../src/aiui/waft-assets.js';

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

async function openRuntime(context: TestContext, options?: WorkbenchRuntimeOptions) {
  const handle = await startAiuiRuntime(options);
  context.after(() => handle.close());
  return handle;
}

function requestRuntime(
  runtimeUrl: string,
  options: { path?: string; method?: string; headers?: http.OutgoingHttpHeaders; body?: string | Buffer } = {},
): Promise<HttpResult> {
  const url = new URL(runtimeUrl);
  const headers: string[] = [];
  for (const [name, value] of Object.entries({ Host: url.host, ...options.headers })) {
    if (value === undefined) continue;
    const values = Array.isArray(value) ? value : [value];
    for (const entry of values) headers.push(name, String(entry));
  }
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: options.path ?? url.pathname,
      method: options.method ?? 'GET',
      headers,
      agent: false,
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    });
    request.on('information', () => reject(new Error('Unexpected interim response')));
    request.on('connect', (response, socket, head) => {
      const chunks: Buffer[] = [head];
      socket.setTimeout(3000, () => socket.destroy(new Error('CONNECT response timed out')));
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('error', reject);
      socket.on('end', () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
      socket.resume();
    });
    request.setTimeout(3000, () => request.destroy(new Error('HTTP contract request timed out')));
    request.on('error', reject);
    request.end(options.body);
  });
}

function parseCsp(header: string | string[] | undefined): Record<string, string[]> {
  const directives: Record<string, string[]> = {};
  for (const directive of String(header).split(';')) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) directives[name] = sources;
  }
  return directives;
}

function assertIsolation(response: HttpResult, expectedCacheControl = 'no-store'): void {
  assert.equal(response.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(response.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(response.headers['cache-control'], expectedCacheControl);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  assert.equal(response.headers['access-control-allow-credentials'], undefined);
}

function assertBodyLength(response: HttpResult): void {
  assert.equal(response.headers['content-length'], String(response.body.length));
}

test('每个宿主绑定 IPv4 本机随机端口与独立 128bit scope，不能跨实例访问', async context => {
  const first = await openRuntime(context);
  const second = await openRuntime(context);
  const firstUrl = new URL(first.url);
  const secondUrl = new URL(second.url);
  assert.equal(firstUrl.protocol, 'http:');
  assert.equal(firstUrl.hostname, '127.0.0.1');
  assert.ok(Number(firstUrl.port) > 0);
  assert.match(firstUrl.pathname, /^\/preview\/[a-f0-9]{32}\/runtime\.html$/);
  assert.notEqual(firstUrl.port, secondUrl.port);
  assert.notEqual(firstUrl.pathname, secondUrl.pathname);
  const crossScope = await requestRuntime(first.url, { path: secondUrl.pathname });
  assert.equal(crossScope.status, 404);

  const ipv6 = net.connect({ host: '::1', port: Number(firstUrl.port) });
  context.after(() => ipv6.destroy());
  await assert.rejects(once(ipv6, 'connect'), { code: 'ECONNREFUSED' });
});

test('固定 HTML 提供 640×480 canvas 与实际可取的 module JS，查询参数不进入页面', async context => {
  const handle = await openRuntime(context);
  const page = await requestRuntime(handle.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assertIsolation(page);
  assertBodyLength(page);
  const html = page.body.toString('utf8');
  const canvas = html.match(/<canvas\b[^>]*>/)?.[0];
  assert.ok(canvas);
  assert.match(canvas, /\bid="waft-canvas"/);
  assert.match(canvas, /\bwidth="640"/);
  assert.match(canvas, /\bheight="480"/);
  const moduleEntry = html.match(/<script\b[^>]*type="module"[^>]*src="([^"]+)"[^>]*>/)?.[1];
  assert.ok(moduleEntry);
  const entryUrl = new URL(moduleEntry, handle.url);
  const pageUrl = new URL(handle.url);
  assert.equal(entryUrl.origin, pageUrl.origin);
  assert.equal(entryUrl.pathname, pageUrl.pathname.replace(/runtime\.html$/, 'runtime.js'));
  const script = await requestRuntime(handle.url, { path: entryUrl.pathname });
  assert.equal(script.status, 200);
  assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.ok(script.body.length > 0);
  assertIsolation(script);
  assertBodyLength(script);

  const suppliedXml = encodeURIComponent('<script>alert("not embedded")</script>');
  const withParameters = await requestRuntime(handle.url, {
    path: `${pageUrl.pathname}?xml=${suppliedXml}&data=%7B%22secret%22%3Atrue%7D`,
  });
  assert.deepEqual(withParameters.body, page.body);
});

test('SDK 五个白名单资源通过内置 vendor 提供原始字节及正确 MIME', async context => {
  const handle = await openRuntime(context);
  const scope = new URL(handle.url).pathname.replace(/\/runtime\.html$/, '');
  for (const asset of WAFT_ASSET_SPECS) {
    const expectedPath = resolveWaftAssetPath(asset.relativePath);
    const expected = await readFile(expectedPath);
    const response = await requestRuntime(handle.url, { path: scope + asset.route });
    assert.equal(response.status, 200, asset.route);
    assert.equal(response.headers['content-type'], asset.mime, asset.route);
    assert.deepEqual(response.body, expected, asset.route);
    assertIsolation(response, 'private, max-age=3600');
    assertBodyLength(response);
  }
});

test('CSP 仅允许当前 scope 脚本和 Worker、WASM 编译及直连远程图片', async context => {
  const handle = await openRuntime(context);
  const response = await requestRuntime(handle.url);
  const csp = response.headers['content-security-policy'];
  assert.equal(typeof csp, 'string');
  const directives = parseCsp(csp);
  const scopeUrl = new URL('.', handle.url).href;
  assert.deepEqual(directives['default-src'], ["'none'"]);
  assert.deepEqual(directives['script-src'], [scopeUrl, "'wasm-unsafe-eval'"]);
  assert.deepEqual(directives['worker-src'], [scopeUrl]);
  assert.deepEqual(directives['style-src'], ["'unsafe-inline'"]);
  assert.deepEqual(directives['connect-src'], ["'self'", 'http:', 'https:']);
  assert.deepEqual(directives['base-uri'], ["'none'"]);
  assert.deepEqual(directives['form-action'], ["'none'"]);
  assert.deepEqual(directives['frame-ancestors'], ["'none'"]);
});

test('固定路径、目录、SDK 非白名单与 proxy、local-images、数据 API 均为 404', async context => {
  const handle = await openRuntime(context);
  const scope = new URL(handle.url).pathname.replace(/\/runtime\.html$/, '');
  const forbiddenPaths = [
    '/', '/runtime.html', '/runtime.js', '/preview/runtime.html', '/preview/runtime.js',
    '/waft/index.js', '/waft/dist/waft-lite-wasm.wasm',
    '/proxy?url=https://example.com/image.png', '/local-images?dir=.', '/api/data',
    `${scope}/`, `${scope}/waft/`, `${scope}/waft/dist/`, `${scope}/waft/package.json`,
    `${scope}/waft/index.d.ts`, `${scope}/waft/README.md`, `${scope}/waft/dist/unknown.js`,
    `${scope}/proxy?url=https://example.com/image.png`, `${scope}/local-images`, `${scope}/data`,
  ];
  for (const path of forbiddenPaths) {
    const response = await requestRuntime(handle.url, { path });
    assert.equal(response.status, 404, path);
    assertIsolation(response);
    assertBodyLength(response);
  }
});

test('Host、Origin 和 cross-site 门禁拒绝越界请求，同源与无 Origin 请求可用', async context => {
  const handle = await openRuntime(context);
  const url = new URL(handle.url);
  const untrustedHeaders: http.OutgoingHttpHeaders[] = [
    { Host: '127.0.0.1' },
    { Host: `localhost:${url.port}` },
    { Host: '127.0.0.1:1' },
    { Host: `${url.host}.evil.example` },
    { Host: [url.host, 'evil.example'] },
    { Origin: 'null' },
    { Origin: 'https://example.com' },
    { Origin: `http://localhost:${url.port}` },
    { Origin: `${url.origin}/` },
    { Origin: `${url.origin} https://example.com` },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Origin: url.origin, 'Sec-Fetch-Site': 'cross-site' },
  ];
  for (const headers of untrustedHeaders) {
    const response = await requestRuntime(handle.url, { headers });
    assert.equal(response.status, 403, JSON.stringify(headers));
    assertIsolation(response);
    assertBodyLength(response);
  }
  for (const headers of [{}, { Origin: url.origin, 'Sec-Fetch-Site': 'same-origin' }, { 'Sec-Fetch-Site': 'none' }]) {
    const response = await requestRuntime(handle.url, { headers });
    assert.equal(response.status, 200);
  }
});

test('除 GET、HEAD 外的方法返回 405，不提供 CORS 预检或透传', { timeout: 5000 }, async context => {
  const handle = await openRuntime(context);
  const requests = [
    ...['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT'].map(method => ({ method })),
    { method: 'POST', headers: { Expect: 'unsupported' } },
    { method: 'POST', headers: { Expect: '100-continue' } },
  ];
  for (const options of requests) {
    const response = await requestRuntime(handle.url, options);
    assert.equal(response.status, 405, JSON.stringify(options));
    assert.equal(response.headers.allow, 'GET, HEAD');
    assertIsolation(response);
    assertBodyLength(response);
  }
});

test('原始路径精确匹配，编码 traversal 与归一化别名不能取到文件', async context => {
  const handle = await openRuntime(context);
  const scope = new URL(handle.url).pathname.replace(/\/runtime\.html$/, '');
  const unsafePaths = [
    `${scope}/waft/dist/../../runtime.html`,
    `${scope}/waft/dist/%2e%2e/%2e%2e/runtime.html`,
    `${scope}/waft/dist/%2E%2E/%2E%2E/runtime.html`,
    `${scope}/waft/dist/..%2f..%2fruntime.html`,
    `${scope}/waft/dist/%252e%252e%252fpackage.json`,
    `${scope}/waft/dist/../../../../package.json`,
    `${scope}/waft/dist/%2e%2e%5c%2e%2e%5cpackage.json`,
    `${scope}/%72untime.html`, `${scope}//runtime.html`, `${scope}/runtime.html%00`,
    `http://${new URL(handle.url).host}${scope}/runtime.html`,
  ];
  for (const path of unsafePaths) {
    const response = await requestRuntime(handle.url, { path });
    assert.equal(response.status, 404, path);
    assertIsolation(response);
    assertBodyLength(response);
  }
});

test('HEAD 对全部入口与错误响应保留 Content-Length、MIME 和隔离头但无正文', async context => {
  const handle = await openRuntime(context);
  const scope = new URL(handle.url).pathname.replace(/\/runtime\.html$/, '');
  const paths = [
    `${scope}/runtime.html`, `${scope}/runtime.js`, `${scope}/waft/index.js`,
    `${scope}/waft/dist/waft-lite-wasm.js`, `${scope}/waft/dist/waft-lite-wasm.wasm`,
    `${scope}/waft/dist/waft-lite-wasm.data`, `${scope}/waft/dist/build-info.json`, '/missing',
  ];
  for (const path of paths) {
    const get = await requestRuntime(handle.url, { path });
    const head = await requestRuntime(handle.url, { path, method: 'HEAD' });
    assert.equal(head.status, get.status, path);
    assert.equal(head.body.length, 0, path);
    assert.equal(head.headers['content-length'], get.headers['content-length'], path);
    assert.equal(head.headers['content-type'], get.headers['content-type'], path);
    assertIsolation(head, path.includes('/waft/') ? 'private, max-age=3600' : 'no-store');
  }
  const forbidden = await requestRuntime(handle.url, { method: 'HEAD', headers: { Origin: 'null' } });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.length, 0);
  assert.ok(Number(forbidden.headers['content-length']) > 0);
  assertIsolation(forbidden);
});

test('close 幂等且主动关闭自己的未完成连接，释放端口而不影响其他宿主', { timeout: 5000 }, async context => {
  const handle = await openRuntime(context);
  const other = await openRuntime(context);
  const url = new URL(handle.url);
  const socket = net.connect({ host: url.hostname, port: Number(url.port) });
  context.after(() => socket.destroy());
  await once(socket, 'connect');
  socket.write(`GET ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\n`);
  const disconnected = new Promise<void>((resolve, reject) => {
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
    socket.once('close', () => resolve());
  });
  await Promise.all([handle.close(), handle.close(), disconnected]);
  await handle.close();
  await assert.rejects(requestRuntime(handle.url), { code: 'ECONNREFUSED' });
  assert.equal((await requestRuntime(other.url)).status, 200);

  const replacement = net.createServer();
  context.after(() => new Promise<void>((resolve, reject) => {
    replacement.close(error => error ? reject(error) : resolve());
  }));
  replacement.listen(Number(url.port), url.hostname);
  await once(replacement, 'listening');
});

test('工作台只读既定源，坏 JSON 保留当前版本，原子替换后刷新而截图版本不变', async context => {
  const source = await draftFiles(context);
  const { dataPath } = source;
  const { api: request } = await openWorkbench(context, { source });
  const snapshot = await request('source');
  assert.equal(snapshot.status, 200);
  assertIsolation(snapshot);
  assert.match(String(snapshot.headers['content-security-policy']), /connect-src 'self';/);
  assert.deepEqual(JSON.parse(snapshot.body.toString()).dataSource, { title: 'initial' });
  assert.equal((await request('source?file=anything')).status, 400);

  const waitState = async (accept: (state: { revision: number; sourceError?: string }) => boolean) => {
    const expiry = Date.now() + 5500;
    do {
      const response = await request('state');
      assert.equal(response.status, 200);
      if (accept(JSON.parse(response.body.toString()))) return;
      await delay(40);
    } while (Date.now() < expiry);
    assert.fail('工作台未确认预期的源文件状态');
  };
  await writeFile(dataPath, '{invalid');
  await waitState(state => state.revision === 1 && !!state.sourceError);
  assert.deepEqual((await request('source')).body, snapshot.body);
  await writeFile(`${dataPath}.new`, '{"title":"replacement"}');
  await rename(`${dataPath}.new`, dataPath);
  await waitState(state => state.revision === 2 && !state.sourceError);
  assert.deepEqual(JSON.parse((await request('source')).body.toString()).dataSource, { title: 'replacement' });
  assert.deepEqual((await request('source?initial=1')).body, snapshot.body);
});

test('主动停止只接受有同源 Origin 的 POST，并释放本次会话', async context => {
  const source = await draftFiles(context);
  const { handle, api: request } = await openWorkbench(context, { source });
  assert.equal((await request('stop')).status, 405);
  assert.equal((await request('stop', { method: 'POST' })).status, 403);
  assert.equal((await request('stop', {
    method: 'POST', headers: { Origin: new URL(handle.url).origin },
  })).status, 200);
  await handle.closed;
  await assert.rejects(request('state'), { code: 'ECONNREFUSED' });
});

test('工作台同源代理不面向其他站点，错误返回隔离头和脱敏诊断', async context => {
  const source = await draftFiles(context);
  const { api: request } = await openWorkbench(context, { source });
  const proxyPath = 'proxy?url=file%3A%2F%2F%2Fno-read%3Fsignature%3Dsecret';
  assert.equal((await request(proxyPath, { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  const rejected = await request(proxyPath);
  assert.equal(rejected.status, 400);
  assertIsolation(rejected);
  assert.equal(JSON.parse(rejected.body.toString()).code, 'IMAGE_URL_INVALID');
  const state = (await request('state')).body.toString();
  assert.match(state, /IMAGE_URL_INVALID/);
  assert.doesNotMatch(state, /no-read|secret/);
});

test('仅轮询诊断不续租，工作台上报一次操作才刷新空闲计时', async context => {
  let activity = 0;
  const source = await draftFiles(context);
  const { api: request } = await openWorkbench(context, { source, onActivity: () => { activity++; } });
  assert.equal((await request('state?after=0')).status, 200);
  assert.equal(activity, 0);
  assert.equal((await request('state?after=0&active=1')).status, 200);
  assert.equal(activity, 1);
});

async function draftFiles(context: TestContext): Promise<{ xmlPath: string; dataPath: string }> {
  const directory = await mkdtemp(path.join(tmpdir(), 'qianwen-device-cli-aiui-host-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const xmlPath = path.join(directory, 'draft.xml');
  const dataPath = path.join(directory, 'draft.json');
  await writeFile(xmlPath, '<view><label text="{{title}}" /></view>');
  await writeFile(dataPath, '{"title":"initial"}');
  return { xmlPath, dataPath };
}

async function openWorkbench(context: TestContext, options: WorkbenchRuntimeOptions) {
  const handle = await openRuntime(context, options);
  const url = new URL(handle.url);
  const scope = url.pathname.replace(/\/workbench\.html$/, '');
  const api = (route: string, init?: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string | Buffer }) =>
    requestRuntime(handle.url, { ...init, path: `${scope}/api/${route}` });
  const post = (route: string, value: unknown, headers?: http.OutgoingHttpHeaders) =>
    api(route, { method: 'POST', headers: { Origin: url.origin, ...headers }, body: JSON.stringify(value) });
  return { handle, url, scope, api, post };
}

function createMockCloud(overrides: Partial<AiuiCloudBridge> = {}): AiuiCloudBridge {
  const base: AiuiCloudBridge = {
    slug: 'demo-skill',
    orgId: 42,
    getSession: async () => ({
      slug: 'demo-skill', orgId: 42, authenticated: true, nickname: '测试用户',
      env: 'pre', origin: 'https://pre.example.com',
    }),
    getSkillName: async () => '示例技能',
    listTemplates: async () => ({
      templates: [{
        templateId: 7, name: '首页', uri: 'waft://lite/dsl/demo', pageType: 'waft',
        flags: 1, isHomepage: true, templateXml: '<view/>', dataSourceMock: {},
      }],
      defaultTemplateId: 7,
    }),
    streamChat: async function* (): AsyncGenerator<SseEvent> {
      yield { event: 'message', data: '{"rawResponse":"默认回复"}' };
    },
    streamDirectInvoke: async function* (): AsyncGenerator<SseEvent> {
      yield { event: 'message', data: '{"rawResponse":"工具结果"}' };
    },
    synthesizeTts: async () => ({ token: 'a'.repeat(32) }),
    fetchTtsAudio: async () => ({ mime: 'audio/mpeg', body: Buffer.from([1, 2, 3]) }),
    recognizeAsr: async () => ({ text: '今天天气怎么样', taskId: 'task-1' }),
    uploadImage: async () => ({ objectKey: 'path/photo.png', captureImageUrl: 'https://oss.example.com/photo.png?sig' }),
  };
  return { ...base, ...overrides };
}

test('工作台模式放行媒体与定位权限并预载模拟器模块，静态截图模式保持原严格头', async context => {
  const cloudOnly = await openWorkbench(context, { cloud: createMockCloud() });
  const withSource = await openWorkbench(context, { cloud: createMockCloud(), source: await draftFiles(context) });
  for (const { handle, scope } of [cloudOnly, withSource]) {
    const page = await requestRuntime(handle.url);
    assert.equal(page.status, 200);
    assertIsolation(page);
    assert.equal(page.headers['permissions-policy'], 'camera=(self), microphone=(self), geolocation=(self)');
    const csp = parseCsp(page.headers['content-security-policy']);
    assert.deepEqual(csp['connect-src'], ["'self'"]);
    assert.deepEqual(csp['img-src'], ["'self'", 'data:', 'blob:']);
    assert.deepEqual(csp['media-src'], ["'self'", 'data:', 'blob:']);
    const bundle = await requestRuntime(handle.url, { path: `${scope}/workbench-ui.js` });
    assert.equal(bundle.status, 200);
    assert.equal(bundle.headers['content-type'], 'text/javascript; charset=utf-8');
    assertIsolation(bundle);
  }
  const staticHandle = await openRuntime(context);
  const staticPage = await requestRuntime(staticHandle.url);
  assert.equal(staticPage.headers['permissions-policy'], undefined);
  const staticCsp = parseCsp(staticPage.headers['content-security-policy']);
  assert.deepEqual(staticCsp['connect-src'], ["'self'", 'http:', 'https:']);
  assert.deepEqual(staticCsp['img-src'], ["'self'", 'http:', 'https:', 'data:']);
  assert.equal(staticCsp['media-src'], undefined);
  const staticScope = new URL(staticHandle.url).pathname.replace(/\/runtime\.html$/, '');
  assert.equal((await requestRuntime(staticHandle.url, { path: `${staticScope}/workbench-ui.js` })).status, 404);
});

test('云端写接口强制同源 POST 门禁与请求体字节上限', { timeout: 10000 }, async context => {
  const { url, api } = await openWorkbench(context, { cloud: createMockCloud() });
  for (const route of ['chat', 'invoke', 'tts', 'asr', 'upload']) {
    const get = await api(route);
    assert.equal(get.status, 405, route);
    assert.equal(get.headers.allow, 'POST', route);
    assertIsolation(get);
    const noOrigin = await api(route, { method: 'POST', body: '{}' });
    assert.equal(noOrigin.status, 403, `${route} 无 Origin`);
    const badOrigin = await api(route, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' });
    assert.equal(badOrigin.status, 403, `${route} 异源 Origin`);
    const sameSite = await api(route, {
      method: 'POST', headers: { Origin: url.origin, 'Sec-Fetch-Site': 'same-site' }, body: '{}',
    });
    assert.equal(sameSite.status, 403, `${route} same-site`);
    const badHost = await api(route, { method: 'POST', headers: { Host: 'evil.example', Origin: url.origin }, body: '{}' });
    assert.equal(badHost.status, 403, `${route} 异 Host`);
    const limit = route === 'asr' || route === 'upload' ? 16 * 1024 * 1024 : 1024 * 1024;
    const oversized = await api(route, {
      method: 'POST', headers: { Origin: url.origin, 'Content-Length': String(limit + 1) },
    });
    assert.equal(oversized.status, 413, `${route} 超限 Content-Length`);
    assertIsolation(oversized);
  }
});

test('分块请求体超过字节上限同样返回 413', { timeout: 10000 }, async context => {
  const { url, scope } = await openWorkbench(context, { cloud: createMockCloud() });
  const result = await new Promise<HttpResult>((resolve, reject) => {
    let settled = false;
    const request = http.request({
      hostname: url.hostname, port: url.port, path: `${scope}/api/chat`, method: 'POST',
      headers: { Host: url.host, Origin: url.origin, 'Transfer-Encoding': 'chunked' }, agent: false,
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', () => { /* 服务端提前拒绝后可能重置连接 */ });
      response.on('end', () => {
        settled = true;
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) });
      });
    });
    request.on('error', error => { if (!settled) reject(error); });
    request.setTimeout(5000, () => request.destroy(new Error('分块超限请求超时')));
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    let sent = 0;
    const target = 1024 * 1024 + chunk.length;
    const pump = (): void => {
      while (sent < target && !settled) {
        sent += chunk.length;
        if (!request.write(chunk)) { request.once('drain', pump); return; }
      }
      if (!settled) request.end();
    };
    pump();
  });
  assert.equal(result.status, 413);
  assertIsolation(result);
});

test('无本地草稿时 session、templates、source、state 仍按契约返回', async context => {
  const { api } = await openWorkbench(context, { cloud: createMockCloud() });
  const session = await api('session');
  assert.equal(session.status, 200);
  assertIsolation(session);
  assert.deepEqual(JSON.parse(session.body.toString()), {
    hasLocalSource: false, localTemplateName: null,
    slug: 'demo-skill', orgId: 42, authenticated: true, nickname: '测试用户',
    env: 'pre', origin: 'https://pre.example.com',
  });
  const templates = await api('templates');
  assert.equal(templates.status, 200);
  assert.deepEqual(JSON.parse(templates.body.toString()), {
    templates: [{
      templateId: 7, name: '首页', uri: 'waft://lite/dsl/demo', pageType: 'waft',
      flags: 1, isHomepage: true, templateXml: '<view/>', dataSourceMock: {},
    }],
    defaultTemplateId: 7,
  });
  const source = await api('source');
  assert.equal(source.status, 200);
  assert.deepEqual(JSON.parse(source.body.toString()), { empty: true, revision: 0, xml: '', dataSource: {}, uri: '' });
  const state = await api('state');
  assert.equal(state.status, 200);
  const parsed = JSON.parse(state.body.toString()) as { revision: number; images: unknown; diagnostics: unknown[]; cursor: number };
  assert.equal(parsed.revision, 0);
  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(parsed.cursor, 0);
  assert.ok(parsed.images);

  const hosted = await openWorkbench(context, {
    cloud: createMockCloud(), source: await draftFiles(context), localTemplateName: 'draft',
  });
  const hostedSession = JSON.parse((await hosted.api('session')).body.toString());
  assert.equal(hostedSession.hasLocalSource, true);
  assert.equal(hostedSession.localTemplateName, 'draft');
  const hostedSource = JSON.parse((await hosted.api('source')).body.toString());
  assert.equal(hostedSource.empty, undefined);
  assert.equal(hostedSource.revision, 1);
});

test('chat 与 invoke 以 SSE 转发云端帧并统一以 complete 收尾', async context => {
  const cloud = createMockCloud({
    streamChat: async function* (input: { query: string }): AsyncGenerator<SseEvent> {
      yield { event: 'message', data: `{"rawResponse":"收到:${input.query}"}` };
      yield { event: 'message', data: '{"rawResponse":"第二帧"}' };
      yield { event: 'complete', data: '{"chatSessionId":9}' };
    },
  });
  const { post } = await openWorkbench(context, { cloud });
  const chat = await post('chat', { query: '你好' });
  assert.equal(chat.status, 200);
  assert.match(String(chat.headers['content-type']), /^text\/event-stream/);
  assertIsolation(chat);
  const text = chat.body.toString();
  assert.ok(text.includes('event: message\ndata: {"rawResponse":"收到:你好"}\n\n'));
  assert.ok(text.includes('event: message\ndata: {"rawResponse":"第二帧"}\n\n'));
  assert.ok(text.endsWith('event: complete\ndata: {}\n\n'));
  assert.ok(!text.includes('chatSessionId'));
  const invoke = await post('invoke', { toolCode: 'desktop', params: {} });
  assert.equal(invoke.status, 200);
  assert.match(String(invoke.headers['content-type']), /^text\/event-stream/);
  assertIsolation(invoke);
  const invokeText = invoke.body.toString();
  assert.ok(invokeText.includes('event: message\ndata: {"rawResponse":"工具结果"}\n\n'));
  assert.ok(invokeText.endsWith('event: complete\ndata: {}\n\n'));
});

test('SSE 首帧前失败返回 JSON 错误，流中失败或上游 error 帧发送 error 事件', async context => {
  const preFailure = await openWorkbench(context, {
    cloud: createMockCloud({
      streamChat: () => { throw new PortalError('AUTH_REQUIRED', '请执行 qianwen-device-cli auth login 完成登录后重试'); },
    }),
  });
  const denied = await preFailure.post('chat', { query: '你好' });
  assert.equal(denied.status, 401);
  assert.match(String(denied.headers['content-type']), /application\/json/);
  assertIsolation(denied);
  assert.equal(JSON.parse(denied.body.toString()).code, 'AUTH_REQUIRED');

  const midFailure = await openWorkbench(context, {
    cloud: createMockCloud({
      streamChat: async function* (): AsyncGenerator<SseEvent> {
        yield { event: 'message', data: '{"rawResponse":"部分"}' };
        throw new PortalError('NETWORK_ERROR', '连接中断');
      },
    }),
  });
  const mid = await midFailure.post('chat', { query: '你好' });
  assert.equal(mid.status, 200);
  const midText = mid.body.toString();
  assert.ok(midText.includes('event: message\ndata: {"rawResponse":"部分"}\n\n'));
  assert.ok(midText.includes('event: error\n'));
  assert.ok(midText.includes('NETWORK_ERROR'));
  assert.ok(!midText.includes('event: complete'));

  const errorFrame = await openWorkbench(context, {
    cloud: createMockCloud({
      streamDirectInvoke: async function* (): AsyncGenerator<SseEvent> {
        yield { event: 'message', data: '{"rawResponse":"部分"}' };
        yield { event: 'error', data: '沙箱执行失败' };
      },
    }),
  });
  const errored = await errorFrame.post('invoke', { toolCode: 'desktop', params: {} });
  assert.equal(errored.status, 200);
  const erroredText = errored.body.toString();
  assert.ok(erroredText.includes('event: message\ndata: {"rawResponse":"部分"}\n\n'));
  assert.ok(erroredText.includes('event: error\n'));
  assert.ok(erroredText.includes('SANDBOX_FAILED'));
  assert.ok(!erroredText.includes('event: complete'));

  const errorOnly = await openWorkbench(context, {
    cloud: createMockCloud({
      streamDirectInvoke: async function* (): AsyncGenerator<SseEvent> {
        yield { event: 'error', data: '沙箱执行失败' };
      },
    }),
  });
  const early = await errorOnly.post('invoke', { toolCode: 'desktop', params: {} });
  assert.equal(early.status, 502);
  assert.match(String(early.headers['content-type']), /application\/json/);
  assert.equal(JSON.parse(early.body.toString()).code, 'SANDBOX_FAILED');
});

test('tts 合成与音频拉取共用同一云端桥接，令牌格式非法返回 400', async context => {
  const audio = Buffer.from('ID3-fake-mp3-bytes');
  const portal = {
    request: async (_method: string, endpoint: string) => {
      assert.equal(endpoint, 'tts/synthesis');
      return { audioUrl: 'https://oss.example.com/tts/demo.mp3' };
    },
  };
  const cloud = createAiuiCloudBridge({
    slug: 'demo-skill',
    getPortal: () => portal as unknown as PortalApi,
    fetchFn: async input => {
      assert.equal(String(input), 'https://oss.example.com/tts/demo.mp3');
      return new Response(audio, { headers: { 'Content-Type': 'audio/mpeg' } });
    },
  });
  const { url, scope, api, post } = await openWorkbench(context, { cloud });
  const synth = await post('tts', { text: '你好' });
  assert.equal(synth.status, 200);
  assertIsolation(synth);
  const { audioUrl } = JSON.parse(synth.body.toString()) as { audioUrl: string };
  assert.ok(audioUrl.startsWith(`${scope}/api/tts-audio?id=`));
  assert.match(audioUrl, /^\/preview\/[a-f0-9]{32}\/api\/tts-audio\?id=[a-f0-9]{32}$/);
  const fetched = await requestRuntime(url.href, { path: audioUrl });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers['content-type'], 'audio/mpeg');
  assert.deepEqual(fetched.body, audio);
  assertIsolation(fetched, 'private, max-age=600');
  assertBodyLength(fetched);
  for (const bad of ['', 'xyz', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33)]) {
    const invalid = await api(`tts-audio?id=${bad}`);
    assert.equal(invalid.status, 400, bad);
    assertIsolation(invalid);
  }
  assert.equal((await api('tts-audio')).status, 400);
  assert.equal((await api(`tts-audio?id=${'a'.repeat(32)}&id=${'b'.repeat(32)}`)).status, 400);
  const unknown = await api(`tts-audio?id=${'b'.repeat(32)}`);
  assert.equal(unknown.status, 404);
  assert.equal(JSON.parse(unknown.body.toString()).code, 'NOT_FOUND');
});

test('asr 与 upload 透传云端结果，路径分隔符文件名在边界被拒绝', async context => {
  const cloud = createMockCloud({
    uploadImage: async input => {
      assert.ok(!/[\\/]/.test(input.fileName), '非法文件名不应到达云端桥接');
      return { objectKey: `path/${input.fileName}`, captureImageUrl: 'https://oss.example.com/photo.png?sig' };
    },
  });
  const { post } = await openWorkbench(context, { cloud });
  const asr = await post('asr', { audio: Buffer.from('wav-bytes').toString('base64') });
  assert.equal(asr.status, 200);
  assertIsolation(asr);
  assert.deepEqual(JSON.parse(asr.body.toString()), { text: '今天天气怎么样', taskId: 'task-1' });
  const upload = await post('upload', {
    fileName: 'photo.png', mimeType: 'image/png',
    dataBase64: Buffer.from('png-bytes').toString('base64'), sessionId: 's-1',
  });
  assert.equal(upload.status, 200);
  assert.deepEqual(JSON.parse(upload.body.toString()), {
    objectKey: 'path/photo.png', captureImageUrl: 'https://oss.example.com/photo.png?sig',
  });
  for (const fileName of ['a/../x.png', 'a\\b.png', '/abs.png']) {
    const rejected = await post('upload', {
      fileName, mimeType: 'image/png', dataBase64: Buffer.from('png-bytes').toString('base64'),
    });
    assert.equal(rejected.status, 400, fileName);
    assertIsolation(rejected);
  }
});

test('静态模式不暴露云端 API，工作台 GET 接口不要求 Origin', async context => {
  const staticHandle = await openRuntime(context);
  const staticScope = new URL(staticHandle.url).pathname.replace(/\/runtime\.html$/, '');
  for (const route of ['session', 'templates', 'source', 'state', `tts-audio?id=${'a'.repeat(32)}`]) {
    const response = await requestRuntime(staticHandle.url, { path: `${staticScope}/api/${route}` });
    assert.equal(response.status, 404, route);
    assertIsolation(response);
  }
  const { api } = await openWorkbench(context, { cloud: createMockCloud() });
  assert.equal((await api('session')).status, 200);
  assert.equal((await api('templates')).status, 200);
  assert.equal((await api(`tts-audio?id=${'a'.repeat(32)}`)).status, 200);
});

test('客户端断开连接时中止上游 SSE 迭代', { timeout: 10000 }, async context => {
  let markAborted!: () => void;
  const aborted = new Promise<void>(resolve => { markAborted = resolve; });
  const cloud = createMockCloud({
    streamChat: async function* (_input: unknown, signal?: AbortSignal): AsyncGenerator<SseEvent> {
      signal?.addEventListener('abort', () => markAborted(), { once: true });
      yield { event: 'message', data: '{"rawResponse":"第一帧"}' };
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 5000);
        signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (signal?.aborted) return;
      yield { event: 'message', data: '{"rawResponse":"不应送达"}' };
    },
  });
  const { url, scope } = await openWorkbench(context, { cloud });
  await new Promise<void>((resolve, reject) => {
    const request = http.request({
      hostname: url.hostname, port: url.port, path: `${scope}/api/chat`, method: 'POST',
      headers: { Host: url.host, Origin: url.origin }, agent: false,
    }, response => {
      response.once('data', () => { request.destroy(); resolve(); });
      response.on('error', () => { /* 主动断开 */ });
    });
    request.on('error', () => { /* 主动断开 */ });
    request.setTimeout(5000, () => request.destroy(new Error('SSE 断开测试超时')));
    request.end(JSON.stringify({ query: '你好' }));
  });
  await Promise.race([
    aborted,
    delay(3000).then(() => assert.fail('上游迭代未随客户端断开而中止')),
  ]);
});

/**
 * 隔离凭据环境：空临时凭据目录 + 显式票据，绝不读取开发机真实凭据；
 * 日志降为 silent 保持测试输出干净。返回还原函数，调用方必须在 finally 中执行。
 */
function isolateCredentialEnv(ticket?: string): () => void {
  const directory = mkdtempSync(path.join(tmpdir(), 'qianwen-device-cli-aiui-cred-'));
  const saved = {
    ticket: process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET,
    backend: process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND,
    dir: process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR,
    logLevel: process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL,
  };
  if (ticket === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = ticket;
  process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND = 'file';
  process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = directory;
  process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = 'silent';
  return () => {
    if (saved.ticket === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = saved.ticket;
    if (saved.backend === undefined) delete process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND;
    else process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND = saved.backend;
    if (saved.dir === undefined) delete process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR;
    else process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = saved.dir;
    if (saved.logLevel === undefined) delete process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL;
    else process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = saved.logLevel;
    rmSync(directory, { recursive: true, force: true });
  };
}

test('--slug 无凭据时走真实默认桥接：页面与 session 不崩溃并给出登录指引', async context => {
  const restoreEnv = isolateCredentialEnv();
  const savedFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    throw new Error('无凭据会话不应触网');
  }) as typeof fetch;
  try {
    // 不注入 cloud：强制执行 runtime 的 createAiuiCloudBridge({ slug, orgId }) 生产装配路径。
    const { handle, api, post } = await openWorkbench(context, { slug: 'slug-only' });
    const page = await requestRuntime(handle.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
    assertIsolation(page);
    assert.match(page.body.toString('utf8'), /src="\.\/workbench-ui\.js"/);

    const session = await api('session');
    assert.equal(session.status, 200);
    assert.match(String(session.headers['content-type']), /application\/json/);
    assertIsolation(session);
    assertBodyLength(session);
    const { authHint, ...status } = JSON.parse(session.body.toString());
    assert.match(String(authHint), /qianwen-device-cli auth login/);
    assert.deepEqual(status, {
      hasLocalSource: false, localTemplateName: null, slug: 'slug-only', authenticated: false,
      env: buildConfig.env, origin: buildConfig.origin,
    });
    assert.equal(networkCalls, 0);

    // 未登录时模板与对话同样是 JSON 鉴权错误，而不是崩溃或白屏。
    const templates = await api('templates');
    assert.equal(templates.status, 401);
    assertIsolation(templates);
    assert.equal(JSON.parse(templates.body.toString()).code, 'AUTH_REQUIRED');
    const chat = await post('chat', { query: '你好' });
    assert.equal(chat.status, 401);
    assert.match(String(chat.headers['content-type']), /application\/json/);
    assertIsolation(chat);
    assert.equal(JSON.parse(chat.body.toString()).code, 'AUTH_REQUIRED');
    assert.equal(networkCalls, 0);

    // 宿主仍存活：页面、只读接口继续服务。
    assert.equal((await requestRuntime(handle.url)).status, 200);
    assert.equal((await api('state')).status, 200);
    assert.deepEqual(JSON.parse((await api('source')).body.toString()), {
      empty: true, revision: 0, xml: '', dataSource: {}, uri: '',
    });
  } finally {
    globalThis.fetch = savedFetch;
    restoreEnv();
  }
});

test('session 非鉴权失败返回 JSON 错误而不崩溃，宿主继续服务', async context => {
  const networkFailure = await openWorkbench(context, {
    slug: 'slug-only',
    cloud: createMockCloud({
      getSession: async () => { throw new PortalError('NETWORK_ERROR', '连接开放平台失败'); },
    }),
  });
  const failed = await networkFailure.api('session');
  assert.equal(failed.status, 502);
  assert.match(String(failed.headers['content-type']), /application\/json/);
  assertIsolation(failed);
  assertBodyLength(failed);
  assert.deepEqual(JSON.parse(failed.body.toString()), { code: 'NETWORK_ERROR', message: '连接开放平台失败' });
  assert.equal((await requestRuntime(networkFailure.handle.url)).status, 200);
  assert.equal((await networkFailure.api('state')).status, 200);
  assert.equal((await networkFailure.api('templates')).status, 200);
  assert.equal((await networkFailure.api('session')).status, 502);
  assert.equal((await requestRuntime(networkFailure.handle.url)).status, 200);

  const unexpected = await openWorkbench(context, {
    cloud: createMockCloud({
      getSession: async () => { throw new Error('凭据库不可用'); },
    }),
  });
  const crashed = await unexpected.api('session');
  assert.equal(crashed.status, 500);
  assert.match(String(crashed.headers['content-type']), /application\/json/);
  assertIsolation(crashed);
  const payload = JSON.parse(crashed.body.toString()) as { code: string; message: string };
  assert.equal(payload.code, 'INTERNAL_ERROR');
  assert.ok(payload.message.length > 0);
  assert.equal((await requestRuntime(unexpected.handle.url)).status, 200);
  assert.equal((await unexpected.api('state')).status, 200);
});

test('--slug 票据被 401 拒绝时真实桥接收敛未登录提示，宿主不崩溃', async context => {
  const restoreEnv = isolateCredentialEnv('rejected-ticket');
  const savedFetch = globalThis.fetch;
  const seen: Array<{ url: string; ticket?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ url: String(input), ticket: headers['x-qwen-ticket'] });
    return new Response('{"retCode":401}', { status: 401, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const { handle, api } = await openWorkbench(context, { slug: 'slug-only', orgId: 42 });
    assert.equal((await requestRuntime(handle.url)).status, 200);
    const session = await api('session');
    assert.equal(session.status, 200);
    assert.match(String(session.headers['content-type']), /application\/json/);
    assertIsolation(session);
    const { authHint, ...status } = JSON.parse(session.body.toString());
    assert.match(String(authHint), /qianwen-device-cli auth login/);
    assert.deepEqual(status, {
      hasLocalSource: false, localTemplateName: null, slug: 'slug-only', orgId: 42, authenticated: false,
      env: buildConfig.env, origin: buildConfig.origin,
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `${buildConfig.origin}/api/qwDevice/user/info`);
    assert.equal(seen[0].ticket, 'rejected-ticket');
    assert.equal((await requestRuntime(handle.url)).status, 200);
    assert.equal((await api('state')).status, 200);
  } finally {
    globalThis.fetch = savedFetch;
    restoreEnv();
  }
});

test('两种工作台共用静态 React 入口，bootstrap 由各自会话绑定且不探测云端', async context => {
  const cloud = createMockCloud();
  cloud.getSession = async () => { assert.fail('读取 bootstrap 不应请求云端会话'); };
  const sandbox = await openWorkbench(context, { cloud, slug: 'demo-skill' });
  const local = await openWorkbench(context, { source: await draftFiles(context), localTemplateName: 'draft-name' });
  const sandboxHtml = (await requestRuntime(sandbox.handle.url)).body.toString('utf8');
  const localHtml = (await requestRuntime(local.handle.url)).body.toString('utf8');
  assert.equal(sandboxHtml, localHtml);
  assert.match(localHtml, /<script\b[^>]*\btype="module"[^>]*\bsrc="\.\/workbench-ui\.js"/);
  assert.doesNotMatch(localHtml, /waft-canvas|demo-skill|draft-name/);

  const sandboxBootstrap = await requestRuntime(new URL('./bootstrap?mode=template-preview', sandbox.handle.url).href);
  assert.equal(sandboxBootstrap.status, 200);
  assert.match(String(sandboxBootstrap.headers['content-type']), /^application\/json/);
  assert.deepEqual(JSON.parse(sandboxBootstrap.body.toString()), {
    mode: 'sandbox-debug', cliName: 'qianwen-device-cli', slug: 'demo-skill', draft: null,
  });
  const localBootstrap = await requestRuntime(new URL('./bootstrap?mode=sandbox-debug', local.handle.url).href);
  assert.equal(localBootstrap.status, 200);
  const localData = JSON.parse(localBootstrap.body.toString());
  assert.equal(localData.mode, 'template-preview');
  assert.equal(localData.slug, null);
  assert.equal(localData.draft.name, 'draft-name');
  const rawEntry = new URL('./index.html', sandbox.handle.url);
  assert.equal((await requestRuntime(rawEntry.href)).status, 404, '不新增对外页面路由');
});

test('草稿名称只通过 JSON 交付，不进入静态页面或被查询参数替换', async context => {
  const directory = await mkdtemp(path.join(tmpdir(), 'qianwen-device-cli-aiui-escape-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const xmlPath = path.join(directory, 'a<b>"c&d.xml');
  await writeFile(xmlPath, '<view><label text="x" /></view>');
  const { handle } = await openWorkbench(context, { source: { xmlPath }, localTemplateName: 't<name>' });
  const html = (await requestRuntime(handle.url)).body.toString('utf8');
  assert.doesNotMatch(html, /t(?:<|&lt;)name/);
  assert.doesNotMatch(html, /a(?:<|&lt;)b/);
  const metadata = await requestRuntime(new URL('./bootstrap?mode=sandbox-debug&name=untrusted', handle.url).href);
  assert.equal(metadata.status, 200);
  assert.deepEqual(JSON.parse(metadata.body.toString()).draft, { name: 't<name>', fileName: 'a<b>"c&d.xml' });
  const withParameters = await requestRuntime(handle.url, { path: `${new URL(handle.url).pathname}?mode=sandbox-debug` });
  assert.equal(withParameters.body.toString('utf8'), html);
});
