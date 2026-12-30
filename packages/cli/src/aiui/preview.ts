/**
 * @date 2026-12-01
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { InvalidArgumentError } from 'commander';
import { CLI_NAME } from '../build-config.js';
import { PortalError } from '../client.js';
import { readAiuiSource, type AiuiSourcePaths } from './source.js';
import type { DetachedWorkbenchInput } from './preview-host.js';
import { buildPreviewReport, readPreviewArchive, type PreviewArchive, type PreviewRevision } from './report.js';
import type { AiuiRenderer, RenderedAiui } from './renderer.js';

export interface PreviewAiuiOptions {
  xml: string;
  data?: string;
  out: string;
  compare?: string;
  label?: string;
  browserPath?: string;
}

export interface AiuiPreviewCommandOptions extends Omit<PreviewAiuiOptions, 'out' | 'xml'> {
  /** 本地草稿；省略时须指定 --slug 走纯线上模式。 */
  xml?: string;
  out?: string;
  snapshot?: boolean;
  open?: boolean;
  /** 线上 Skill slug：启用云端模板、沙箱对话、TTS/ASR 与传图。 */
  slug?: string;
  /** 本地草稿模板名，用于匹配云端 Render；省略时按 XML 父目录/文件名推导。 */
  templateName?: string;
  orgId?: number;
}

type PreviewMode = { kind: 'interactive' } | { kind: 'hosted'; out?: string }
  | { kind: 'snapshot' | 'legacy'; out: string };

/** 空白 --slug 视为未提供，避免把无云端身份的工作台当成线上模式。 */
function cloudSlug(input: AiuiPreviewCommandOptions): string | undefined {
  const slug = input.slug?.trim();
  return slug ? slug : undefined;
}

export function chooseAiuiPreviewMode(input: AiuiPreviewCommandOptions, json: boolean): PreviewMode {
  const hasXml = input.xml !== undefined;
  if (!hasXml && cloudSlug(input) === undefined) {
    throw new InvalidArgumentError('请至少指定 --xml <file> 或 --slug <slug>');
  }
  if (input.data !== undefined && !hasXml) throw new InvalidArgumentError('--data 需配合 --xml 使用');
  const html = input.out !== undefined && /\.html$/i.test(input.out);
  const png = input.out !== undefined && /\.png$/i.test(input.out);
  if (input.out !== undefined && !html && !png) throw new InvalidArgumentError('--out 必须是 .png 或兼容的 .html 文件');
  if (html && !hasXml) throw new InvalidArgumentError('--out REPORT.html 兼容模式需要 --xml <file>');
  if ((input.compare !== undefined || input.label !== undefined) && !html) {
    throw new InvalidArgumentError('--compare / --label 仅适用于 --out REPORT.html 兼容模式');
  }
  if (input.snapshot && !png) throw new InvalidArgumentError('--snapshot 需要 --out FRAME.png');
  if (input.open === false && (json || input.out !== undefined || input.snapshot)) {
    throw new InvalidArgumentError('--no-open 仅适用于前台交互预览');
  }
  if (html) return { kind: 'legacy', out: input.out! };
  if (input.snapshot || (!json && png)) return { kind: 'snapshot', out: input.out! };
  if (json) return { kind: 'hosted', out: input.out };
  return { kind: 'interactive' };
}

export interface PreviewAiuiResult {
  htmlPath: string;
  pngPath: string;
  revisionCount: number;
  engine: RenderedAiui['engine'];
  warnings: string[];
  deviceVerified: false;
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PortalError('PREVIEW_CANCELLED', 'AIUI 预览已中断');
}

function validateOutput(directory: string, targets: string[]): void {
  try {
    if (!fs.statSync(directory).isDirectory()) throw new InvalidArgumentError('输出父路径必须是目录');
    for (const target of targets) {
      if (fs.lstatSync(target, { throwIfNoEntry: false })) {
        throw new InvalidArgumentError(`输出文件已存在，不覆盖：${target}`);
      }
    }
  } catch (error) {
    if (error instanceof InvalidArgumentError) throw error;
    throw new InvalidArgumentError(`无法使用输出目录：${error instanceof Error ? error.message : String(error)}`);
  }
}

