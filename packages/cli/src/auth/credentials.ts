/**
 * 零原生依赖系统凭据存储（macOS Keychain + 0600 加密文件降级）
 * @date 2026-11-24
 */
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLI_NAME } from '../build-config.js';
import { PortalError } from '../client.js';

export type PortalEnv = 'pre' | 'prod';

const LEGACY_CLI_NAME = 'cli-anything-gop';

export interface CredentialBackend {
  /** 后端自描述，供只读自检报告票据来源，不参与读写逻辑 */
  readonly kind: 'keychain' | 'file';
  load(env: PortalEnv): string | null;
  save(env: PortalEnv, ticket: string): void;
  delete(env: PortalEnv): boolean;
}

/**
 * macOS Keychain 后端：通过系统自带 `security` CLI 读写，无需原生 C++ 插件。
 */
export class MacOsKeychainBackend implements CredentialBackend {
  readonly kind = 'keychain' as const;

  constructor(private readonly service = CLI_NAME) {}

  load(env: PortalEnv): string | null {
    try {
      const output = execFileSync(
        'security',
        ['find-generic-password', '-s', this.service, '-a', env, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const trimmed = output.trim();
      return trimmed.length > 0 ? trimmed : null;
    } catch (err: any) {
      const stderrText = String(err?.stderr || '');
      if (err?.status === 44 || /could not be found/i.test(stderrText)) {
        return null;
      }
      throw new PortalError('CREDENTIAL_ERROR', '无法读取系统凭据库');
    }
  }

  save(env: PortalEnv, ticket: string): void {
    try {
      execFileSync(
        'security',
        ['add-generic-password', '-U', '-s', this.service, '-a', env, '-w', ticket],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch {
      throw new PortalError('CREDENTIAL_ERROR', '无法写入系统凭据库');
    }
  }

  delete(env: PortalEnv): boolean {
    try {
      execFileSync(
        'security',
        ['delete-generic-password', '-s', this.service, '-a', env],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
      return true;
    } catch (err: any) {
      const stderrText = String(err?.stderr || '');
      if (err?.status === 44 || /could not be found/i.test(stderrText)) {
        return false;
      }
      throw new PortalError('CREDENTIAL_ERROR', '无法删除系统凭据库记录');
    }
  }
}

/**
 * 加密文件降级后端：AES-256-GCM 加密 + 0600 文件权限，适用于无钥匙串环境（Linux/SSH/容器）。
 */
export class FileCredentialBackend implements CredentialBackend {
  readonly kind = 'file' as const;
  private readonly dirPath: string;

  constructor(dirPath?: string) {
    this.dirPath = dirPath || process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR || path.join(os.homedir(), '.config', CLI_NAME);
  }

  private masterKeyPath(): string {
    return path.join(this.dirPath, 'master.key');
  }

  private readMasterKey(): Buffer | null {
    let key: Buffer;
    try {
      key = fs.readFileSync(this.masterKeyPath());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw new PortalError('CREDENTIAL_ERROR', '无法读取本地加密密钥');
    }
    if (key.length !== 32) {
      throw new PortalError('CREDENTIAL_ERROR', '本地加密密钥损坏，请恢复或移除 master.key 后重新执行 auth login');
    }
    return key;
  }

  private ensureMasterKey(): Buffer {
    const existing = this.readMasterKey();
    if (existing) return existing;
    const generated = randomBytes(32);
    try {
      fs.writeFileSync(this.masterKeyPath(), generated, { flag: 'wx', mode: 0o600 });
      return generated;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        const existingKey = this.readMasterKey();
        if (existingKey) return existingKey;
      }
      throw new PortalError('CREDENTIAL_ERROR', '无法初始化本地加密密钥');
    }
  }

  private filePath(env: PortalEnv): string {
    return path.join(this.dirPath, `credentials.${env}.enc`);
  }

  load(env: PortalEnv): string | null {
    const target = this.filePath(env);
    let raw: string;
    try {
      raw = fs.readFileSync(target, 'utf8').trim();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new PortalError('CREDENTIAL_ERROR', '无法读取本地凭据文件');
    }
    try {
      const parts = raw.split('.');
      const [version, ivB64, tagB64, dataB64] = parts;
      if (version !== 'v2' || parts.length !== 4 || parts.slice(1).some(part => !/^[A-Za-z0-9_-]+$/.test(part))) {
        throw new PortalError('CREDENTIAL_ERROR', '旧版或损坏的凭据已失效，请重新执行 auth login');
      }
      const iv = Buffer.from(ivB64, 'base64url');
      const tag = Buffer.from(tagB64, 'base64url');
      if (iv.length !== 12 || tag.length !== 16) {
        throw new PortalError('CREDENTIAL_ERROR', '本地凭据格式损坏，请重新执行 auth login');
      }
      const key = this.readMasterKey();
      if (!key) {
        throw new PortalError('CREDENTIAL_ERROR', '本地加密密钥已丢失，请重新执行 auth login');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(dataB64, 'base64url')),
        decipher.final(),
      ]);
      return plaintext.toString('utf8') || null;
    } catch (err) {
      if (err instanceof PortalError) throw err;
      throw new PortalError('CREDENTIAL_ERROR', '无法读取或解密本地凭据，请重新执行 auth login');
    }
  }

  save(env: PortalEnv, ticket: string): void {
    try {
      fs.mkdirSync(this.dirPath, { recursive: true, mode: 0o700 });
      const iv = randomBytes(12);
      const key = this.ensureMasterKey();
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(ticket, 'utf8'), cipher.final()]);
      const authTag = cipher.getAuthTag();
      const encoded = `v2.${iv.toString('base64url')}.${authTag.toString('base64url')}.${ciphertext.toString('base64url')}`;
      const target = this.filePath(env);
      const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        fs.writeFileSync(temporary, encoded, { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporary, target);
      } finally {
        try { fs.unlinkSync(temporary); } catch { /* 原子替换已完成，或临时文件未写成 */ }
      }
    } catch (err) {
      if (err instanceof PortalError) throw err;
      throw new PortalError('CREDENTIAL_ERROR', '无法写入加密凭据文件');
    }
  }

