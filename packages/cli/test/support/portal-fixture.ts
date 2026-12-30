/**
 * 使用真实 localhost HTTP 的门户会话夹具
 * @date 2026-11-25
 */
import http from 'node:http';

import { PortalClient, type PortalApi } from '../../src/client.js';

export interface RecordedRequest {
  method: string;
  endpoint: string;
  body: unknown;
  headers: http.IncomingHttpHeaders;
}

/**
 * 身份请求提供已登录会话及 ctoken；业务响应为 JSON，Response 可控制状态和正文流。
 */
export async function withPortalFixture<T>(
  respond: (request: RecordedRequest) => unknown,
  exercise: (portal: PortalApi, calls: RecordedRequest[]) => Promise<T>,
  identityFields: Record<string, unknown> = {},
): Promise<T> {
  const calls: RecordedRequest[] = [];
  const server = http.createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/api/qwDevice/user/info') {
        response.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'ctoken=test-csrf; Path=/',
        });
        response.end(JSON.stringify({
          retCode: 0,
          retValue: { isLogin: true, nickname: 'dev', ...identityFields },
        }));
        return;
      }

      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk));
      }
      const text = Buffer.concat(chunks).toString('utf8');
      const recorded: RecordedRequest = {
        method: request.method || '',
        endpoint: request.url || '',
        body: text ? JSON.parse(text) : undefined,
        headers: request.headers,
      };
      calls.push(recorded);
      const result = respond(recorded);
      if (!(result instanceof Response)) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(result));
        return;
      }

      response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
      response.flushHeaders();
      const reader = result.body?.getReader();
      const cancelBody = () => { void reader?.cancel().catch(() => {}); };
      response.once('close', cancelBody);
      try {
        if (reader) {
          while (!response.destroyed) {
            const chunk = await reader.read();
            if (chunk.done) break;
            response.write(chunk.value);
          }
        }
        response.end();
      } finally {
        response.removeListener('close', cancelBody);
        reader?.releaseLock();
      }
    } catch {
      response.destroy();
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address !== 'object') {
      throw new Error('本地门户测试服务器未取得端口');
    }
    const portal = new PortalClient(`http://127.0.0.1:${address.port}`, 'test-ticket');
    return await exercise(portal, calls);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  }
}
