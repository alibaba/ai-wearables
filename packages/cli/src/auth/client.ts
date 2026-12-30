/**
 * CLI PKCE 设备授权 HTTP 客户端
 * @date 2026-11-24
 */
import { CLI_USER_AGENT, PortalError, decodeResult } from '../client.js';
import { createLogger, type Logger, type LoggerOptions } from '../logger.js';

const AUTH_REQUEST_TIMEOUT_MS = 30_000;
const MAX_AUTH_TIMEOUT_MS = 2_147_483_647;

function parseAuthorizationSeconds(raw: unknown, field: 'expiresIn' | 'interval'): number {
  if ((typeof raw !== 'number' && typeof raw !== 'string') ||
      (typeof raw === 'string' && !raw.trim())) {
    throw new PortalError('INVALID_RESPONSE', `授权响应 ${field} 必须为数值`);
  }
  const seconds = Number(raw);
  const invalidMinimum = field === 'expiresIn' ? seconds <= 0 : seconds < 0;
  if (!Number.isFinite(seconds) || invalidMinimum || seconds * 1000 > MAX_AUTH_TIMEOUT_MS) {
    throw new PortalError('INVALID_RESPONSE', `授权响应 ${field} 超出有效范围`);
  }
  return field === 'interval' ? Math.max(1, seconds) : seconds;
}

export interface AuthorizationRequest {
  requestId: string;
  deviceSecret: string;
  pairingCode: string;
  authorizationUrl: string;
  expiresIn: number;
  interval: number;
  mode?: 'loopback' | 'pairing';
}

export interface AuthorizationPollResult {
  status: string;
  ticket?: string;
}

export interface CreateAuthorizationOptions {
  redirectUri?: string;
  state?: string;
}

export interface CliAuthorizationGateway {
  create(
    challenge: string,
    challengeMethod?: string,
    options?: CreateAuthorizationOptions,
  ): Promise<AuthorizationRequest>;
  poll(
    requestId: string,
    deviceSecret: string,
    verifier: string,
    authCode?: string,
  ): Promise<AuthorizationPollResult>;
}

export class CliAuthorizationClient implements CliAuthorizationGateway {
  private readonly baseUrl: string;
  private readonly logger: Logger;

  constructor(origin: string, loggerOptions: LoggerOptions = {}) {
    this.baseUrl = `${origin.replace(/\/+$/, '')}/api/qwDevice/cli-auth/`;
    this.logger = createLogger('cli-auth', loggerOptions);
  }

  private async postJson(endpoint: string, payload: Record<string, unknown>): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
    const targetUrl = `${this.baseUrl}${endpoint}`;
    this.logger.debug('request', { method: 'POST', url: targetUrl });

    let response: Response;
    try {
      response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': CLI_USER_AGENT,
        },
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err: unknown) {
      const reason = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      this.logger.error('network_error', { url: targetUrl, reason });
      throw new PortalError('NETWORK_ERROR', '连接开放平台授权服务失败');
    } finally {
      clearTimeout(timer);
    }

    const traceId = response.headers.get('eagleeye-traceid') || response.headers.get('x-trace-id') || '-';
    const contentType = response.headers.get('content-type') || '-';

    if (response.status !== 200) {
      let bodyText = '';
      try {
        bodyText = await response.text();
      } catch {
        bodyText = '';
      }
      this.logger.warn('response_error', {
        url: targetUrl,
        status: response.status,
        traceId,
        contentType,
        body: bodyText || '-',
      });
      if (response.status === 401) {
        throw new PortalError('AUTH_REQUIRED', '登录状态已失效');
      }
      if (response.status === 403) {
        throw new PortalError('ACCESS_DENIED', '平台拒绝授权请求');
      }
      if (response.status >= 500) {
        throw new PortalError('SERVER_ERROR', `开放平台授权服务异常（HTTP ${response.status}）`);
      }
      throw new PortalError('HTTP_ERROR', `开放平台返回 HTTP ${response.status}`);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      this.logger.warn('invalid_json', { url: targetUrl, status: response.status, traceId, contentType });
      throw new PortalError('INVALID_RESPONSE', '开放平台未返回 JSON');
    }
    const decoded = decodeResult(body);
    const authStatus = decoded && typeof decoded === 'object' && 'status' in decoded
      ? String((decoded as Record<string, unknown>).status)
      : undefined;
    this.logger.debug('response', { url: targetUrl, status: response.status, traceId, authStatus });
    return decoded;
  }

  async create(
    challenge: string,
    challengeMethod = 'S256',
    options: CreateAuthorizationOptions = {},
  ): Promise<AuthorizationRequest> {
    const payload: Record<string, unknown> = { challenge, challengeMethod };
    if (options.redirectUri) {
      payload.redirectUri = options.redirectUri;
    }
    if (options.state) {
      payload.state = options.state;
    }
    const data = await this.postJson('requests', payload);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new PortalError('INVALID_RESPONSE', '授权申请响应格式无效');
    }
    const record = data as Record<string, unknown>;
    const requiredFields = ['requestId', 'deviceSecret', 'pairingCode', 'authorizationUrl', 'expiresIn', 'interval'];
    if (requiredFields.some(field => !(field in record))) {
      throw new PortalError('INVALID_RESPONSE', '授权申请响应缺少必要字段');
    }
    const mode = record.mode === 'loopback' ? 'loopback' : 'pairing';
    const expiresIn = parseAuthorizationSeconds(record.expiresIn, 'expiresIn');
    const interval = parseAuthorizationSeconds(record.interval, 'interval');
    return {
      mode,
      requestId: String(record.requestId),
      deviceSecret: String(record.deviceSecret),
      pairingCode: String(record.pairingCode),
      authorizationUrl: String(record.authorizationUrl),
      expiresIn,
      interval,
    };
  }

  async poll(
    requestId: string,
    deviceSecret: string,
    verifier: string,
    authCode?: string,
  ): Promise<AuthorizationPollResult> {
    const payload: Record<string, unknown> = { requestId, deviceSecret, verifier };
    if (authCode) {
      payload.authCode = authCode;
    }
    const data = await this.postJson('poll', payload);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new PortalError('INVALID_RESPONSE', '授权轮询响应格式无效');
    }
    const record = data as Record<string, unknown>;
    if (typeof record.status !== 'string') {
      throw new PortalError('INVALID_RESPONSE', '授权轮询响应缺少 status');
    }
    const ticket = typeof record.ticket === 'string' && record.ticket.length > 0
      ? record.ticket
      : undefined;
    return ticket ? { status: record.status, ticket } : { status: record.status };
  }
}
