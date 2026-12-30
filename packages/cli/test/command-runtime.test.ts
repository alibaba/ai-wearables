/**
 * 命令公共代码：受控文件输出、显式确认、JSON 输入与运行时懒加载测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { InvalidArgumentError } from 'commander';

import {
  createCommandRuntime,
  parsePositiveInt,
  readJsonObject,
  requireConfirmation,
  withStreamSignal,
  writePrivateJson,
} from '../src/command-runtime.js';
import { PortalError, type PortalApi } from '../src/client.js';
import { runCli } from '../src/cli.js';

test('受控输出不覆盖已有文件', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-output-'));
  const file = path.join(directory, 'result.json');
  try {
    writePrivateJson(file, { version: '1' });
    assert.throws(() => writePrivateJson(file, { version: '2' }));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: '1' });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.throws(() => requireConfirmation(false, '删除插件'), InvalidArgumentError);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('显式确认后放行', () => {
  requireConfirmation(true, '删除插件');
});

test('withStreamSignal cleans successful and failed consumption scopes', async () => {
  for (const fail of [false, true]) {
    const sigintCount = process.listenerCount('SIGINT');
    const sigtermCount = process.listenerCount('SIGTERM');
    let capturedSignal: AbortSignal | undefined;
    const pending = withStreamSignal(async signal => {
      capturedSignal = signal;
      assert.equal(signal.aborted, false);
      assert.equal(process.listenerCount('SIGINT'), sigintCount + 1);
      assert.equal(process.listenerCount('SIGTERM'), sigtermCount + 1);
      if (fail) throw new PortalError('QA_FAILED', 'test failure');
      return 'completed';
    });
    if (fail) await assert.rejects(pending, error => error instanceof PortalError && error.code === 'QA_FAILED');
    else assert.equal(await pending, 'completed');
    assert.equal(capturedSignal?.aborted, true);
    assert.equal(process.listenerCount('SIGINT'), sigintCount);
    assert.equal(process.listenerCount('SIGTERM'), sigtermCount);
  }
});

test('readJsonObject 只接受 JSON 对象', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-input-'));
  try {
    const file = path.join(directory, 'input.json');
    fs.writeFileSync(file, '{"name":"工具"}');
    assert.deepEqual(await readJsonObject(file), { name: '工具' });
    fs.writeFileSync(file, '[1,2]');
    await assert.rejects(() => readJsonObject(file), InvalidArgumentError);
    fs.writeFileSync(file, 'null');
    await assert.rejects(() => readJsonObject(file), InvalidArgumentError);
    fs.writeFileSync(file, '{broken');
    await assert.rejects(() => readJsonObject(file), InvalidArgumentError);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('parsePositiveInt 拒绝非正整数', () => {
  assert.equal(parsePositiveInt('3'), 3);
  for (const raw of ['0', '-1', '1.5', 'abc', '']) {
    assert.throws(() => parsePositiveInt(raw), InvalidArgumentError);
  }
});

test('runtime.portal 懒创建且只创建一次同一客户端', () => {
  const stub: PortalApi = {
    identity: async () => ({ isLogin: true }),
    query: async () => ({}),
    request: async <T>() => undefined as T,
    stream: async function* () {},
  };
  let created = 0;
  const runtime = createCommandRuntime({
    createApi: () => {
      created += 1;
      return stub;
    },
    readResource: async () => {},
    emitSuccess: () => {},
    stdout: () => {},
    stderr: () => {},
    json: true,
  });
  assert.equal(created, 0);
  assert.equal(runtime.portal(), stub);
  assert.equal(runtime.portal(), stub);
  assert.equal(created, 1);
});

test('emitEvent JSON 模式逐行事件 envelope，非 JSON 模式输出事件本体', () => {
  const lines: string[] = [];
  const runtimeJson = createCommandRuntime({
    createApi: () => {
      throw new Error('不应创建客户端');
    },
    readResource: async () => {},
    emitSuccess: () => {},
    stdout: text => lines.push(text),
    stderr: () => {},
    json: true,
  });
  runtimeJson.emitEvent({ delta: '中文' });
  assert.deepEqual(JSON.parse(lines[0]), {
    success: true,
    data: { type: 'event', event: { delta: '中文' } },
  });
  const plain: string[] = [];
  const runtimeText = createCommandRuntime({
    createApi: () => {
      throw new Error('不应创建客户端');
    },
    readResource: async () => {},
    emitSuccess: () => {},
    stdout: text => plain.push(text),
    stderr: () => {},
    json: false,
  });
  runtimeText.emitEvent({ delta: '中文' });
  assert.deepEqual(JSON.parse(plain[0]), { delta: '中文' });
});

test('help 不创建客户端也不读取凭据', async () => {
  const forbid = () => {
    throw new Error('help 不应创建客户端');
  };
  const out: string[] = [];
  const code = await runCli(['--help'], {
    stdout: text => out.push(text),
    stderr: text => out.push(text),
    createPortal: forbid,
    createApi: forbid,
  });
  assert.equal(code, 0);
  const sub: string[] = [];
  const subCode = await runCli(['skill', 'list', '--help'], {
    stdout: text => sub.push(text),
    stderr: text => sub.push(text),
    createPortal: forbid,
    createApi: forbid,
  });
  assert.equal(subCode, 0);
});

test('PortalError.details 仅存在时进入 JSON 错误输出', async () => {
  const out: string[] = [];
  const code = await runCli(['skill', 'get', 's', '--json'], {
    stdout: text => out.push(text),
    stderr: () => {},
    createPortal: () => {
      throw new PortalError('BUSINESS_ERROR', '平台拒绝请求', { safe: 'detail' });
    },
  });
  assert.equal(code, 1);
  const envelope = JSON.parse(out.join(''));
  assert.equal(envelope.success, false);
  assert.deepEqual(envelope.error.details, { safe: 'detail' });

  const plainOut: string[] = [];
  const plainCode = await runCli(['skill', 'get', 's', '--json'], {
    stdout: text => plainOut.push(text),
    stderr: () => {},
    createPortal: () => {
      throw new PortalError('AUTH_REQUIRED', '请执行 auth login');
    },
  });
  assert.equal(plainCode, 1);
  const plainEnvelope = JSON.parse(plainOut.join(''));
  assert.equal('details' in plainEnvelope.error, false);
});
test('文件输入输出错误按用法错误退出 2', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-fs-err-'));
  try {
    await assert.rejects(() => readJsonObject(path.join(directory, 'missing.json')), InvalidArgumentError);
    const file = path.join(directory, 'exists.json');
    writePrivateJson(file, { a: 1 });
    assert.throws(() => writePrivateJson(file, { a: 2 }), InvalidArgumentError);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('readJsonObject 支持 --input - 从 stdin 读取，校验非 TTY、对象类型与 2 MiB 上限', async () => {
  assert.rejects(
    () => readJsonObject('-', { stdinIsTTY: true }),
    (err: unknown) => err instanceof InvalidArgumentError && err.message.includes('交互终端'),
  );

  async function* chunksOf(...texts: string[]): AsyncGenerator<string> {
    for (const text of texts) yield text;
  }

  assert.deepEqual(
    await readJsonObject('-', { stdinIsTTY: false, stdin: chunksOf('{"name":"stdin-plugin",', '"type":"open_api","config":{}}') }),
    { name: 'stdin-plugin', type: 'open_api', config: {} },
  );
  await assert.rejects(
    () => readJsonObject('-', { stdinIsTTY: false, stdin: chunksOf('[1,2,3]') }),
    InvalidArgumentError,
  );
  await assert.rejects(
    () => readJsonObject('-', { stdinIsTTY: false, stdin: chunksOf(`{"data":"${'a'.repeat(2 * 1024 * 1024 + 16)}"}`) }),
    (err: unknown) => err instanceof InvalidArgumentError && err.message.includes('2 MiB'),
  );
});

test('readJsonObject 读取延迟到达的 stdin 分片，不因管道暂时无数据而失败', async () => {
  async function* delayed(): AsyncGenerator<string> {
    await new Promise(resolve => setTimeout(resolve, 120));
    yield '{"name":"late"}';
    await new Promise(resolve => setTimeout(resolve, 60));
    yield '';
  }
  assert.deepEqual(await readJsonObject('-', { stdinIsTTY: false, stdin: delayed() }), { name: 'late' });
});

test('真实管道延迟写入 --input - 不再报 EAGAIN（子进程回归）', async () => {
  const cli = fileURLToPath(new URL('../src/index.js', import.meta.url));
  const child = spawn(process.execPath, [cli, 'tool', 'update', 'AAA', '--input', '-', '--json'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  setTimeout(() => {
    child.stdin.write('{"unionCode":"BBB"}');
    child.stdin.end();
  }, 300);
  const code = await new Promise(resolve => child.once('close', resolve));
  assert.equal(code, 2);
  const envelope = JSON.parse(stdout.trim());
  assert.equal(envelope.error.code, 'USAGE_ERROR');
  assert.ok(envelope.error.message.includes('不一致'), `期望 code 冲突而非读管道失败：${envelope.error.message}`);
});
