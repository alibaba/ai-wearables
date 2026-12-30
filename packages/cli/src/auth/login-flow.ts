/**
 * 系统浏览器 PKCE 设备授权编排（含 Full Jitter 指数退避与中断处理）
 * @date 2026-11-24
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import { PortalClient, PortalError, type PortalIdentitySummary } from '../client.js';
import {
  CliAuthorizationClient,
  type AuthorizationRequest,
  type CliAuthorizationGateway,
} from './client.js';
import { saveValidatedTicket, type PortalEnv } from './credentials.js';
import { startLoopbackServer } from './loopback.js';
import { createPkcePair } from './pkce.js';

const MAX_BACKOFF_MS = 30_000;
const MAX_BACKOFF_EXPONENT = 3;
const JITTER_WINDOW_MS = 1_000;

export interface BeginLoginOptions {
  openBrowser?: (url: string) => boolean;
  stderr?: (text: string) => void;
}

export interface CompleteLoginOptions {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  verifyTicket?: (origin: string, ticket: string) => Promise<PortalIdentitySummary>;
  saveTicket?: (env: PortalEnv, ticket: string) => void;
}

function assertSafeAuthorizationUrl(url: string): void {
  if (typeof url !== 'string' || !url || /[\s\u0000-\u001f\u007f-\u009f]/u.test(url)) {
    throw new PortalError('INVALID_RESPONSE', '授权链接包含非法空白或控制字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PortalError('INVALID_RESPONSE', '授权链接格式非法');
  }
  if (parsed.protocol !== 'https:') {
    throw new PortalError('INVALID_RESPONSE', '授权链接必须使用 https');
  }
}

export function openSystemBrowser(url: string): boolean {
  try {
    assertSafeAuthorizationUrl(url);
    let command: string;
    let args: string[];
    if (process.platform === 'darwin') {
      command = 'open';
      args = [url];
    } else if (process.platform === 'win32') {
      command = 'rundll32';
      args = ['url.dll,FileProtocolHandler', url];
    } else {
      command = 'xdg-open';
      args = [url];
    }
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
    // spawn 的异步启动失败不能由外层同步 catch 捕获。
    child.once('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export function showLoginInstructions(
  authorizationUrl: string,
  pairingCode: string,
  browserOpened: boolean,
  stderr: (text: string) => void = text => process.stderr.write(text),
): void {
  stderr(`配对码：${pairingCode}\n`);
  stderr(`授权链接：${authorizationUrl}\n`);
  if (browserOpened) {
    stderr('已在系统浏览器中打开授权页面，请核对账号后输入上方配对码并确认。\n');
  } else {
    stderr('未能自动打开系统浏览器，请手动复制上方授权链接在浏览器中打开并输入配对码确认。\n');
  }
}

export async function beginLogin(
  authorization: CliAuthorizationGateway,
  options: BeginLoginOptions = {},
): Promise<{ request: AuthorizationRequest; verifier: string }> {
  const openBrowser = options.openBrowser || openSystemBrowser;
  const stderr = options.stderr || (text => process.stderr.write(text));
  const { verifier, challenge } = createPkcePair();
  const request = await authorization.create(challenge, 'S256');
  assertSafeAuthorizationUrl(request.authorizationUrl);

  let opened = false;
  try {
    opened = Boolean(openBrowser(request.authorizationUrl));
  } catch {
    opened = false;
  }
  showLoginInstructions(request.authorizationUrl, request.pairingCode, opened, stderr);
  return { request, verifier };
}

function computeWaitMs(baseIntervalMs: number, transientFailures: number, random: () => number): number {
  if (transientFailures <= 0) {
    return baseIntervalMs + Math.floor(random() * JITTER_WINDOW_MS);
  }
  const exponent = Math.min(transientFailures, MAX_BACKOFF_EXPONENT);
  const backedOff = Math.min(baseIntervalMs * Math.pow(2, exponent), MAX_BACKOFF_MS);
  return backedOff + Math.floor(random() * JITTER_WINDOW_MS);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      process.off('SIGINT', onCancel);
      process.off('SIGTERM', onCancel);
    };
    const onCancel = () => {
      cleanup();
      reject(new PortalError('LOGIN_CANCELLED', '登录已取消'));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    process.once('SIGINT', onCancel);
    process.once('SIGTERM', onCancel);
  });
}

export async function completeLogin(
  authorization: CliAuthorizationGateway,
  request: AuthorizationRequest,
  verifier: string,
  env: PortalEnv,
  origin: string,
  options: CompleteLoginOptions = {},
): Promise<PortalIdentitySummary> {
  const sleep = options.sleep || defaultSleep;
  const now = options.now || (() => Date.now());
  const random = options.random || Math.random;
  const verifyTicket = options.verifyTicket || (async (targetOrigin, ticket) => {
    const portal = new PortalClient(targetOrigin, ticket);
    return portal.identity();
  });
  const saveTicket = options.saveTicket || ((targetEnv, ticket) => saveValidatedTicket(targetEnv, ticket));

  const deadline = now() + request.expiresIn * 1000;
  let intervalMs = Math.max(1, request.interval) * 1000;
  let transientFailures = 0;

  while (now() < deadline) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      break;
    }
    const waitMs = Math.min(computeWaitMs(intervalMs, transientFailures, random), remainingMs);
    await sleep(waitMs);
    if (now() >= deadline) break;

    let result;
    try {
      result = await authorization.poll(request.requestId, request.deviceSecret, verifier);
      transientFailures = 0;
    } catch (err: unknown) {
      if (err instanceof PortalError && (err.code === 'NETWORK_ERROR' || err.code === 'SERVER_ERROR')) {
        transientFailures += 1;
        continue;
      }
      throw err;
    }

    if (result.status === 'pending') {
      continue;
    }
    if (result.status === 'slow_down') {
      intervalMs += 5_000;
      continue;
    }
    if (result.status === 'consumed' && result.ticket) {
      const identity = await verifyTicket(origin, result.ticket);
      saveTicket(env, result.ticket);
      return identity;
    }
    if (result.status === 'denied') {
      throw new PortalError('LOGIN_DENIED', '用户已拒绝本次授权');
    }
    if (result.status === 'expired') {
      throw new PortalError('LOGIN_EXPIRED', '登录申请已过期，请重新登录');
    }
    if (result.status === 'consumed') {
      throw new PortalError('LOGIN_FAILED', '授权已被领取，请重新登录');
    }
    throw new PortalError('INVALID_RESPONSE', `收到未知授权状态：${result.status}`);
  }

  throw new PortalError('LOGIN_TIMEOUT', '登录超时，请重新登录');
}

export interface LoopbackLoginOptions {
  openBrowser?: (url: string) => boolean;
  stderr?: (text: string) => void;
  verifyTicket?: (origin: string, ticket: string) => Promise<PortalIdentitySummary>;
  saveTicket?: (env: PortalEnv, ticket: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

interface ProbeWaiter {
  wait(ms: number): Promise<void>;
  stop(): void;
}

function createProbeWaiter(sleep?: (ms: number) => Promise<void>): ProbeWaiter {
  if (sleep) {
    return { wait: sleep, stop: () => {} };
  }
  let cancel: (() => void) | null = null;
  return {
    wait: ms => new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        cancel = null;
        resolve();
      }, ms);
      cancel = () => {
        clearTimeout(timer);
        cancel = null;
        resolve();
      };
    }),
    stop: () => {
      cancel?.();
    },
  };
}

interface TerminalWatchOptions {
  waiter: ProbeWaiter;
  now: () => number;
  random: () => number;
  deadline: number;
  stopped: () => boolean;
}

/**
 * 等待回调期间探测服务端终态：只在终态时抛出，pending/slow_down/预期错误一律继续等回调。
 * 探测轮询不携带 authCode，loopback 模式下服务端不会消费 ticket。
 */
