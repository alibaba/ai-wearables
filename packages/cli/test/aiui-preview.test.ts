/**
 * @date 2026-12-01
 */
import assert from 'node:assert/strict';
import childProcess, { type ForkOptions } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { InvalidArgumentError } from 'commander';
import { runCli } from '../src/cli.js';
import { buildConfig } from '../src/build-config.js';
import { PortalError } from '../src/client.js';
import { buildPreviewReport, readPreviewArchive, type PreviewArchive } from '../src/aiui/report.js';
import type { AiuiRenderer, RenderedAiui } from '../src/aiui/renderer.js';
import { captureAiuiPreview, cloudStartupFailure, previewAiui } from '../src/aiui/preview.js';
import { startDetachedWorkbench } from '../src/aiui/preview-host.js';

test('只有云端预览子进程继承新凭据变量，旧票据不透传', async context => {
  const originalEnv = process.env;
  process.env = {
    ...originalEnv, QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file',
    QIANWEN_DEVICE_CLI_CREDENTIALS_DIR: '/fixture/credentials',
    QIANWEN_DEVICE_CLI_QWEN_TICKET: 'fixture-ticket', GOP_QWEN_TICKET: 'retired-ticket',
  };
  const spawnedEnvironments: NodeJS.ProcessEnv[] = [];
  const stopAtFork = new Error('inspect fork boundary');
  const fork = context.mock.method(childProcess, 'fork', (_entry: string, _args: string[], options: ForkOptions) => {
    spawnedEnvironments.push(options.env ?? {});
    throw stopAtFork;
  });
  syncBuiltinESMExports();
  try {
    const signal = new AbortController().signal;
    await assert.rejects(startDetachedWorkbench({ xmlPath: 'fixture.xml' }, true, signal), stopAtFork);
    await assert.rejects(startDetachedWorkbench({ slug: 'fixture-slug' }, true, signal), stopAtFork);
  } finally {
    fork.mock.restore();
    syncBuiltinESMExports();
    process.env = originalEnv;
  }
  const [local, sandbox] = spawnedEnvironments;
  assert.deepEqual(Object.keys(local).filter(name => /CREDENTIAL|QWEN_TICKET/.test(name)), []);
  assert.equal(sandbox.QIANWEN_DEVICE_CLI_QWEN_TICKET, 'fixture-ticket');
  assert.equal(sandbox.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR, '/fixture/credentials');
  assert.equal(sandbox.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND, 'file');
  assert.equal(sandbox.GOP_QWEN_TICKET, undefined);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAoAAAAEiCAAAAABMmjyHAAAAy0lEQVR4nO3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAN4G1kAAAa1wCYQAAAAASUVORK5CYII=', 'base64');
const rendered: RenderedAiui = { png, engine: { version: '0.2.11', wasmSha256: 'c'.repeat(64), browserVersion: 'test' }, warnings: [] };

function draft(context: TestContext) {
  const directory = fs.mkdtempSync(path.join(fileURLToPath(new URL('.', import.meta.url)), 'aiui-preview-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const xml = path.join(directory, 'template.xml');
  const data = path.join(directory, 'data.json');
  const out = path.join(directory, 'preview.html');
  const pngPath = path.join(directory, 'preview.png');
  fs.writeFileSync(xml, '<view><label text="{{title}}" /></view>');
  fs.writeFileSync(data, '{"title":"杭州"}');
  return { directory, xml, data, out, pngPath };
}

function cliOutput(renderAiui: AiuiRenderer) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const forbid = () => { throw new Error('本地预览不得创建平台客户端'); };
  const dependencies = { stdout: (text: string) => stdout.push(text), stderr: (text: string) => stderr.push(text), createApi: forbid, createPortal: forbid, renderAiui };
  return { stdout, stderr, dependencies };
}

const successfulRender: AiuiRenderer = async () => rendered;

test('CLI preview帮助真实存在且不创建客户端或初始化渲染', async () => {
  const output = cliOutput(async () => { throw new Error('help不得渲染'); });
  const code = await runCli(['skill', 'aiui', 'preview', '--help'], output.dependencies);
  assert.equal(code, 0);
  assert.ok(output.stdout.join('').includes('qianwen-device-cli skill aiui preview'));
  for (const option of ['--xml', '--data', '--out', '--compare', '--label', '--browser-path', '--snapshot', '--no-open', '--slug', '--template-name', '--org-id']) assert.ok(output.stdout.join('').includes(option));
});

test('CLI本地渲染原始草稿，JSON仅一个envelope，HTML/PNG私有且返回绝对路径', async context => {
  const files = draft(context);
  let calls = 0;
  const output = cliOutput(async (source, options) => {
    calls += 1;
    assert.equal(source.xml, fs.readFileSync(files.xml, 'utf8'));
    assert.deepEqual(source.dataSource, { title: '杭州' });
    assert.equal(options.browserPath, '/custom/Chrome');
    assert.ok(options.signal instanceof AbortSignal);
    return { ...rendered, warnings: ['瞬时帧'] };
  });
  const code = await runCli(['--json', 'skill', 'aiui', 'preview', '--xml', files.xml, '--data', files.data, '--out', files.out, '--browser-path', '/custom/Chrome'], output.dependencies);
  assert.equal(code, 0);
  assert.equal(calls, 1);
  const result = JSON.parse(output.stdout.join(''));
  assert.equal(result.success, true);
  assert.equal(result.data.htmlPath, files.out);
  assert.equal(result.data.pngPath, files.pngPath);
  assert.equal(result.data.revisionCount, 1);
  assert.equal(result.data.deviceVerified, false);
  assert.deepEqual(result.data.engine, rendered.engine);
  assert.deepEqual(result.data.warnings, ['瞬时帧']);
  assert.deepEqual(fs.readFileSync(files.pngPath), png);
  assert.equal(fs.statSync(files.out).mode & 0o777, 0o600);
  assert.equal(fs.statSync(files.pngPath).mode & 0o777, 0o600);
  assert.ok(output.stderr.join('').includes(files.out));
  assert.equal(output.stdout.join('').includes(png.toString('base64')), false);
  assert.equal(output.stdout.join('').includes('杭州'), false);
});

test('compare追加历史与默认轮次，不修改旧报告或源码，不猜省略的数据', async context => {
  const files = draft(context);
  const first = await previewAiui({ xml: files.xml, out: files.out, label: '初稿' }, async source => {
    assert.deepEqual(source.dataSource, {});
    return rendered;
  });
  const oldReport = fs.readFileSync(first.htmlPath);
  const oldXml = fs.readFileSync(files.xml);
  const secondOut = path.join(files.directory, 'second.html');
  const second = await previewAiui({ xml: files.xml, compare: files.out, out: secondOut }, successfulRender);
  assert.equal(second.revisionCount, 2);
  const archive = readPreviewArchive(secondOut);
  assert.deepEqual(archive.revisions.map(entry => entry.label), ['初稿', '第 2 轮']);
  assert.deepEqual(fs.readFileSync(files.out), oldReport);
  assert.deepEqual(fs.readFileSync(files.xml), oldXml);
});

test('已有HTML/PNG、dangling symlink、非HTML或无父目录均在渲染前拒绝', async context => {
  let calls = 0;
  const render: AiuiRenderer = async () => { calls += 1; return rendered; };
  for (const target of ['html', 'png', 'symlink', 'extension', 'parent']) {
    const files = draft(context);
    let out = files.out;
    if (target === 'html') fs.writeFileSync(files.out, '原HTML');
    if (target === 'png') fs.writeFileSync(files.pngPath, '原PNG');
    if (target === 'symlink') fs.symlinkSync(path.join(files.directory, 'missing'), files.pngPath);
    if (target === 'extension') out = path.join(files.directory, 'preview.txt');
    if (target === 'parent') out = path.join(files.directory, 'missing', 'preview.html');
    await assert.rejects(previewAiui({ xml: files.xml, out }, render), InvalidArgumentError);
    if (target === 'html') assert.equal(fs.readFileSync(files.out, 'utf8'), '原HTML');
    if (target === 'png') assert.equal(fs.readFileSync(files.pngPath, 'utf8'), '原PNG');
    if (target === 'symlink') assert.equal(fs.readlinkSync(files.pngPath), path.join(files.directory, 'missing'));
    if (target === 'parent') assert.equal(fs.existsSync(path.dirname(out)), false);
  }
  assert.equal(calls, 0);
});

test('无效历史和100轮历史在渲染前拒绝，不能静默裁剪', async context => {
  const files = draft(context);
  const history = path.join(files.directory, 'history.html');
  let calls = 0;
  const render: AiuiRenderer = async () => { calls += 1; return rendered; };
  fs.writeFileSync(history, '<html>foreign</html>');
  await assert.rejects(previewAiui({ xml: files.xml, out: files.out, compare: history }, render), InvalidArgumentError);
  const archive: PreviewArchive = { schemaVersion: 1, revisions: Array.from({ length: 100 }, (_, index) => ({ label: `第 ${index + 1} 轮`, createdAt: '2026-12-01T00:00:00.000Z', xmlSha256: 'a'.repeat(64), dataSha256: 'b'.repeat(64), image: `data:image/png;base64,${png.toString('base64')}`, engine: rendered.engine, warnings: [] })) };
  fs.writeFileSync(history, buildPreviewReport(archive));
  await assert.rejects(previewAiui({ xml: files.xml, out: files.out, compare: history }, render), InvalidArgumentError);
  assert.equal(calls, 0);
});

test('渲染失败/超时没有产物，CLI保留失败码退出1', async context => {
  const files = draft(context);
  for (const errorCode of ['AIUI_RENDER_FAILED', 'AIUI_RENDER_TIMEOUT']) {
    const output = cliOutput(async () => { throw new PortalError(errorCode, '失败'); });
    assert.equal(await runCli(['--json', 'skill', 'aiui', 'preview', '--xml', files.xml, '--out', files.out], output.dependencies), 1);
    assert.equal(JSON.parse(output.stdout.join('')).error.code, errorCode);
    assert.equal(fs.existsSync(files.out), false);
    assert.equal(fs.existsSync(files.pngPath), false);
  }
});

test('第二个wx目标被并发占用时，仅清理自己的PNG，不删已有HTML', async context => {
  const files = draft(context);
  await assert.rejects(previewAiui({ xml: files.xml, out: files.out }, async () => {
    fs.writeFileSync(files.out, '其他写入者');
    return rendered;
  }), InvalidArgumentError);
  assert.equal(fs.readFileSync(files.out, 'utf8'), '其他写入者');
  assert.equal(fs.existsSync(files.pngPath), false);
});

test('HTML写入失败先关闭fd并清理两个本次产物', async context => {
  const files = draft(context);
  const descriptors: number[] = [];
  const originalOpen = fs.openSync;
  context.mock.method(fs, 'openSync', (...args: Parameters<typeof fs.openSync>) => {
    const descriptor = Reflect.apply(originalOpen, fs, args);
    if (args[1] === 'wx') descriptors.push(descriptor);
    return descriptor;
  });
  const originalWrite = fs.writeFileSync;
  context.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => {
    if (typeof args[0] === 'number' && typeof args[1] === 'string') throw new Error('模拟写入失败');
    return Reflect.apply(originalWrite, fs, args);
  });
  await assert.rejects(previewAiui({ xml: files.xml, out: files.out }, successfulRender), InvalidArgumentError);
  assert.equal(descriptors.length, 2);
  for (const descriptor of descriptors) assert.throws(() => fs.fstatSync(descriptor), { code: 'EBADF' });
  assert.equal(fs.existsSync(files.out), false);
  assert.equal(fs.existsSync(files.pngPath), false);
});

test('失败清理不删除被另一inode替换的文件', async context => {
  const files = draft(context);
  const originalWrite = fs.writeFileSync;
  context.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => {
    if (typeof args[0] === 'number' && typeof args[1] === 'string') {
      fs.unlinkSync(files.pngPath);
      originalWrite(files.pngPath, '其他文件', { flag: 'wx', mode: 0o600 });
      throw new Error('模拟写入失败');
    }
    return Reflect.apply(originalWrite, fs, args);
  });
  await assert.rejects(previewAiui({ xml: files.xml, out: files.out }, successfulRender), InvalidArgumentError);
  assert.equal(fs.readFileSync(files.pngPath, 'utf8'), '其他文件');
  assert.equal(fs.existsSync(files.out), false);
});

test('提交前中断不写文件，CLI解绑SIGINT/SIGTERM', async context => {
  const files = draft(context);
  const controller = new AbortController();
  await assert.rejects(previewAiui({ xml: files.xml, out: files.out }, async () => { controller.abort(); return rendered; }, controller.signal), (error: unknown) => error instanceof PortalError && error.code === 'PREVIEW_CANCELLED');
  assert.equal(fs.existsSync(files.out), false);
  const before = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
  const output = cliOutput(async (source, options) => {
    process.emit('SIGINT');
    assert.equal(options.signal?.aborted, true);
    throw new PortalError('PREVIEW_CANCELLED', '中断');
  });
  assert.equal(await runCli(['--json', 'skill', 'aiui', 'preview', '--xml', files.xml, '--out', files.out], output.dependencies), 1);
  assert.deepEqual([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')], before);
});

test('startDetachedWorkbench 子进程遇到 InvalidArgumentError 时透传受控中文文案', async context => {
  const files = draft(context);
  fs.writeFileSync(files.xml, '<page/>');
  await assert.rejects(
    () => startDetachedWorkbench({ xmlPath: files.xml, dataPath: files.data }, false, new AbortController().signal),
    (error: unknown) => error instanceof InvalidArgumentError && error.message.includes('XML 根标签必须是 view'),
  );
});

/** 空临时凭据目录 + 无票据：绝不读取开发机真实凭据，日志静默保持输出干净。 */
function isolateCredentialEnv(): () => void {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'qianwen-device-cli-aiui-preview-cred-'));
  const saved = {
    ticket: process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET,
    backend: process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND,
    dir: process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR,
    logLevel: process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL,
  };
  delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND = 'file';
  process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = directory;
  process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = 'silent';
  return () => {
    if (saved.ticket === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = saved.ticket;
    if (saved.backend === undefined) delete process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND;
    else process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND = saved.backend;
    if (saved.dir === undefined) delete process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR;
    else process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = saved.dir;
    if (saved.logLevel === undefined) delete process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL;
    else process.env.QIANWEN_DEVICE_CLI_LOG_LEVEL = saved.logLevel;
    fs.rmSync(directory, { recursive: true, force: true });
  };
}

/** 只放行本机宿主请求；任何真实平台调用都记账并失败。 */
function guardPlatformNetwork() {
  const saved = globalThis.fetch;
  const remote: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!href.startsWith('http://127.0.0.1:')) {
      remote.push(href);
      throw new Error('预览测试不得触达真实平台');
    }
    return saved(input, init);
  }) as typeof fetch;
  return { remote, restore: () => { globalThis.fetch = saved; } };
}

