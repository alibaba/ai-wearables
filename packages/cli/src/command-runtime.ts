/**
 * 业务命令公共运行时：受控输入输出、显式确认与懒加载门户客户端
 * @date 2026-11-25
 */
import fs from 'node:fs';
import { InvalidArgumentError, type Command } from 'commander';

import type { PortalApi } from './client.js';

export interface CommandRuntime {
  portal(): PortalApi;
  readResource(
    service: string,
    operation: string,
    fields: Record<string, unknown>,
    summarize?: (data: unknown) => unknown,
  ): Promise<void>;
  emitSuccess(data: unknown): void;
  emitEvent(data: unknown): void;
  stderr(text: string): void;
  json: boolean;
}

export type RegisterCommands = (program: Command, runtime: CommandRuntime) => void;

export interface CommandRuntimeOptions {
  createApi: () => PortalApi;
  readResource: CommandRuntime['readResource'];
  emitSuccess: (data: unknown) => void;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  json: boolean;
}

export function createCommandRuntime(options: CommandRuntimeOptions): CommandRuntime {
  let api: PortalApi | undefined;
  return {
    portal: () => (api ??= options.createApi()),
    readResource: options.readResource,
    emitSuccess: options.emitSuccess,
    emitEvent: data => {
      const line = options.json
        ? JSON.stringify({ success: true, data: { type: 'event', event: data } })
        : JSON.stringify(data);
      options.stdout(`${line}\n`);
    },
    stderr: options.stderr,
    json: options.json,
  };
}

export async function withStreamSignal<T>(consume: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    return await consume(controller.signal);
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    controller.abort();
  }
}

export function parsePositiveInt(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new InvalidArgumentError('必须是大于等于 1 的整数');
  }
  return value;
}

export function requireConfirmation(yes: boolean, action: string): void {
  if (!yes) {
    throw new InvalidArgumentError(`${action}需要显式 --yes`);
  }
}

const STDIN_BYTE_LIMIT = 2 * 1024 * 1024;

export interface ReadJsonOptions {
  stdin?: AsyncIterable<Uint8Array | string>;
  stdinIsTTY?: boolean;
}

async function readStdinText(options: ReadJsonOptions): Promise<string> {
  if (options.stdinIsTTY ?? Boolean(process.stdin.isTTY)) {
    throw new InvalidArgumentError('--input - 需要从管道或重定向读取标准输入，当前为交互终端');
  }
  const source = options.stdin ?? process.stdin;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of source) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > STDIN_BYTE_LIMIT) {
      if (source === process.stdin) process.stdin.destroy();
      throw new InvalidArgumentError('标准输入不能超过 2 MiB');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

export function readTextFile(file: string): string {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) {
      throw new InvalidArgumentError('输入路径必须是文件');
    }
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err instanceof InvalidArgumentError) throw err;
    throw new InvalidArgumentError(`无法读取输入文件：${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function readJsonObject(file: string, options: ReadJsonOptions = {}): Promise<Record<string, unknown>> {
  const fromStdin = file === '-';
  const label = fromStdin ? '标准输入' : '输入文件';
  const text = fromStdin ? await readStdinText(options) : readTextFile(file);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InvalidArgumentError(`${label}不是合法 JSON`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidArgumentError(`${label}必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

export function writePrivateFile(file: string, text: string): void {
  try {
    fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      throw new InvalidArgumentError('输出文件已存在，不覆盖');
    }
    throw new InvalidArgumentError(`无法写入输出文件：${err instanceof Error ? err.message : String(err)}`);
  }
}

export function writePrivateJson(file: string, value: unknown): void {
  writePrivateFile(file, `${JSON.stringify(value, null, 2)}\n`);
}