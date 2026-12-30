/**
 * 千问开发者门户 HTTP 会话连接
 * @date 2026-11-24
 */

import { CLI_NAME, CLI_VERSION } from './build-config.js';
import { createLogger, type Logger } from './logger.js';
import { parseSse, type SseEvent } from './sse.js';
import { noteAccountUid } from './telemetry/index.js';

export type { SseEvent } from './sse.js';

export const CLI_USER_AGENT = `${CLI_NAME}/${CLI_VERSION}`;
const REQUEST_TIMEOUT_MS = 30_000;

export class PortalError extends Error {
  readonly code: string;
  /** 仅由业务域传入经过白名单整理的结果，不保存原始 HTTP 响应。 */
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'PortalError';
    this.code = code;
    this.details = details;
  }
}

export interface PortalIdentitySummary {
  isLogin: boolean;
  nickname?: string;
  accreditStatus?: number;
  developerType?: number;
}

export interface PortalGateway {
  identity(): Promise<PortalIdentitySummary>;
  query(service: string, operation: string, fields: Record<string, unknown>): Promise<unknown>;
}

export interface RequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  envelope?: 'standard' | 'raw';
  /** empty 仅供前端不读取 JSON 的 Creator cancel HTTP 调用显式选择。 */
  response?: 'json' | 'empty';
}

export interface StreamOptions {
  timeoutMs?: number;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  skillSlug?: string;
  onOpen?: (metadata: { sessionId?: string; reqId?: string }) => void;
}

export interface PortalApi extends PortalGateway {
  request<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    input?: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<T>;
  stream(
    method: 'GET' | 'POST',
    endpoint: string,
    input: Record<string, unknown>,
    options?: StreamOptions,
  ): AsyncIterable<SseEvent>;
}

/**
 * 解开已知 BFF 返回结构，保留空值及业务错误。
 */
export function decodeResult(body: unknown): unknown {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if ('success' in record) {
      if (record.success === true) {
        return record.data;
      }
      if (record.success === false) {
        const code = record.errorCode ?? record.bizCode;
        const errorCode = typeof code === 'string' || typeof code === 'number' ? code : 'unknown';
        const errorMessage = [record.errorMessage, record.message].find(
          (value): value is string => typeof value === 'string' && value.trim().length > 0,
        );
        throw new PortalError('BUSINESS_ERROR', errorMessage || `平台拒绝请求（${errorCode}）`);
      }
    } else if (record.statusCode === 200 && 'result' in record) {
      return record.result;
    }
  }
  throw new PortalError('INVALID_RESPONSE', '平台返回了无法识别的结果');
}

function normalizeTraceId(headers: Headers): string {
  // 服务端重复下发同名头时 fetch 以逗号拼接，trace 检索只认首段。
  const raw = (headers.get('eagleeye-traceid') || headers.get('x-trace-id') || '').split(',')[0];
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 128) : '-';
}

function buildHttpError(status: number, traceId: string): PortalError {
  const details = traceId !== '-' ? { status, traceId } : undefined;
  if (status === 401) {
    return new PortalError('AUTH_REQUIRED', '登录状态已失效', details);
  }
  if (status === 403) {
    return new PortalError('ACCESS_DENIED', '平台拒绝访问，请检查当前身份、权限或 CSRF 会话', details);
  }
  return new PortalError('HTTP_ERROR', `开放平台返回 HTTP ${status}`, details);
}

export class PortalClient implements PortalApi {
  private readonly baseUrl: string;
  private readonly ticket: string;
  private readonly cookieJar = new Map<string, string>();
  private readonly logger: Logger;
  private identityVerified = false;

  constructor(origin: string, ticket: string) {
    if (!ticket) {
      throw new PortalError('AUTH_REQUIRED', '请执行 auth login，或通过 QIANWEN_DEVICE_CLI_QWEN_TICKET 提供已授权票据');
    }
    this.baseUrl = `${origin.replace(/\/+$/, '')}/api/qwDevice/`;
    this.ticket = ticket;
    this.logger = createLogger('portal');
  }

