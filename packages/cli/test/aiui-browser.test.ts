/**
 * @date 2026-12-01
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';

import { startAiuiRuntime } from '../src/aiui/runtime.js';
import type { AiuiCloudBridge } from '../src/aiui/cloud-bridge.js';
import type { AiuiSource } from '../src/aiui/source.js';
import type { SseEvent } from '../src/client.js';
import { PortalError } from '../src/client.js';

test('browser bridge 静态预览仅记录动作忽略提示，不泄露载荷或执行动作', {
  skip: process.env.QIANWEN_DEVICE_CLI_AIUI_BROWSER_E2E !== '1',
  timeout: 30000,
}, async () => {
  const runtime = await startAiuiRuntime();
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
    const page = await browser.newPage();
    const sdkEntry = new URL('waft/index.js', runtime.url).href;
    const scriptEntry = new URL('runtime.js', runtime.url).href;
    const faviconEntry = new URL('/favicon.ico', runtime.url).href;
    const runtimeResources = new Set([runtime.url, scriptEntry, sdkEntry, faviconEntry]);
    const actionRequests: string[] = [];
    // 阻断并记录非宿主资源请求，避免回归时真的调用工具或外部服务。
    await page.route(url => !runtimeResources.has(url.href), route => {
      actionRequests.push(route.request().url());
      return route.abort();
    });
    await page.addInitScript(() => {
      const probe = { cameraRequests: 0 };
      Object.defineProperty(window, '__aiuiBrowserProbe', { value: probe });
      navigator.mediaDevices.getUserMedia = async () => {
        probe.cameraRequests += 1;
        throw new Error('Camera access forbidden in static preview regression');
      };
    });

    const ticket = 'preview-regression-ticket';
    const businessParameter = 'preview-regression-business';
    // 只替换 SDK factory 边界来触发真实 browser bridge，不模拟 WASM 或渲染。
    const sdkFactory = `export default async function createWaftLite(config) {
      config.onUiAction({
        mode: 'mcp',
        taskCode: 'preview-task',
        pageUuid: 'no-cloud-identity',
        name: 'preview-only-tool',
        params: {
          ticket: '${ticket}',
          businessParameter: '${businessParameter}',
          endpoint: 'https://aiui-action.invalid/execute'
        }
      });
      config.onCameraRequest('start_capture', {
        source: 'app',
        uri: 'camera_module://ctrl/start_capture?ticket=${ticket}&businessParameter=${businessParameter}'
      });
      return {};
    }`;
    await page.route(sdkEntry, route => route.fulfill({
      contentType: 'text/javascript; charset=utf-8',
      body: sdkFactory,
    }));
    const response = await page.goto(runtime.url);
    assert.equal(response?.status(), 200);
    await page.waitForFunction(() => window.__aiui?.moduleReady || window.__aiui?.error, undefined, {
      timeout: 10000,
    });
    const result = await page.evaluate(async () => {
      const probe = Reflect.get(window, '__aiuiBrowserProbe') as { cameraRequests: number };
      const cameraPermission = await navigator.permissions.query({ name: 'camera' as PermissionName });
      return {
        error: window.__aiui.error,
        logs: window.__aiui.logs,
        cameraRequests: probe.cameraRequests,
        cameraPermission: cameraPermission.state,
      };
    });
    assert.equal(result.error, null);
    assert.equal(result.cameraRequests, 0);
    assert.equal(result.cameraPermission, 'prompt');
    assert.deepEqual(actionRequests, []);
    assert.deepEqual(result.logs, ['[Warn] UI action ignored', '[Warn] Camera request ignored']);
    const logText = result.logs.join('\n');
    for (const value of [ticket, businessParameter, 'preview-only-tool', 'start_capture']) {
      assert.equal(logText.includes(value), false, `Ignored payload must not appear in logs: ${value}`);
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      await runtime.close();
    }
  }
});

function browserSource(xml: string, dataSource: Record<string, unknown>): AiuiSource {
  const dataText = JSON.stringify(dataSource);
  const xmlSha256 = createHash('sha256').update(xml).digest('hex');
  return {
    xml, dataSource, xmlSha256,
    uri: `waft://lite/dsl/cli-preview/${xmlSha256.slice(0, 16)}`,
    dataSha256: createHash('sha256').update(dataText).digest('hex'),
  };
}

async function loadRenderer() {
  const entry = new URL('../src/aiui/renderer.js', import.meta.url);
  const exports = await import(entry.href);
  assert.equal(typeof exports.renderAiui, 'function');
  return exports;
}

function assertContentPng(png: Uint8Array) {
  const bytes = Buffer.from(png);
  assert.deepEqual(bytes.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'));
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  assert.equal(bytes.readUInt32BE(16), 640);
  assert.equal(bytes.readUInt32BE(20), 290);
  assert.ok(bytes.length > 100);
}

const browserTestOptions = { skip: process.env.QIANWEN_DEVICE_CLI_AIUI_BROWSER_E2E !== '1', timeout: 180000 };

test('真实CLI中断返回PREVIEW_CANCELLED且释放Chrome，不被浏览器信号处理抢先退出', browserTestOptions, async context => {
  const parent = fileURLToPath(new URL('.', import.meta.url));
  const directory = fs.mkdtempSync(path.join(parent, 'aiui-signal-browser-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const xml = path.join(directory, 'template.xml');
  fs.writeFileSync(xml, '<view><label text="中断预览" /></view>');
  const cli = fileURLToPath(new URL('../src/index.js', import.meta.url));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const out = path.join(directory, `${signal}.html`);
    const child = spawn(process.execPath, [cli, '--json', 'skill', 'aiui', 'preview', '--xml', xml, '--out', out], {
      cwd: directory, env: { ...process.env, DEBUG: 'pw:browser' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    context.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });
    let stdout = '';
    let stderr = '';
    let browserPid: number | undefined;
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      const launched = stderr.match(/<launched> pid=(\d+)/);
      if (launched && browserPid === undefined) {
        browserPid = Number(launched[1]);
        child.kill(signal);
      }
    });
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      const deadline = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error('CLI 中断未在30秒内完成'));
      }, 30000);
      child.once('error', error => { clearTimeout(deadline); reject(error); });
      child.once('close', (code, exitSignal) => {
        clearTimeout(deadline);
        resolve({ code, signal: exitSignal });
      });
    });
    const launchedPid = browserPid;
    assert.ok(launchedPid, '必须在本次 Chrome 实际启动后发送中断');
    assert.deepEqual(exit, { code: 1, signal: null });
    assert.equal(JSON.parse(stdout).error.code, 'PREVIEW_CANCELLED');
    assert.equal(fs.existsSync(out), false);
    assert.equal(fs.existsSync(out.slice(0, -5) + '.png'), false);
    assert.throws(() => process.kill(launchedPid, 0), (error: NodeJS.ErrnoException) => error.code === 'ESRCH');
  }
});

test('真实WASM中文绑定两份数据产生不同640×290 PNG', browserTestOptions, async context => {
  const { renderAiui } = await loadRenderer();
  const xml = '<view width="100%" height="100%"><label text="{{title}}" font-size="24" color="#00FF00" /></view>';
  const first = await renderAiui(browserSource(xml, { title: '杭州' }), {});
  const second = await renderAiui(browserSource(xml, { title: '北京' }), {});
  assertContentPng(first.png);
  assertContentPng(second.png);
  assert.notDeepEqual(first.png, second.png);
  assert.match(first.engine.wasmSha256, /^[a-f0-9]{64}$/);
  assert.equal(first.engine.version, '0.2.11');
  assert.ok(first.engine.browserVersion.length > 0);
  context.diagnostic(`真实内核 ${first.engine.version} / Chrome ${first.engine.browserVersion} / wasm ${first.engine.wasmSha256} / PNG ${first.png.length},${second.png.length} bytes`);
});

test('真实WASM嵌套布局及无namespace a:for/a:if与空状态', browserTestOptions, async () => {
  const { renderAiui } = await loadRenderer();
  const xml = `<view width="100%" height="100%" flex-flow="column">
    <view flex-flow="column" width="100%">
      <label text="行程" font-size="24" color="#00FF00" />
      <view a:for="{{items}}" flex-flow="row" width="100%">
        <label a:if="{{item.visible}}" text="{{item.title}}" font-size="24" color="#00FF00" />
      </view>
      <label a:if="{{empty}}" text="暂无行程" font-size="24" color="#00FF00" />
    </view>
  </view>`;
  const populated = await renderAiui(browserSource(xml, { empty: false, items: [{ visible: true, title: '杭州西湖' }, { visible: false, title: '隐藏' }] }), {});
  const empty = await renderAiui(browserSource(xml, { empty: true, items: [] }), {});
  assertContentPng(populated.png);
  assertContentPng(empty.png);
  assert.notDeepEqual(populated.png, empty.png);
});

test('真实WASM使用测试route受控同源PNG，不扩充生产HTTP宿主', browserTestOptions, async context => {
  const { createAiuiRenderer } = await loadRenderer();
  const runtime = await startAiuiRuntime();
  const imageUrl = new URL('fixture.png', runtime.url).href;
  let imageRequests = 0;
  let browser: Browser | undefined;
  try {
    const render = createAiuiRenderer({
      startRuntime: async () => runtime,
      launchBrowser: async (options: Parameters<typeof chromium.launch>[0]) => {
        browser = await chromium.launch(options);
        const newPage = browser.newPage.bind(browser);
        browser.newPage = async options => {
          const page = await newPage(options);
          const imageData = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 80;
            const pixels = canvas.getContext('2d')!;
            pixels.fillStyle = '#00FF00';
            pixels.fillRect(0, 0, 80, 80);
            return canvas.toDataURL('image/png').split(',')[1];
          });
          await page.route(imageUrl, route => {
            imageRequests += 1;
            return route.fulfill({ contentType: 'image/png', body: Buffer.from(imageData, 'base64') });
          });
          return page;
        };
        return browser;
      },
    });
    const xml = '<view width="100%" height="100%"><image src="{{image}}" width="80" height="80" /></view>';
    const withImage = await render(browserSource(xml, { image: imageUrl }), {});
    const { renderAiui } = await loadRenderer();
    const withoutImage = await renderAiui(browserSource('<view width="100%" height="100%" />', {}), {});
    assertContentPng(withImage.png);
    assert.ok(imageRequests > 0, 'WASM must request the original same-origin PNG');
    assert.notDeepEqual(withImage.png, withoutImage.png);
    assert.equal(withImage.warnings.some((warning: string) => /图片.*失败/.test(warning)), false);
    context.diagnostic(`受控同源PNG请求 ${imageRequests} 次，PNG ${withImage.png.length} bytes；在途请求按实际状态给类别警告`);
  } finally {
    try { await browser?.close(); } finally { await runtime.close(); }
  }
});

test('真实WASM非法XML未发成功或明确失败日志，按渲染超时拒绝且无PNG', browserTestOptions, async () => {
  const { renderAiui } = await loadRenderer();
  const malformed = browserSource('<view><label text="broken"></view>', {});
  await assert.rejects(renderAiui(malformed, {}), (error: unknown) => error instanceof PortalError && error.code === 'AIUI_RENDER_TIMEOUT');
});

test('离线file报告的任意两轮、原尺寸、历史、单轮、移动与注入防护在真实Chrome可用', browserTestOptions, async context => {
  const entry = new URL('../src/aiui/report.js', import.meta.url);
  const report = await import(entry.href).catch(error => {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') assert.fail('离线报告UI尚未实现');
    throw error;
  });
  const parent = fileURLToPath(new URL('.', import.meta.url));
  const directory = fs.mkdtempSync(path.join(parent, 'aiui-report-browser-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
  try {
    const session = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    await session.setOffline(true);
    const requests: string[] = [];
    const errors: string[] = [];
    session.on('request', request => {
      if (!/^(file|data):/.test(request.url())) requests.push(request.url());
    });
    const page = await session.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const fallback = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 290;
      const drawing = canvas.getContext('2d')!;
      drawing.fillStyle = '#000000';
      drawing.fillRect(0, 0, 640, 290);
      drawing.fillStyle = '#00ff00';
      drawing.font = '28px sans-serif';
      drawing.fillText('AIUI offline preview', 32, 60);
      return canvas.toDataURL('image/png');
    });
    const evidence = fileURLToPath(new URL('../aiui-verification/', import.meta.url));
    fs.mkdirSync(evidence, { recursive: true });
    const actualImage = (name: string) => {
      const file = path.join(evidence, name);
      return fs.existsSync(file) ? `data:image/png;base64,${fs.readFileSync(file).toString('base64')}` : fallback;
    };
    const firstImage = actualImage('engine-smoke-wrapped-01.png');
    const latestImage = actualImage('engine-smoke-03.png');
    const malicious = '中文 "</script><img id="injected-node" src="https://inject.invalid" onerror="globalThis.aiuiInjected=true"><script>globalThis.aiuiInjected=true</script>&\u2028\u2029';
    const revisions = [malicious, '初稿 · 中文绑定', '调整布局 · 行程信息'].map((label, index) => ({
      label, createdAt: `2026-12-01T0${index}:00:00.000Z`,
      xmlSha256: String(index + 1).repeat(64), dataSha256: 'b'.repeat(64),
      image: index === 2 ? latestImage : firstImage,
      engine: { version: '0.2.11', wasmSha256: 'c'.repeat(64), browserVersion: browser.version() },
      warnings: index === 0 ? [malicious] : ['仅静态布局与数据绑定；未进行真机验证。'],
    }));
    const html = report.buildPreviewReport({ schemaVersion: 1, revisions });
    const file = path.join(directory, 'report.html');
    fs.writeFileSync(file, html, { mode: 0o600 });
    const imageReady = async () => {
      await page.waitForFunction(() => Array.from(document.querySelectorAll<HTMLImageElement>('.preview-image')).every(image => image.complete && image.naturalWidth === 640 && image.naturalHeight === 290));
    };
    const checkLayout = async (single = false) => {
      await imageReady();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      const left = await page.locator('#left-image').boundingBox();
      assert.ok(left && left.width > 0 && left.height > 0);
      assert.ok(Math.abs(left.width / left.height - 640 / 290) < 0.01);
      if (!single) {
        const right = await page.locator('#right-image').boundingBox();
        assert.ok(right && right.width > 0 && right.height > 0);
        assert.ok(Math.abs(right.width / right.height - 640 / 290) < 0.01);
        const narrow = (page.viewportSize()?.width ?? 0) < 800;
        assert.ok(narrow ? right.y > left.y : Math.abs(right.y - left.y) < 1);
      }
    };
    await page.goto(pathToFileURL(file).href);
    await imageReady();
    assert.equal(await page.locator('#left-select').inputValue(), '1');
    assert.equal(await page.locator('#right-select').inputValue(), '2');
    assert.equal(await page.locator('#left-label').textContent(), revisions[1].label);
    assert.equal(await page.locator('#right-label').textContent(), revisions[2].label);
    assert.equal(await page.locator('#right-image').getAttribute('src'), latestImage);
    assert.match(await page.locator('#preview-scope').innerText(), /Open.*greenOnly/);
    assert.match(await page.locator('#preview-scope').innerText(), /未.*真机/);
    await checkLayout();
    const evidenceFile = path.join(evidence, 'report-ui.html');
    fs.writeFileSync(evidenceFile, html, { mode: 0o600 });
    await page.screenshot({ path: path.join(evidence, 'report-ui-desktop.png'), fullPage: true });
    await page.locator('#left-select').selectOption('0');
    await page.locator('#right-select').selectOption('1');
    await imageReady();
    assert.equal(await page.locator('#left-label').textContent(), malicious);
    assert.equal(await page.locator('#left-time').textContent(), revisions[0].createdAt);
    assert.equal(await page.locator('#left-xml-hash').textContent(), revisions[0].xmlSha256);
    assert.equal(await page.locator('#left-data-hash').textContent(), revisions[0].dataSha256);
    assert.equal(await page.locator('#left-wasm-hash').textContent(), revisions[0].engine.wasmSha256);
    assert.match(await page.locator('#left-engine').textContent() ?? '', /0\.2\.11/);
    assert.ok((await page.locator('#left-engine').textContent())?.includes(browser.version()));
    assert.equal(await page.locator('#left-warnings li').textContent(), malicious);
    assert.equal(await page.locator('#injected-node, [onerror], [onclick]').count(), 0);
    assert.equal(await page.evaluate(() => Reflect.get(window, 'aiuiInjected')), undefined);
    await page.locator('#left-size').click();
    assert.equal(await page.locator('#left-size').getAttribute('aria-pressed'), 'true');
    assert.equal((await page.locator('#left-image').boundingBox())?.width, 640);
    assert.equal((await page.locator('#left-image').boundingBox())?.height, 290);
    await page.locator('#history button[data-revision="2"]').click();
    assert.equal(await page.locator('#right-select').inputValue(), '2');
    assert.equal(await page.locator('#right-label').textContent(), revisions[2].label);
    await page.setViewportSize({ width: 375, height: 900 });
    await checkLayout();
    assert.equal(await page.locator('#left-screen').evaluate(element => element.scrollWidth > element.clientWidth), true);
    await page.locator('#left-screen').evaluate(element => { element.scrollLeft = element.scrollWidth; });
    assert.ok(await page.locator('#left-screen').evaluate(element => element.scrollLeft > 0));
    await page.locator('#left-size').click();
    await page.locator('#left-select').selectOption('1');
    await page.screenshot({ path: path.join(evidence, 'report-ui-mobile.png'), fullPage: true });
    const movedDirectory = path.join(directory, 'moved');
    fs.mkdirSync(movedDirectory);
    const moved = path.join(movedDirectory, 'portable.html');
    fs.renameSync(file, moved);
    await page.goto(pathToFileURL(moved).href);
    await imageReady();
    assert.equal(await page.locator('#right-select').inputValue(), '2');
    await page.locator('#left-select').selectOption('0');
    await page.locator('#history button[data-revision="1"]').click();
    assert.equal(await page.locator('#right-select').inputValue(), '1');
    const single = path.join(directory, 'single.html');
    fs.writeFileSync(single, report.buildPreviewReport({ schemaVersion: 1, revisions: [revisions[1]] }), { mode: 0o600 });
    await page.goto(pathToFileURL(single).href);
    await checkLayout(true);
    assert.equal(await page.locator('#right-panel').isVisible(), false);
    assert.equal(await page.locator('#compare-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 1);
    await page.setViewportSize({ width: 1440, height: 1100 });
    await checkLayout(true);
    await page.locator('#left-size').click();
    assert.equal((await page.locator('#left-image').boundingBox())?.width, 640);
    assert.deepEqual(requests, [], 'file报告不得产生任何非file/data请求');
    assert.deepEqual(errors, [], '固定脚本不得出现CSP或运行错误');
    context.diagnostic(`file:// + offline 非本地请求 ${requests.length}；交互/移动/单轮/注入通过；证据 ${evidenceFile}`);
  } finally {
    await browser.close();
  }
});

interface WorkbenchLaunchOptions {
  cloud?: AiuiCloudBridge;
  slug?: string;
  localTemplateName?: string;
  /**  fake 摄像头/麦克风设备 + 自动播放放行（相机/语音闭环测试用） */
  media?: boolean;
}

