/** @date 2026-12-01 */
import assert from 'node:assert/strict';
import type { IncomingHttpHeaders } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';

type Peer = { address: string; family: 4 | 6 };
type ImageOrigin = { status: number; headers: IncomingHttpHeaders; body: Readable };
const proxyEntry = new URL('../src/aiui/image-proxy.js', import.meta.url).href;
const publicPeer: Peer = { address: '8.8.8.8', family: 4 };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJkcAAAAASUVORK5CYII=', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

async function createProxy(
  resolve: (host: string) => Promise<Peer[]>,
  request: (url: URL, peer: Peer, signal: AbortSignal) => Promise<ImageOrigin>,
) {
  const mod = await import(proxyEntry).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ERR_MODULE_NOT_FOUND') assert.fail('工作台没有图片代理实现');
    throw error;
  });
  return mod.createImageProxy({ resolve, request }) as (raw: string, signal?: AbortSignal) => Promise<{
    mime: string; body: Buffer;
  }>;
}

function upstream(body: Buffer, status = 200, headers: IncomingHttpHeaders = {}): ImageOrigin {
  return { status, headers, body: Readable.from([body]) };
}

const proxyCode = (code: string) => ({ code });

test('代理锁定获准的连接地址，保留签名路径与 GIF 字节', async () => {
  const observed: unknown[] = [];
  const proxy = await createProxy(async () => [publicPeer], async (url, peer) => {
    observed.push(url.pathname + url.search, peer);
    return upstream(gif, 200, { 'content-type': 'application/octet-stream' });
  });
  const image = await proxy('https://assets.example.test/a%20b.gif?Signature=hello%2bworld&repeat=1&repeat=2');
  assert.deepEqual(observed, ['/a%20b.gif?Signature=hello%2bworld&repeat=1&repeat=2', publicPeer]);
  assert.deepEqual(image, { mime: 'image/gif', body: gif });
});

test('代理拒绝非 HTTP(S) 和任一个解析到的非公有地址且不拨号', async () => {
  let requests = 0;
  const proxy = await createProxy(async () => [publicPeer, { address: '::ffff:127.0.0.1', family: 6 }], async () => {
    requests++;
    return upstream(png);
  });
  await assert.rejects(proxy('file:///preview.gif'), proxyCode('IMAGE_URL_INVALID'));
  await assert.rejects(proxy('https://assets.example.test/file.gif'), proxyCode('IMAGE_ADDRESS_DENIED'));
  assert.equal(requests, 0);
});

test('重定向目标必须重新校验且不会连接被拒绝的地址', async () => {
  const requests: string[] = [];
  const proxy = await createProxy(async host => host === 'assets.example.test'
    ? [publicPeer] : [{ address: '192.168.0.1', family: 4 }], async url => {
    requests.push(url.hostname);
    return upstream(Buffer.alloc(0), 302, { location: 'https://internal.example.test/file.png' });
  });
  await assert.rejects(proxy('https://assets.example.test/file.png'), proxyCode('IMAGE_ADDRESS_DENIED'));
  assert.deepEqual(requests, ['assets.example.test']);
});

test('代理拒绝声明为位图的非位图内容、超限响应及压缩封装', async () => {
  const proxy = await createProxy(async () => [publicPeer], async url => {
    if (url.pathname === '/oversized.png') return upstream(Buffer.alloc(4 * 1024 * 1024 + 1));
    if (url.pathname === '/compressed.png') return upstream(png, 200, { 'content-encoding': 'gzip' });
    return upstream(Buffer.from('<!doctype html>'), 200, { 'content-type': 'image/png' });
  });
  await assert.rejects(proxy('https://assets.example.test/fake.png'), proxyCode('IMAGE_FORMAT_UNSUPPORTED'));
  await assert.rejects(proxy('https://assets.example.test/oversized.png'), proxyCode('IMAGE_SIZE_LIMIT'));
  await assert.rejects(proxy('https://assets.example.test/compressed.png'), proxyCode('IMAGE_FORMAT_UNSUPPORTED'));
});
