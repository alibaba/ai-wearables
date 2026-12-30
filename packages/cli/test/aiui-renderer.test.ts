/**
 * @date 2026-12-01
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { InvalidArgumentError } from 'commander';
import type { Browser, LaunchOptions, Page, Request, Response } from 'playwright-core';

import type { AiuiSource } from '../src/aiui/source.js';
import type { AiuiRuntimeBridge, AiuiRuntimeHandle } from '../src/aiui/runtime.js';
import { createWorkbenchFailureError } from '../src/aiui/renderer.js';
import { resolveWaftAssetPath } from '../src/aiui/waft-assets.js';
import { launchAiuiBrowser, resolveBrowserLaunchTargets } from '../src/aiui/browser.js';
import { PortalError } from '../src/client.js';

type Render = (source: AiuiSource, options: { browserPath?: string; signal?: AbortSignal }) => Promise<{
  png: Uint8Array;
  engine: { version: string; wasmSha256: string; browserVersion: string };
  warnings: string[];
}>;
type Factory = (dependencies: {
  startRuntime(): Promise<AiuiRuntimeHandle>;
  launchBrowser(options: LaunchOptions): Promise<Pick<Browser, 'newPage' | 'version' | 'close'>>;
}) => Render;

async function rendererFactory(): Promise<Factory> {
  const entry = new URL('../src/aiui/renderer.js', import.meta.url);
  const exports = await import(entry.href).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ERR_MODULE_NOT_FOUND') return {};
    throw error;
  });
  assert.equal(typeof exports.renderAiui, 'function', 'Task3 must expose renderAiui');
  assert.equal(typeof exports.createAiuiRenderer, 'function', 'Task3 must expose the minimal dependency factory');
  return exports.createAiuiRenderer;
}

function previewSource(xml = '<view><label text="{{title}}" /></view>'): AiuiSource {
  const dataSource = { title: '杭州', ticket: 'secret-preview-ticket' };
  const dataText = JSON.stringify(dataSource);
  return {
    xml, dataSource, uri: 'waft://lite/dsl/cli-preview/unit',
    xmlSha256: createHash('sha256').update(xml).digest('hex'),
    dataSha256: createHash('sha256').update(dataText).digest('hex'),
  };
}

// 完整 IHDR 固定为 640×290；浏览器集成用真实 PNG，单测只负责解码边界。
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d494844520000028000000122080600000000000000', 'hex');
const pngUrl = `data:image/png;base64,${pngHeader.toString('base64')}`;

function browserHarness() {
  const events: string[] = [];
  const requests = new Map<string, (request: Request | Response) => void>();
  const requestTokens = new Map<string, Request>();
  const calls: unknown[][] = [];
  let offset: unknown = 137;
  let frames = 0;
  let waitNumber = 0;
  let evaluateNumber = 0;
  let closed = false;
  let ready = false;
  let browserCloses = 0;
  let runtimeCloses = 0;
  let png = pngUrl;
  let unstable = false;
  let onWait: ((ordinal: number) => void | Promise<void>) | undefined;
  let onFrame: ((ordinal: number) => void) | undefined;
  let onEvaluate: ((ordinal: number) => void) | undefined;
  let rejectClosed: (() => void) | undefined;
  const state: AiuiRuntimeBridge = {
    moduleReady: false, appReady: false, homeReady: false,
    error: null, rendered: true, renderError: 'boot failure', logs: ['boot-only-warning'],
    module: {
      ccall(name: string, returnType: unknown, argumentTypes: unknown, argumentsReceived: unknown[]) {
        if (name === 'wasm_test_open_dsl') {
          assert.equal(ready, true, 'do not inject before all three readiness gates');
          assert.equal(state.rendered, false);
          assert.equal(state.renderError, null);
          assert.deepEqual(Array.from(state.logs), [], 'boot diagnostics must not belong to this render');
          calls.push([name, returnType, Array.from(argumentTypes as string[]), Array.from(argumentsReceived)]);
          events.push('inject');
        } else {
          assert.equal(name, 'wasm_get_content_offset_y');
          assert.equal(state.rendered, true, 'stationary home screen is not a rendered DSL');
          return offset;
        }
      },
    } as AiuiRuntimeBridge['module'],
  };
  class Canvas {
    width = 640;
    height = 480;
    getContext() {
      return {
        getImageData(x: number, y: number, width: number, height: number) {
          assert.deepEqual([x, y, width, height], [0, Math.max(0, Math.min(offset as number, 190)), 640, 290]);
          return { pixels: true };
        },
        putImageData() {},
      };
    }
    toDataURL(mime: string) {
      assert.equal(mime, 'image/png');
      assert.deepEqual([this.width, this.height], [640, 290]);
      frames += 1;
      events.push('frame');
      onFrame?.(frames);
      return unstable ? `${png}${frames}` : png;
    }
  }
  const canvas = new Canvas();
  const context = vm.createContext({
    window: { __aiui: state }, HTMLCanvasElement: Canvas,
    document: { getElementById: () => canvas, createElement: () => new Canvas() },
    setTimeout, clearTimeout,
  });
  const execute = (callback: Function | string, argument?: unknown) => {
    context.argument = argument;
    const script = typeof callback === 'string' ? callback : `(${callback.toString()})(argument)`;
    return vm.runInContext(script, context);
  };
  const page = {
    on(name: string, callback: (request: Request | Response) => void) { requests.set(name, callback); },
    async goto(url: string) { assert.equal(url, 'http://127.0.0.1:12345/preview/unit/runtime.html'); events.push('goto'); },
    async waitForFunction(callback: Function | string, argument: unknown, options: { timeout: number }) {
      waitNumber += 1;
      assert.equal(options.timeout, waitNumber === 1 ? 60000 : 10000);
      events.push(waitNumber === 1 ? 'ready' : 'render');
      if (onWait) await onWait(waitNumber);
      else if (waitNumber === 1) {
        state.moduleReady = state.appReady = state.homeReady = ready = true;
      } else state.rendered = true;
      if (closed) throw new Error('Target closed');
      assert.ok(execute(callback, argument), 'wait must observe the corresponding error/success gate');
    },
    async evaluate(callback: Function | string, argument?: unknown) {
      evaluateNumber += 1;
      onEvaluate?.(evaluateNumber);
      if (closed) throw new Error('Target closed');
      return execute(callback, argument);
    },
    async waitForTimeout(duration: number) { assert.equal(duration, 100); },
  } as unknown as Page;
  const browser = {
    async newPage(options: unknown) {
      assert.deepEqual(options, { viewport: { width: 640, height: 480 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
      return page;
    },
    version() { return 'Chrome/unit'; },
    async close() { browserCloses += 1; closed = true; events.push('browser-close'); rejectClosed?.(); },
  };
  const dependencies = {
    async startRuntime() {
      events.push('runtime');
      return { url: 'http://127.0.0.1:12345/preview/unit/runtime.html', async close() { runtimeCloses += 1; events.push('runtime-close'); } };
    },
    async launchBrowser(options: LaunchOptions) {
      assert.equal(options.headless, true);
      assert.equal(options.chromiumSandbox, true);
      assert.equal(options.args, undefined);
      assert.equal(options.channel, options.executablePath ? undefined : 'chrome');
      events.push('launch');
      return browser;
    },
  };
  return {
    dependencies, browser, state, events, calls,
    get frames() { return frames; },
    get browserCloses() { return browserCloses; },
    get runtimeCloses() { return runtimeCloses; },
    setOffset(value: unknown) { offset = value; },
    setPng(value: string) { png = value; },
    setUnstable() { unstable = true; },
    setWait(callback: typeof onWait) { onWait = callback; },
    setFrame(callback: typeof onFrame) { onFrame = callback; },
    setEvaluate(callback: typeof onEvaluate) { onEvaluate = callback; },
    markReady() { state.moduleReady = state.appReady = state.homeReady = ready = true; },
    waitUntilClosed() { return new Promise<void>(resolve => { rejectClosed = resolve; }); },
    emit(name: string, target: string | Request, status = 200): Request {
      const request = typeof target !== 'string' ? target : name !== 'request' && requestTokens.has(target)
        ? requestTokens.get(target)! : { url: () => target, resourceType: () => 'fetch' } as Request;
      requestTokens.set(request.url(), request);
      requests.get(name)?.(name === 'response' ? { request: () => request, status: () => status } as Response : request);
      return request;
    },
  };
}

function codeIs(expected: string) {
  return (error: unknown) => error instanceof PortalError && error.code === expected;
}

function assertClosed(harness: ReturnType<typeof browserHarness>) {
  assert.equal(harness.browserCloses, 1);
  assert.equal(harness.runtimeCloses, 1);
  assert.deepEqual(harness.events.slice(-2), ['browser-close', 'runtime-close']);
}

test('三门槛后单次原样注入，本次成功后两帧稳定，返回真实SDK元信息', async () => {
  const factory = await rendererFactory();
  const harness = browserHarness();
  const render = factory(harness.dependencies);
  const source = previewSource();
  const result = await render(source, { browserPath: '/custom/Chrome' });
  assert.deepEqual(harness.events.slice(0, 7), ['runtime', 'launch', 'goto', 'ready', 'inject', 'render', 'frame']);
  assert.equal(harness.calls.length, 1);
  assert.deepEqual(harness.calls[0], ['wasm_test_open_dsl', null, ['string', 'string', 'string'], [source.xml, JSON.stringify(source.dataSource), source.uri]]);
  assert.equal(harness.frames, 2);
  assert.deepEqual(Buffer.from(result.png), pngHeader);
  const build = JSON.parse(await readFile(resolveWaftAssetPath('dist/build-info.json'), 'utf8'));
  const wasm = await readFile(resolveWaftAssetPath('dist/waft-lite-wasm.wasm'));
  const wasmSha256 = createHash('sha256').update(wasm).digest('hex');
  assert.deepEqual(result.engine, { version: build.version, wasmSha256, browserVersion: 'Chrome/unit' });
  assert.equal(wasmSha256.slice(0, 12), build.wasmSha256);
  assert.deepEqual(result.warnings, []);
  assertClosed(harness);
});

for (const phase of ['ready', 'render'] as const) {
  for (const failure of ['error', 'timeout'] as const) {
    test(`${phase}阶段${failure}必须拒绝，不读取桌面截图且释放资源`, async () => {
      const factory = await rendererFactory();
      const harness = browserHarness();
      harness.setWait(ordinal => {
        if (ordinal === 1 && phase === 'render') { harness.markReady(); return; }
        if (failure === 'timeout') throw Object.assign(new Error('do not echo secret input'), { name: 'TimeoutError' });
        if (phase === 'ready') harness.state.error = 'secret-preview-ticket <view>internal payload</view>';
        else harness.state.renderError = 'DSL render failed secret-preview-ticket';
      });
      const expected = failure === 'timeout' ? 'AIUI_RENDER_TIMEOUT' : 'AIUI_RENDER_FAILED';
      await assert.rejects(factory(harness.dependencies)(previewSource(), {}), (error: unknown) => {
        assert.ok(codeIs(expected)(error));
        assert.equal(String(error).includes('secret-preview-ticket'), false);
        return true;
      });
      assert.equal(harness.frames, 0);
      assert.equal(harness.calls.length, phase === 'ready' ? 0 : 1);
      assertClosed(harness);
    });
  }
}

test('浏览器启动失败可操作地归类，runtime仍释放', async () => {
  const factory = await rendererFactory();
  const harness = browserHarness();
  harness.dependencies.launchBrowser = async () => { throw new Error('missing executable'); };
  await assert.rejects(factory(harness.dependencies)(previewSource(), {}), (error: unknown) => {
    assert.ok(codeIs('AIUI_BROWSER_UNAVAILABLE')(error));
    assert.match(String(error), /Chrome|browser-path/);
    return true;
  });
  assert.equal(harness.browserCloses, 0);
  assert.equal(harness.runtimeCloses, 1);
});

for (const stage of ['before', 'runtime', 'launch', 'ready', 'render', 'capture'] as const) {
  test(`abort ${stage} 阶段拒绝并关闭所有已获得资源，不遗留监听`, async () => {
    const factory = await rendererFactory();
    const harness = browserHarness();
    const controller = new AbortController();
    if (stage === 'before') controller.abort();
    if (stage === 'runtime') {
      const startRuntime = harness.dependencies.startRuntime;
      harness.dependencies.startRuntime = async () => { const runtime = await startRuntime(); controller.abort(); return runtime; };
    }
    if (stage === 'launch') {
      const launchBrowser = harness.dependencies.launchBrowser;
      harness.dependencies.launchBrowser = async options => { controller.abort(); return launchBrowser(options); };
    }
    if (stage === 'ready' || stage === 'render') {
      harness.setWait(async ordinal => {
        if (ordinal === 1 && stage === 'render') { harness.markReady(); return; }
        const closing = harness.waitUntilClosed();
        controller.abort();
        await closing;
      });
    }
    if (stage === 'capture') harness.setFrame(() => controller.abort());
    await assert.rejects(factory(harness.dependencies)(previewSource(), { signal: controller.signal }), codeIs('PREVIEW_CANCELLED'));
    assert.equal(harness.runtimeCloses, stage === 'before' ? 0 : 1);
    assert.equal(harness.browserCloses, stage === 'before' || stage === 'runtime' ? 0 : 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
}

test('内容偏移必须为finite number，合法偏移按画布边界裁切', async () => {
  const factory = await rendererFactory();
  for (const offset of ['142', NaN, Infinity, undefined]) {
    const harness = browserHarness();
    harness.setOffset(offset);
    await assert.rejects(factory(harness.dependencies)(previewSource(), {}), codeIs('AIUI_RENDER_FAILED'));
    assert.equal(harness.frames, 0);
    assertClosed(harness);
  }
  for (const offset of [-10, 999]) {
    const harness = browserHarness();
    harness.setOffset(offset);
    await factory(harness.dependencies)(previewSource(), {});
    assertClosed(harness);
  }
});

test('PNG signature、IHDR及640×290尺寸均校验', async () => {
  const factory = await rendererFactory();
  const wrongSize = Buffer.from(pngHeader);
  wrongSize.writeUInt32BE(480, 20);
  const wrongChunk = Buffer.from(pngHeader);
  wrongChunk.write('IDAT', 12);
  const forgedChunk = Buffer.from(pngHeader);
  Buffer.from([0xc9, 0xc8, 0xc4, 0xd2]).copy(forgedChunk, 12);
  for (const png of ['data:image/jpeg;base64,AAAA', 'data:image/png;base64,AAAA', `data:image/png;base64,${wrongSize.toString('base64')}`, `data:image/png;base64,${wrongChunk.toString('base64')}`, `data:image/png;base64,${forgedChunk.toString('base64')}`]) {
    const harness = browserHarness();
    harness.setPng(png);
    await assert.rejects(factory(harness.dependencies)(previewSource(), {}), codeIs('AIUI_RENDER_FAILED'));
    assertClosed(harness);
  }
});

test('成功门槛后任一帧或最后状态出现内核失败，不能返回成功', async () => {
  const factory = await rendererFactory();
  for (const field of ['error', 'renderError'] as const) {
    const harness = browserHarness();
    harness.setFrame(ordinal => { if (ordinal === 2) harness.state[field] = 'late failure'; });
    await assert.rejects(factory(harness.dependencies)(previewSource(), {}), codeIs('AIUI_RENDER_FAILED'));
    assertClosed(harness);
  }
  const harness = browserHarness();
  harness.browser.version = () => { harness.state.renderError = 'failed after final frame'; return 'Chrome/unit'; };
  await assert.rejects(factory(harness.dependencies)(previewSource(), {}), codeIs('AIUI_RENDER_FAILED'));
  assertClosed(harness);
});

test('动态帧最多观察2秒，返回最后帧并给瞬时帧警告', async () => {
  const factory = await rendererFactory();
  const harness = browserHarness();
  harness.setUnstable();
  const result = await factory(harness.dependencies)(previewSource(), {});
  assert.equal(harness.frames, 20);
  assert.match(result.warnings.join(), /动态页面截图为瞬时帧/);
  assertClosed(harness);
});

test('图片失败/未完成与内核警告只返回类别，不泄露URL query及诊断载荷', async () => {
  const factory = await rendererFactory();
  const harness = browserHarness();
  harness.setFrame(ordinal => {
    if (ordinal !== 1) return;
    const failed = 'https://images.invalid/a.png?ticket=secret-preview-ticket';
    const pending = 'http://127.0.0.1:12345/preview/unit/fixture.png?credential=secret-preview-ticket';
    harness.emit('request', failed);
    harness.emit('response', failed, 403);
    harness.emit('requestfailed', failed);
    harness.emit('request', pending);
    harness.state.logs.push('[Warn] image load failed ticket=secret-preview-ticket', '[Warn] secret business payload');
  });
  const result = await factory(harness.dependencies)(previewSource(), {});
  const warnings = result.warnings.join();
  assert.match(warnings, /图片.*失败/);
  assert.match(warnings, /图片.*未完成/);
  assert.equal(warnings.includes('secret-preview-ticket'), false);
  assert.equal(warnings.includes('images.invalid'), false);
  assert.equal(warnings.includes('secret business'), false);
  assertClosed(harness);
});

test('metadata阶段图片请求结束仍保留截图时未完成警告，迟到失败也保留', async () => {
  const factory = await rendererFactory();
  for (const completion of ['requestfinished', 'requestfailed'] as const) {
    const harness = browserHarness();
    const imageUrl = 'https://images.invalid/late.png?ticket=secret-preview-ticket';
    harness.setFrame(ordinal => {
      if (ordinal === 1) harness.emit('request', imageUrl);
    });
    harness.browser.version = () => {
      assert.equal(harness.frames, 2);
      harness.emit(completion, imageUrl);
      return 'Chrome/unit';
    };
    const result = await factory(harness.dependencies)(previewSource(), {});
    const expectedWarnings = ['图片请求未完成，截图可能不包含全部图片'];
    if (completion === 'requestfailed') {
      expectedWarnings.push('图片请求失败，视觉效果可能不完整（图源需允许 CORS 并支持内核格式）');
    }
    assert.deepEqual(result.warnings, expectedWarnings);
    assertClosed(harness);
  }
});

const blockedXml = [
  '<view><lifecycle-event on-load="waft://page/detail" /></view>',
  '<view><lifecycle-event on-show="&#x77;aft://page/detail" /></view>',
  '<view><lifecycle-event on-focus="&#119;aft://app/exit" /></view>',
  '<view><lifecycle-event on-load="data://update?k=1" /><lifecycle-event on-load="waft://page/detail" /></view>',
  '<view><lifecycle-event a:if="{{flag}}" on-load="{{actionUri}}" /></view>',
  '<view><lifecycle-event on-load="{{scheme}}://update?k=1" /></view>',
  '<view><lifecycle-event on-show="emit://event/next" /><event match="event://next" action="waft://page/detail" /></view>',
  '<view><recycle-view><event on-index-changed="waft://page/detail?id={{item.id}}" /></recycle-view></view>',
  '<view><gif on-completed="waft://page/detail" /></view>',
  '<view><page-meta auto-exit-ms="1" /></view>',
  '<view><page-meta auto-exit-ms="{{duration}}" /></view>',
  '<view><page-meta auto-exit-ms="unknown" /></view>',
];

test('自动回调导航/动态动作/emit链路与自动退页面在runtime前拒绝', async () => {
  const factory = await rendererFactory();
  for (const xml of blockedXml) {
    const harness = browserHarness();
    await assert.rejects(factory(harness.dependencies)(previewSource(xml), {}), InvalidArgumentError);
    assert.deepEqual(harness.events, [], 'input rejection must not boot SDK or Chrome');
  }
});

test('同一图源并发请求只完成一个，另一个仍必须报告未完成', async () => {
  const factory = await rendererFactory();
  const harness = browserHarness();
  harness.setFrame(ordinal => {
    if (ordinal !== 1) return;
    const imageUrl = 'https://images.invalid/shared.png?ticket=secret-preview-ticket';
    const completed = harness.emit('request', imageUrl);
    harness.emit('request', imageUrl);
    harness.emit('requestfinished', completed);
  });
  const result = await factory(harness.dependencies)(previewSource(), {});
  assert.match(result.warnings.join(), /图片.*未完成/);
  assertClosed(harness);
});

test('清理失败不得覆盖已确定的失败/中断code，仍尝试关闭runtime', async () => {
  const factory = await rendererFactory();
  for (const abort of [false, true]) {
    const harness = browserHarness();
    const controller = new AbortController();
    const close = harness.browser.close;
    harness.browser.close = async () => { await close(); throw new Error('cleanup rejected'); };
    harness.setWait(() => {
      if (abort) controller.abort();
      else harness.state.error = 'kernel abort';
    });
    await assert.rejects(factory(harness.dependencies)(previewSource(), { signal: controller.signal }), codeIs(abort ? 'PREVIEW_CANCELLED' : 'AIUI_RENDER_FAILED'));
    assertClosed(harness);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
});

test('执行异常即使含PNG字样，也不能泄露诊断中的数据或query', async () => {
  const factory = await rendererFactory();
  const harness = browserHarness();
  harness.setWait(ordinal => {
    if (ordinal === 1) harness.markReady();
    else throw new Error('PNG decoder failed secret-preview-ticket https://images.invalid/x?ticket=secret-preview-ticket');
  });
  await assert.rejects(factory(harness.dependencies)(previewSource(), {}), (error: unknown) => {
    assert.ok(codeIs('AIUI_RENDER_FAILED')(error));
    assert.equal(String(error).includes('secret-preview-ticket'), false);
    return true;
  });
  assertClosed(harness);
});

test('不触发的按键、普通tick、内部更新绑定、注释PI与非namespace静态指令保留原文', async () => {
  const factory = await rendererFactory();
  const allowed = [
    '<view><key-event on-key-enter="waft://page/detail" /></view>',
    '<view><tick var="countdown" duration="30" refresh="minute" /></view>',
    '<view><page-meta auto-exit-ms="0" on-auto-exit="waft://app/exit" /></view>',
    '<view><page-meta auto-exit-ms="-1" /></view>',
    '<view><lifecycle-event on-load="data://update?name={{title}}&amp;url=waft://literal" /><lifecycle-event on-show="dataSource://update?name={{title}}" /></view>',
    '<view><recycle-view><event on-index-changed="dataSource://update?id={{item.id}}" /></recycle-view></view>',
    '<?preview on-load="waft://page/x"?><view><!-- <lifecycle-event on-show="waft://page/x"/> --><label text="literal > &quot; on-load=waft://page/x" /></view>',
    '<view><view a:for="{{items}}"><label a:if="{{item.visible}}" text="{{item.title}}" /></view></view>',
  ];
  for (const xml of allowed) {
    const harness = browserHarness();
    await factory(harness.dependencies)(previewSource(xml), {});
    assert.equal((harness.calls[0][3] as string[])[0], xml);
    assertClosed(harness);
  }
});

test('createWorkbenchFailureError 区分 oom/isolation/boot/render/timeout 并保留有界脱敏诊断', () => {
  const oom = createWorkbenchFailureError('oom', [
    '[E] 1', '[E] 2', '[E] 3', '[E] 4',
    '[E] Out of memory url=https://cdn.example.com/a.png?ticket=secret-1 token=secret-2',
    '[E] lv_realloc: failed to allocate memory',
  ]);
  assert.equal(oom.code, 'AIUI_RENDER_FAILED');
  assert.match(oom.message, /内存不足/);
  const details = oom.details as { reason: string; diagnostics: string[] };
  assert.equal(details.reason, 'oom');
  assert.equal(details.diagnostics.length, 5);
  assert.equal(details.diagnostics.some(line => line.includes('secret-1') || line.includes('secret-2')), false);
  assert.ok(details.diagnostics.some(line => line.includes('[已隐藏]')));

  assert.match(createWorkbenchFailureError('isolation').message, /跨源隔离/);
  assert.match(createWorkbenchFailureError('boot').message, /启动失败/);
  assert.match(createWorkbenchFailureError('render').message, /XML/);
  assert.equal(createWorkbenchFailureError('boot-timeout').code, 'AIUI_RENDER_TIMEOUT');
  assert.equal(createWorkbenchFailureError('render-timeout').code, 'AIUI_RENDER_TIMEOUT');
});

test('browser 发现按 --browser-path -> QIANWEN_DEVICE_CLI_BROWSER_PATH -> channel:chrome -> 系统路径回退', async () => {
  const env = { QIANWEN_DEVICE_CLI_BROWSER_PATH: '/env/chrome', PATH: '/usr/bin' };
  assert.deepEqual(
    resolveBrowserLaunchTargets('/flag/chrome', { platform: 'linux', env, isExecutable: () => true }),
    [{ source: 'flag', executablePath: '/flag/chrome' }],
  );
  assert.deepEqual(
    resolveBrowserLaunchTargets(undefined, { platform: 'linux', env, isExecutable: () => true }),
    [{ source: 'env', executablePath: '/env/chrome' }],
  );

  const targets = resolveBrowserLaunchTargets(undefined, {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: file => file === '/usr/bin/chromium' || file === '/usr/bin/msedge',
  });
  assert.deepEqual(targets, [
    { source: 'channel', channel: 'chrome' },
    { source: 'system', executablePath: '/usr/bin/chromium' },
    { source: 'system', executablePath: '/usr/bin/msedge' },
  ]);

  const attempted: LaunchOptions[] = [];
  const launched = await launchAiuiBrowser(async options => {
    attempted.push(options);
    if (options.channel === 'chrome') throw new Error('chrome channel missing');
    return { picked: options.executablePath };
  }, {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    isExecutable: file => file === '/usr/bin/chromium',
  });
  assert.deepEqual(launched, { picked: '/usr/bin/chromium' });
  assert.equal(attempted.length, 2);
  assert.equal(attempted[0].channel, 'chrome');
  assert.equal(attempted[1].executablePath, '/usr/bin/chromium');
});