function writePreviewFiles(outputs: Array<{ file: string; content: Uint8Array | string }>): () => boolean {
  const created: Array<{ file: string; fd: number; dev: bigint; ino: bigint }> = [];
  const cleanup = () => {
    let cleanupFailed = false;
    for (const entry of created) {
      try {
        const current = fs.lstatSync(entry.file, { bigint: true, throwIfNoEntry: false });
        if (current?.dev === entry.dev && current.ino === entry.ino) fs.unlinkSync(entry.file);
      } catch { cleanupFailed = true; }
    }
    return !cleanupFailed;
  };
  let failed = false;
  let failure: unknown;
  try {
    for (const { file } of outputs) {
      const fd = fs.openSync(file, 'wx', 0o600);
      const identity = fs.fstatSync(fd, { bigint: true });
      created.push({ file, fd, dev: identity.dev, ino: identity.ino });
    }
    outputs.forEach(({ content }, index) => fs.writeFileSync(created[index].fd, content));
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    for (const entry of created) {
      try { fs.closeSync(entry.fd); }
      catch (error) { if (!failed) { failed = true; failure = error; } }
    }
  }
  if (!failed) return cleanup;
  const reason = failure instanceof Error ? failure.message : String(failure);
  const note = cleanup() ? '' : '；清理失败，请检查本次输出路径';
  throw new InvalidArgumentError(`无法写入预览文件：${reason}${note}`);
}

/** 从本地草稿生成一轮私有快照和包含历史的离线报告，不访问平台。 */
export async function previewAiui(input: PreviewAiuiOptions, render: AiuiRenderer, signal?: AbortSignal): Promise<PreviewAiuiResult> {
  checkCancelled(signal);
  const htmlPath = path.resolve(input.out);
  if (!/\.html$/i.test(htmlPath)) throw new InvalidArgumentError('--out 必须是 .html 文件');
  const pngPath = htmlPath.slice(0, -5) + '.png';
  const directory = path.dirname(htmlPath);
  const xmlPath = path.resolve(input.xml);
  const dataPath = input.data === undefined ? undefined : path.resolve(input.data);
  const comparePath = input.compare === undefined ? undefined : path.resolve(input.compare);
  for (const sourcePath of [xmlPath, dataPath, comparePath]) {
    if (sourcePath === htmlPath || sourcePath === pngPath) {
      throw new InvalidArgumentError('输入与输出不能使用同一路径');
    }
  }
  validateOutput(directory, [pngPath, htmlPath]);
  const previous: PreviewArchive = comparePath === undefined
    ? { schemaVersion: 1, revisions: [] } : readPreviewArchive(comparePath);
  if (previous.revisions.length >= 100) throw new InvalidArgumentError('历史已达 100 轮，请使用新的报告');
  const source = readAiuiSource(xmlPath, dataPath);
  checkCancelled(signal);
  const rendered = await render(source, { browserPath: input.browserPath, signal });
  checkCancelled(signal);
  const image = `data:image/png;base64,${Buffer.from(rendered.png).toString('base64')}`;
  const revision: PreviewRevision = {
    label: input.label || `第 ${previous.revisions.length + 1} 轮`,
    createdAt: new Date().toISOString(),
    xmlSha256: source.xmlSha256,
    dataSha256: source.dataSha256,
    image,
    engine: rendered.engine,
    warnings: rendered.warnings,
  };
  const archive: PreviewArchive = { schemaVersion: 1, revisions: [...previous.revisions, revision] };
  const html = buildPreviewReport(archive);
  checkCancelled(signal);
  writePreviewFiles([{ file: pngPath, content: rendered.png }, { file: htmlPath, content: html }]);
  return { htmlPath, pngPath, revisionCount: archive.revisions.length, engine: rendered.engine, warnings: rendered.warnings, deviceVerified: false };
}

function sourcePaths(input: AiuiPreviewCommandOptions): AiuiSourcePaths | undefined {
  if (input.xml === undefined) return undefined;
  return { xmlPath: path.resolve(input.xml), dataPath: input.data === undefined ? undefined : path.resolve(input.data) };
}

/** --template-name 优先；否则 template.xml 取父目录名，其余取去掉 .xml 的文件名。 */
function deriveTemplateName(input: AiuiPreviewCommandOptions): string | undefined {
  if (input.xml === undefined) return undefined;
  if (input.templateName !== undefined) return input.templateName;
  const xmlPath = path.resolve(input.xml);
  const fileName = path.basename(xmlPath);
  return /^template\.xml$/i.test(fileName) ? path.basename(path.dirname(xmlPath)) : fileName.replace(/\.xml$/i, '');
}