  private captureCookies(headers: Headers): void {
    const setCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const rawCookie of setCookies) {
      const firstSegment = rawCookie.split(';', 1)[0] || '';
      const separatorIndex = firstSegment.indexOf('=');
      if (separatorIndex > 0) {
        const name = firstSegment.slice(0, separatorIndex).trim();
        const value = firstSegment.slice(separatorIndex + 1).trim();
        if (name) {
          this.cookieJar.set(name, value);
        }
      }
    }
  }

  private buildCookieHeader(): string | undefined {
    if (this.cookieJar.size === 0) {
      return undefined;
    }
    return Array.from(this.cookieJar.entries())
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }

  private async sendRequest(
    method: 'GET' | 'POST',
    endpoint: string,
    options?: {
      json?: unknown;
      query?: Record<string, unknown>;
      headers?: Record<string, string>;
      timeoutMs?: number;
      signal?: AbortSignal;
      response?: 'json' | 'empty';
    },
  ): Promise<unknown> {
    const requestHeaders: Record<string, string> = {
      'User-Agent': CLI_USER_AGENT,
      'x-qwen-ticket': this.ticket,
      ...(options?.headers || {}),
    };
    const cookieHeader = this.buildCookieHeader();
    if (cookieHeader) {
      requestHeaders.Cookie = cookieHeader;
    }

    let requestBody: string | undefined;
    if (options?.json !== undefined) {
      requestHeaders['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(options.json);
    }

    const target = new URL(`${this.baseUrl}${endpoint}`);
    if (method === 'GET' && options?.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) target.searchParams.set(key, String(value));
      }
    }
    const targetUrl = target.toString();
    const timeoutMs = options?.timeoutMs ?? REQUEST_TIMEOUT_MS;
    const controller = new AbortController();
    const externalSignal = options?.signal;
    let timedOut = false;
    const abortRequest = () => controller.abort();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      if (externalSignal?.aborted) {
        abortRequest();
      } else {
        externalSignal?.addEventListener('abort', abortRequest, { once: true });
      }
      const response = await fetch(targetUrl, {
        method,
        headers: requestHeaders,
        body: requestBody,
        redirect: 'manual',
        signal: controller.signal,
      });
      this.captureCookies(response.headers);
      const traceId = normalizeTraceId(response.headers);
      const accepted = options?.response === 'empty' ? response.ok : response.status === 200;

      if (!accepted) {
        if (response.status === 401) {
          this.identityVerified = false;
        }
        this.logger.warn('response_error', {
          method,
          url: targetUrl,
          status: response.status,
          traceId,
        });
        // 不读取错误正文；释放响应失败也不能覆盖已经确定的 HTTP 错误语义。
        await response.body?.cancel().catch(() => {});
        throw buildHttpError(response.status, traceId);
      }

      if (options?.response === 'empty') {
        await response.body?.cancel();
        return undefined;
      }
      try {
        return await response.json();
      } catch (err: unknown) {
        if (controller.signal.aborted) throw err;
        throw new PortalError('INVALID_RESPONSE', '开放平台未返回 JSON');
      }
    } catch (err: unknown) {
      if (err instanceof PortalError) throw err;
      const reason = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      this.logger.error('network_error', { method, url: targetUrl, reason });
      const isAbort = (err instanceof Error && err.name === 'AbortError') || controller.signal.aborted;
      if (timedOut) {
        throw new PortalError('NETWORK_ERROR', `连接开放平台超时（${timeoutMs}ms）`);
      }
      if (isAbort && externalSignal?.aborted) {
        throw new PortalError('NETWORK_ERROR', '请求已取消');
      }
      if (isAbort) {
        throw new PortalError('NETWORK_ERROR', `连接开放平台超时（${timeoutMs}ms）`);
      }
      throw new PortalError('NETWORK_ERROR', '连接开放平台失败');
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', abortRequest);
    }
  }

  /**
   * 向门户确认登录状态，仅输出登录和认证摘要。
   */
  async identity(): Promise<PortalIdentitySummary> {
    const body = await this.sendRequest('GET', 'user/info');
    if (!body || typeof body !== 'object' || (body as Record<string, unknown>).retCode !== 0) {
      throw new PortalError('AUTH_REQUIRED', '无法确认千问登录状态');
    }
    const profile = (body as Record<string, unknown>).retValue;
    if (!profile || typeof profile !== 'object' || (profile as Record<string, unknown>).isLogin !== true) {
      throw new PortalError('AUTH_REQUIRED', '当前会话未登录');
    }

    const record = profile as Record<string, unknown>;
    const summary: PortalIdentitySummary = { isLogin: true };
    if (typeof record.nickname === 'string') {
      summary.nickname = record.nickname;
    }
    if (typeof record.accreditStatus === 'number') {
      summary.accreditStatus = record.accreditStatus;
    }
    if (typeof record.developerType === 'number') {
      summary.developerType = record.developerType;
    }
    // 埋点账号归因：仅内存提取 uid（accountId 优先、userId 兜底），不改 PortalIdentitySummary 输出契约。
    // 注意：BFF user/info 的 accountId 恒 -1 占位哨兵（不返回真实 developerId），>0 守卫拒绝它以免污染账号 UV；
    // 真实账号 ID 待 BFF 正式透出后再启用，本版仅以 device_id 做设备 UV。
    const rawAccountId = record.accountId;
    const rawUserId = record.userId;
    const uid = typeof rawAccountId === 'number' && rawAccountId > 0
      ? String(rawAccountId)
      : (typeof rawUserId === 'number' || typeof rawUserId === 'string') && String(rawUserId).trim()
        ? String(rawUserId).trim() : undefined;
    if (uid) noteAccountUid(uid);
    this.identityVerified = true;
    return summary;
  }

  private getCsrfToken(): string | undefined {
    return this.cookieJar.get('ctoken') || this.cookieJar.get('csrfToken');
  }

  private async ensureSession(requireCsrf: boolean): Promise<string | undefined> {
    if (!this.identityVerified || (requireCsrf && !this.getCsrfToken())) {
      await this.identity();
    }
    const csrfToken = this.getCsrfToken();
    if (requireCsrf && !csrfToken) {
      throw new PortalError('CSRF_MISSING', '当前门户会话未取得 CSRF Cookie');
    }
    return csrfToken;
  }

  /**
   * 在现有门户会话内执行已核实的 HTTP 请求，输入完全遵循调用方的 wire 契约。
   */
  async request<T>(
    method: 'GET' | 'POST',
    endpoint: string,
    input?: Record<string, unknown>,
    options: RequestOptions = {},
  ): Promise<T> {
    const csrfToken = await this.ensureSession(method === 'POST');
    const body = await this.sendRequest(method, endpoint, {
      json: method === 'POST' ? input : undefined,
      query: method === 'GET' ? input : undefined,
      headers: method === 'POST' ? { 'x-csrf-token': csrfToken! } : undefined,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      response: options.response,
    });
    if (options.response === 'empty') return undefined as T;
    return (options.envelope === 'raw' ? body : decodeResult(body)) as T;
  }

  /**
   * 兼容既有只读查询入口，HTTP JSON 仍为 { payload: [fields] }。
   */
  async query(service: string, operation: string, fields: Record<string, unknown>): Promise<unknown> {
    const endpoint = `hsf/${encodeURIComponent(service)}/${encodeURIComponent(operation)}`;
    return this.request('POST', endpoint, { payload: [fields] });
  }

  /**
   * 打开既有 SSE 路由：timeoutMs 只约束建连，正文消费由外部 signal 与迭代清理控制。
   */
  private async openStream(
    method: 'GET' | 'POST',
    endpoint: string,
    input: Record<string, unknown>,
    options: StreamOptions,
    csrfToken: string | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    const requestHeaders: Record<string, string> = {
      'User-Agent': CLI_USER_AGENT,
      'x-qwen-ticket': this.ticket,
    };
    if (method === 'POST') {
      requestHeaders['Content-Type'] = 'application/json';
      requestHeaders['x-csrf-token'] = csrfToken!;
    }
    if (options.skillSlug) {
      requestHeaders.skillSlug = options.skillSlug;
    }
    const cookieHeader = this.buildCookieHeader();
    if (cookieHeader) {
      requestHeaders.Cookie = cookieHeader;
    }
    const targetUrl = `${this.baseUrl}${endpoint}`;
    try {
      const response = await fetch(targetUrl, {
        method,
        headers: requestHeaders,
        body: method === 'POST' ? JSON.stringify(input) : undefined,
        redirect: 'manual',
        signal,
      });
      this.captureCookies(response.headers);
      const traceId = normalizeTraceId(response.headers);
      if (!response.ok) {
        if (response.status === 401) {
          this.identityVerified = false;
        }
        this.logger.warn('response_error', { method, url: targetUrl, status: response.status, traceId });
        await response.body?.cancel().catch(() => {});
        throw buildHttpError(response.status, traceId);
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream')) {
        await response.body?.cancel().catch(() => {});
        throw new PortalError('INVALID_RESPONSE', '开放平台未返回事件流');
      }
      options.onOpen?.({
        sessionId: response.headers.get('x-session-id') ?? undefined,
        reqId: response.headers.get('x-req-id') ?? undefined,
      });
      return response;
    } catch (err: unknown) {
      if (err instanceof PortalError) throw err;
      if (signal.aborted && signal.reason instanceof PortalError) throw signal.reason;
      const reason = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      this.logger.error('network_error', { method, url: targetUrl, reason });
      throw new PortalError('NETWORK_ERROR', '连接开放平台失败');
    }
  }

  async *stream(
    method: 'GET' | 'POST',
    endpoint: string,
    input: Record<string, unknown>,
    options: StreamOptions = {},
  ): AsyncGenerator<SseEvent> {
    const controller = new AbortController();
    const externalSignal = options.signal;
    const abortRequest = () => controller.abort(new PortalError('STREAM_ABORTED', '事件流已被调用方取消'));
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    if (externalSignal?.aborted) abortRequest();
    else externalSignal?.addEventListener('abort', abortRequest, { once: true });
    try {
      controller.signal.throwIfAborted();
      const csrfToken = await this.ensureSession(method === 'POST');
      controller.signal.throwIfAborted();
      connectTimer = setTimeout(() => controller.abort(
        new PortalError('NETWORK_ERROR', '连接开放平台超时'),
      ), options.timeoutMs ?? REQUEST_TIMEOUT_MS);
      const response = await this.openStream(method, endpoint, input, options, csrfToken, controller.signal);
      clearTimeout(connectTimer);
      if (!response.body) {
        throw new PortalError('INVALID_RESPONSE', '开放平台未返回事件流正文');
      }
      yield* parseSse(response.body, {
        signal: controller.signal,
        idleTimeoutMs: options.idleTimeoutMs ?? 60_000,
        onIdleTimeout: () => controller.abort(new PortalError('STREAM_IDLE_TIMEOUT', '事件流长时间未收到数据，已中断')),
      });
    } catch (err: unknown) {
      if (err instanceof PortalError) throw err;
      if (controller.signal.aborted && controller.signal.reason instanceof PortalError) throw controller.signal.reason;
      const reason = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      this.logger.error('network_error', { method, url: `${this.baseUrl}${endpoint}`, reason });
      throw new PortalError('NETWORK_ERROR', '事件流读取失败');
    } finally {
      clearTimeout(connectTimer);
      controller.abort();
      externalSignal?.removeEventListener('abort', abortRequest);
    }
  }
}
