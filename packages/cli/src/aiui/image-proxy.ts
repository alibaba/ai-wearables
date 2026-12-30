/** @date 2026-12-01 */
import { Resolver } from 'node:dns/promises';
import http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import type { Readable } from 'node:stream';

import { CLI_NAME } from '../build-config.js';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PIXELS = 2 * 1024 * 1024;
const PROXY_UA = `${CLI_NAME}-aiui-preview/1 (Macintosh) AppleWebKit/537.36`;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');

interface ImagePeer { address: string; family: 4 | 6 }
interface ImageOrigin { status: number; headers: IncomingHttpHeaders; body: Readable }
interface ImageProxyDependencies {
  resolve(host: string, signal: AbortSignal): Promise<ImagePeer[]>;
  request(url: URL, peer: ImagePeer, signal: AbortSignal): Promise<ImageOrigin>;
}
export interface ProxiedImage { mime: string; body: Buffer }

export class ImageProxyError extends Error {
  constructor(readonly code: string, readonly status: number, readonly host?: string) {
    super(code);
  }
}

const reservedAddresses = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) reservedAddresses.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  reservedAddresses.addSubnet(address, prefix, 'ipv6');
}
const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

function requirePublicPeer(peers: ImagePeer[], host: string): ImagePeer {
  const local = new BlockList();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      local.addAddress(entry.address.split('%')[0], entry.family === 'IPv6' ? 'ipv6' : 'ipv4');
    }
  }
  if (!peers.length) throw new ImageProxyError('IMAGE_DNS_FAILED', 502, host);
  for (const { address, family } of peers) {
    const kind = family === 4 ? 'ipv4' : 'ipv6';
    if (isIP(address) !== family || address.includes('%') || reservedAddresses.check(address, kind)
      || local.check(address, kind) || (family === 6 && !globalIpv6.check(address, kind))) {
      throw new ImageProxyError('IMAGE_ADDRESS_DENIED', 403, host);
    }
  }
  return peers.find(peer => peer.family === 4) ?? peers[0];
}

function parseImageUrl(raw: string, base?: URL): URL {
  if (!raw || raw.length > 8192 || /[\s\u0000-\u001f\u007f\\]/u.test(raw)) throw new ImageProxyError('IMAGE_URL_INVALID', 400);
  let url: URL;
  try { url = new URL(raw, base); }
  catch { throw new ImageProxyError('IMAGE_URL_INVALID', 400); }
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password || raw.includes('#')) {
    throw new ImageProxyError('IMAGE_URL_INVALID', 400);
  }
  if (base?.protocol === 'https:' && url.protocol !== 'https:') throw new ImageProxyError('IMAGE_REDIRECT_DENIED', 403, base.hostname);
  return url;
}

async function resolveImageHost(host: string, signal: AbortSignal): Promise<ImagePeer[]> {
  signal.throwIfAborted();
  const literal = host.replace(/^\[(.*)\]$/, '$1');
  const family = isIP(literal);
  if (family === 4 || family === 6) return [{ address: literal, family }];
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const answers = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
    signal.throwIfAborted();
    const certainAbsence = new Set(['ENODATA', 'ENOTFOUND']);
    return answers.flatMap((answer, index) => {
      if (answer.status === 'fulfilled') return answer.value.map(address => ({ address, family: index === 0 ? 4 as const : 6 as const }));
      if (certainAbsence.has((answer.reason as NodeJS.ErrnoException).code ?? '')) return [];
      throw new ImageProxyError('IMAGE_DNS_FAILED', 502, host);
    });
  } finally { signal.removeEventListener('abort', cancel); }
}

function requestImage(url: URL, peer: ImagePeer, signal: AbortSignal): Promise<ImageOrigin> {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const options: https.RequestOptions & { autoSelectFamily: false } = {
      agent: false, signal, rejectUnauthorized: true, family: peer.family, autoSelectFamily: false,
      lookup: (_host, _options, callback) => callback(null, peer.address, peer.family),
      headers: { 'User-Agent': PROXY_UA, 'Accept-Encoding': 'identity' },
    };
    const request = transport.get(url, options, response => {
      resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response });
    });
    request.on('error', reject);
  });
}

