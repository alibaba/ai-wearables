/**
 * @date 2026-12-01
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { InvalidArgumentError } from 'commander';
import type { Browser, LaunchOptions, Page, Request } from 'playwright-core';

import { PortalError } from '../client.js';
import { launchAiuiBrowser } from './browser.js';
import type { AiuiSource } from './source.js';
import type { AiuiRuntimeBridge, AiuiRuntimeHandle, ImageActivity } from './runtime.js';
import { resolveWaftAssetPath } from './waft-assets.js';
import type { WorkbenchError } from './workbench-types.js';

export interface RenderedAiui {
  png: Uint8Array;
  engine: { version: string; wasmSha256: string; browserVersion: string };
  warnings: string[];
}

export interface RenderAiuiOptions {
  browserPath?: string;
  signal?: AbortSignal;
}

export type AiuiRenderer = (source: AiuiSource, options: RenderAiuiOptions) => Promise<RenderedAiui>;

interface RendererDependencies {
  startRuntime(): Promise<AiuiRuntimeHandle>;
  launchBrowser(options: LaunchOptions): Promise<Pick<Browser, 'newPage' | 'version' | 'close'>>;
}

type RenderState = Pick<AiuiRuntimeBridge, 'error' | 'renderError' | 'rendered' | 'logs'>;
type RenderPhase = 'runtime' | 'launch' | 'ready' | 'render' | 'capture' | 'metadata';

/** 创建单次静态渲染器；仅运行时宿主与浏览器启动边界可替换。 */
export function createAiuiRenderer(dependencies: Partial<RendererDependencies> = {}): AiuiRenderer {
  const startRuntime = dependencies.startRuntime ?? (async () => {
    const { startAiuiRuntime } = await import('./runtime.js');
    return startAiuiRuntime();
  });
  const launchBrowser = dependencies.launchBrowser ?? (async (options: LaunchOptions) => {
    const { chromium } = await import('playwright-core');
    return chromium.launch(options);
  });

  return async (source, options) => {
    validateStaticPreview(source.xml);
    checkCancelled(options.signal);
    let runtime: AiuiRuntimeHandle | undefined;
    let browser: Awaited<ReturnType<RendererDependencies['launchBrowser']>> | undefined;
    let browserClosing: Promise<void> | undefined;
    let phase: RenderPhase = 'runtime';
    let renderFailed = false;
    const closeBrowser = (): Promise<void> => {
      if (!browser) return Promise.resolve();
      browserClosing ??= browser.close();
      return browserClosing;
    };
    const cancel = (): void => { void closeBrowser().catch(() => {}); };
    try {
      runtime = await startRuntime();
      checkCancelled(options.signal);
      phase = 'launch';
      browser = await launchAiuiBrowser(launchBrowser, {
        browserPath: options.browserPath,
        signal: options.signal,
      });
      // 不 race launch：即使启动途中中断，也先接住迟到实例再由 finally 关闭。
      options.signal?.addEventListener('abort', cancel, { once: true });
      checkCancelled(options.signal);
      phase = 'ready';
      const page = await browser.newPage({
        viewport: { width: 640, height: 480 }, deviceScaleFactor: 1, serviceWorkers: 'block',
      });
      const imageWarnings = observeImageRequests(page, runtime.url);
      await page.goto(runtime.url);
      await page.waitForFunction(() => {
        const state = window.__aiui;
        return state?.error || (state?.moduleReady && state.appReady && state.homeReady);
      }, undefined, { timeout: 60000 });
      checkCancelled(options.signal);
      const readyState = await page.evaluate(readRenderState);
      checkRenderState(readyState, phase);

      phase = 'render';
      await page.evaluate(({ xml, dataSource, uri }) => {
        const state = window.__aiui;
        if (state.error || !state.module) throw new Error('AIUI module unavailable');
        state.logs.length = 0;
        state.rendered = false;
        state.renderError = null;
        const dataText = JSON.stringify(dataSource);
        state.module.ccall('wasm_test_open_dsl', null, ['string', 'string', 'string'], [xml, dataText, uri]);
      }, source);
      await page.waitForFunction(() => {
        const state = window.__aiui;
        return state.error || state.renderError || state.rendered;
      }, undefined, { timeout: 10000 });
      checkCancelled(options.signal);
      const renderedState = await page.evaluate(readRenderState);
      checkRenderState(renderedState, phase);
      if (!renderedState.rendered) throw new PortalError('AIUI_RENDER_FAILED', 'AIUI 未确认本次 DSL 渲染成功');

      phase = 'capture';
      let lastFrame = '';
      let stable = false;
      const warnings = new Set<string>();
      const deadline = Date.now() + 2000;
      for (let sample = 0; sample < 20; sample += 1) {
        await page.waitForTimeout(100);
        checkCancelled(options.signal);
        const frame = await page.evaluate(captureContentFrame);
        checkCancelled(options.signal);
        if (frame === lastFrame) {
          stable = true;
          break;
        }
        lastFrame = frame;
        if (Date.now() >= deadline) break;
      }
      if (!stable) warnings.add('动态页面截图为瞬时帧');
      const png = decodeContentPng(lastFrame);
      const capturedImageWarnings = imageWarnings();
      phase = 'metadata';
      const sdk = await readAiuiEngineMetadata();
      const browserVersion = browser.version();
      checkCancelled(options.signal);
      // 覆盖成功日志之后、落屏期间以及最后截图之后的迟到失败。
      const finalState = await page.evaluate(readRenderState);
      checkRenderState(finalState, 'capture');
      checkCancelled(options.signal);
      for (const warning of capturedImageWarnings) warnings.add(warning);
      for (const warning of imageWarnings()) warnings.add(warning);
      for (const log of finalState.logs) {
        if (/image|png|jpe?g|gif|texture|resource.*load/i.test(log)) warnings.add('图片资源内核诊断：视觉效果可能不完整');
        else warnings.add('内核产生渲染诊断，静态预览效果可能不完整');
      }
      return { png, engine: { ...sdk, browserVersion }, warnings: Array.from(warnings) };
    } catch (error: unknown) {
      renderFailed = true;
      checkCancelled(options.signal);
      if (error instanceof PortalError) throw error;
      if (phase === 'launch') {
        throw new PortalError('AIUI_BROWSER_UNAVAILABLE', '无法启动本机 Chrome/Chromium/Edge；请安装浏览器，或用 --browser-path / QIANWEN_DEVICE_CLI_BROWSER_PATH 指定已有浏览器');
      }
      if ((phase === 'ready' || phase === 'render') && error instanceof Error && error.name === 'TimeoutError') {
        throw new PortalError('AIUI_RENDER_TIMEOUT', `AIUI ${phase === 'ready' ? '内核就绪' : '本次渲染'}超时`);
      }
      // SDK/Playwright 异常可含 XML、数据或 URL；只公开阶段和诊断类别。
      const safeDiagnoses = new Set([
        '内容区偏移无效', 'AIUI 画布尺寸无效', 'AIUI 画布不可读取', 'PNG 编码无效',
        'PNG signature/IHDR 或 640×290 尺寸无效', 'SDK build-info version / wasm hash stamp 校验失败',
      ]);
      const diagnosis = error instanceof Error && safeDiagnoses.has(error.message)
        ? error.message : '内核或浏览器执行异常';
      throw new PortalError('AIUI_RENDER_FAILED', `AIUI ${phase} 失败：${diagnosis}`);
    } finally {
      options.signal?.removeEventListener('abort', cancel);
      let cleanupFailed = false;
      try { await closeBrowser(); } catch { cleanupFailed = true; }
      try { await runtime?.close(); } catch { cleanupFailed = true; }
      // 保留原失败码；正常渲染却清理失败也不能冒充完整成功。
      if (!renderFailed) {
        checkCancelled(options.signal);
        if (cleanupFailed) throw new PortalError('AIUI_RENDER_FAILED', 'AIUI 预览资源清理失败');
      }
    }
  };
}

