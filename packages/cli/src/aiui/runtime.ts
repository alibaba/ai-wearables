/**
 * @date 2026-12-01
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { basename } from 'node:path';
import { InvalidArgumentError } from 'commander';
import { CLI_NAME } from '../build-config.js';
import { PortalError, type SseEvent } from '../client.js';
import type { CreateWaftLite, WaftLiteModule } from './waft-assets.js';
import { resolveWaftAssetPath, WAFT_ASSET_SPECS } from './waft-assets.js';
import { createAiuiCloudBridge, type AiuiCloudBridge } from './cloud-bridge.js';
import { createImageProxy, ImageProxyError, type ProxiedImage } from './image-proxy.js';
import { watchAiuiSource, type AiuiSourcePaths } from './source.js';

export type { WaftLiteModule } from './waft-assets.js';

export interface AiuiRuntimeHandle {
  url: string;
  close(): Promise<void>;
}

export interface AiuiRuntimeBridge {
  moduleReady: boolean;
  appReady: boolean;
  homeReady: boolean;
  error: string | null;
  rendered: boolean;
  renderError: string | null;
  logs: string[];
  module: WaftLiteModule | null;
}

declare global {
  interface Window {
    __aiui: AiuiRuntimeBridge;
  }
}

interface RuntimeResource {
  mime: string;
  body: Buffer;
  cacheControl?: string;
}

const RUNTIME_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>AIUI preview</title>
  <style>html,body{margin:0;background:#000}canvas{display:block;width:640px;height:480px}</style>
</head>
<body>
  <canvas id="waft-canvas" width="640" height="480"></canvas>
  <script type="module" src="./runtime.js"></script>
</body>
</html>`;

// 序列化为固定浏览器 module；所有依赖均在函数内部，类型在编译时擦除。
async function bootAiuiRuntime(): Promise<void> {
  const bridge: AiuiRuntimeBridge = {
    moduleReady: false,
    appReady: false,
    homeReady: false,
    error: null,
    rendered: false,
    renderError: null,
    logs: [],
    module: null,
  };
  window.__aiui = bridge;

  const describe = (value: unknown): string => {
    if (value instanceof Error) return value.message;
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  };
  const recordLog = (text: string): void => {
    bridge.logs.push(text.slice(0, 1000));
    if (bridge.logs.length > 200) bridge.logs.splice(0, bridge.logs.length - 200);
  };

  try {
    const sdkEntry = './waft/index.js';
    const { default: createWaftLite } = await import(sdkEntry) as { default: CreateWaftLite };
    const canvas = document.getElementById('waft-canvas');
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error('AIUI canvas unavailable');
    const module = await createWaftLite({
      canvas,
      initTimeoutMs: 60000,
      onBootAnimComplete: () => { bridge.homeReady = true; },
      onWaftStatus: (category, data) => {
        if (category === 'app' && typeof data === 'object' && data !== null
          && 'initStatus' in data && data.initStatus === 'completed') {
          bridge.appReady = true;
        }
      },
      onAbort: reason => {
        const message = describe(reason);
        bridge.error = message;
        recordLog(message);
      },
      print: text => {
        if (/render ok md5=|DSL rendered successfully/i.test(text)) bridge.rendered = true;
        if (/DSL render failed|Failed to render DSL|render fail\w* md5=/i.test(text)) {
          bridge.renderError = text.slice(0, 1000);
          recordLog(text);
        } else if (/\[(?:W|E|Warn|Error)\]/i.test(text)) {
          recordLog(text);
        }
      },
      printErr: recordLog,
      onUiAction: () => {
        recordLog('[Warn] UI action ignored');
      },
      onCameraRequest: () => {
        recordLog('[Warn] Camera request ignored');
      },
    });
    bridge.module = module;
    bridge.moduleReady = true;
  } catch (error: unknown) {
    const message = describe(error);
    bridge.error = message;
    recordLog(message);
  }
}

export interface WorkbenchRuntimeOptions {
  source?: AiuiSourcePaths;
  localTemplateName?: string;
  slug?: string;
  orgId?: number;
  cloud?: AiuiCloudBridge;
  onActivity?: () => void;
  imageProxy?: (raw: string, signal: AbortSignal) => Promise<ProxiedImage>;
}

export interface AiuiWorkbenchHandle extends AiuiRuntimeHandle { closed: Promise<void> }
export interface ImageActivity { pending: number; loaded: number; failed: number; gif: number }

/** 同源写接口请求体字节上限：常规 JSON 1 MiB；ASR/上传 base64 媒体 16 MiB（覆盖 8 MiB 音频与 10 MiB 图片编码）。 */
const API_JSON_BODY_LIMIT = 1024 * 1024;
const API_MEDIA_BODY_LIMIT = 16 * 1024 * 1024;
const TTS_TOKEN_PATTERN = /^[a-f0-9]{32}$/;