  delete(env: PortalEnv): boolean {
    const target = this.filePath(env);
    try {
      fs.unlinkSync(target);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new PortalError('CREDENTIAL_ERROR', '无法删除加密凭据文件');
    }
  }
}

class MigratingCredentialBackend implements CredentialBackend {
  readonly kind: CredentialBackend['kind'];

  constructor(
    private readonly primary: CredentialBackend,
    private readonly configDir: string,
    private readonly legacy?: Pick<CredentialBackend, 'load'>,
    private readonly keychainFence?: MacOsKeychainBackend,
  ) {
    this.kind = primary.kind;
  }

  private disabledPath(env: PortalEnv): string {
    return path.join(this.configDir, `credential-migration.${this.kind}.${env}.disabled`);
  }

  private isLegacyDisabled(env: PortalEnv): boolean {
    if (this.keychainFence) return this.keychainFence.load(env) !== null;
    try {
      fs.lstatSync(this.disabledPath(env));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new PortalError('CREDENTIAL_ERROR', '无法读取本机凭据迁移状态');
    }
  }

  private disableLegacy(env: PortalEnv): void {
    if (this.keychainFence) {
      this.keychainFence.save(env, 'disabled');
      return;
    }
    try {
      fs.writeFileSync(this.disabledPath(env), '', { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new PortalError('CREDENTIAL_ERROR', '无法阻止旧票据恢复，未清除当前凭据');
      }
    }
  }

  private withCredentialWriteLock<Result>(operation: () => Result): Result {
    const lockDir = path.join(this.configDir, `credential-migration.${this.kind}.lock`);
    try {
      fs.mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(lockDir, { mode: 0o700 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new PortalError('CREDENTIAL_ERROR', `凭据库正在写入，请重试；若持续失败，确认无相关进程后检查锁目录 ${lockDir}`);
      }
      throw new PortalError('CREDENTIAL_ERROR', '无法锁定本机凭据库');
    }
    try {
      return operation();
    } finally {
      try { fs.rmdirSync(lockDir); } catch { /* 不覆盖前序业务异常 */ }
    }
  }

  load(env: PortalEnv): string | null {
    const ticket = this.primary.load(env);
    if (ticket !== null || !this.legacy || this.isLegacyDisabled(env)) return ticket;
    return this.legacy.load(env);
  }

  /** 仅在实际需要票据时导入，持锁重查以免覆盖并发登录或恢复已退出的票据。 */
  loadForUse(env: PortalEnv): string | null {
    const ticket = this.primary.load(env);
    if (ticket !== null || !this.legacy || this.isLegacyDisabled(env)) return ticket;
    const legacyTicket = this.legacy.load(env);
    if (legacyTicket === null) return null;
    return this.withCredentialWriteLock(() => {
      const currentTicket = this.primary.load(env);
      if (currentTicket !== null || this.isLegacyDisabled(env)) return currentTicket;
      this.primary.save(env, legacyTicket);
      return legacyTicket;
    });
  }

  save(env: PortalEnv, ticket: string): void {
    this.withCredentialWriteLock(() => this.primary.save(env, ticket));
  }

  delete(env: PortalEnv): boolean {
    return this.withCredentialWriteLock(() => {
      const wasDisabled = this.isLegacyDisabled(env);
      if (!wasDisabled) this.disableLegacy(env);
      if (this.primary.delete(env)) return true;
      if (wasDisabled || !this.legacy) return false;
      try { return this.legacy.load(env) !== null; } catch { return false; }
    });
  }
}

export function createDefaultCredentialBackend(): CredentialBackend {
  const configRoot = path.join(os.homedir(), '.config');
  const currentDir = path.join(configRoot, CLI_NAME);
  const forceFile = process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND === 'file';
  if (!forceFile && process.platform === 'darwin') {
    const primary = new MacOsKeychainBackend();
    const legacy = new MacOsKeychainBackend(LEGACY_CLI_NAME);
    const fence = new MacOsKeychainBackend(`${CLI_NAME}-credential-migration`);
    return new MigratingCredentialBackend(primary, currentDir, legacy, fence);
  }
  const customDir = process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR;
  const storeDir = customDir || currentDir;
  const legacyDir = path.join(configRoot, LEGACY_CLI_NAME);
  const legacy = customDir ? undefined : new FileCredentialBackend(legacyDir);
  return new MigratingCredentialBackend(new FileCredentialBackend(storeDir), storeDir, legacy);
}

/** 解析当前票据；自检可用 readOnly 禁止旧状态迁移。 */
export function resolveCurrentTicket(
  env: PortalEnv,
  backend: CredentialBackend = createDefaultCredentialBackend(),
  readOnly = false,
): string | null {
  const injectedTicket = process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  if (injectedTicket) return injectedTicket;
  if (!readOnly && backend instanceof MigratingCredentialBackend) return backend.loadForUse(env);
  return backend.load(env);
}

export type CredentialSource = 'env' | 'keychain' | 'file' | 'none';

export interface CredentialInspection {
  /** 本次实际生效的票据来源；none 表示没有任何可用票据 */
  source: CredentialSource;
  backend: 'keychain' | 'file';
  envVarPresent: boolean;
  /** 环境变量命中时不探测凭据库，此字段缺省表示未探测 */
  storedTicketPresent?: boolean;
  /** 凭据库异常文案（CREDENTIAL_ERROR），供自检直接展示修复指引 */
  problem?: string;
}

/**
 * 只读探测票据来源：异常收敛为 problem 而不抛出，且绝不返回票据值。
 * 与 resolveCurrentTicket 同款短路——环境变量命中时不触碰凭据库，避免无谓的钥匙串访问。
 */
export function inspectCredentials(
  env: PortalEnv,
  backend: CredentialBackend = createDefaultCredentialBackend(),
): CredentialInspection {
  const backendKind = backend.kind;
  if (process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET) {
    return { source: 'env', backend: backendKind, envVarPresent: true };
  }
  try {
    const storedTicketPresent = backend.load(env) !== null;
    const source: CredentialSource = storedTicketPresent ? backendKind : 'none';
    return { source, backend: backendKind, envVarPresent: false, storedTicketPresent };
  } catch (err) {
    const problem = err instanceof Error ? err.message : String(err);
    return { source: 'none', backend: backendKind, envVarPresent: false, storedTicketPresent: false, problem };
  }
}

export function saveValidatedTicket(
  env: PortalEnv,
  ticket: string,
  backend: CredentialBackend = createDefaultCredentialBackend(),
): void {
  backend.save(env, ticket);
}

export function clearSavedTicket(
  env: PortalEnv,
  backend: CredentialBackend = createDefaultCredentialBackend(),
): boolean {
  return backend.delete(env);
}