function readRasterGeometry(content: Buffer): { mime: string; width: number; height: number } | undefined {
  if (content.length >= 33 && content.subarray(0, 8).equals(pngSignature)
    && content.readUInt32BE(8) === 13 && content.toString('ascii', 12, 16) === 'IHDR') {
    return { mime: 'image/png', width: content.readUInt32BE(16), height: content.readUInt32BE(20) };
  }
  if (content.length >= 14 && ['GIF87a', 'GIF89a'].includes(content.toString('ascii', 0, 6))) {
    return { mime: 'image/gif', width: content.readUInt16LE(6), height: content.readUInt16LE(8) };
  }
  if (content[0] !== 0xff || content[1] !== 0xd8) return;
  for (let offset = 2; offset + 4 <= content.length;) {
    if (content[offset++] !== 0xff) return;
    while (content[offset] === 0xff) offset++;
    if (offset + 3 > content.length) return;
    const marker = content[offset++];
    const length = content.readUInt16BE(offset);
    if (length < 2 || offset + length > content.length || marker === 0xda || marker === 0xd9) return;
    if (marker === 0xc0 && length >= 8 && content[offset + 2] === 8) {
      return { mime: 'image/jpeg', width: content.readUInt16BE(offset + 5), height: content.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
}

async function readImage(origin: ImageOrigin, host: string, signal: AbortSignal): Promise<ProxiedImage> {
  try {
    if (origin.status !== 200) throw new ImageProxyError('IMAGE_UPSTREAM_STATUS', 502, host);
    if (origin.headers['content-encoding'] && origin.headers['content-encoding'] !== 'identity') {
      throw new ImageProxyError('IMAGE_FORMAT_UNSUPPORTED', 415, host);
    }
    if (Number(origin.headers['content-length']) > MAX_BYTES) throw new ImageProxyError('IMAGE_SIZE_LIMIT', 413, host);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of origin.body) {
      signal.throwIfAborted();
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BYTES) throw new ImageProxyError('IMAGE_SIZE_LIMIT', 413, host);
      chunks.push(bytes);
    }
    const body = Buffer.concat(chunks, size);
    const geometry = readRasterGeometry(body);
    if (!geometry) throw new ImageProxyError('IMAGE_FORMAT_UNSUPPORTED', 415, host);
    const { mime, width, height } = geometry;
    if (width < 1 || height < 1 || width > 2048 || height > 2048 || width * height > MAX_PIXELS) {
      throw new ImageProxyError('IMAGE_SIZE_LIMIT', 413, host);
    }
    return { mime, body };
  } finally { origin.body.destroy(); }
}

/** Limits one workbench to a finite number of public, raster-only downloads. */
export function createImageProxy(dependencies: ImageProxyDependencies = { resolve: resolveImageHost, request: requestImage }) {
  let active = 0;
  return async (raw: string, callerSignal?: AbortSignal): Promise<ProxiedImage> => {
    let url = parseImageUrl(raw);
    if (active >= 8) throw new ImageProxyError('IMAGE_PROXY_BUSY', 429, url.hostname);
    const timeout = AbortSignal.timeout(8000);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
    active++;
    try {
      for (let hop = 0; hop <= 2; hop++) {
        signal.throwIfAborted();
        const host = url.hostname;
        const peers = await dependencies.resolve(host, signal);
        const peer = requirePublicPeer(peers, host);
        signal.throwIfAborted();
        const origin = await dependencies.request(url, peer, signal);
        if (!REDIRECTS.has(origin.status)) return await readImage(origin, host, signal);
        origin.body.destroy();
        if (hop === 2 || !origin.headers.location) throw new ImageProxyError('IMAGE_REDIRECT_LIMIT', 502, host);
        url = parseImageUrl(origin.headers.location, url);
      }
      throw new ImageProxyError('IMAGE_REDIRECT_LIMIT', 502, url.hostname);
    } catch (error) {
      if (error instanceof ImageProxyError) throw error;
      throw new ImageProxyError(timeout.aborted ? 'IMAGE_TIMEOUT' : 'IMAGE_REQUEST_FAILED', timeout.aborted ? 504 : 502, url.hostname);
    } finally { active--; }
  };
}