async function waitForValue<T>(probe: () => T | undefined, timeout = 20000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('等待工作台启动超时');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function hostJson(url: string, route: string): Promise<Record<string, unknown>> {
  const response = await fetch(new URL(route, url), { signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, 200, route);
  return await response.json() as Record<string, unknown>;
}

async function stopWorkbench(url: string): Promise<void> {
  const response = await fetch(new URL('api/stop', url), {
    method: 'POST', headers: { Origin: new URL(url).origin }, signal: AbortSignal.timeout(8000),
  });
  assert.deepEqual(await response.json(), { stopped: true });
}

/** 真实 CLI 前台交互工作台：等到宿主 URL 后交给断言，结束前必定停止预览。 */
async function interactiveWorkbench(args: string[], inspect: (url: string) => Promise<void>): Promise<void> {
  const output = cliOutput(async () => { throw new Error('交互工作台不得走静态渲染'); });
  const pending = runCli(['skill', 'aiui', 'preview', ...args], output.dependencies);
  let settled = false;
  const markSettled = () => { settled = true; };
  void pending.then(markSettled, markSettled);
  const url = await waitForValue(() => {
    if (settled) throw new Error(`工作台未启动：${output.stderr.join('')}${output.stdout.join('')}`);
    return /http:\/\/127\.0\.0\.1:\d+\/preview\/[0-9a-f]+\/workbench\.html/.exec(output.stderr.join(''))?.[0];
  });
  assert.ok(output.stderr.join('').includes('AIUI 工作台'));
  try {
    await inspect(url);
  } finally {
    await stopWorkbench(url).catch(() => undefined);
  }
  assert.equal(await pending, 0);
}

test('非法参数和草稿返回 USAGE_ERROR，不启动工作台或写入产物', async context => {
  const files = draft(context);
  context.after(isolateCredentialEnv());
  const invalidXml = path.join(files.directory, 'invalid.xml');
  const invalidJson = path.join(files.directory, 'invalid.json');
  const arrayJson = path.join(files.directory, 'array.json');
  fs.writeFileSync(invalidXml, '<page/>');
  fs.writeFileSync(invalidJson, '{broken');
  fs.writeFileSync(arrayJson, '[]');
  const missingSource = /请至少指定 --xml <file> 或 --slug <slug>/;
  const snapshotNeedsPng = /--snapshot 需要 --out FRAME\.png/;
  const invalidPreviewCases = [
    { args: [], message: missingSource },
    { args: ['--slug', '   '], message: missingSource },
    { args: ['--slug', 'demo-skill', '--data', files.data], message: /--data 需配合 --xml 使用/ },
    { args: ['--slug', 'demo-skill', '--out', files.out], message: /--out REPORT\.html 兼容模式需要 --xml/ },
    { args: ['--xml', files.xml, '--compare', files.out], message: /--compare \/ --label 仅适用于/ },
    { args: ['--xml', files.xml, '--snapshot'], message: snapshotNeedsPng },
    { args: ['--xml', files.xml, '--snapshot', '--out', files.out], message: snapshotNeedsPng },
    ...['abc', '0', '-3', '1.5'].map(id => ({ args: ['--slug', 'demo-skill', '--org-id', id], message: /整数/ })),
    { args: ['--xml', invalidXml], message: /XML 根标签必须是 view/ },
    { args: ['--xml', invalidXml, '--out', files.out], message: /XML 根标签必须是 view/ },
    { args: ['--xml', files.xml, '--data', invalidJson], message: /输入文件不是合法 JSON/ },
    { args: ['--xml', files.xml, '--data', arrayJson, '--out', files.out], message: /输入文件必须是 JSON 对象/ },
  ];
  for (const { args, message } of invalidPreviewCases) {
    const output = cliOutput(async () => { throw new Error('输入校验失败不得进入渲染'); });
    const code = await runCli(['--json', 'skill', 'aiui', 'preview', ...args], output.dependencies);
    const command = args.join(' ') || '无参数';
    assert.equal(code, 2, command);
    const error = JSON.parse(output.stdout.join('')).error;
    assert.equal(error.code, 'USAGE_ERROR', command);
    assert.match(error.message, message, command);
    assert.doesNotMatch(output.stderr.join(''), /AIUI 工作台/);
  }
  assert.equal(fs.existsSync(files.out), false);
  assert.equal(fs.existsSync(files.pngPath), false);
});

test('仅 --slug 交互模式免登录启动：空草稿契约与登录指引，停止后退出0', async () => {
  const restore = isolateCredentialEnv();
  const network = guardPlatformNetwork();
  try {
    await interactiveWorkbench(['--slug', 'slug-only', '--org-id', '42', '--no-open'], async url => {
      const page = await fetch(url, { signal: AbortSignal.timeout(8000) });
      assert.equal(page.status, 200);
      assert.match(await page.text(), /src="\.\/workbench-ui\.js"/);
      const { authHint, ...session } = await hostJson(url, 'api/session');
      assert.match(String(authHint), /qianwen-device-cli auth login/);
      assert.deepEqual(session, {
        hasLocalSource: false, localTemplateName: null, slug: 'slug-only', orgId: 42,
        authenticated: false, env: buildConfig.env, origin: buildConfig.origin,
      });
      assert.deepEqual(await hostJson(url, 'api/source'), { empty: true, revision: 0, xml: '', dataSource: {}, uri: '' });
      assert.equal((await hostJson(url, 'api/state')).revision, 0);
    });
    assert.deepEqual(network.remote, []);
  } finally {
    network.restore();
    restore();
  }
});

test('混合模式默认模板名取 template.xml 父目录或 XML 文件名，--template-name 可覆盖', async context => {
  const files = draft(context);
  const folder = path.join(files.directory, 'v60-pour-over');
  fs.mkdirSync(folder);
  const nestedXml = path.join(folder, 'template.xml');
  const namedXml = path.join(files.directory, 'weather-card.xml');
  for (const file of [nestedXml, namedXml]) fs.writeFileSync(file, '<view><label text="{{title}}" /></view>');
  const restore = isolateCredentialEnv();
  const network = guardPlatformNetwork();
  const sessionFor = async (args: string[]) => {
    let session: Record<string, unknown> = {};
    await interactiveWorkbench([...args, '--no-open'], async url => {
      session = await hostJson(url, 'api/session');
      assert.equal(session.hasLocalSource, true);
      assert.equal((await hostJson(url, 'api/source')).revision, 1);
    });
    return session;
  };
  try {
    assert.equal((await sessionFor(['--xml', nestedXml, '--slug', 'demo-skill'])).localTemplateName, 'v60-pour-over');
    assert.equal((await sessionFor(['--xml', namedXml, '--slug', 'demo-skill'])).localTemplateName, 'weather-card');
    assert.equal((await sessionFor(['--xml', nestedXml, '--slug', 'demo-skill', '--template-name', 'explicit-name'])).localTemplateName, 'explicit-name');
    // 纯离线 --xml 仍免登录：不校验平台身份，也不触网。
    const offline = await sessionFor(['--xml', nestedXml]);
    assert.equal(offline.authenticated, false);
    assert.equal(offline.slug, null);
    assert.deepEqual(network.remote, []);
  } finally {
    network.restore();
    restore();
  }
});

test('仅 --slug 的托管子进程真实启动：会话给出登录指引，commit 后停止即回收临时文件与端口', async context => {
  const restore = isolateCredentialEnv();
  try {
    const controller = new AbortController();
    const lease = await startDetachedWorkbench({ slug: 'slug-only', orgId: 42 }, true, controller.signal);
    context.after(() => lease.abort());
    assert.ok(lease.tempPngPath);
    assert.equal(lease.idleTimeoutSeconds, 1800);
    const page = await fetch(lease.url, { signal: AbortSignal.timeout(8000) });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /src="\.\/workbench-ui\.js"/);
    const { authHint, ...session } = await hostJson(lease.url, 'api/session');
    assert.match(String(authHint), /qianwen-device-cli auth login/);
    assert.deepEqual(session, {
      hasLocalSource: false, localTemplateName: null, slug: 'slug-only', orgId: 42,
      authenticated: false, env: buildConfig.env, origin: buildConfig.origin,
    });
    assert.deepEqual(await hostJson(lease.url, 'api/source'), { empty: true, revision: 0, xml: '', dataSource: {}, uri: '' });
    await lease.commit(controller.signal);
    assert.equal((await fetch(lease.url, { signal: AbortSignal.timeout(8000) })).status, 200);
    await stopWorkbench(lease.url);
    const temporaryDirectory = path.dirname(lease.tempPngPath!);
    await waitForValue(() => fs.existsSync(temporaryDirectory) ? undefined : true, 5000);
    await assert.rejects(fetch(lease.url, { signal: AbortSignal.timeout(2000) }));
  } finally { restore(); }
});

test('仅 --slug 的托管启动失败不透传本地草稿文案', async () => {
  const restore = isolateCredentialEnv();
  const savedTmp = process.env.TMPDIR;
  try {
    // 子进程临时目录不可用 → 真实启动失败；纯线上模式没有本地草稿可读。
    process.env.TMPDIR = path.join(tmpdir(), 'qianwen-device-cli-aiui-missing-tmp');
    await assert.rejects(
      () => captureAiuiPreview({ slug: 'slug-only' }, true, new AbortController().signal),
      (error: unknown) => error instanceof PortalError && error.code === 'AIUI_RENDER_FAILED'
        && !/本地 XML\/JSON 草稿/.test(error.message),
    );
    const mapped = cloudStartupFailure(new InvalidArgumentError('无法读取有效的本地 XML/JSON 草稿'));
    assert.ok(mapped instanceof InvalidArgumentError);
    assert.doesNotMatch(mapped.message, /本地 XML\/JSON 草稿/);
    assert.match(mapped.message, /qianwen-device-cli auth login/);
    const specific = new InvalidArgumentError('XML 根标签必须是 view');
    assert.equal(cloudStartupFailure(specific), specific);
    const unrelated = new PortalError('AIUI_RENDER_FAILED', '无法启动本地预览服务');
    assert.equal(cloudStartupFailure(unrelated), unrelated);
  } finally {
    if (savedTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = savedTmp;
    restore();
  }
});
