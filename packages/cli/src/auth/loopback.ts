/**
 * 本机 127.0.0.1 Loopback 临时回调服务（RFC 8252）
 * @date 2026-11-24
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { PortalError } from '../client.js';

export interface LoopbackServerHandle {
  readonly redirectUri: string;
  waitForCode(timeoutMs: number): Promise<string>;
  close(): Promise<void>;
}

function buildCallbackHtml(success: boolean, title: string, description: string): string {
  const accent = success ? '#00a870' : '#ff5745';
  const badgeBg = success ? 'rgba(0, 168, 112, 0.08)' : '#fff0ee';
  const icon = success
    ? '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>'
    : '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} - 千问 AI 硬件开放平台</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f8f8f8; color: #1f1f1f; font-family: 'PingFang SC', -apple-system, BlinkMacSystemFont, sans-serif; }
    .card { width: 100%; max-width: 400px; background: #fff; border: 1px solid #eceef2; border-radius: 16px; padding: 36px 28px; text-align: center; }
    .icon { width: 48px; height: 48px; border-radius: 50%; margin: 0 auto 16px; display: flex; align-items: center; justify-content: center; background: ${badgeBg}; color: ${accent}; }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
    p { margin: 0; font-size: 13.5px; color: rgba(31, 31, 31, 0.72); line-height: 1.6; }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon">${icon}</div>
    <h1>${title}</h1>
    <p>${description}</p>
  </main>
</body>
</html>`;
}

/**
 * 在 127.0.0.1 随机端口启动临时回调 HTTP 服务，仅接受 /callback?code=...&state=...。
 */
export async function startLoopbackServer(expectedState: string): Promise<LoopbackServerHandle> {
  let settled = false;
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  let settleWait: ((err: Error) => void) | null = null;

  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    if (parsed.pathname !== '/callback') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', Connection: 'close' });
      res.end('Not Found');
      return;
    }

    const code = parsed.searchParams.get('code') || '';
    const state = parsed.searchParams.get('state') || '';
    if (!code || state !== expectedState) {
      res.writeHead(400, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'close',
      });
      res.end(buildCallbackHtml(false, '授权校验失败', '回调参数不匹配，请返回终端重新执行 auth login。'));
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    res.end(buildCallbackHtml(true, 'CLI 授权已完成', '凭据正在本机完成核验与保存，您可以直接关闭当前标签页并返回终端。'));

    if (!settled) {
      settled = true;
      resolveCode(code);
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'EADDRINUSE' || code === 'EACCES' || code === 'EPERM') {
      throw new PortalError('LOOPBACK_UNAVAILABLE', '本机回调监听不可用');
    }
    throw error;
  }

  const address = server.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;

  let closePromise: Promise<void> | null = null;
  const close = () => {
    if (!closePromise) {
      closePromise = new Promise<void>(resolve => {
        // 服务关闭后回调不可能再到达，必须结算挂起的等待，否则其定时器会让进程继续存活到超时
        settleWait?.(new PortalError('LOOPBACK_CLOSED', '本机回调已关闭'));
        server.close(() => resolve());
        // 浏览器可能保留预连接或未发请求的 TCP 连接，必须主动断开，避免 close() 挂起到 headersTimeout（60s）
        server.closeAllConnections();
      });
    }
    return closePromise;
  };

  const waitForCode = (timeoutMs: number): Promise<string> => new Promise<string>((resolve, reject) => {
    const rejectOnce = (err: Error) => {
      if (settled) return;
      settled = true;
      rejectCode(err);
      reject(err);
    };

    const cleanup = () => {
      clearTimeout(timer);
      process.off('SIGINT', onCancel);
      process.off('SIGTERM', onCancel);
      settleWait = null;
    };

    const onCancel = () => {
      cleanup();
      rejectOnce(new PortalError('LOGIN_CANCELLED', '登录已取消'));
    };

    const timer = setTimeout(() => {
      cleanup();
      rejectOnce(new PortalError('LOGIN_TIMEOUT', '登录超时，请重新登录'));
    }, Math.max(1000, timeoutMs));

    settleWait = err => {
      cleanup();
      rejectOnce(err);
    };

    process.once('SIGINT', onCancel);
    process.once('SIGTERM', onCancel);
    codePromise.then(
      code => {
        cleanup();
        resolve(code);
      },
      err => {
        cleanup();
        reject(err);
      },
    );
  });

  return { redirectUri, waitForCode, close };
}