async function launchWorkbench(context: TestContext, xml: string, data: Record<string, unknown>,
  imageProxy?: (url: string, signal: AbortSignal) => Promise<{ mime: string; body: Buffer }>,
  options: WorkbenchLaunchOptions = {}) {
  const directory = fs.mkdtempSync(path.join(fileURLToPath(new URL('.', import.meta.url)), 'aiui-workbench-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const hasSource = xml !== '';
  const xmlPath = path.join(directory, 'draft.xml');
  const dataPath = path.join(directory, 'data.json');
  if (hasSource) {
    fs.writeFileSync(xmlPath, xml);
    fs.writeFileSync(dataPath, JSON.stringify(data));
  }
  const runtime = await startAiuiRuntime({
    ...(hasSource ? { source: { xmlPath, dataPath } } : {}),
    ...(options.cloud ? { cloud: options.cloud } : {}),
    ...(options.slug ? { slug: options.slug } : {}),
    ...(options.localTemplateName ? { localTemplateName: options.localTemplateName } : {}),
    imageProxy,
  });
  context.after(() => runtime.close());
  const browser = await chromium.launch({
    channel: 'chrome', headless: true, chromiumSandbox: true,
    ...(options.media ? {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    } : {}),
  });
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, serviceWorkers: 'block' });
  return { page, runtime, xmlPath: hasSource ? xmlPath : '', dataPath: hasSource ? dataPath : '' };
}

/** 工作台线上模式本地 mock 云桥：不触达真实平台，记录上行载荷供断言。 */
function createWorkbenchMockCloud(overrides: Partial<AiuiCloudBridge> = {}): AiuiCloudBridge {
  const base: AiuiCloudBridge = {
    slug: 'demo-skill',
    getSession: async () => ({
      slug: 'demo-skill', authenticated: true, nickname: '测试用户',
      env: 'pre', origin: 'https://pre.example.com',
    }),
    getSkillName: async () => '示例技能',
    listTemplates: async () => ({ templates: [], defaultTemplateId: null }),
    streamChat: async function* (): AsyncGenerator<SseEvent> {
      yield { event: 'message', data: '{"rawResponse":"{}"}' };
    },
    streamDirectInvoke: async function* (): AsyncGenerator<SseEvent> {
      yield { event: 'message', data: '{"rawResponse":"{}"}' };
    },
    synthesizeTts: async () => ({ token: 'a'.repeat(32) }),
    fetchTtsAudio: async () => ({ mime: 'audio/wav', body: silentWav() }),
    recognizeAsr: async () => ({ text: '今天天气怎么样', taskId: 'task-1' }),
    uploadImage: async () => ({ objectKey: 'path/photo.png', captureImageUrl: 'https://oss.example.com/photo.png?sig' }),
  };
  return { ...base, ...overrides };
}