/** 三态共用的工作台入参：无 --xml 时不带 source，无 --slug 时不带云端身份。 */
function workbenchInput(input: AiuiPreviewCommandOptions): DetachedWorkbenchInput {
  const source = sourcePaths(input);
  const localTemplateName = deriveTemplateName(input);
  const slug = cloudSlug(input);
  return {
    ...(source === undefined ? {} : { source }),
    ...(localTemplateName === undefined ? {} : { localTemplateName }),
    ...(slug === undefined ? {} : { slug }),
    ...(input.orgId === undefined ? {} : { orgId: input.orgId }),
  };
}

/**
 * 纯线上模式没有本地草稿可读：子进程的通用本地草稿失败文案必须换成模式准确的云端指引，
 * 其余具体原因（如 XML 语法、宿主启动失败）原样透传，不吞掉真实诊断。
 */
export function cloudStartupFailure(error: unknown): unknown {
  if (error instanceof InvalidArgumentError && error.message.includes('本地 XML/JSON 草稿')) {
    return new InvalidArgumentError(`线上模板预览启动失败：请确认 --slug 有效；未登录时先执行 ${CLI_NAME} auth login`);
  }
  return error;
}

function startBrowser(url: string, browserPath: string | undefined, onError: () => void) {
  const command = browserPath || (process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open');
  const args = !browserPath && process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
    child.once('error', onError);
    if (!browserPath) child.once('exit', code => { if (code !== 0) onError(); });
    child.unref();
  } catch { onError(); }
}

/** Runs the user-owned session until it is stopped from the page or terminal. */
export async function serveAiuiWorkbench(input: AiuiPreviewCommandOptions, signal: AbortSignal, stderr: (message: string) => void) {
  checkCancelled(signal);
  const { startAiuiRuntime } = await import('./runtime.js');
  const runtime = await startAiuiRuntime(workbenchInput(input));
  const cancel = () => { void runtime.close(); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    checkCancelled(signal);
    stderr(`AIUI 工作台：${runtime.url}\n按 Ctrl+C 或页面上的停止按钮（停止预览/停止联调）结束。\n`);
    if (input.open !== false) startBrowser(runtime.url, input.browserPath, () => stderr('浏览器未自动打开，请手动打开上方工作台链接。\n'));
    await runtime.closed;
  } finally {
    signal.removeEventListener('abort', cancel);
    await runtime.close();
  }
}

/** Captures a 640×290 PNG and optionally gives the workspace to a bounded child process. */
export async function captureAiuiPreview(input: AiuiPreviewCommandOptions, hosted: boolean, signal: AbortSignal) {
  checkCancelled(signal);
  const source = sourcePaths(input);
  const slug = cloudSlug(input);
  const out = input.out === undefined ? undefined : path.resolve(input.out);
  if (out !== undefined) {
    if (source !== undefined && (out === source.xmlPath || out === source.dataPath)) {
      throw new InvalidArgumentError('输入与输出不能使用同一路径');
    }
    validateOutput(path.dirname(out), [out]);
  }
  if (source !== undefined) readAiuiSource(source.xmlPath, source.dataPath);
  const { captureAiuiWorkbench } = await import('./renderer.js');
  const { startAiuiRuntime } = await import('./runtime.js');
  const { startDetachedWorkbench } = await import('./preview-host.js');
  const options = workbenchInput(input);
  const lease = hosted
    ? await startDetachedWorkbench(options, out === undefined, signal).catch((error: unknown) => {
      throw source === undefined ? cloudStartupFailure(error) : error;
    })
    : undefined;
  const runtime = lease ? undefined : await startAiuiRuntime(options);
  let discard: (() => boolean) | undefined;
  try {
    const capture = await captureAiuiWorkbench(lease?.url ?? runtime!.url, { signal, browserPath: input.browserPath });
    const pngPath = out ?? lease!.tempPngPath!;
    checkCancelled(signal);
    discard = writePreviewFiles([{ file: pngPath, content: capture.png }]);
    if (lease) await lease.commit(signal);
    checkCancelled(signal);
    return {
      pngPath, sourceRevision: capture.sourceRevision, engine: capture.engine, warnings: capture.warnings, deviceVerified: false,
      ...(slug === undefined ? {} : { slug }),
      ...(lease && { previewUrl: lease.url, expiresAt: lease.expiresAt, idleTimeoutSeconds: lease.idleTimeoutSeconds }),
    };
  } catch (error) {
    discard?.();
    lease?.abort();
    throw error;
  } finally { await runtime?.close(); }
}