async function watchTerminalStates(
  authorization: CliAuthorizationGateway,
  request: AuthorizationRequest,
  verifier: string,
  options: TerminalWatchOptions,
): Promise<never> {
  const { waiter, now, random, deadline, stopped } = options;
  let intervalMs = Math.max(1, request.interval) * 1000;
  let transientFailures = 0;

  while (!stopped() && now() < deadline) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    await waiter.wait(Math.min(computeWaitMs(intervalMs, transientFailures, random), remainingMs));
    if (stopped() || now() >= deadline) break;

    let result;
    try {
      result = await authorization.poll(request.requestId, request.deviceSecret, verifier);
      transientFailures = 0;
    } catch (err: unknown) {
      // 记录已 APPROVED 但回调码未到时服务端抛 INVALID_PARAM（BFF 映射 400），属预期
      if (err instanceof PortalError
        && (err.code === 'HTTP_ERROR' || err.code === 'NETWORK_ERROR' || err.code === 'SERVER_ERROR')) {
        transientFailures += 1;
        continue;
      }
      throw err;
    }

    if (stopped()) break;
    if (result.status === 'pending') continue;
    if (result.status === 'slow_down') {
      intervalMs += 5_000;
      continue;
    }
    if (result.status === 'denied') throw new PortalError('LOGIN_DENIED', '用户已拒绝本次授权');
    if (result.status === 'expired') throw new PortalError('LOGIN_EXPIRED', '登录申请已过期，请重新登录');
    if (result.status === 'consumed') throw new PortalError('LOGIN_FAILED', '授权已被领取，请重新登录');
    throw new PortalError('INVALID_RESPONSE', `收到未知授权状态：${result.status}`);
  }

  return new Promise<never>(() => {});
}

/**
 * 用回调 authCode 领取 ticket；探测轮询写过 lastPollAtMs，领取可能撞上服务端频控，需重试。
 */