/** 100ms 16kHz 单声道静音 WAV（真实可解码音频，供 TTS 播放链路）。 */
function silentWav(): Buffer {
  const samples = 1600;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + samples * 2, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(16000, 24); buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

/** 沙箱 SSE 帧载荷（chatSessionId + rawResponse 消息数组，与线上 wire 同构）。 */
function sandboxFrame(messages: unknown[], chatSessionId?: number): string {
  return JSON.stringify({
    ...(chatSessionId === undefined ? {} : { chatSessionId }),
    rawResponse: JSON.stringify({ data: { messages } }),
  });
}

function sayMessage(content: string, complete: boolean, msgId = 'm1'): Record<string, unknown> {
  return { role: 'assistant', msg_id: msgId, mime_type: 'text/plain', content, status: complete ? 'complete' : 'streaming' };
}

function renderToolMessages(templateName: string, renderUri: string, dataSource: Record<string, unknown>, callId = 't1'): unknown[] {
  return [
    {
      role: 'plugin', msg_id: `${callId}-call`, mime_type: 'plugin/call',
      plugin_call: { name: 'ui_page_render', arguments: JSON.stringify({ templateName, dataSource }) },
      meta_data: { tool_invocation_id: callId },
    },
    {
      role: 'plugin', msg_id: `${callId}-result`, mime_type: 'plugin/result', name: 'ui_page_render',
      content: JSON.stringify({
        output: {
          code: '200', success: true,
          response: { deviceCommands: [{ commandDomain: 'AliGenie.Screen', commandName: 'Render', payload: { uri: renderUri, pageType: 'waft', data: { dataSource } } }] },
        },
      }),
      meta_data: { tool_invocation_id: callId },
    },
  ];
}

function workbenchFrame(page: Page): Promise<string> {
  return page.evaluate(() => Reflect.get(window, '__aiuiWorkbench').capture());
}

// 内核重绑/重渲染的最终落屏可能晚于两帧采样；参考帧须等连续两次 capture 相等再记录，
// 避免把中间态当作基准导致后续 waitForFrame/帧相等断言假失败。
async function stableFrame(page: Page): Promise<string> {
  let previous = '';
  const deadline = Date.now() + 15000;
  for (;;) {
    let current = '';
    try {
      current = await workbenchFrame(page);
    } catch {
      current = '';
    }
    if (current !== '' && current === previous) return current;
    previous = current;
    if (Date.now() > deadline) throw new Error('stableFrame 超时：画面未在 15s 内稳定');
    await page.waitForTimeout(250);
  }
}

async function waitForWorkbench(page: Page) {
  assert.equal(await page.getByRole('button', { name: '向后滑动' }).count(), 1, '缺少真实 S1 操作台');
  await page.waitForFunction(() => Reflect.get(window, '__aiuiWorkbench')?.stage === 'ready', undefined, { timeout: 30000 });
}

async function waitForChangedFrame(page: Page, frame: string) {
  await page.waitForFunction(previous => {
    const bridge = Reflect.get(window, '__aiuiWorkbench');
    if (!bridge || bridge.stage !== 'ready') return false;
    try { return bridge.capture() !== previous; } catch { return false; }
  }, frame);
}

test('本地模板预览首屏：平台一体化工作台、工作台控件、零云端请求、UI Action 只观察', browserTestOptions, async context => {
  const xml = `<view width="100%" height="100%" bg-color="#000000">
    <key-event on-key-enter="svc://ui-action?mode=agent&amp;query=local-observe" />
    <label text="{{title}}" font-size="28" color="#00FF00" />
  </view>`;
  const { page, runtime } = await launchWorkbench(context, xml, {});
  const apiCalls: string[] = [];
  page.on('request', request => {
    const match = request.url().match(/\/api\/([a-z-]+)/);
    if (match) apiCalls.push(match[1]);
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  assert.equal(await page.locator('h1').first().innerText(), '预览与调试');
  assert.equal(await page.locator('body').getAttribute('data-workbench'), 'template-preview');

  // 独立预览数据区可见；聊天/轮次/沙箱状态条首屏隐藏且不可聚焦。
  assert.equal(await page.locator('#preview-data-region').isVisible(), true);
  for (const id of ['chat-region', 'rounds-region', 'sandbox-header', 'provenance-region']) {
    assert.equal(await page.locator(`#${id}`).isVisible(), false, `${id} 本地页须隐藏`);
  }
  assert.equal(await page.evaluate(() => (document.getElementById('chat-input') as HTMLElement).offsetParent), null);
  assert.equal(await page.locator('#device-lat').inputValue(), '30.29388');

  // UI Action 只观察不派发，且全程不请求云端登录态/模板/对话/直调。
  await page.getByRole('button', { name: '单击', exact: true }).click();
  await page.locator('#action-log').getByText(/已捕获，未派发到沙箱/).waitFor();
  await page.locator('#action-log').getByText(/local-observe/).waitFor();
  for (const forbidden of ['session', 'templates', 'chat', 'invoke', 'tts', 'asr', 'upload']) {
    assert.equal(apiCalls.includes(forbidden), false, `本地页不得请求 ${forbidden}`);
  }

  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).colorScheme), 'light');
  // 窄屏：DOM 顺序单列、无全页横向滚动，键盘可完成「编辑 JSON → 应用」首要任务。
  await page.setViewportSize({ width: 375, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const order = await page.evaluate(() => {
    const ids = ['screen-region', 'preview-data-region', 'logs-region'];
    return ids.map(id => document.getElementById(id)!.getBoundingClientRect().top);
  });
  assert.ok(order[0] < order[1] && order[1] < order[2], '窄屏须按 画面→预览数据→诊断 的 DOM 顺序排版');
  const before = await workbenchFrame(page);
  await page.locator('#data-source').focus();
  await page.locator('#data-source').fill('{"title":"键盘应用"}');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'restore-data');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'reset');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'apply');
  await page.keyboard.press('Enter');
  await waitForChangedFrame(page, before);
  assertContentPng(Buffer.from((await workbenchFrame(page)).split(',')[1], 'base64'));
});

