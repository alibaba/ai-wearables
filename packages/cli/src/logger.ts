/**
 * 通用结构化日志抽象（标准 debug/info/warn/error 接口，自动脱敏与长文本截断）
 * @date 2026-11-24
 */
import type { PortalEnv } from './auth/credentials.js';
import { buildConfig } from './build-config.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

export interface Logger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  env?: PortalEnv;
  level?: LogLevel;
  stderr?: (text: string) => void;
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEYS = new Set([
  'ticket',
  'devicesecret',
  'verifier',
  'pairingcode',
  'x-qwen-ticket',
  'authorization',
  'cookie',
]);

const MAX_FIELD_LENGTH = 240;

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error', 'silent']);

function resolveDefaultLevel(env: PortalEnv): LogLevel {
  return env === 'pre' ? 'debug' : 'silent';
}

export function resolveEnvLogLevel(raw: string | undefined = process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL): LogLevel | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase() as LogLevel;
  return VALID_LOG_LEVELS.has(normalized) ? normalized : undefined;
}

function formatFieldValue(key: string, value: unknown): string {
  if (SENSITIVE_KEYS.has(key.toLowerCase())) {
    return '[REDACTED]';
  }
  const normalized = String(value).replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_FIELD_LENGTH) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_FIELD_LENGTH)}...`;
}

/**
 * 创建带作用域的结构化 Logger（统一写 stderr，避免污染 --json 的 stdout）。
 */
export function createLogger(scope: string, options: LoggerOptions = {}): Logger {
  const env = options.env || buildConfig.env;
  const level = options.level || resolveEnvLogLevel() || resolveDefaultLevel(env);
  const threshold = LEVEL_PRIORITY[level];
  const stderr = options.stderr || (text => process.stderr.write(text));

  const write = (level: Exclude<LogLevel, 'silent'>, event: string, fields?: Record<string, unknown>) => {
    if (LEVEL_PRIORITY[level] < threshold) {
      return;
    }
    const pairs: string[] = [`event=${event}`];
    if (fields) {
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || value === null || value === '') {
          continue;
        }
        pairs.push(`${key}=${formatFieldValue(key, value)}`);
      }
    }
    stderr(`[${env}][${level}][${scope}] ${pairs.join(' ')}\n`);
  };

  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}