/** 用真实 WASM 与本机安全沙箱 Chrome 生成一次 640×290 内容区 PNG。 */
export const renderAiui: AiuiRenderer = createAiuiRenderer();

const MAX_WORKBENCH_DIAGNOSTICS = 5;

function sanitizeDiagnosticLine(text: string): string {
  return text
    .slice(0, 2400)
    .replace(/([a-z][\w+.-]*:\/\/[^\s<>"'?]+)\?[^\s<>"']*/gi, '$1?[已隐藏]')
    .replace(/\b(ticket|cookie|authorization|password|token|secret|signature|verifier)\s*[:=]\s*[^\s&,;]+/gi, '$1=[已隐藏]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/** 将工作台失败原因与有界脱敏诊断转换为标准 PortalError。 */
export function createWorkbenchFailureError(
  error: WorkbenchError | undefined,
  diagnostics?: unknown,
  imageDiagnostics: Array<{ code: string; host?: string }> = [],
): PortalError {
  const items: string[] = [];
  if (Array.isArray(diagnostics)) {
    for (const entry of diagnostics) {
      if (typeof entry === 'string') {
        const clean = sanitizeDiagnosticLine(entry);
        if (clean && !items.includes(clean)) items.push(clean);
      }
    }
  }
  for (const item of imageDiagnostics) {
    if (item.code && item.code !== 'IMAGE_LOADED') {
      const clean = sanitizeDiagnosticLine(item.host ? `${item.code}: ${item.host}` : item.code);
      if (clean && !items.includes(clean)) items.push(clean);
    }
  }
  const bounded = items.slice(-MAX_WORKBENCH_DIAGNOSTICS);
  const details = error || bounded.length > 0
    ? {
        ...(error ? { reason: error } : {}),
        ...(bounded.length > 0 ? { diagnostics: bounded } : {}),
      }
    : undefined;

  if (error === 'boot-timeout') {
    return new PortalError('AIUI_RENDER_TIMEOUT', '等待 Waft-Lite 模拟器启动超时', details);
  }
  if (error === 'render-timeout') {
    return new PortalError('AIUI_RENDER_TIMEOUT', '等待本次工作台渲染超时', details);
  }
  if (error === 'oom') {
    return new PortalError('AIUI_RENDER_FAILED', '模拟器内存不足（多张大图或 GIF 累积解码导致），请减小素材尺寸或数量后重试', details);
  }
  if (error === 'isolation') {
    return new PortalError('AIUI_RENDER_FAILED', '当前页面未启用跨源隔离（COOP/COEP），无法启动 Waft-Lite 模拟器', details);
  }
  if (error === 'boot') {
    return new PortalError('AIUI_RENDER_FAILED', 'Waft-Lite 模拟器启动失败，请检查内核诊断或重试', details);
  }
  if (error === 'render') {
    return new PortalError('AIUI_RENDER_FAILED', '内核未能渲染当前模板，请检查 XML 语法与数据结构', details);
  }
  if (error === 'source') {
    return new PortalError('AIUI_RENDER_FAILED', '读取本地预览源文件失败', details);
  }
  return new PortalError('AIUI_RENDER_FAILED', '工作台未能确认本次渲染', details);
}

export interface CaptureWorkbenchDependencies {
  launchBrowser?: (options: LaunchOptions) => Promise<Pick<Browser, 'newPage' | 'version' | 'close'>>;
}

/** Paints the pinned initial revision from the same workbench that a person can open. */
export async function captureAiuiWorkbench(
  url: string,
  { signal, browserPath }: RenderAiuiOptions,
  dependencies: CaptureWorkbenchDependencies = {},
): Promise<RenderedAiui & { sourceRevision: number }> {
  checkCancelled(signal);
  const launchBrowser = dependencies.launchBrowser ?? (async (options: LaunchOptions) => {
    const { chromium } = await import('playwright-core');
    return chromium.launch(options);
  });
  let browser: Pick<Browser, 'newPage' | 'version' | 'close'> | undefined;
  let closing: Promise<void> | undefined;
  const close = () => browser ? closing ??= browser.close() : Promise.resolve();
  const abort = () => { void close().catch(() => {}); };
  try {
    browser = await launchAiuiBrowser(launchBrowser, { browserPath, signal });
    signal?.addEventListener('abort', abort, { once: true });
    checkCancelled(signal);
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    const stateUrl = new URL('api/state', url);
    const captureUrl = new URL(url);
    captureUrl.searchParams.set('capture', '1');
    await page.goto(captureUrl.href);
    await page.waitForFunction(() => {
      const stage = window.__aiuiWorkbench?.stage;
      return stage === 'ready' || stage === 'error';
    }, undefined, { timeout: 85000 });
    let changedAt = Date.now();
    const deadline = changedAt + 9000;
    let images: ImageActivity = { pending: 0, loaded: 0, failed: 0, gif: 0 };
    let imageDiagnostics: Array<{ code: string; host?: string }> = [];
    const stateSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(9500)]) : AbortSignal.timeout(9500);
    while (Date.now() < deadline) {
      checkCancelled(signal);
      if (await page.evaluate(() => window.__aiuiWorkbench.stage === 'error')) break;
      const response = await fetch(stateUrl, { signal: stateSignal });
      if (!response.ok) throw new Error('工作台状态不可访问');
      const state = await response.json() as { images: ImageActivity; diagnostics?: Array<{ code: string; host?: string }> };
      if (Array.isArray(state.diagnostics)) imageDiagnostics = state.diagnostics;
      if (images.loaded !== state.images.loaded || images.failed !== state.images.failed || state.images.pending) changedAt = Date.now();
      images = state.images;
      // Dedicated WASM workers can be absent from Playwright's page network stream.
      if (!images.pending && Date.now() - changedAt >= 500) break;
      await page.waitForTimeout(100);
    }
    const visual = await page.evaluate(() => {
      const bridge = window.__aiuiWorkbench;
      const diagnostics = Array.isArray(bridge.diagnostics) ? bridge.diagnostics.slice(-5) : [];
      if (bridge.stage !== 'ready') return { error: bridge.error, diagnostics };
      return { png: bridge.capture(), revision: bridge.revision, imageIssue: bridge.imageIssue, diagnostics };
    });
    if (!visual.png) {
      throw createWorkbenchFailureError(visual.error, visual.diagnostics, imageDiagnostics);
    }
    const warnings: string[] = [];
    if (images.pending) warnings.push('有图片在截图时尚未加载完毕');
    if (images.failed) warnings.push('有外链图片未通过本地代理，请查看工作台的图片加载日志');
    if (visual.imageIssue) warnings.push('内核报告图片渲染异常，请查看工作台日志');
    if (images.gif) warnings.push('GIF 截图为瞬时帧，完整动画请在工作台查看');
    const png = decodeContentPng(visual.png);
    const sdk = await readAiuiEngineMetadata();
    checkCancelled(signal);
    const postCheck = await page.evaluate(() => {
      const bridge = window.__aiuiWorkbench;
      if (bridge.stage !== 'error') return undefined;
      return { error: bridge.error, diagnostics: Array.isArray(bridge.diagnostics) ? bridge.diagnostics.slice(-5) : [] };
    });
    if (postCheck) {
      throw createWorkbenchFailureError(postCheck.error, postCheck.diagnostics, imageDiagnostics);
    }
    return { png, sourceRevision: visual.revision, warnings, engine: { ...sdk, browserVersion: browser.version() } };
  } catch (error) {
    checkCancelled(signal);
    if (error instanceof PortalError) throw error;
    if (!browser) throw new PortalError('AIUI_BROWSER_UNAVAILABLE', '无法启动本机 Chrome/Chromium/Edge，可通过 --browser-path 或 QIANWEN_DEVICE_CLI_BROWSER_PATH 指定已有浏览器');
    if (error instanceof Error && error.name === 'TimeoutError') throw new PortalError('AIUI_RENDER_TIMEOUT', '等待工作台就绪超时');
    throw new PortalError('AIUI_RENDER_FAILED', '工作台截图失败，请检查内核和图源诊断');
  } finally {
    signal?.removeEventListener('abort', abort);
    await close().catch(() => {});
  }
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PortalError('PREVIEW_CANCELLED', 'AIUI 预览已中断');
}

function readRenderState(): RenderState {
  const state = window.__aiui;
  return { error: state.error, renderError: state.renderError, rendered: state.rendered, logs: state.logs.slice() };
}

function checkRenderState(state: RenderState, phase: RenderPhase): void {
  const failure = state.error || (phase !== 'ready' && state.renderError);
  if (!failure) return;
  const category = /xml|parse|root|tag|syntax/i.test(failure) ? 'XML 内核解析失败' : state.error ? '内核异常' : 'DSL 明确渲染失败';
  throw new PortalError('AIUI_RENDER_FAILED', `AIUI ${phase}：${category}`);
}

// 仅闭包内浏览器对象；Playwright 序列化时不得依赖 Node 侧辅助函数。
function captureContentFrame(): string {
  const state = window.__aiui;
  if (state.error || state.renderError || !state.rendered || !state.module) throw new Error('AIUI render failed');
  const canvas = document.getElementById('waft-canvas');
  if (!(canvas instanceof HTMLCanvasElement) || canvas.width < 640 || canvas.height < 290) {
    throw new Error('AIUI 画布尺寸无效');
  }
  const rawOffset = state.module.ccall('wasm_get_content_offset_y', 'number', [], []);
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) throw new Error('内容区偏移无效');
  const offsetY = Math.max(0, Math.min(rawOffset, canvas.height - 290));
  const cropped = document.createElement('canvas');
  cropped.width = 640;
  cropped.height = 290;
  const sourcePixels = canvas.getContext('2d');
  const targetPixels = cropped.getContext('2d');
  if (!sourcePixels || !targetPixels) throw new Error('AIUI 画布不可读取');
  const pixels = sourcePixels.getImageData(0, offsetY, 640, 290);
  targetPixels.putImageData(pixels, 0, 0);
  const png = cropped.toDataURL('image/png');
  if (state.error || state.renderError) throw new Error('AIUI render failed');
  return png;
}

function decodeContentPng(frame: string): Uint8Array {
  const encoded = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(frame);
  if (!encoded) throw new Error('PNG 编码无效');
  const png = Buffer.from(encoded[1], 'base64');
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  if (png.length < 33 || !png.subarray(0, 8).equals(signature)
    || png.readUInt32BE(8) !== 13 || !png.subarray(12, 16).equals(Buffer.from('IHDR'))
    || png.readUInt32BE(16) !== 640 || png.readUInt32BE(20) !== 290) {
    throw new Error('PNG signature/IHDR 或 640×290 尺寸无效');
  }
  return png;
}

/** 读取内核版本并校验 wasm hash stamp；渲染与 doctor 只读自检共用同一完整性口径。 */
export async function readAiuiEngineMetadata(): Promise<Pick<RenderedAiui['engine'], 'version' | 'wasmSha256'>> {
  const buildText = await readFile(resolveWaftAssetPath('dist/build-info.json'), 'utf8');
  const build: unknown = JSON.parse(buildText);
  const wasm = await readFile(resolveWaftAssetPath('dist/waft-lite-wasm.wasm'));
  const wasmSha256 = createHash('sha256').update(wasm).digest('hex');
  if (typeof build !== 'object' || build === null || !('version' in build) || typeof build.version !== 'string'
    || !build.version || !('wasmSha256' in build) || typeof build.wasmSha256 !== 'string'
    || !/^[a-f0-9]{12}$/.test(build.wasmSha256) || wasmSha256.slice(0, 12) !== build.wasmSha256) {
    throw new Error('SDK build-info version / wasm hash stamp 校验失败');
  }
  return { version: build.version, wasmSha256 };
}

function observeImageRequests(page: Page, runtimeUrl: string): () => string[] {
  const runtime = new URL(runtimeUrl);
  const sdkPaths = new Set([
    runtime.pathname, new URL('runtime.js', runtime).pathname, '/favicon.ico',
    ...['index.js', 'dist/waft-lite-wasm.js', 'dist/waft-lite-wasm.wasm', 'dist/waft-lite-wasm.data', 'dist/build-info.json']
      .map(asset => new URL(`waft/${asset}`, runtime).pathname),
  ]);
  const pending = new Set<Request>();
  let failed = false;
  const imageRequest = (request: Request): boolean => {
    if (request.resourceType() === 'image') return !request.url().endsWith('/favicon.ico');
    const url = new URL(request.url());
    return /^https?:$/.test(url.protocol) && !(url.origin === runtime.origin && sdkPaths.has(url.pathname));
  };
  page.on('request', request => { if (imageRequest(request)) pending.add(request); });
  page.on('requestfinished', request => { pending.delete(request); });
  page.on('requestfailed', request => {
    if (imageRequest(request)) failed = true;
    pending.delete(request);
  });
  page.on('response', response => { if (response.status() >= 400 && imageRequest(response.request())) failed = true; });
  return () => {
    const warnings: string[] = [];
    if (failed) warnings.push('图片请求失败，视觉效果可能不完整（图源需允许 CORS 并支持内核格式）');
    if (pending.size) warnings.push('图片请求未完成，截图可能不包含全部图片');
    return warnings;
  };
}

interface XmlTag {
  name: string;
  parent?: string;
  attributes: { name: string; value: string }[];
}

// 轻量 token 扫描而非严格 XML namespace parser；不修改传给内核的原文。
function* xmlTags(xml: string): Generator<XmlTag> {
  const parents: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    if (start < 0) return;
    const special = xml.startsWith('<!--', start) ? '-->' : xml.startsWith('<?', start) ? '?>'
      : xml.startsWith('<![CDATA[', start) ? ']]>' : undefined;
    if (special) {
      const end = xml.indexOf(special, start + 2);
      if (end < 0) return;
      cursor = end + special.length;
      continue;
    }
    let quote = '';
    let brackets = 0;
    let end = start + 1;
    for (; end < xml.length; end += 1) {
      const character = xml[end];
      if (quote) { if (character === quote) quote = ''; continue; }
      if (character === '"' || character === "'") { quote = character; continue; }
      if (xml.startsWith('<!', start)) {
        if (character === '[') brackets += 1;
        if (character === ']') brackets -= 1;
      }
      if (character === '>' && brackets === 0) break;
    }
    if (end >= xml.length) return;
    cursor = end + 1;
    const text = xml.slice(start + 1, end);
    const tagName = /^(\/)?([A-Za-z_][\w:.-]*)/.exec(text);
    if (!tagName) continue;
    if (tagName[1]) { parents.pop(); continue; }
    const attributes: XmlTag['attributes'] = [];
    const attribute = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    attribute.lastIndex = tagName[0].length;
    let match: RegExpExecArray | null;
    while ((match = attribute.exec(text)) !== null) {
      attributes.push({ name: match[1], value: match[2] ?? match[3] });
    }
    yield { name: tagName[2], parent: parents.at(-1), attributes };
    if (!/\/\s*$/.test(text)) parents.push(tagName[2]);
  }
}

function decodeAttribute(value: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&([^;\s]+);/g, (_, entity: string) => {
    if (entity in entities) return entities[entity];
    if (/^#(?:x[0-9a-f]+|\d+)$/i.test(entity)) {
      const numeric = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
      if (numeric > 0 && numeric <= 0x10ffff && !(numeric >= 0xd800 && numeric <= 0xdfff)) return String.fromCodePoint(numeric);
    }
    throw new InvalidArgumentError('自动回调属性含无法判定的 XML 实体，不支持静态预览');
  });
}