test('沙箱控制台首屏：平台工作台、目标状态条、轮次面板与固定发送区', browserTestOptions, async context => {
  const cloud = createWorkbenchMockCloud();
  const { page, runtime } = await launchWorkbench(context, '', {}, undefined, { cloud, slug: 'demo-skill' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  assert.equal(await page.locator('h1').first().innerText(), '预览与调试');
  assert.equal(await page.locator('body').getAttribute('data-workbench'), 'sandbox-debug');

  assert.equal(await page.locator('#sandbox-env').innerText(), '预发');
  assert.equal(await page.locator('#sandbox-target').innerText(), 'demo-skill');
  await page.locator('#sandbox-connection').getByText('已连接').waitFor();
  assert.equal(await page.locator('#sandbox-name').innerText(), '示例技能', 'slug 旁须展示 Skill 中文名');
  assert.equal(await page.locator('#debug-keys').evaluate(el => (el as HTMLDetailsElement).open), false, '扩展调试按键默认收起');
  assert.equal(await page.locator('#rounds-region').isVisible(), true);
  assert.equal(await page.locator('#chat-region').isVisible(), true);
  assert.equal(await page.locator('#chat-input').isEditable(), true);
  assert.equal(await page.locator('#preview-data-region').isVisible(), false, '沙箱页不提供 Mock 编辑面板');
  assert.equal(await page.locator('#rounds-empty').isVisible(), true);
  assert.match(await page.locator('#chat-region').innerText(), /可能执行 Skill 的业务工具/);
  assert.match(await page.locator('#screen-region').innerText(), /部分按键可能执行 Skill 的业务工具/);
  assert.doesNotMatch(await page.locator('.log-bar').innerText(), /未验真机/);
  // 桌面：左列屏显(内含输入+设备环境)，右列轮次，日志底部通栏。
  await page.setViewportSize({ width: 1100, height: 800 });
  const layout = await page.evaluate(() => {
    const rect = (id: string) => {
      const b = document.getElementById(id)!.getBoundingClientRect();
      return { x: b.x, y: b.y };
    };
    return { screen: rect('screen-region'), rounds: rect('rounds-region'), send: rect('chat-region'), logs: rect('logs-region') };
  });
  assert.ok(layout.screen.x < layout.rounds.x, '桌面屏显须在左列');
  assert.ok(layout.logs.x <= layout.screen.x, '桌面运行日志须通栏');
  assert.ok(layout.logs.y > layout.rounds.y, '桌面运行日志须在调试轮次下方');
  assert.ok(layout.send.x >= layout.screen.x && layout.send.x < layout.rounds.x, '输入块须并入屏显卡片（左列）');
  assert.ok(layout.send.y > layout.screen.y, '输入块须位于屏显内容之后');
  assert.equal(await page.evaluate(() => document.getElementById('device-settings')!.closest('.panel')!.id), 'screen-region', '设备环境须并入屏显卡片（摄像头下方）');

  // 窄屏：屏显(含输入+设备环境)→轮次→日志（DOM 顺序），无全页横向滚动；键盘可完成发送首要任务。
  await page.setViewportSize({ width: 375, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const order = await page.evaluate(() => ['screen-region', 'rounds-region', 'logs-region']
    .map(id => document.getElementById(id)!.getBoundingClientRect().top));
  assert.ok(order[0] < order[1], '窄屏轮次排在屏显之后');
  assert.equal(order[2], await page.locator('.card').evaluate(el => el.getBoundingClientRect().bottom), '日志停靠在滚动区底部');
  const sendTop = await page.evaluate(() => document.getElementById('chat-region')!.getBoundingClientRect().top);
  assert.ok(sendTop > order[0] && sendTop < order[1], '输入块须位于屏显内容之后、轮次之前');

  await page.locator('#chat-input').focus();
  await page.keyboard.type('你好');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'chat-send');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 1);
});

for (const failure of [
  { line: 'Out of memory', channel: 'print', mode: 'abort' },
  { line: 'lv_realloc: failed to allocate memory', channel: 'printErr', mode: 'abort' },
  { line: 'lv_mem.c: allocation failed', channel: 'print', mode: 'abort' },
  { line: 'Assertion failed: tmp_buf != NULL', channel: 'printErr', mode: 'throw' },
  { line: 'Out of memory', channel: 'printErr', mode: 'boot' },
  { line: 'ordinary render failure', channel: 'printErr', mode: 'abort' },
]) {
  test(`工作台 ${failure.channel} ${failure.line} ${failure.mode} 保留精准错误分类`, browserTestOptions, async context => {
    const { page, runtime } = await launchWorkbench(context, '<view />', {});
    const sdkEntry = new URL('waft/index.js', runtime.url).href;
    await page.route(sdkEntry, route => route.fulfill({
      contentType: 'text/javascript; charset=utf-8',
      body: `export default async function createWaftLite(config) {
        const trigger = () => {
          config.${failure.channel}(${JSON.stringify(failure.line)});
          if (${JSON.stringify(failure.mode)} !== 'throw') config.onAbort('abort');
          if (${JSON.stringify(failure.mode)} !== 'abort') throw new Error('WASM execution failed');
        };
        if (${JSON.stringify(failure.mode)} === 'boot') trigger();
        return {
          _bootAnimCompleted: true,
          getWaftStatus: () => ({ initStatus: 'completed' }),
          setCorsProxy() {},
          destroy() {},
          ccall(name) {
            if (name === 'wasm_test_open_dsl') trigger();
            return 142;
          }
        };
      }`,
    }));
    await page.goto(runtime.url);
    await page.waitForFunction(() => Reflect.get(window, '__aiuiWorkbench')?.stage === 'error');
    const message = await page.locator('#status').innerText();
    const oom = failure.line !== 'ordinary render failure';
    assert.equal(await page.evaluate(() => Reflect.get(window, '__aiuiWorkbench').error), oom ? 'oom' : 'render');
    if (oom) {
      assert.match(message, /模拟器内存不足/);
      assert.match(message, /减小素材尺寸\/数量/);
      assert.match(message, /从入口重跑/);
      assert.doesNotMatch(message, /请检查 XML/);
    } else assert.match(message, /请检查 XML/);
    await page.locator('#reset:enabled').waitFor({timeout: 2000});
    assert.equal(await page.getByRole('button', { name: '从入口重跑' }).isEnabled(), true);
    assert.equal(await page.getByRole('button', { name: '单击', exact: true }).isDisabled(), true);
    assert.ok((await page.locator('#kernel-log').textContent())?.includes(failure.line));
  });
}

test('真实 S1 四键走内核绑定、确认只观测 UI Action，检查画布与编辑器不误触', browserTestOptions, async context => {
  const xml = `<view width="100%" height="100%" bg-color="#000000">
    <key-event on-key-prev="dataSource://update?title=first" on-key-next="dataSource://update?title=second"
      on-key-enter="svc://ui-action?mode=agent&amp;query=workbench-confirm" on-key-back="dataSource://update?title=first" />
    <label text="{{title}}" width="220" height="54" color="#00FF00" font-size="28" />
  </view>`;
  const { page, runtime } = await launchWorkbench(context, xml, { title: 'first' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  assert.equal(await page.evaluate(() => crossOriginIsolated), true);
  for (const [name, key] of [['单击', 'Enter'], ['双击', 'Esc'], ['向前滑动', '↑'], ['向后滑动', '↓']]) {
    const shortcut = page.getByRole('button', { name, exact: true }).locator('kbd');
    assert.equal(await shortcut.isVisible(), false, `${name} 对齐平台单行键，kbd 提示隐藏但保留按钮名称`);
    assert.equal(await shortcut.innerText(), key);
  }
  const initial = await workbenchFrame(page);
  await page.getByRole('button', { name: '向后滑动' }).click();
  await waitForChangedFrame(page, initial);
  await page.getByRole('button', { name: '向前滑动' }).click();
  await page.waitForFunction(frame => Reflect.get(window, '__aiuiWorkbench').capture() === frame, initial);
  await page.getByRole('button', { name: '单击', exact: true }).click();
  await page.locator('#action-log').getByText(/workbench-confirm/).waitFor();
  await page.locator('#data-source').press('ArrowDown');
  assert.equal(await workbenchFrame(page), initial);
  assert.equal(await page.locator('#inspect').isVisible(), false);
  // 隐藏入口，仍通过内部事件覆盖内核检查与坐标换算。
  await page.locator('#inspect').evaluate(el => (el as HTMLButtonElement).click());
  await page.setViewportSize({ width: 440, height: 780 });
  const view = page.locator('#viewfinder');
  const box = await view.boundingBox();
  assert.ok(box && box.width < 640);
  const canvasBox = await page.locator('#waft-canvas').boundingBox();
  const contentWidth = box.width;
  assert.equal(canvasBox?.width, contentWidth, '窄屏画布应填满内容区（无边框），而不是裁切 640px 画布');
  assert.ok(canvasBox && Math.abs(canvasBox.height - contentWidth * 480 / 640) < 0.1);
  await view.click({ position: { x: box.width * 0.08, y: box.height * 0.06 } });
  await page.waitForFunction(() => document.getElementById('inspect-info')?.textContent?.includes('label'));
  assert.equal(await page.locator('#action-log li').count(), 2, '一条事件明细 + 一条「已捕获，未派发」观察结论');
  assertContentPng(Buffer.from((await workbenchFrame(page)).split(',')[1], 'base64'));
  await page.getByRole('button', { name: '双击', exact: true }).click();
  await page.locator('#kernel-log li').getByText(/page destroy/).waitFor({ state: 'attached' });
});

test('应用实时 JSON 改变真实画面，磁盘刷新不覆盖场景草稿并可重新解析 XML', browserTestOptions, async context => {
  const xml = '<view width="100%" height="100%"><label text="{{title}}" font-size="28" color="#00FF00" /></view>';
  const { page, runtime, xmlPath } = await launchWorkbench(context, xml, { title: '初始值' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  const initial = await workbenchFrame(page);
  const editor = page.getByRole('textbox', { name: 'JSON 数据' });
  assert.equal(await page.locator('#scene-status').innerText(), '已应用');
  await editor.fill('{"title":"临时编辑"}');
  await page.locator('#restore-data').click();
  assert.equal(JSON.parse(await editor.inputValue()).title, '初始值');
  await editor.fill('[]');
  assert.equal(await page.locator('#scene-status').innerText(), '待应用');
  await page.locator('#apply').click();
  assert.equal(await page.locator('#editor-notice').textContent(), '请输入 JSON 对象');
  assert.equal(await page.locator('#scene-status').innerText(), '应用失败');
  assert.equal(await workbenchFrame(page), initial);
  await editor.fill('{"title":"新状态"}');
  await page.locator('#apply').click();
  await waitForWorkbench(page);
  await waitForChangedFrame(page, initial);
  await page.locator('#copy-scene').click();
  await page.getByRole('menuitem', {name:'复制为新场景'}).click();
  await page.getByRole('textbox', { name: '新场景名称' }).fill('自定义');
  await page.locator('#new-scene').click();
  assert.equal(await page.locator('#scene-status').innerText(), '待应用');
  const afterEdit = await workbenchFrame(page);
  fs.writeFileSync(xmlPath, '<view width="100%" height="100%" bg-color="#00ff00" />');
  await page.getByRole('button', { name: '载入最新文件' }).waitFor();
  assert.equal(await editor.inputValue(), '{"title":"新状态"}');
  assert.equal(await workbenchFrame(page), afterEdit);
  await page.getByRole('button', { name: '载入最新文件' }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await editor.inputValue(), '{"title":"新状态"}');
  await page.getByRole('button', { name: '载入最新文件' }).click();
  await page.getByRole('button', { name: '保留为新场景并载入' }).click();
  await page.waitForFunction(() => Reflect.get(window, '__aiuiWorkbench')?.revision === 2);
  assert.notEqual(await workbenchFrame(page), afterEdit);
  await page.locator('[data-ui=scenarios] .ant-select').click();
  await page.locator('.ant-select-item-option').filter({hasText:'磁盘修改副本 1'}).waitFor();
  await page.locator('.ant-select-item-option').filter({hasText: '自定义'}).click();
  await waitForWorkbench(page);
  assert.equal(await editor.inputValue(), '{"title":"新状态"}');
});

test('WASM 通过同源代理加载没有 CORS 头的 GIF，并连续绘制不同帧', browserTestOptions, async context => {
  const gif = Buffer.from('4749463839610100010080000000000000ff0021ff0b4e45545343415045322e30030100000021f904041e0000002c000000000100010000020244010021f904041e0000002c00000000010001000002024c01003b', 'hex');
  const remoteImage = 'https://images.example.test/movement.gif';
  const requests: string[] = [];
  const xml = '<view width="100%" height="100%" bg-color="#000000"><gif src="{{gif}}" width="80" height="80" image-fit="stretch" repeat-count="0" /><label text="动画" /></view>';
  const { page, runtime } = await launchWorkbench(context, xml, { gif: remoteImage }, async url => {
    requests.push(url);
    assert.equal(url, remoteImage);
    return { mime: 'image/gif', body: gif };
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  await page.locator('#image-log').getByText(/IMAGE_LOADED/).first().waitFor({ timeout: 5000 });
  assert.ok(requests.length > 0);
  const host = await (await fetch(new URL('api/state', runtime.url))).json() as { images: { loaded: number; gif: number; failed: number } };
  assert.ok(host.images.gif > 0);
  assert.equal(host.images.loaded, requests.length);
  assert.equal(host.images.failed, 0);
  const first = await workbenchFrame(page);
  await waitForChangedFrame(page, first);
  await page.waitForFunction(frame => Reflect.get(window, '__aiuiWorkbench').capture() === frame, first);
});

for (const mode of ['--xml', '--slug'] as const) {
  test(`真实 CLI ${mode} 托管截图在命令退出后可用，停止后回收`, browserTestOptions, async context => {
    const directory = fs.mkdtempSync(path.join(tmpdir(), 'aiui-workbench-cli-'));
    context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const xml = path.join(directory, 'template.xml');
    if (mode === '--xml') {
      fs.writeFileSync(xml, '<view width="100%" height="100%"><label text="协同预览" font-size="28" color="#00FF00" /></view>');
    }
    const cli = fileURLToPath(new URL('../src/index.js', import.meta.url));
    const env: NodeJS.ProcessEnv = {
      ...process.env, QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file',
      QIANWEN_DEVICE_CLI_CREDENTIALS_DIR: directory, QIANWEN_DEVICE_CLI_LOG_LEVEL: 'silent',
    };
    delete env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    const target = mode === '--xml' ? xml : 'slug-only';
    const command = (args: string[]) => new Promise<string>((resolve, reject) => {
      execFile(process.execPath, [cli, '--json', 'skill', 'aiui', 'preview', mode, target, ...args],
        { timeout: 120000, env }, (error, stdout, stderr) => {
          if (error) reject(new Error(`${stdout}\n${stderr}`, { cause: error }));
          else resolve(stdout);
        });
    });
    const result = JSON.parse(await command([]));
    assert.equal(result.success, true);
    const previewUrl = new URL(result.data.previewUrl);
    const stop = () => fetch(new URL('api/stop', previewUrl), {
      method: 'POST', headers: { Origin: previewUrl.origin }, signal: AbortSignal.timeout(8000),
    });
    context.after(() => stop().catch(() => undefined));
    assert.equal(result.data.sourceRevision, mode === '--xml' ? 1 : 0);
    assert.equal(result.data.idleTimeoutSeconds, 1800);
    assert.equal(result.data.deviceVerified, false);
    assertContentPng(fs.readFileSync(result.data.pngPath));
    assert.equal(fs.statSync(result.data.pngPath).mode & 0o777, 0o600);

    if (mode === '--xml') {
      const browser = await chromium.launch({ channel: 'chrome', headless: true, chromiumSandbox: true });
      context.after(() => browser.close());
      const page = await browser.newPage();
      await page.goto(previewUrl.href);
      await page.getByRole('heading', { name: '眼镜输入模拟' }).waitFor();
    } else {
      assert.equal(result.data.slug, 'slug-only');
      assert.equal((await fetch(previewUrl, { signal: AbortSignal.timeout(8000) })).status, 200);
      const response = await fetch(new URL('api/session', previewUrl), { signal: AbortSignal.timeout(8000) });
      assert.equal(response.status, 200);
      const session = await response.json();
      assert.match(session.authHint, /qianwen-device-cli auth login/);
      assert.equal(session.authenticated, false);
      assert.equal(session.hasLocalSource, false);
    }
    assert.deepEqual(await (await stop()).json(), { stopped: true });
    await waitUntil(() => !fs.existsSync(result.data.pngPath), 5000);
    await assert.rejects(fetch(previewUrl, { signal: AbortSignal.timeout(2000) }));

    if (mode === '--xml') {
      const pngPath = path.join(directory, 'only.png');
      const snapshot = JSON.parse(await command(['--snapshot', '--out', pngPath]));
      assert.equal(snapshot.success, true);
      assert.equal(snapshot.data.pngPath, pngPath);
      assert.equal(snapshot.data.previewUrl, undefined);
      assertContentPng(fs.readFileSync(pngPath));
    }
  });
}

async function waitUntil(check: () => boolean, timeout = 20000): Promise<void> {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error('waitUntil 超时');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function waitReady(page: Page): Promise<void> {
  await page.waitForFunction(() => Reflect.get(window, '__aiuiWorkbench')?.stage === 'ready', undefined, { timeout: 30000 });
}

/** 等待画布落到指定帧（stage 非 ready 或 capture 抛错时继续轮询，不中断）。 */
async function waitForFrame(page: Page, expected: string): Promise<void> {
  await page.waitForFunction(target => {
    const bridge = Reflect.get(window, '__aiuiWorkbench');
    if (!bridge || bridge.stage !== 'ready') return false;
    try { return bridge.capture() === target; } catch { return false; }
  }, expected, { timeout: 30000 });
}

test('工作台分界线拖动、键盘、刷新记忆与双击复位', browserTestOptions, async context => {
  const { page, runtime } = await launchWorkbench(context, '<view width="100%" height="100%"/>', {});
  await page.setViewportSize({width: 1440, height: 900});
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  for (const vertical of [true, false]) {
    const handle = page.locator(vertical ? '#column-grip' : '#log-grip');
    const panel = page.locator(vertical ? '.template-layout>.env-group' : '#log-body');
    const size = async () => Math.round((await panel.boundingBox())![vertical ? 'width' : 'height']);
    const initial = await size();
    const drag = async (delta: number) => {
      const box = (await handle.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - (vertical ? delta : 0), y - (vertical ? 0 : delta), {steps: 5});
      assert.match(await handle.evaluate(el => getComputedStyle(el,'::after').backgroundImage), /linear-gradient.*18, 183, 106/);
      await page.mouse.up();
    };
    await drag(100);
    assert.equal(await size(), initial + 100);
    await handle.press(vertical ? 'ArrowLeft' : 'ArrowUp');
    assert.equal(await size(), initial + 116);
    await page.reload();
    await waitForWorkbench(page);
    assert.equal(await size(), initial + 116);
    await drag(500);
    assert.equal(await size(), Number(await handle.getAttribute('aria-valuemax')));
    await handle.dblclick();
    assert.equal(await size(), initial);
  }
  await page.setViewportSize({width: 480, height: 800});
  await page.locator('#column-grip').waitFor({state:'hidden'});
});

test('工作台断点、文件详情、场景复制和日志停靠栏联动', browserTestOptions, async context => {
  const { page, runtime } = await launchWorkbench(context, '<view width="100%" height="100%"><label text="{{title}}" color="#00ff00" /></view>', { title: '初始值' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  await page.locator('#file-info').click();
  assert.match(await page.locator('.files').innerText(), /data.json/);
  await page.keyboard.press('Escape');
  await page.locator('.files').waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#data-source').isVisible());
  assert.equal(await page.locator('#device-settings[open]').count(), 1);
  await page.locator('#device-settings summary').click();
  await page.reload();
  await waitForWorkbench(page);
  assert.equal(await page.locator('#device-settings[open]').count(), 1);
  await page.locator('#device-lat').waitFor();
  await page.locator('#device-lat').fill('31.5');
  await page.locator('#device-settings summary').click();
  await page.locator('#device-lat').waitFor({state:'hidden'});
  await page.locator('#device-settings summary').click();
  assert.equal(await page.locator('#device-lat').inputValue(), '31.5');
  await page.locator('#copy-scene').click();
  await page.getByRole('menuitem', {name:'复制为新场景'}).click();
  const sceneDialog = page.getByRole('dialog', {name:'复制为新场景'});
  await sceneDialog.waitFor();
  assert.equal(await sceneDialog.locator('#scenario-name').count(), 1);
  await sceneDialog.locator('#scenario-name').click();
  await page.waitForFunction(() => {
    const modal = document.querySelector('#scenario-name')?.closest('.ant-modal');
    return modal && !modal.className.includes('ant-zoom') && getComputedStyle(modal).transform === 'none';
  }, undefined, { timeout: 3000 });
  const sceneGap = await sceneDialog.evaluate(el => el.querySelector('#scenario-name')!.getBoundingClientRect().top
    - el.querySelector('.ant-modal-title')!.getBoundingClientRect().bottom);
  assert.equal(sceneGap, 24);
  await sceneDialog.locator('#new-scene').click();
  assert.match(await sceneDialog.innerText(), /请输入场景名称/);
  await page.locator('#scenario-name').fill('工作日');
  await page.keyboard.press('Enter');
  await page.locator('#copy-scene').click();
  await page.getByRole('menuitem', {name:'复制为新场景'}).click();
  await page.locator('#scenario-name').fill('工作日');
  await page.locator('#new-scene').click();
  assert.match(await page.locator('#scene-notice').innerText(), /已使用/);
  await page.locator('#cancel-scene').click();
  await sceneDialog.waitFor({state:'hidden'});
  await page.locator('#copy-scene').click();
  await page.getByRole('menuitem', {name:'复制为新场景'}).click();
  await sceneDialog.waitFor();
  assert.equal(await sceneDialog.locator('#scenario-name').inputValue(), '');
  await page.locator('#scenario-name:focus').waitFor({timeout:3000});
  await page.keyboard.press('Escape');
  await sceneDialog.waitFor({state:'hidden'});
  await page.locator('#data-source').fill('{"title":"保留草稿"}');
  const previewToggle = page.locator('#preview-data-region summary');
  await previewToggle.click();
  await page.locator('#data-source').waitFor({ state:'hidden' });
  assert.ok(await page.locator('#scene-status').isVisible());
  await previewToggle.press('Enter');
  await page.locator('#data-source').waitFor();
  await page.locator('.template-layout').evaluate(async el => {
    await Promise.allSettled(el.getAnimations({subtree:true}).map(animation => animation.finished));
  });
  for (const width of [1440, 961, 960, 959, 521, 520, 519, 390, 480]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForFunction(w => document.getElementById('log-body')!.hidden === (w < 960), width);
    assert.equal(await page.locator('#device-settings[open]').count(), 1);
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      return {
        device: rect('#device-settings').toJSON(), data: rect('#preview-data-region').toJSON(),
        camera: rect('#camera-region').toJSON(),
        gaps: Array.from(document.querySelectorAll('.env-block summary'), header =>
          header.lastElementChild!.getBoundingClientRect().left - header.firstElementChild!.getBoundingClientRect().right),
        right: rect('#device-apply').right - rect('[data-ui=device-lng] .ant-input-affix-wrapper').right,
        previewWidth: rect('#preview-data-region').width,
        actionLeft: rect('#restore-data').left - rect('#preview-data-heading').right,
        actionTop: rect('#apply').top - rect('#preview-data-region summary').top,
        actionRight: rect('#apply').right - rect('#preview-data-region').right,
        centers: ['.cam-label svg','.cam-label span','#camera-toggle'].map(selector => {
          const box = rect(selector);
          return box.top + box.height / 2;
        }),
        space: rect('#device-locate').left - rect('#device-settings summary').right,
        center: rect('#device-apply').top + rect('#device-apply').height / 2 - rect('#device-settings summary').top - 16,
      };
    });
    const {device, data, camera} = layout;
    assert.deepEqual(layout.gaps, [4,4]);
    assert.ok(Math.max(...layout.centers) - Math.min(...layout.centers) < 1);
    assert.ok(Math.abs(layout.actionRight) < 1);
    if (layout.previewWidth > 350) assert.ok(layout.actionLeft >= 20 && Math.abs(layout.actionTop) < 1);
    assert.ok(Math.abs(layout.right) < 1 && layout.space >= 0 && Math.abs(layout.center) < 1, JSON.stringify({width,layout}));
    if (width >= 960) {
      assert.ok(device.right <= data.left && device.top >= camera.bottom, JSON.stringify({width,layout}));
    } else assert.ok(device.y >= data.y + data.height - 1);
    const dims = await page.evaluate(() => {
      const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
      const card = document.querySelector('.card')!;
      return [card.scrollWidth - card.clientWidth, box('apply').bottom, box('logs-region').top,
        Math.abs(box('gesture-row').width - box('viewfinder').width)];
    });
    assert.equal(dims[0], 0, '不允许横向溢出 ' + width);
    assert.ok(dims[3] < 1);
    if (width === 480 || width >= 960) assert.ok(dims[1] <= dims[2], '应用按钮首屏可见');
  }
  assert.match(await page.locator('[data-ui=scenarios]').innerText(), /工作日/);
  assert.equal(await page.locator('#data-source').inputValue(), '{"title":"保留草稿"}');
  await page.locator('#logs-heading').click();
  await page.locator('#log-search').fill('不存在的日志');
  assert.match(await page.locator('#log-empty').innerText(), /没有符合/);
  await page.locator('#log-search').fill('');
  await page.locator('[data-ui=log-source] .ant-select').click();
  await page.locator('.ant-select-item-option').filter({hasText:'按键与内核'}).click();
  assert.ok(await page.locator('#kernel-log li:visible').count() > 0);
  await page.locator('#log-expand').click();
  assert.equal(await page.locator('#logs-region.full').count(), 1);
  await page.locator('#log-feed').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'logs-heading');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'log-expand');
  await page.locator('#log-clear').click();
  assert.match(await page.locator('[data-ui=scenarios]').innerText(), /工作日/);
  assert.equal(await page.locator('#log-feed li').count(), 0);
  const guide = page.locator('#sandbox-guide .guide-trigger');
  assert.equal(await guide.locator('svg').count(), 1);
  assert.equal(await page.locator('details#sandbox-guide').count(), 0);
  assert.equal(await guide.evaluate(el => getComputedStyle(el).fontSize),
    await page.locator('#stop').evaluate(el => getComputedStyle(el).fontSize));
  await guide.locator('svg').first().hover();
  const hint = page.locator('.ant-tooltip .guide-body');
  await hint.waitFor({timeout:3000});
  await hint.hover();
  assert.equal(await hint.locator('code').count(), 3);
  assert.ok(await hint.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.mouse.move(1, 1);
  await hint.waitFor({state:'hidden',timeout:3000});
  await guide.focus();
  await hint.waitFor({timeout:3000});
  assert.match(await page.locator('.guide-body').innerText(), /如何用沙箱数据验证此草稿[\s\S]*--slug[\s\S]*--xml template.xml[\s\S]*预览不写回平台/);
  await page.keyboard.press('Escape');
  await page.locator('.guide-body').waitFor({state:'hidden'});
});

test('设备设置经纬度重绑画布，S1/G1 切换与 Home 键 Toast 在真实 Chrome 可用', browserTestOptions, async context => {
  const xml = '<view width="100%" height="100%" bg-color="#000000"><label text="{{latitude}}|{{longitude}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const { page, runtime } = await launchWorkbench(context, xml, {});
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  if (!await page.locator('#device-lat').isVisible()) await page.locator('#device-settings summary').click();
  const overflow = await page.evaluate(() => {
    return ['device-lat', 'device-lng', 'scenarios'].map(id => {
      const el = document.getElementById(id)!;
      const panel = el.closest('.panel')!.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      return box.right > panel.right + 1 || box.left < panel.left - 1;
    });
  });
  assert.deepEqual(overflow, [false, false, false], '设备设置与场景控件不得溢出所在卡片');
  const initial = await workbenchFrame(page);
  await page.locator('#device-lat').fill('31.23041');
  await page.locator('#device-lng').fill('121.47370');
  await page.locator('#device-apply').click();
  await waitForChangedFrame(page, initial);
  const applied = await workbenchFrame(page);
  await page.locator('#device-lat').fill('abc');
  await page.locator('#device-apply').click();
  assert.match(await page.locator('#device-notice').innerText(), /数字/);
  assert.equal(await workbenchFrame(page), applied);
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 39.9042, longitude: 116.4074 });
  await page.locator('#device-locate').click();
  await page.waitForFunction(() => (document.getElementById('device-lat') as HTMLInputElement)?.value === '39.9042');
  assert.equal(await page.locator('#device-lng').inputValue(), '116.4074');
  const keyOrder = ['10', '27', '17', '18', '20', '19', '2', '100', '200'];
  assert.deepEqual(await page.locator('button[data-key]').evaluateAll(b => b.map(x => x.getAttribute('data-key'))), keyOrder);
  await page.locator('#device-model').click();
  await page.locator('.ant-dropdown-menu-item').filter({hasText:'千问AI眼镜 G1'}).click();
  assert.equal(await page.locator('button[data-key="20"]').isVisible(), true);
  assert.equal(await page.locator('button[data-key="19"]').isVisible(), true);
  assert.deepEqual(await page.locator('button[data-key]').evaluateAll(b => b.map(x => x.getAttribute('data-key'))), keyOrder);
  await page.locator('#device-model').click();
  await page.locator('.device-menu .device-option:has(svg)').filter({hasText:'千问AI眼镜 G1'}).waitFor({timeout:3000});
  await page.locator('.ant-dropdown-menu-item').filter({hasText:'千问AI眼镜 S1'}).click();
  assert.equal(await page.locator('button[data-key="20"]').isVisible(), false);
  assert.equal(await page.locator('#debug-keys').isVisible(), false);
  await page.locator('button[data-key="2"]').evaluate(el => (el as HTMLButtonElement).click());
  await page.locator('#home-toast').waitFor({ state: 'visible' });
  assert.match(await page.locator('#home-toast').innerText(), /已返回到首页/);
  await page.locator('#home-toast-close').click();
  assert.equal(await page.locator('#home-toast').isVisible(), false);
  await page.locator('button[data-key="2"]').evaluate(el => (el as HTMLButtonElement).click());
  await page.locator('#home-toast').waitFor({ state: 'visible' });
  await page.locator('#home-toast').waitFor({ state: 'hidden', timeout: 5000 });
});

test('定位：权限拒绝立即失败不发起请求，超时按授权态给出可操作指引与手动兜底', browserTestOptions, async context => {
  const xml = '<view width="100%" height="100%" bg-color="#000000"><label text="{{latitude}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const { page, runtime } = await launchWorkbench(context, xml, {});
  await page.addInitScript(() => {
    const stub = { state: 'prompt', mode: 'hang', calls: 0 };
    Reflect.set(window, '__geoStub', stub);
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: async () => ({ state: Reflect.get(window, '__geoStub').state }) },
    });
    navigator.geolocation.getCurrentPosition = (_success, error) => {
      const current = Reflect.get(window, '__geoStub');
      current.calls += 1;
      if (current.mode === 'timeout') {
        setTimeout(() => error?.({ code: 3, message: 'Timeout expired', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }), 20);
      }
    };
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  if (!await page.locator('#device-lat').isVisible()) await page.locator('#device-settings summary').click();
  const notice = page.locator('#device-notice');

  await page.evaluate(() => Object.assign(Reflect.get(window, '__geoStub'), { state: 'denied', mode: 'hang', calls: 0 }));
  await page.locator('#device-locate').click();
  await page.waitForTimeout(300);
  assert.match(await notice.innerText(), /拒绝/);
  assert.equal(await page.evaluate(() => Reflect.get(window, '__geoStub').calls), 0, '权限已拒绝时不应再发起定位请求');

  await page.evaluate(() => Object.assign(Reflect.get(window, '__geoStub'), { state: 'prompt', mode: 'timeout', calls: 0 }));
  await page.locator('#device-locate').click();
  await page.waitForFunction(() => document.getElementById('device-notice')?.textContent?.includes('手动输入'));
  assert.match(await notice.innerText(), /授权|允许/);
  assert.equal(await page.evaluate(() => Reflect.get(window, '__geoStub').calls), 1);

  await page.evaluate(() => Object.assign(Reflect.get(window, '__geoStub'), { state: 'granted', mode: 'timeout', calls: 0 }));
  await page.locator('#device-locate').click();
  await page.waitForFunction(() => document.getElementById('device-notice')?.textContent?.includes('系统定位服务'));
  assert.match(await notice.innerText(), /手动输入/);
});

test('混调：草稿初始预览、命中本地草稿与沙箱数据来源、TTS 缓存、直调会话隔离与历史回看', browserTestOptions, async context => {
  const localXml = `<view width="100%" height="100%" bg-color="#000000">
    <key-event on-key-enter="svc://ui-action?mode=desktop&amp;toolCode=demo.tool" />
    <label text="本地草稿{{city}}" width="600" height="60" color="#00FF00" font-size="28" />
  </view>`;
  const remoteXml = '<view width="100%" height="100%" bg-color="#000000"><label text="云端模板{{city}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const chatCalls: Array<Record<string, unknown>> = [];
  const invokeCalls: Array<Record<string, unknown>> = [];
  let ttsSynthCount = 0;
  let ttsFetchCount = 0;
  let gate: { promise: Promise<void>; open: () => void } | undefined;
  const cloud = createWorkbenchMockCloud({
    listTemplates: async () => ({
      templates: [{ templateId: 7, name: '天气', uri: 'waft://lite/dsl/cloud/weather', pageType: 'waft', flags: 1, isHomepage: true, templateXml: remoteXml, dataSourceMock: { city: '云端默认' } }],
      defaultTemplateId: 7,
    }),
    streamChat: async function* (input) {
      chatCalls.push(input as unknown as Record<string, unknown>);
      const city = String(input.query).includes('北京') ? '北京多云' : '杭州';
      yield { event: 'message', data: sandboxFrame([sayMessage('你好，', false)], 777) };
      if (gate) await gate.promise;
      yield { event: 'message', data: sandboxFrame([sayMessage(`你好，${city}天气晴。`, true), ...renderToolMessages('天气', 'waft://lite/dsl/cloud/weather', { city })], 777) };
    },
    streamDirectInvoke: async function* (input) {
      invokeCalls.push(input as unknown as Record<string, unknown>);
      yield { event: 'message', data: sandboxFrame([...renderToolMessages('天气', 'waft://lite/dsl/cloud/weather', { city: '北京' }, 't2')], 999) };
    },
    synthesizeTts: async () => { ttsSynthCount += 1; return { token: 'b'.repeat(32) }; },
    fetchTtsAudio: async () => { ttsFetchCount += 1; return { mime: 'audio/wav', body: silentWav() }; },
  });
  const { page, runtime } = await launchWorkbench(context, localXml, { city: '初始' }, undefined,
    { cloud, slug: 'demo-skill', localTemplateName: '天气' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  // 混调首帧是草稿初始预览，不是沙箱回包；接入草稿条可见，Mock 编辑面板不存在。
  await page.locator('#screen-state').getByText('草稿初始预览').waitFor();
  assert.match(await page.locator('#prov-template').innerText(), /本地草稿 · 天气 · v1/);
  assert.match(await page.locator('#draft-link').innerText(), /已接入本地草稿：天气/);
  assert.equal(await page.locator('#preview-data-region').isVisible(), false, '混调不在沙箱页编辑 Mock');
  const initial = await workbenchFrame(page);

  let open!: () => void;
  gate = { promise: new Promise<void>(resolve => { open = resolve; }), open: () => open() };
  await page.locator('#chat-input').fill('杭州天气怎么样');
  await page.locator('#chat-send').click();
  await page.locator('#rounds-list .round-progress').waitFor();
  assert.match(await page.locator('#rounds-list').innerText(), /杭州天气怎么样/);
  // 流式期间按模板键触发 desktop 网关事件 → 并发守卫拒绝并 warn，不发 invoke。
  await page.getByRole('button', { name: '单击', exact: true }).click();
  await page.locator('#action-log').getByText(/流式/).waitFor({state:'attached'});
  assert.equal(invokeCalls.length, 0);
  gate.open();
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 1);

  // 屏显定稿用本地草稿 XML + 云端 dataSource；来源标签区分接入与命中。
  await waitForChangedFrame(page, initial);
  const afterChat = await workbenchFrame(page);
  assert.match(await page.locator('#prov-template').innerText(), /本地草稿 · 天气 · v1/);
  assert.match(await page.locator('#prov-data').innerText(), /本轮沙箱返回 · Render/);
  assert.match(await page.locator('#screen-state').innerText(), /实时 · 第 1 轮/);
  const roundStates = await page.locator('#rounds-list .round-states').innerText();
  assert.match(roundStates, /对话结束/);
  assert.match(roundStates, /工具成功/);
  assert.match(roundStates, /屏显已更新/);

  // TTS 自动合成播放一次，喇叭重播走缓存不重复合成。
  await page.locator('#tts-card').waitFor({ state: 'visible' });
  assert.match(await page.locator('#tts-text').innerText(), /杭州天气晴/);
  await waitUntil(() => ttsSynthCount === 1 && ttsFetchCount >= 1);
  await page.locator('#tts-replay').click();
  await page.waitForTimeout(300);
  assert.equal(ttsSynthCount, 1, '重播不得重复合成');

  // 模板键 desktop 直调：屏显更新、上行不带 slug/orgId、chatSessionId 不被污染。
  const beforeInvoke = await workbenchFrame(page);
  await page.getByRole('button', { name: '单击', exact: true }).click();
  await waitUntil(() => invokeCalls.length === 1);
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 2);
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitForChangedFrame(page, beforeInvoke);
  const afterInvoke = await stableFrame(page);
  assert.equal(invokeCalls[0].toolCode, 'demo.tool');
  assert.equal('slug' in invokeCalls[0], false);
  assert.equal('orgId' in invokeCalls[0], false);

  // 再发一轮 chat：续传 chat 的 777，而非 invoke 的 999。
  await page.locator('#chat-input').fill('北京呢');
  await page.locator('#chat-send').click();
  await waitUntil(() => chatCalls.length === 2);
  assert.equal(chatCalls[1].sessionId, 777, 'invoke 的 chatSessionId 不得覆盖 chat 会话号');
  assert.equal(chatCalls[0].sessionId, undefined);
  assert.equal('slug' in chatCalls[0], false);
  assert.equal('orgId' in chatCalls[0], false);
  const ctx = chatCalls[0].requestContext as Record<string, string>;
  assert.equal(ctx.latitude, '30.29388');
  assert.equal(ctx.longitude, '10.58672');
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitForChangedFrame(page, afterInvoke);
  const liveFrame = await stableFrame(page);
  assert.match(await page.locator('#screen-state').innerText(), /实时 · 第 3 轮/);

  await page.locator('.round-logs').last().click();
  assert.match(await page.locator('#log-round').innerText(), /第 3 轮/);
  assert.match(await page.locator('#action-log li:visible').first().innerText(), /第 3 轮/);
  await page.locator('#log-round').click();
  // 历史回看：点第 2 轮（invoke·北京）重渲染当时输入与来源；回看期间无业务上行。
  await page.locator('#rounds-list .round > summary').nth(1).click();
  await page.locator('#replay-badge').waitFor({ state: 'visible' });
  await waitForFrame(page, afterInvoke);
  assert.match(await page.locator('#screen-state').innerText(), /回放 · 第 2 轮/);
  assert.match(await page.locator('#prov-data').innerText(), /本轮沙箱返回 · Render/);
  assert.equal(await page.locator('#resume-live').isVisible(), true);
  assert.equal(await page.locator('#chat-send').isDisabled(), true, '回看期间不得发送');
  await page.getByRole('button', { name: '单击', exact: true }).click();
  await page.locator('#action-log').getByText(/回看中未派发/).waitFor();
  assert.equal(invokeCalls.length, 1, '回看期间 UI Action 不派发');
  assert.equal(chatCalls.length, 2, '回看期间不产生新对话');
  // 返回实时恢复当前确认画面与来源。
  await page.locator('#resume-live').click();
  await page.locator('#replay-badge').waitFor({ state: 'hidden' });
  await waitForFrame(page, liveFrame);
  assert.match(await page.locator('#screen-state').innerText(), /实时 · 第 3 轮/);
});

test('混调热更：候选单向前进，已上屏沙箱画面不被换回，下次命中才生效', browserTestOptions, async context => {
  const xmlV1 = '<view width="100%" height="100%" bg-color="#000000"><label text="草稿v1{{city}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const xmlV2 = '<view width="100%" height="100%" bg-color="#000000"><label text="草稿v2{{city}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const remoteXml = '<view width="100%" height="100%" bg-color="#000000"><label text="云端{{city}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const cloud = createWorkbenchMockCloud({
    listTemplates: async () => ({
      templates: [{ templateId: 7, name: '天气', uri: 'waft://lite/dsl/cloud/weather', pageType: 'waft', flags: 1, isHomepage: true, templateXml: remoteXml, dataSourceMock: { city: '云端默认' } }],
      defaultTemplateId: 7,
    }),
    streamChat: async function* () {
      yield { event: 'message', data: sandboxFrame([sayMessage('好的', true), ...renderToolMessages('天气', 'waft://lite/dsl/cloud/weather', { city: '杭州' })]) };
    },
  });
  const { page, runtime, xmlPath, dataPath } = await launchWorkbench(context, xmlV1, { city: '初始' }, undefined,
    { cloud, slug: 'demo-skill', localTemplateName: '天气' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  await page.locator('#chat-input').fill('第一轮');
  await page.locator('#chat-send').click();
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 1);
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitReady(page);
  await page.locator('#screen-state').getByText(/实时 · 第 1 轮/).waitFor();
  const v1Frame = await stableFrame(page);
  assert.match(await page.locator('#prov-template').innerText(), /v1/);

  // 磁盘改到 v2：候选前进，但已上屏画面与来源仍是 v1，只提示下次命中生效。
  fs.writeFileSync(xmlPath, xmlV2);
  await page.locator('#draft-notice').getByText(/草稿已更新至 v2，当前仍为 v1，下次命中时生效/).waitFor({ timeout: 15000 });
  assert.equal(await workbenchFrame(page), v1Frame, '热更不得把已上屏的沙箱画面换回 Mock 或新草稿');
  assert.match(await page.locator('#prov-template').innerText(), /本地草稿 · 天气 · v1/);
  assert.match(await page.locator('#revision').innerText(), /v2/);

  // 下一轮命中才用 v2；修订与值作为同一快照进入渲染。
  await page.locator('#chat-input').fill('第二轮');
  await page.locator('#chat-send').click();
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 2);
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitForChangedFrame(page, v1Frame);
  await waitReady(page);
  assert.match(await page.locator('#prov-template').innerText(), /本地草稿 · 天气 · v2/);
  assert.equal(await page.locator('#draft-notice').innerText(), '');
  const v2Frame = await stableFrame(page);

  // 数据文件读坏：保留最后合法候选并提示，不归为沙箱执行失败。
  fs.writeFileSync(dataPath, '{bad json');
  await page.locator('#draft-notice').getByText(/保留上一有效版本/).waitFor({ timeout: 15000 });
  assert.equal(await workbenchFrame(page), v2Frame);
  assert.match(await page.locator('#prov-template').innerText(), /v2/);
  await page.locator('#chat-input').fill('第三轮');
  await page.locator('#chat-send').click();
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 3);
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitReady(page);
  assert.equal(await workbenchFrame(page), v2Frame, '坏 JSON 期间仍用最后合法候选渲染');
});

test('轮次屏显不继承：无新屏显/未匹配/渲染失败分开报，重试只重渲染不重发工具', browserTestOptions, async context => {
  const goodXml = '<view width="100%" height="100%" bg-color="#000000"><label text="好页{{title}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const badXml = '<view><label text="broken"></view>';
  const goodUri = 'waft://lite/dsl/cloud/good';
  const badUri = 'waft://lite/dsl/cloud/bad';
  const chatCalls: Array<Record<string, unknown>> = [];
  const cloud = createWorkbenchMockCloud({
    listTemplates: async () => ({
      templates: [
        { templateId: 1, name: '好页', uri: goodUri, pageType: 'waft', flags: 1, isHomepage: true, templateXml: goodXml, dataSourceMock: { title: '默认' } },
        { templateId: 2, name: '坏页', uri: badUri, pageType: 'waft', flags: null, isHomepage: false, templateXml: badXml, dataSourceMock: {} },
      ],
      defaultTemplateId: 1,
    }),
    streamChat: async function* (input) {
      chatCalls.push(input as unknown as Record<string, unknown>);
      const query = String(input.query);
      if (query === '有屏显') {
        yield { event: 'message', data: sandboxFrame([sayMessage('渲染好页', true), ...renderToolMessages('好页', goodUri, { title: '第一轮' })]) };
      } else if (query === '无屏显') {
        yield { event: 'message', data: sandboxFrame([sayMessage('只有文本回复', true)]) };
      } else if (query === '未匹配') {
        yield { event: 'message', data: sandboxFrame([sayMessage('指向不存在的模板', true), ...renderToolMessages('不存在', 'waft://lite/dsl/cloud/missing', { title: 'X' }, 't-miss')]) };
      } else if (query === '坏渲染') {
        yield { event: 'message', data: sandboxFrame([sayMessage('渲染坏页', true), ...renderToolMessages('坏页', badUri, {}, 't-bad')]) };
      } else {
        // 孤立失败结果（无 call 入参兜底）：工具失败须与屏显状态分开报，本轮无新屏显。
        yield {
          event: 'message',
          data: sandboxFrame([
            sayMessage('工具失败了', true),
            { role: 'plugin', msg_id: 'err-result', mime_type: 'plugin/result', name: 'ui_page_render', content: JSON.stringify({ output: { code: '500', success: false, message: '模板服务异常' }, is_error: true }), meta_data: { tool_invocation_id: 't-err' } },
          ]),
        };
      }
    },
  });
  const { page, runtime } = await launchWorkbench(context, '', {}, undefined, { cloud, slug: 'demo-skill' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  const send = async (query: string, count: number) => {
    await page.locator('#chat-input').fill(query);
    await page.locator('#chat-send').click();
    await page.waitForFunction(n => document.querySelectorAll('#rounds-list .round').length === n, count);
    await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  };
  const roundScreen = (index: number) => page.locator('#rounds-list .round').nth(index).locator('.round-screen');

  await send('有屏显', 1);
  await waitReady(page);
  const round1Frame = await stableFrame(page);
  assert.match(await roundScreen(0).innerText(), /屏显已更新/);
  assert.match(await page.locator('#rounds-list .round').nth(0).locator('.round-time').innerText(), /^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '轮次须带 mm-dd hh:mm:ss 时间');

  // 无新屏显：不继承上一轮快照，画面保留但明确标注。
  await send('无屏显', 2);
  await waitReady(page);
  assert.match(await roundScreen(1).innerText(), /无新屏显/);
  assert.match(await roundScreen(1).innerText(), /仍显示此前画面/);
  assert.equal(await workbenchFrame(page), round1Frame);
  assert.match(await page.locator('#screen-state').innerText(), /仍显示前一轮画面/);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#rounds-list .round')[1].querySelector('.round-retry') !== null), false);

  // 未匹配模板：同样不继承，且与渲染失败区分。
  await send('未匹配', 3);
  await waitReady(page);
  assert.match(await roundScreen(2).innerText(), /未匹配模板/);
  assert.equal(await workbenchFrame(page), round1Frame);

  // 渲染失败：错误遮罩 + 重试只重渲染，不重发工具。
  await send('坏渲染', 4);
  await page.waitForFunction(() => Reflect.get(window, '__aiuiWorkbench')?.stage === 'error' || document.querySelector('.round[data-round-id="dbg-4"] .round-retry') !== null);
  assert.match(await roundScreen(3).innerText(), /渲染失败/);
  assert.equal(await page.locator('#viewport-error').isVisible(), true, '渲染失败须遮罩未确认画面');
  const callsBeforeRetry = chatCalls.length;
  await page.locator('.round[data-round-id="dbg-4"] .round-retry').click();
  await page.waitForTimeout(1500);
  assert.equal(chatCalls.length, callsBeforeRetry, '重试本地渲染不得重发工具');
  assert.match(await roundScreen(3).innerText(), /渲染失败/);

  // 工具错误与屏显状态分开：失败工具不进定稿，轮次标工具失败 + 无新屏显。
  // 上一轮渲染失败后画布未确认（capture 被拒），本轮只断言轮次结论，不取像素。
  await send('工具失败', 5);
  const states5 = await page.locator('#rounds-list .round').nth(4).locator('.round-states').innerText();
  assert.match(states5, /工具失败/);
  assert.match(await roundScreen(4).innerText(), /无新屏显/);
  assert.match(await page.locator('#screen-state').innerText(), /仍显示前一轮画面/);
});

test('仅 --slug 无本地草稿：远端首页 Mock 初始预览，轮末沙箱来源，同 URI XML 刷新先弹页再注入', browserTestOptions, async context => {
  const uri = 'waft://lite/dsl/demo/home';
  const xmlV1 = '<view width="100%" height="100%" bg-color="#000000"><label text="第一版{{title}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  const xmlV2 = '<view width="100%" height="100%" bg-color="#000000"><label text="第二版{{title}}" width="600" height="60" color="#00FF00" font-size="28" /></view>';
  let xmlVersion = 1;
  const cloud = createWorkbenchMockCloud({
    listTemplates: async () => ({
      templates: [{ templateId: 7, name: '首页', uri, pageType: 'waft', flags: 1, isHomepage: true, templateXml: xmlVersion === 1 ? xmlV1 : xmlV2, dataSourceMock: { title: 'A' } }],
      defaultTemplateId: 7,
    }),
    streamChat: async function* () {
      yield { event: 'message', data: sandboxFrame([sayMessage('好的', true), ...renderToolMessages('首页', uri, { title: 'A' })]) };
    },
  });
  const { page, runtime } = await launchWorkbench(context, '', {}, undefined, { cloud, slug: 'demo-skill' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  assert.equal(await page.locator('#preview-data-region').isVisible(), false, '纯 --slug 无本地草稿：不提供 Mock 编辑面板');
  assert.equal(await page.locator('#draft-link').isVisible(), false, '无草稿不显示接入条');
  // 首帧是云端首页 + dataSourceMock 的初始预览，不是沙箱回包。
  assert.match(await page.locator('#screen-state').innerText(), /模板初始预览 · 尚未发起调试/);
  assert.match(await page.locator('#prov-template').innerText(), /云端模板 · 首页/);
  assert.match(await page.locator('#prov-data').innerText(), /云端模板 Mock/);
  await page.locator('#chat-input').fill('你好');
  await page.locator('#chat-send').click();
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 1);
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitReady(page);
  assert.match(await page.locator('#prov-data').innerText(), /本轮沙箱返回 · Render/);
  assert.match(await page.locator('#screen-state').innerText(), /实时 · 第 1 轮/);
  const round1 = await workbenchFrame(page);
  xmlVersion = 2;
  await page.locator('#chat-input').fill('再来');
  await page.locator('#chat-send').click();
  await page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 2);
  await page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitReady(page);
  const round2 = await workbenchFrame(page);
  assert.notEqual(round2, round1, '同 URI XML 变更必须重新解析，不能被 rebind 吞掉');
  assert.match(await page.locator('#kernel-log').textContent() ?? '', /on-unload|no page to pop/);
});

test('--slug 未登录降级：沙箱标题目标保留、HTML 登录指引、发送置灰与离线按键可用', browserTestOptions, async context => {
  const cloud = createWorkbenchMockCloud({
    getSession: async () => ({ slug: 'demo-skill', authenticated: false, env: 'pre', origin: 'https://pre.example.com', authHint: '请执行 qianwen-device-cli auth login 完成登录后重试' }),
  });
  const { page, runtime } = await launchWorkbench(context, '', {}, undefined, { cloud, slug: 'demo-skill' });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  assert.equal(await page.locator('h1').first().innerText(), '预览与调试', '未登录仍是沙箱工作台');
  assert.equal(await page.locator('#sandbox-target').innerText(), 'demo-skill');
  await page.locator('#sandbox-connection').getByText('未登录').waitFor();
  assert.match(await page.locator('#cloud-hint').innerText(), /qianwen-device-cli auth login/);
  assert.equal(await page.locator('#cloud-hint').isVisible(), true, '登录指引须在 HTML 主界面，不只在画布里');
  assert.equal(await page.locator('#chat-send').isDisabled(), true);
  assert.equal(await page.locator('#chat-input').isDisabled(), true);
  assert.equal(await page.locator('#voice-btn').isDisabled(), true);
  assert.equal(await page.locator('#image-upload-btn').isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: '单击', exact: true }).isEnabled(), true);
  await page.getByRole('button', { name: '单击', exact: true }).click();
  await page.locator('#kernel-log').getByText(/按键 10/).waitFor({ state: 'attached' });
  assertContentPng(Buffer.from((await workbenchFrame(page)).split(',')[1], 'base64'));
});

test('平台连接失败单独提示不误报未登录；模板列表失败不阻断对话', browserTestOptions, async context => {
  const connectionCloud = createWorkbenchMockCloud({
    getSession: async () => { throw new Error('network down'); },
  });
  const first = await launchWorkbench(context, '', {}, undefined, { cloud: connectionCloud, slug: 'demo-skill' });
  await first.page.goto(first.runtime.url);
  await waitForWorkbench(first.page);
  await first.page.locator('#sandbox-connection').getByText('连接失败').waitFor();
  const hint = await first.page.locator('#cloud-hint').innerText();
  assert.match(hint, /平台连接失败/);
  assert.doesNotMatch(hint, /未登录/);
  assert.equal(await first.page.locator('#chat-send').isDisabled(), true);

  const chatCalls: Array<Record<string, unknown>> = [];
  const listFailCloud = createWorkbenchMockCloud({
    listTemplates: async () => { throw new Error('list failed'); },
    streamChat: async function* (input) {
      chatCalls.push(input as unknown as Record<string, unknown>);
      yield { event: 'message', data: sandboxFrame([sayMessage('文本调试也可以', true)]) };
    },
  });
  const second = await launchWorkbench(context, '', {}, undefined, { cloud: listFailCloud, slug: 'demo-skill' });
  await second.page.goto(second.runtime.url);
  await waitForWorkbench(second.page);
  await second.page.locator('#template-list-notice').getByText(/模板列表加载失败/).waitFor();
  await second.page.locator('#chat-input').fill('你好');
  assert.equal(await second.page.locator('#chat-send').isDisabled(), false, '模板列表失败不得禁止对话');
  await second.page.locator('#chat-send').click();
  await second.page.waitForFunction(() => document.querySelectorAll('#rounds-list .round').length === 1);
  await second.page.locator('#rounds-list .round-progress').waitFor({ state: 'detached' });
  await waitReady(second.page);
  assert.equal(chatCalls.length, 1);
  // 无自建模板时文本回复走内置百科兜底，来源如实标注。
  assert.match(await second.page.locator('#rounds-list .round-screen').innerText(), /屏显已更新/);
  assert.match(await second.page.locator('#prov-template').innerText(), /原生屏显/);
  assert.match(await second.page.locator('#prov-data').innerText(), /本轮回复兜底/);
});

/** 解析内核日志「相机上报 thumbnail 已入队 <w>×<h>」的宽度；只匹配 /480/ 会被 640×480 的高度蒙混。 */
function thumbnailWidth(kernelLog: string): number {
  const match = kernelLog.match(/thumbnail 已入队 (\d+)×(\d+)/);
  assert.ok(match, '内核日志缺少缩略图入队行（thumbnail 已入队 <宽>×<高>）');
  return Number(match[1]);
}

test('摄像头开关与拍照闭环：capOn 落屏、≤480 缩略图写 MEMFS 与关开关停轨', browserTestOptions, async context => {
  const xml = `<view width="100%" height="100%" bg-color="#000000">
    <camera-event on-cap-on="dataSource://update?cap=1" on-capture-done="dataSource://update?done=1" />
    <label text="cap{{cap}}done{{done}}" width="600" height="60" color="#00FF00" font-size="28" />
  </view>`;
  const { page, runtime } = await launchWorkbench(context, xml, {}, undefined, { media: true });
  await page.addInitScript(() => {
    const probe = { stops: 0 };
    Object.defineProperty(window, '__camProbe', { value: probe });
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await original(constraints);
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { probe.stops += 1; stop(); };
      }
      return stream;
    };
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  const initial = await workbenchFrame(page);
  // 开关开启 → capOn 回报被内核消费（camera-event on-cap-on 更新画面）。
  await page.locator('#camera-toggle').click();
  assert.equal(await page.locator('#camera-toggle').getAttribute('aria-checked'), 'true');
  await page.locator('#camera-preview').waitFor({ state: 'visible' });
  await waitForChangedFrame(page, initial);
  // 用户快门 → captureStart→thumbnail(≤480)→captureDone，内核 on-capture-done 落屏。
  const beforeShot = await workbenchFrame(page);
  await page.locator('#camera-capture').click();
  await waitForChangedFrame(page, beforeShot);
  const kernelLog = await page.locator('#kernel-log').textContent() ?? '';
  assert.match(kernelLog, /thumbnail/);
  assert.ok(thumbnailWidth(kernelLog) <= 480, '缩略图宽度必须 ≤480（LVGL 5MB 堆硬约束），删除缩放即失败');
  assert.match(kernelLog, /captureDone/);
  // 关闭开关立即停轨（摄像头灯不得常亮）。
  const stopsBefore = await page.evaluate(() => Reflect.get(window, '__camProbe').stops);
  await page.locator('#camera-toggle').click();
  assert.equal(await page.locator('#camera-toggle').getAttribute('aria-checked'), 'false');
  await page.waitForFunction(before => Reflect.get(window, '__camProbe').stops > before, stopsBefore);
});

test('内核单次拍照开关未开：真实 onCameraRequest 拍完即停轨，MEMFS 缩略图≤480', browserTestOptions, async context => {
  const xml = `<view width="100%" height="100%" bg-color="#000000">
    <camera-event on-capture-done="dataSource://update?done=1" />
    <label text="done{{done}}" width="600" height="60" color="#00FF00" font-size="28" />
  </view>`;
  const { page, runtime } = await launchWorkbench(context, xml, {}, undefined, { media: true });
  await page.addInitScript(() => {
    const probe = { opens: 0, stops: 0 };
    Object.defineProperty(window, '__camProbe', { value: probe });
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await original(constraints);
      probe.opens += stream.getTracks().length;
      for (const track of stream.getTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => { probe.stops += 1; stop(); };
      }
      return stream;
    };
  });
  // 仅拦截工作台入口模块以捕获真实 createWaftLite 配置（含 workbench 接线的 onCameraRequest）；
  // vendor 本体经同源 ?orig 请求原样送达（宿主按路径去 query 服务），不 mock WASM、渲染或相机。
  const sdkEntry = new URL('waft/index.js', runtime.url).href;
  await page.route(url => url.href === sdkEntry, route => route.fulfill({
    contentType: 'text/javascript; charset=utf-8',
    body: `import create from './index.js?orig';
export default async cfg => {
  window.__waftCfg = cfg;
  const mod = await create(cfg);
  window.__waftMod = mod;
  return mod;
};`,
  }));
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  assert.equal(await page.locator('#camera-toggle').getAttribute('aria-checked'), 'false');
  assert.equal(await page.locator('#camera-preview').isVisible(), false);
  const initial = await workbenchFrame(page);
  // 开关保持关闭，直调真实接线的内核回调（等价内核一次性拍摄请求，真实 vendor 动作词表）。
  await page.evaluate(() => {
    const cfg = Reflect.get(window, '__waftCfg');
    if (typeof cfg?.onCameraRequest !== 'function') throw new Error('未捕获真实 createWaftLite 配置');
    cfg.onCameraRequest('start_capture');
  });
  // captureDone 回报被内核 camera-event 消费 → 画面更新（真实 MEMFS 写入 + 真实内核回报链路）。
  await waitForChangedFrame(page, initial);
  const kernelLog = await page.locator('#kernel-log').textContent() ?? '';
  assert.match(kernelLog, /相机请求 start_capture/);
  assert.match(kernelLog, /captureStart 已入队/);
  assert.ok(thumbnailWidth(kernelLog) <= 480, '内核单次拍照缩略图宽度必须 ≤480（LVGL 5MB 堆硬约束）');
  assert.match(kernelLog, /captureDone 已入队/);
  assert.doesNotMatch(kernelLog, /相机上报 error 已入队/);
  assert.doesNotMatch(kernelLog, /capOn 已入队/);
  // 直接读内核 MEMFS 中的真实 PNG 字节：IHDR 宽度 ≤480，证明缩放先于写入。
  const memfs = await page.evaluate(() => {
    const mod = Reflect.get(window, '__waftMod') as { FS: { readdir(p: string): string[]; readFile(p: string): Uint8Array } };
    const files = mod.FS.readdir('/tmp/thumbnail').filter(name => name.endsWith('_preview.png'));
    return files.map(name => ({ name, head: Array.from(mod.FS.readFile(`/tmp/thumbnail/${name}`).subarray(0, 24)) }));
  });
  assert.ok(memfs.length >= 1, 'MEMFS /tmp/thumbnail 应有一次性拍摄缩略图');
  for (const file of memfs) {
    const bytes = Buffer.from(file.head);
    assert.deepEqual(bytes.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'), `${file.name} 应为真实 PNG`);
    assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
    const width = bytes.readUInt32BE(16);
    assert.ok(width >= 1 && width <= 480, `${file.name} MEMFS PNG 宽度 ${width} 必须 ≤480`);
  }
  // 开关全程未开启，拍完立即停轨：所有开启过的轨道都已 stop，video 不再持流（相机灯不得常亮）。
  assert.equal(await page.locator('#camera-toggle').getAttribute('aria-checked'), 'false');
  assert.equal(await page.locator('#camera-preview').isVisible(), false);
  const probe = await page.evaluate(() => Reflect.get(window, '__camProbe') as { opens: number; stops: number });
  assert.ok(probe.opens >= 1, '一次性拍摄应真实打开过摄像头');
  assert.equal(probe.stops, probe.opens, '一次性拍摄开启的所有轨道必须拍完即停');
  assert.equal(await page.evaluate(() =>
    Array.from(document.querySelectorAll('video')).every(video => video.srcObject === null)), true);
});

test('摄像头授权挂起期间关开关：迟到的取景流不留活轨也不上报 capOn', browserTestOptions, async context => {
  const xml = `<view width="100%" height="100%" bg-color="#000000">
    <camera-event on-cap-on="dataSource://update?cap=1" />
    <label text="cap{{cap}}" width="600" height="60" color="#00FF00" font-size="28" />
  </view>`;
  const { page, runtime } = await launchWorkbench(context, xml, {}, undefined, { media: true });
  await page.addInitScript(() => {
    const probe = { calls: 0, opens: 0, stops: 0 };
    Object.defineProperty(window, '__camProbe', { value: probe });
    const tracks: MediaStreamTrack[] = [];
    Object.defineProperty(window, '__camTracks', { value: tracks });
    let release: (() => void) | undefined;
    Object.defineProperty(window, '__camRelease', { value: () => release?.() });
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      probe.calls += 1;
      //  模拟授权弹窗停留：gUM 挂起直到测试显式放行，制造「开关已关、取景未返回」的竞态窗口。
      await new Promise<void>(resolve => { release = resolve; });
      const stream = await original(constraints);
      probe.opens += stream.getTracks().length;
      for (const track of stream.getTracks()) {
        tracks.push(track);
        const stop = track.stop.bind(track);
        track.stop = () => { probe.stops += 1; stop(); };
      }
      return stream;
    };
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  const initial = await workbenchFrame(page);
  // 开开关 → gUM 进入挂起（等价授权弹窗未确认）。
  await page.locator('#camera-toggle').click();
  assert.equal(await page.locator('#camera-toggle').getAttribute('aria-checked'), 'true');
  await page.waitForFunction(() => Reflect.get(window, '__camProbe').calls >= 1);
  // 授权仍未返回时关开关：此刻无流可停，关闭必须对迟到的流生效。
  await page.locator('#camera-toggle').click();
  assert.equal(await page.locator('#camera-toggle').getAttribute('aria-checked'), 'false');
  assert.equal(await page.locator('#camera-preview').isVisible(), false);
  await page.evaluate(() => Reflect.get(window, '__camRelease')());
  await page.waitForFunction(() => {
    const probe = Reflect.get(window, '__camProbe') as { opens: number; stops: number };
    return probe.opens >= 1 && probe.stops >= probe.opens;
  });
  const probe = await page.evaluate(() => Reflect.get(window, '__camProbe') as { opens: number; stops: number });
  assert.ok(probe.opens >= 1, '挂起的 getUserMedia 应真实返回过取景流');
  assert.equal(probe.stops, probe.opens, '开关已关，迟到的取景轨道必须全部停轨（相机灯不得常亮）');
  assert.equal(await page.evaluate(() =>
    (Reflect.get(window, '__camTracks') as MediaStreamTrack[]).filter(track => track.readyState !== 'ended').length),
  0, '不得残留 live 轨道');
  assert.equal(await page.evaluate(() =>
    Array.from(document.querySelectorAll('video')).every(video => video.srcObject === null)), true);
  const kernelLog = await page.locator('#kernel-log').textContent() ?? '';
  assert.doesNotMatch(kernelLog, /capOn 已入队/, '开关已关闭，不得向内核上报 capOn');
  await page.waitForTimeout(300);
  assert.equal(await workbenchFrame(page), initial, 'capOn 未上报，on-cap-on 不应改变画面');
});

test('麦克风录音生命周期请求单声道音频约束，识别文本落输入框可编辑', browserTestOptions, async context => {
  const asrCalls: string[] = [];
  const cloud = createWorkbenchMockCloud({
    recognizeAsr: async audio => { asrCalls.push(audio); return { text: '今天天气怎么样', taskId: 'task-1' }; },
  });
  const xml = '<view width="100%" height="100%"><label text="语音" font-size="28" color="#00FF00" /></view>';
  const { page, runtime } = await launchWorkbench(context, xml, {}, undefined, { cloud, slug: 'demo-skill', media: true });
  await page.addInitScript(() => {
    const probe = { audioConstraints: [] as unknown[], chunks: 0 };
    Object.defineProperty(window, '__voiceProbe', { value: probe });
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      probe.audioConstraints.push(constraints);
      return original(constraints);
    };
    //  headless 无音频输出设备时 ScriptProcessor 不被驱动；用真实 AudioContext 渲染线程
    //  不可用环境下，直接向录音链路注入 PCM 以验证 WAV 封装与 ASR 上行契约。
    const OrigAC = window.AudioContext;
    window.AudioContext = class extends OrigAC {
      createScriptProcessor(...args: unknown[]) {
        const node = (super.createScriptProcessor as (...a: unknown[]) => ScriptProcessorNode)(...args);
        let handler: ((event: AudioProcessingEvent) => void) | null = null;
        Object.defineProperty(node, 'onaudioprocess', {
          get: () => handler,
          set: (value: (event: AudioProcessingEvent) => void) => {
            handler = value;
            //  真实环境由渲染线程回调；此处在设置后定时喂入真实 Float32 PCM（含非零样本）。
            const timer = window.setInterval(() => {
              if (!handler) { window.clearInterval(timer); return; }
              probe.chunks += 1;
              const buffer = new AudioBuffer({ length: 4096, sampleRate: 48000, numberOfChannels: 1 });
              const data = buffer.getChannelData(0);
              for (let i = 0; i < data.length; i += 1) data[i] = Math.sin(i / 20) * 0.5;
              handler({ inputBuffer: buffer } as AudioProcessingEvent);
            }, 85);
          },
        });
        return node;
      }
    };
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  await page.locator('#voice-btn').click();
  await page.waitForFunction(() => document.getElementById('voice-btn')?.getAttribute('aria-pressed') === 'true');
  await page.waitForFunction(() => Reflect.get(window, '__voiceProbe').chunks > 5);
  await page.locator('#voice-btn').click();
  await page.waitForFunction(() => (document.getElementById('chat-input') as HTMLInputElement)?.value === '今天天气怎么样', undefined, { timeout: 20000 });
  assert.equal(asrCalls.length, 1);
  const constraints = await page.evaluate(() => Reflect.get(window, '__voiceProbe').audioConstraints) as Array<{ audio?: { channelCount?: number } }>;
  assert.equal(constraints[0]?.audio?.channelCount, 1);
  const wav = Buffer.from(asrCalls[0], 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt16LE(34), 16);
});

test('麦克风无权限降级手动转写小浮层并走同一发送链路', browserTestOptions, async context => {
  const chatCalls: Array<Record<string, unknown>> = [];
  const cloud = createWorkbenchMockCloud({
    streamChat: async function* (input) {
      chatCalls.push(input as unknown as Record<string, unknown>);
      yield { event: 'message', data: sandboxFrame([sayMessage('好的', true)]) };
    },
  });
  const xml = '<view width="100%" height="100%"><label text="语音降级" font-size="28" color="#00FF00" /></view>';
  const { page, runtime } = await launchWorkbench(context, xml, {}, undefined, { cloud, slug: 'demo-skill' });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };
  });
  await page.goto(runtime.url);
  await waitForWorkbench(page);
  await page.locator('#voice-btn').click();
  await page.locator('#voice-mock-row').waitFor({ state: 'visible' });
  await page.locator('#voice-mock-input').fill('手动转写的内容');
  await page.locator('#voice-mock-send').click();
  await waitUntil(() => chatCalls.length === 1);
  assert.equal(chatCalls[0].query, '手动转写的内容');
});
