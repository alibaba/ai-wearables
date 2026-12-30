/**
 * @date 2026-12-01
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { InvalidArgumentError } from 'commander';

const SOURCE_BYTE_LIMIT = 1024 * 1024;

export interface AiuiSource {
  xml: string;
  dataSource: Record<string, unknown>;
  uri: string;
  xmlSha256: string;
  dataSha256: string;
}

export function readAiuiSource(xmlPath: string, dataPath?: string): AiuiSource {
  return readSourcePair({ xmlPath, dataPath });
}

export interface AiuiSourcePaths { xmlPath: string; dataPath?: string }
export interface AiuiSourceRevision extends AiuiSource { revision: number }

function readSourcePair({ xmlPath, dataPath }: AiuiSourcePaths, noFollow = false): AiuiSource {
  const xml = readSourceText(xmlPath, noFollow);
  if (xml.includes('\0')) {
    throw new InvalidArgumentError('XML 输入不能包含 NUL 空字符：原生内核会截断字符串');
  }

  const rootContent = xml.replace(/^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)+/, '');
  if (!rootContent) {
    throw new InvalidArgumentError('XML 输入不能为空');
  }
  if (!/^<view(?=[\s/>])/.test(rootContent)) {
    throw new InvalidArgumentError('XML 根标签必须是 view');
  }

  const dataSource = dataPath === undefined ? {} : readDataObject(readSourceText(dataPath, noFollow));
  const xmlSha256 = createHash('sha256').update(xml, 'utf8').digest('hex');
  const dataText = JSON.stringify(dataSource);
  const dataSha256 = createHash('sha256').update(dataText, 'utf8').digest('hex');
  const uri = `waft://lite/dsl/cli-preview/${xmlSha256.slice(0, 16)}`;
  return { xml, dataSource, uri, xmlSha256, dataSha256 };
}

function readDataObject(text: string): Record<string, unknown> {
  let dataSource: unknown;
  try { dataSource = JSON.parse(text); }
  catch { throw new InvalidArgumentError('输入文件不是合法 JSON'); }
  if (typeof dataSource !== 'object' || dataSource === null || Array.isArray(dataSource)) {
    throw new InvalidArgumentError('输入文件必须是 JSON 对象');
  }
  return dataSource as Record<string, unknown>;
}

function readSourceText(filePath: string, noFollow: boolean): string {
  let descriptor: number | undefined;
  try {
    const flags = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | (noFollow ? fs.constants.O_NOFOLLOW ?? 0 : 0);
    descriptor = fs.openSync(filePath, flags);
    const sourceFile = fs.fstatSync(descriptor);
    if (!sourceFile.isFile()) throw new InvalidArgumentError('输入路径必须是文件');
    if (sourceFile.size > SOURCE_BYTE_LIMIT) throw new InvalidArgumentError('输入文件不能超过 1 MiB');
    const bytes = Buffer.allocUnsafe(sourceFile.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = fs.readSync(descriptor, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    const after = fs.fstatSync(descriptor);
    if (length !== sourceFile.size || after.size !== sourceFile.size || after.mtimeMs !== sourceFile.mtimeMs) {
      throw new InvalidArgumentError('输入文件正在变化，请保存完毕后重试');
    }
    return bytes.toString('utf8', 0, length);
  } catch (error) {
    if (error instanceof InvalidArgumentError) throw error;
    throw new InvalidArgumentError(`无法读取输入文件：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

export function watchAiuiSource(paths: AiuiSourcePaths) {
  let bound: AiuiSourcePaths;
  try {
    bound = { xmlPath: fs.realpathSync(paths.xmlPath), dataPath: paths.dataPath && fs.realpathSync(paths.dataPath) };
  } catch { throw new InvalidArgumentError('无法读取指定的 XML 或 JSON 文件'); }
  const initial: AiuiSourceRevision = { ...readSourcePair(bound, true), revision: 1 };
  let current = initial;
  let sourceError: string | undefined;
  let debounce: NodeJS.Timeout | undefined;
  const refresh = () => {
    try {
      const candidate = readSourcePair(bound, true);
      if (candidate.xmlSha256 !== current.xmlSha256 || candidate.dataSha256 !== current.dataSha256) {
        current = { ...candidate, revision: current.revision + 1 };
      }
      sourceError = undefined;
    } catch (error) {
      if (error instanceof InvalidArgumentError && error.message && !error.message.startsWith('无法读取输入文件')) {
        sourceError = `${error.message}，保留上一有效版本`;
      } else {
        sourceError = '源文件暂时不可读或无效，保留上一有效版本';
      }
    }
  };
  const inputs = [bound.xmlPath, bound.dataPath].filter((file): file is string => file !== undefined);
  const watchers: fs.FSWatcher[] = [];
  for (const directory of new Set(inputs.map(file => path.dirname(file)))) {
    try {
      const watcher = fs.watch(directory, { persistent: false }, (_event, name) => {
        if (name && !inputs.includes(path.join(directory, name))) return;
        clearTimeout(debounce);
        debounce = setTimeout(refresh, 100).unref();
      });
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch { /* The verification interval still tracks this file. */ }
  }
  const check = setInterval(refresh, 3000).unref();
  return {
    initial,
    get current() { return current; },
    get sourceError() { return sourceError; },
    close() {
      clearInterval(check);
      clearTimeout(debounce);
      for (const watcher of watchers) watcher.close();
    },
  };
}