function validateStaticPreview(xml: string): void {
  for (const tag of xmlTags(xml)) {
    for (const attribute of tag.attributes) {
      if (tag.name === 'page-meta' && attribute.name === 'auto-exit-ms') {
        const value = decodeAttribute(attribute.value).trim();
        if (!/^-?\d+$/.test(value) || Number(value) > 0) {
          throw new InvalidArgumentError('静态预览不支持正值或动态 auto-exit-ms 自动退出页面');
        }
      }
      const automatic = (tag.name === 'lifecycle-event' && ['on-load', 'on-show', 'on-focus'].includes(attribute.name))
        || (['gif', 'frame-set'].includes(tag.name) && attribute.name === 'on-completed')
        || (tag.name === 'event' && ['recycle-view', 'carousel'].includes(tag.parent ?? '') && attribute.name === 'on-index-changed');
      if (!automatic) continue;
      const action = decodeAttribute(attribute.value).trim();
      if (!action) continue;
      const prefix = action.split(/[?#]/, 1)[0];
      const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(prefix)?.[1];
      if (!scheme || /[{}]/.test(prefix) || scheme === 'waft' || scheme === 'emit') {
        throw new InvalidArgumentError('静态预览不支持自动回调页面导航、动态动作或无法证明静态的 emit 链路');
      }
    }
  }
}
