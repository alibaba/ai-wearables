/** @date 2026-12-01 */
import { fork, type ChildProcess } from 'node:child_process';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InvalidArgumentError } from 'commander';
import { PortalError } from '../client.js';
import { createAiuiCloudBridge } from './cloud-bridge.js';
import { startAiuiRuntime, type AiuiWorkbenchHandle } from './runtime.js';
import type { AiuiSourcePaths } from './source.js';

const IDLE_SECONDS = 30 * 60;
const MAX_LIFETIME_MS = 2 * 60 * 60 * 1000;

export interface DetachedWorkbenchInput {
  source?: AiuiSourcePaths;
  localTemplateName?: string;
  slug?: string;
  orgId?: number;
}

type ParentMessage = ({ stage: 'start'; temporary: boolean } & DetachedWorkbenchInput) | { stage: 'commit' };
type ChildMessage = { stage: 'ready'; url: string; expiresAt: string; tempPngPath?: string }
  | { stage: 'committed' } | { stage: 'failed'; usage: boolean; message?: string };

type HostedPreview = {
  url: string;
  expiresAt: string;
  idleTimeoutSeconds: number;
  tempPngPath?: string;
  commit(signal: AbortSignal): Promise<void>;
  abort(): void;
};

function waitForReply<Stage extends 'ready' | 'committed'>(child: ChildProcess, request: ParentMessage,
  expected: Stage, timeoutMs: number, signal: AbortSignal): Promise<Extract<ChildMessage, { stage: Stage }>> {
  return new Promise((resolve, reject) => {
    const unreachable = () => failure(new PortalError('AIUI_RENDER_FAILED', '本地预览服务提前退出或未能启动'));
    const cancel = () => failure(new PortalError('PREVIEW_CANCELLED', 'AIUI 预览已中断'));
    const receive = (reply: ChildMessage) => {
      if (reply.stage === 'failed') {
        const reason = typeof reply.message === 'string' && reply.message.trim()
          ? reply.message.trim().slice(0, 240)
          : '无法读取有效的本地 XML/JSON 草稿';
        return failure(reply.usage
          ? new InvalidArgumentError(reason)
          : new PortalError('AIUI_RENDER_FAILED', '无法启动本地预览服务'));
      }
      if (reply.stage !== expected) return;
      cleanup();
      resolve(reply as Extract<ChildMessage, { stage: Stage }>);
    };
    const timer = setTimeout(unreachable, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', unreachable);
      child.off('disconnect', unreachable);
      child.off('error', unreachable);
      signal.removeEventListener('abort', cancel);
    };
    const failure = (error: Error) => { cleanup(); reject(error); };
    child.on('message', receive);
    child.once('exit', unreachable);
    child.once('disconnect', unreachable);
    child.once('error', unreachable);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) return cancel();
    if (!child.connected) return unreachable();
    child.send(request, error => { if (error) unreachable(); });
  });
}

export async function startDetachedWorkbench(input: AiuiSourcePaths | DetachedWorkbenchInput, temporary: boolean, signal: AbortSignal): Promise<HostedPreview> {
  if (signal.aborted) throw new PortalError('PREVIEW_CANCELLED', 'AIUI 预览已中断');
  const options: DetachedWorkbenchInput = 'xmlPath' in input ? { source: input } : input;
  const entry = fileURLToPath(import.meta.url);
  const env: NodeJS.ProcessEnv = {};
  for (const name of ['TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'SystemDrive', 'LANG', 'TZ']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  // 仅云端模式需要凭据与代理环境；纯本地草稿不向子进程泄露票据。
  if (options.slug) {
    for (const name of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'QIANWEN_DEVICE_CLI_CREDENTIALS_DIR', 'QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND', 'QIANWEN_DEVICE_CLI_QWEN_TICKET', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
  }
  const child = fork(entry, [], { detached: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env });
  child.on('error', () => {});
  const abort = () => {
    if (child.connected) child.disconnect();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  };
  try {
    const ready = await waitForReply(child, { stage: 'start', ...options, temporary }, 'ready', 12000, signal);
    return {
      ...ready,
      idleTimeoutSeconds: IDLE_SECONDS,
      async commit(commitSignal) {
        await waitForReply(child, { stage: 'commit' }, 'committed', 5000, commitSignal);
        if (child.connected) child.disconnect();
        child.unref();
      },
      abort,
    };
  } catch (error) { abort(); throw error; }
}

function runPreviewChild() {
  let runtime: AiuiWorkbenchHandle | undefined;
  let tempDirectory: string | undefined;
  let idle: NodeJS.Timeout | undefined;
  let lifetime: NodeJS.Timeout | undefined;
  let starting = false;
  let committed = false;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(idle);
    clearTimeout(lifetime);
    await runtime?.close();
    if (tempDirectory) {
      await unlink(path.join(tempDirectory, 'preview.png')).catch(() => {});
      await rmdir(tempDirectory).catch(() => {});
    }
    if (process.connected) process.disconnect?.();
  };
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => { void stop(); }, IDLE_SECONDS * 1000).unref();
  };
  const reply = (message: ChildMessage) => {
    if (process.connected) process.send?.(message, error => { if (error) void stop(); });
  };
  process.once('disconnect', () => { if (!committed) void stop(); });
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  process.on('message', (message: ParentMessage) => {
    if (message.stage === 'commit') {
      if (!runtime || stopping) return;
      committed = true;
      reply({ stage: 'committed' });
      return;
    }
    if (starting || stopping) return;
    starting = true;
    void (async () => {
      try {
        runtime = await startAiuiRuntime({
          ...(message.source === undefined ? {} : { source: message.source }),
          ...(message.localTemplateName === undefined ? {} : { localTemplateName: message.localTemplateName }),
          ...(message.slug === undefined ? {} : { slug: message.slug }),
          ...(message.orgId === undefined ? {} : { orgId: message.orgId }),
          ...(message.slug ? { cloud: createAiuiCloudBridge({ slug: message.slug, orgId: message.orgId }) } : {}),
          onActivity: touch,
        });
        if (stopping) { await runtime.close(); return; }
        if (message.temporary) {
          const directory = await mkdtemp(path.join(tmpdir(), 'qianwen-device-cli-aiui-preview-'));
          if (stopping) { await rmdir(directory); return; }
          tempDirectory = directory;
        }
        touch();
        lifetime = setTimeout(() => { void stop(); }, MAX_LIFETIME_MS).unref();
        const expiresAt = new Date(Date.now() + MAX_LIFETIME_MS).toISOString();
        void runtime.closed.then(stop);
        reply({ stage: 'ready', url: runtime.url, expiresAt,
          tempPngPath: tempDirectory ? path.join(tempDirectory, 'preview.png') : undefined });
      } catch (error) {
        const usage = error instanceof InvalidArgumentError;
        const message = usage && error.message ? error.message.slice(0, 240) : undefined;
        if (process.connected) process.send?.({ stage: 'failed', usage, message }, () => { void stop(); });
        else await stop();
      }
    })();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.send) runPreviewChild();
