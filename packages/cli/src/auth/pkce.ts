/**
 * RFC 7636 S256 PKCE 参数生成
 * @date 2026-11-24
 */
import { createHash, randomBytes } from 'node:crypto';

export interface PkcePair {
  verifier: string;
  challenge: string;
}

/**
 * 生成 32 字节高熵 base64url verifier 及对应的 S256 challenge。
 */
export function createPkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}