/** 不设 options 时只提供兼容的单次截图宿主；设 options 即工作台模式，source 可省略（--slug 线上模式）。 */
export async function startAiuiRuntime(options?: WorkbenchRuntimeOptions): Promise<AiuiWorkbenchHandle> {
  const scope = `/preview/${randomBytes(16).toString('hex')}`;
  const resources = new Map<string, RuntimeResource>();
  const page = options ? 'workbench' : 'runtime';
  if (options) {
    resources.set(`${scope}/workbench.html`, {
      mime: 'text/html; charset=utf-8',
      body: await readFile(new URL('./workbench/index.html', import.meta.url)),
    });
    resources.set(`${scope}/workbench-ui.js`, {
      mime: 'text/javascript; charset=utf-8',
      body: await readFile(new URL('./workbench/workbench-ui.js', import.meta.url)),
    });
    const draft = options.source ? {
      name: options.localTemplateName,
      fileName: basename(options.source.xmlPath),
      dataFile: options.source.dataPath ? basename(options.source.dataPath) : undefined,
    } : null;
    const bootstrap = {
      mode: options.slug ? 'sandbox-debug' : 'template-preview',
      cliName: CLI_NAME,
      slug: options.slug ?? null,
      draft,
    };
    resources.set(`${scope}/bootstrap`, {
      mime: 'application/json; charset=utf-8',
      body: Buffer.from(JSON.stringify(bootstrap)),
    });
  } else {
    resources.set(`${scope}/runtime.html`, { mime: 'text/html; charset=utf-8', body: Buffer.from(RUNTIME_HTML) });
    resources.set(`${scope}/runtime.js`, {
      mime: 'text/javascript; charset=utf-8',
      body: Buffer.from(`void (${bootAiuiRuntime.toString()})();\n`),
    });
  }
  // 先完成资源读取再监听；缺包或文件不可读时不会留下端口或文件句柄。
  for (const asset of WAFT_ASSET_SPECS) {
    const filePath = resolveWaftAssetPath(asset.relativePath);
    const body = await readFile(filePath);
    resources.set(scope + asset.route, { mime: asset.mime, body, cacheControl: 'private, max-age=3600' });
  }

  const source = options?.source && watchAiuiSource(options.source);
  // TTS 令牌表在桥接闭包内：合成与音频拉取必须复用同一实例，整个宿主生命周期只建一个。
  const cloud = options ? options.cloud ?? createAiuiCloudBridge({ slug: options.slug ?? null, orgId: options.orgId }) : undefined;
  const proxyImage = options?.imageProxy ?? createImageProxy();
  const diagnostics: Array<{ id: number; code: string; host?: string }> = [];
  const images: ImageActivity = { pending: 0, loaded: 0, failed: 0, gif: 0 };
  let diagnosticId = 0;
  let markClosed!: () => void;
  const closed = new Promise<void>(resolve => { markClosed = resolve; });
  let authority = '';
  let securityHeaders: Record<string, string> = {};
  const connections = new Set<Socket>();
  const respond = (request: http.IncomingMessage, response: http.ServerResponse, status: number, resource?: RuntimeResource, allow = 'GET, HEAD'): void => {
    const body = resource?.body ?? Buffer.from(http.STATUS_CODES[status] ?? 'Error');
    response.writeHead(status, {
      ...securityHeaders,
      ...(resource?.cacheControl ? { 'Cache-Control': resource.cacheControl } : {}),
      'Content-Type': resource?.mime ?? 'text/plain; charset=utf-8',
      'Content-Length': body.length,
      ...(status === 405 ? { Allow: allow } : {}),
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  const replyJson = (request: http.IncomingMessage, response: http.ServerResponse, status: number, value: unknown) => {
    respond(request, response, status, { mime: 'application/json; charset=utf-8', body: Buffer.from(JSON.stringify(value)) });
  };
  const recordImage = (code: string, host?: string) => {
    diagnostics.push({ id: ++diagnosticId, code, host });
    if (diagnostics.length > 100) diagnostics.shift();
  };
  const serveImage = async (request: http.IncomingMessage, response: http.ServerResponse, target: string) => {
    const cancel = new AbortController();
    response.once('close', () => cancel.abort());
    images.pending++;
    try {
      const image = await proxyImage(target, cancel.signal);
      if (cancel.signal.aborted) return;
      images.loaded++;
      if (image.mime === 'image/gif') images.gif++;
      recordImage('IMAGE_LOADED', new URL(target).hostname);
      respond(request, response, 200, image);
    } catch (error) {
      if (cancel.signal.aborted) return;
      images.failed++;
      const failure = error instanceof ImageProxyError ? error : new ImageProxyError('IMAGE_REQUEST_FAILED', 502);
      recordImage(failure.code, failure.host);
      replyJson(request, response, failure.status, { code: failure.code });
    } finally { images.pending--; }
  };
  const apiErrorStatus = (error: unknown): number => {
    if (error instanceof InvalidArgumentError) return 400;
    if (error instanceof PortalError) {
      if (error.code === 'AUTH_REQUIRED') return 401;
      if (error.code === 'NOT_FOUND') return 404;
      if (['INVALID_RESPONSE', 'NETWORK_ERROR', 'HTTP_ERROR', 'SANDBOX_FAILED', 'STREAM_INCOMPLETE', 'STREAM_IDLE_TIMEOUT'].includes(error.code)) return 502;
    }
    return 500;
  };
  const apiErrorPayload = (error: unknown): { code: string; message: string } => ({
    code: error instanceof PortalError ? error.code
      : error instanceof InvalidArgumentError ? 'INVALID_ARGUMENT' : 'INTERNAL_ERROR',
    message: error instanceof Error && error.message ? error.message : '本地预览服务内部错误',
  });
  const replyApiError = (request: http.IncomingMessage, response: http.ServerResponse, error: unknown): void => {
    replyJson(request, response, apiErrorStatus(error), apiErrorPayload(error));
  };
  const abortOnClose = (response: http.ServerResponse): AbortController => {
    const cancel = new AbortController();
    response.once('close', () => cancel.abort());
    return cancel;
  };
  /** 同源写门禁：POST + Origin + 请求体字节上限；不满足时已代发错误响应并返回 null。 */
  const readPostBody = async (request: http.IncomingMessage, response: http.ServerResponse, limit: number): Promise<Buffer | null> => {
    if (request.method !== 'POST') { respond(request, response, 405, undefined, 'POST'); return null; }
    if (request.headers.origin !== `http://${authority}`) { respond(request, response, 403); return null; }
    if (Number(request.headers['content-length']) > limit) { respond(request, response, 413); return null; }
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    let dead = false;
    await new Promise<void>(resolve => {
      request.on('data', (chunk: Buffer) => {
        if (overflow || dead) return;
        size += chunk.length;
        if (size > limit) { overflow = true; request.pause(); resolve(); return; }
        chunks.push(chunk);
      });
      request.once('end', () => resolve());
      request.once('error', () => { dead = true; resolve(); });
      request.once('aborted', () => { dead = true; resolve(); });
    });
    if (overflow) { respond(request, response, 413); return null; }
    if (dead) return null; // 连接已断开，无需再响应
    return Buffer.concat(chunks);
  };
  const parseJsonObject = (body: Buffer): Record<string, unknown> => {
    let value: unknown;
    try { value = JSON.parse(body.toString('utf8')); }
    catch { throw new InvalidArgumentError('请求体不是合法 JSON'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidArgumentError('请求体必须是 JSON 对象');
    return value as Record<string, unknown>;
  };
  /** SSE 转发：首帧前失败抛给上层转 JSON；流中失败以 error 事件收尾；正常结束统一补发本地 complete。 */
  const forwardSse = async (response: http.ServerResponse, open: (signal: AbortSignal) => AsyncIterable<SseEvent>): Promise<void> => {
    const cancel = abortOnClose(response);
    let started = false;
    const writeFrame = (event: string, data: string, id?: string): void => {
      if (!started) {
        started = true;
        response.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/event-stream; charset=utf-8' });
      }
      const payload = data.split('\n').map(line => `data: ${line}`).join('\n');
      response.write(`${id === undefined ? '' : `id: ${id}\n`}event: ${event.replace(/[\r\n]+/g, ' ')}\n${payload}\n\n`);
    };
    try {
      for await (const frame of open(cancel.signal)) {
        if (cancel.signal.aborted) break;
        if (frame.event === 'complete') continue; // 上游 complete 只是收尾信号，统一改写为本地 complete
        if (frame.event === 'error') throw new PortalError('SANDBOX_FAILED', frame.data || '沙箱执行失败');
        writeFrame(frame.event, frame.data, frame.id);
      }
      if (!cancel.signal.aborted && !response.destroyed) {
        writeFrame('complete', '{}');
        response.end();
      }
    } catch (error) {
      if (cancel.signal.aborted || response.destroyed) return;
      if (!started) throw error;
      writeFrame('error', JSON.stringify(apiErrorPayload(error)));
      response.end();
    } finally {
      cancel.abort();
    }
  };
  const handleApi = async (request: http.IncomingMessage, response: http.ServerResponse, endpoint: string, query: string): Promise<void> => {
    const bridge = cloud!;
    const workbench = options!;
    const requireGet = (): boolean => {
      if (request.method !== 'GET') { respond(request, response, 405, undefined, 'GET'); return false; }
      return true;
    };
    try {
      switch (endpoint) {
        case 'stop': {
          if (await readPostBody(request, response, API_JSON_BODY_LIMIT) === null) return;
          response.once('finish', () => { void close(); });
          return replyJson(request, response, 200, { stopped: true });
        }
        case 'chat':
        case 'invoke': {
          const body = await readPostBody(request, response, API_JSON_BODY_LIMIT);
          if (body === null) return;
          const input = parseJsonObject(body);
          workbench.onActivity?.();
          // 字段合法性由桥接层/沙箱封装同步校验（失败即首帧前 JSON 错误），此处只做 JSON 对象边界检查。
          await forwardSse(response, signal => endpoint === 'chat'
            ? bridge.streamChat(input as unknown as Parameters<AiuiCloudBridge['streamChat']>[0], signal)
            : bridge.streamDirectInvoke(input as unknown as Parameters<AiuiCloudBridge['streamDirectInvoke']>[0], signal));
          return;
        }
        case 'tts': {
          const body = await readPostBody(request, response, API_JSON_BODY_LIMIT);
          if (body === null) return;
          const input = parseJsonObject(body);
          if (typeof input.text !== 'string') throw new InvalidArgumentError('text 必须是字符串');
          if (input.ttsVoiceTemplateId !== undefined && !Number.isInteger(input.ttsVoiceTemplateId)) {
            throw new InvalidArgumentError('ttsVoiceTemplateId 必须是整数');
          }
          workbench.onActivity?.();
          const cancel = abortOnClose(response);
          const { token } = await bridge.synthesizeTts(input.text, input.ttsVoiceTemplateId as number | undefined, cancel.signal);
          if (cancel.signal.aborted || response.destroyed) return;
          return replyJson(request, response, 200, { audioUrl: `${scope}/api/tts-audio?id=${token}` });
        }
        case 'asr': {
          const body = await readPostBody(request, response, API_MEDIA_BODY_LIMIT);
          if (body === null) return;
          const input = parseJsonObject(body);
          if (typeof input.audio !== 'string' || !input.audio.trim()) throw new InvalidArgumentError('audio 必须是非空 base64 字符串');
          workbench.onActivity?.();
          const cancel = abortOnClose(response);
          const result = await bridge.recognizeAsr(input.audio, cancel.signal);
          if (cancel.signal.aborted || response.destroyed) return;
          return replyJson(request, response, 200, result);
        }
        case 'upload': {
          const body = await readPostBody(request, response, API_MEDIA_BODY_LIMIT);
          if (body === null) return;
          const input = parseJsonObject(body);
          if (typeof input.fileName !== 'string' || !input.fileName.trim()) throw new InvalidArgumentError('fileName 不能为空');
          if (/[\\/]/.test(input.fileName)) throw new InvalidArgumentError('fileName 不能包含路径分隔符');
          if (typeof input.mimeType !== 'string' || !input.mimeType) throw new InvalidArgumentError('mimeType 不能为空');
          if (typeof input.dataBase64 !== 'string' || !input.dataBase64) throw new InvalidArgumentError('dataBase64 必须是非空 base64 字符串');
          if (input.sessionId !== undefined && typeof input.sessionId !== 'string') throw new InvalidArgumentError('sessionId 必须是字符串');
          const bytes = Buffer.from(input.dataBase64, 'base64');
          if (bytes.length === 0) throw new InvalidArgumentError('图片字节不能为空');
          workbench.onActivity?.();
          const cancel = abortOnClose(response);
          const result = await bridge.uploadImage({
            fileName: input.fileName, mimeType: input.mimeType, bytes,
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          }, cancel.signal);
          if (cancel.signal.aborted || response.destroyed) return;
          return replyJson(request, response, 200, result);
        }
        case 'session': {
          if (!requireGet()) return;
          const status = await bridge.getSession();
          if (response.destroyed) return;
          return replyJson(request, response, 200, {
            hasLocalSource: source !== undefined,
            localTemplateName: workbench.localTemplateName ?? null,
            ...status,
          });
        }
        case 'templates': {
          if (!requireGet()) return;
          const result = await bridge.listTemplates();
          if (response.destroyed) return;
          return replyJson(request, response, 200, result);
        }
        case 'skill': {
          if (!requireGet()) return;
          const name = await bridge.getSkillName();
          if (response.destroyed) return;
          return replyJson(request, response, 200, { name });
        }
        case 'tts-audio': {
          if (!requireGet()) return;
          const ids = new URLSearchParams(query).getAll('id');
          if (ids.length !== 1 || !TTS_TOKEN_PATTERN.test(ids[0])) return respond(request, response, 400);
          const cancel = abortOnClose(response);
          const audio = await bridge.fetchTtsAudio(ids[0], cancel.signal);
          if (cancel.signal.aborted || response.destroyed) return;
          return respond(request, response, 200, { mime: audio.mime, body: audio.body, cacheControl: 'private, max-age=600' });
        }
        case 'source': {
          if (!requireGet()) return;
          if (query && query !== 'initial=1') return respond(request, response, 400);
          workbench.onActivity?.();
          if (!source) return replyJson(request, response, 200, { empty: true, revision: 0, xml: '', dataSource: {}, uri: '' });
          return replyJson(request, response, 200, query ? source.initial : source.current);
        }
        case 'state': {
          if (!requireGet()) return;
          const stateQuery = query && /^after=(\d{1,15})(&active=1)?$/.exec(query);
          if (query && !stateQuery) return respond(request, response, 400);
          const after = stateQuery ? Number(stateQuery[1]) : 0;
          if (stateQuery && stateQuery[2]) workbench.onActivity?.();
          return replyJson(request, response, 200, {
            revision: source?.current.revision ?? 0, sourceError: source?.sourceError, images,
            diagnostics: diagnostics.filter(item => item.id > after), cursor: diagnosticId,
          });
        }
        case 'proxy': {
          if (!requireGet()) return;
          const targets = new URLSearchParams(query).getAll('url');
          if (targets.length !== 1) return replyJson(request, response, 400, { code: 'IMAGE_URL_INVALID' });
          void serveImage(request, response, targets[0]);
          return;
        }
        default: return respond(request, response, 404);
      }
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) { response.end(); return; }
      replyApiError(request, response, error);
    }
  };
  const handleRequest = (request: http.IncomingMessage, response: http.ServerResponse): void => {
    const seen = new Set<string>();
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index].toLowerCase();
      if (name !== 'host' && name !== 'origin' && name !== 'sec-fetch-site') continue;
      if (seen.has(name)) {
        respond(request, response, 403);
        return;
      }
      seen.add(name);
    }
    if (request.headers.host !== authority
      || (request.headers.origin !== undefined && request.headers.origin !== `http://${authority}`)
      || request.headers['sec-fetch-site']?.toString().toLowerCase() === 'cross-site') {
      respond(request, response, 403);
      return;
    }
    const rawUrl = request.url ?? '';
    const queryStart = rawUrl.indexOf('?');
    const rawPath = queryStart < 0 ? rawUrl : rawUrl.slice(0, queryStart);
    if (options && rawPath.startsWith(`${scope}/api/`)) {
      const site = request.headers['sec-fetch-site'];
      if (site !== undefined && site !== 'same-origin') return respond(request, response, 403);
      const endpoint = rawPath.slice(`${scope}/api/`.length);
      const query = queryStart < 0 ? '' : rawUrl.slice(queryStart + 1);
      void handleApi(request, response, endpoint, query);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return respond(request, response, 405);
    // Never normalize a request path into a filesystem path.
    const resource = resources.get(rawPath);
    if (resource && request.method === 'GET') options?.onActivity?.();
    respond(request, response, resource ? 200 : 404, resource);
  };
  const server = http.createServer(handleRequest);
  server.on('checkContinue', handleRequest);
  server.on('checkExpectation', handleRequest);
  server.on('connection', socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  server.on('connect', (request, socket) => {
    const response = new http.ServerResponse(request);
    response.shouldKeepAlive = false;
    response.once('finish', () => socket.end());
    response.assignSocket(socket as Socket);
    handleRequest(request, response);
  });
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closePromise ??= new Promise<void>(resolve => {
      source?.close();
      server.close(() => { markClosed(); resolve(); });
      for (const socket of connections) socket.destroy();
      resources.clear();
    });
    return closePromise;
  };
  server.on('error', () => { void close(); });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    authority = `127.0.0.1:${address.port}`;
    const scopeUrl = `http://${authority}${scope}/`;
    securityHeaders = {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...(options && { 'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self)' }),
      'Content-Security-Policy': [
        "default-src 'none'",
        `script-src ${scopeUrl} 'wasm-unsafe-eval'`,
        `worker-src ${scopeUrl}`,
        "style-src 'unsafe-inline'",
        options ? "connect-src 'self'" : "connect-src 'self' http: https:",
        options ? "img-src 'self' data: blob:" : "img-src 'self' http: https: data:",
        ...(options ? ["media-src 'self' data: blob:"] : []),
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    };
    return { url: `${scopeUrl}${page}.html`, close, closed };
  } catch (error: unknown) {
    await close();
    throw error;
  }
}