async function claimWithAuthCode(
  authorization: CliAuthorizationGateway,
  request: AuthorizationRequest,
  verifier: string,
  authCode: string,
  options: { sleep: (ms: number) => Promise<void>; now: () => number; deadline: number },
): Promise<string> {
  const { sleep, now, deadline } = options;
  const intervalMs = Math.max(1, request.interval) * 1000;

  while (now() < deadline) {
    const result = await authorization.poll(request.requestId, request.deviceSecret, verifier, authCode);
    if (result.status === 'consumed' && result.ticket) {
      return result.ticket;
    }
    if (result.status === 'slow_down' || result.status === 'pending') {
      const remainingMs = deadline - now();
      if (remainingMs <= 0) break;
      await sleep(Math.min(intervalMs, remainingMs));
      continue;
    }
    if (result.status === 'denied') throw new PortalError('LOGIN_DENIED', '用户已拒绝本次授权');
    if (result.status === 'expired') throw new PortalError('LOGIN_EXPIRED', '登录申请已过期，请重新登录');
    throw new PortalError('LOGIN_FAILED', '授权未完成，请重新登录');
  }

  throw new PortalError('LOGIN_TIMEOUT', '登录超时，请重新登录');
}

/**
 * 本机 Loopback 一键授权流程：启动临时 127.0.0.1 回调，无需手动复制配对码。
 */
export async function executeLoopbackLogin(
  authorization: CliAuthorizationGateway,
  env: PortalEnv,
  origin: string,
  options: LoopbackLoginOptions = {},
): Promise<PortalIdentitySummary> {
  const openBrowser = options.openBrowser || openSystemBrowser;
  const stderr = options.stderr || (text => process.stderr.write(text));
  const verifyTicket = options.verifyTicket || (async (targetOrigin, ticket) => {
    const portal = new PortalClient(targetOrigin, ticket);
    return portal.identity();
  });
  const saveTicket = options.saveTicket || ((targetEnv, ticket) => saveValidatedTicket(targetEnv, ticket));
  const sleep = options.sleep || defaultSleep;
  const now = options.now || (() => Date.now());
  const random = options.random || Math.random;

  const state = randomBytes(24).toString('base64url');
  const loopback = await startLoopbackServer(state);
  const waiter = createProbeWaiter(options.sleep);
  let probing = true;
  try {
    const { verifier, challenge } = createPkcePair();
    const request = await authorization.create(challenge, 'S256', {
      redirectUri: loopback.redirectUri,
      state,
    });
    assertSafeAuthorizationUrl(request.authorizationUrl);

    // 若服务端尚未升级支持 loopback，自动平滑降级为原配对码轮询模式
    if (request.mode !== 'loopback') {
      await loopback.close();
      let openedFallback = false;
      try {
        openedFallback = Boolean(openBrowser(request.authorizationUrl));
      } catch {
        openedFallback = false;
      }
      showLoginInstructions(request.authorizationUrl, request.pairingCode, openedFallback, stderr);
      return completeLogin(authorization, request, verifier, env, origin, { verifyTicket, saveTicket });
    }

    let opened = false;
    try {
      opened = Boolean(openBrowser(request.authorizationUrl));
    } catch {
      opened = false;
    }
    stderr(`授权链接：${request.authorizationUrl}\n`);
    if (opened) {
      stderr('已在系统浏览器中打开授权页面，请核对账号后点击「确认授权给 CLI」即可自动完成登录。\n');
    } else {
      stderr('未能自动打开系统浏览器，请手动复制上方授权链接在浏览器中打开并点击确认。\n');
    }

    const timeoutMs = Math.max(10, request.expiresIn) * 1000;
    const deadline = now() + timeoutMs;
    const authCode = await Promise.race([
      loopback.waitForCode(timeoutMs),
      watchTerminalStates(authorization, request, verifier, {
        waiter,
        now,
        random,
        deadline,
        stopped: () => !probing,
      }),
    ]);
    probing = false;
    waiter.stop();

    const ticket = await claimWithAuthCode(authorization, request, verifier, authCode, { sleep, now, deadline });
    const identity = await verifyTicket(origin, ticket);
    saveTicket(env, ticket);
    return identity;
  } finally {
    probing = false;
    waiter.stop();
    await loopback.close();
  }
}

export async function loginWithPkce(
  origin: string,
  env: PortalEnv,
  options: BeginLoginOptions & CompleteLoginOptions = {},
): Promise<PortalIdentitySummary> {
  const authorization = new CliAuthorizationClient(origin, { env, stderr: options.stderr });
  // 远程 SSH / 无头环境或显式禁用时直接走配对码模式
  const isRemoteHeadless = Boolean(process.env.SSH_CONNECTION || process.env.QIANWEN_DEVICE_CLI_NO_LOOPBACK === '1');
  if (!isRemoteHeadless) {
    try {
      return await executeLoopbackLogin(authorization, env, origin, options);
    } catch (error: unknown) {
      if (!(error instanceof PortalError) || error.code !== 'LOOPBACK_UNAVAILABLE') throw error;
    }
  }
  const { request, verifier } = await beginLogin(authorization, options);
  return completeLogin(authorization, request, verifier, env, origin, options);
}
