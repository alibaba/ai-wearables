/**
 * 命令级埋点核心行为测试（开关/白名单/归因/标识/轮转/vendored Tracker 实测/超时/接线）
 * @date 2026-12-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { runCli } from '../src/cli.js';
import { PortalError } from '../src/client.js';
import { buildConfig } from '../src/build-config.js';
import {
  createTelemetry, clearAccountUid, ensureDeviceId, getAccountUid, noteAccountUid,
  resolveTelemetryPolicy, resetRemoteTelemetryForTests, type Telemetry, type TelemetryPolicy,
} from '../src/telemetry/index.js';
import { extractAllowedParams, readCallerAttribution, type CommandOutcome } from '../src/telemetry/event.js';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-telemetry-'));
}
function enabledPolicy(dir: string, remote = false): TelemetryPolicy {
  return { enabled: true, remoteEnabled: remote, dir, endpoint: 'gm.mmstat.com', pid: 'sP27ie' };
}
async function listenMock(handler: http.RequestListener): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}/aes.1.1` };
}

test('① 开关关闭：零落盘、零请求、零 stdout 污染', async () => {
  const dir = makeTempDir();
  const policy = resolveTelemetryPolicy({ DO_NOT_TRACK: '1', QIANWEN_DEVICE_CLI_TELEMETRY: '1', QIANWEN_DEVICE_CLI_TELEMETRY_DIR: dir });
  assert.equal(policy.enabled, false);
  const telemetry = createTelemetry({ policy });
  telemetry.startCommand('doctor', { json: true });
  telemetry.finishCommand({ exitCode: 0 });
  await telemetry.flush(1000);
  // stdout 纯净：关闭态真实 runCli --json，stdout 仅单一业务 JSON
  const stdout: string[] = [];
  const code = await runCli(['--json', 'skill', 'list'], {
    stdout: text => stdout.push(text), stderr: () => {}, telemetry,
    createPortal: () => ({ identity: async () => ({ isLogin: true }), query: async () => ({ list: [], total: 0 }) }),
    createApi: () => { throw new Error('unexpected api'); },
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout.join('')), { success: true, data: { list: [], total: 0 } });
  assert.deepEqual(fs.readdirSync(dir), []); // 零落盘（关闭态不构造 Tracker、不生成 uid）
});

test('旧默认关闭偏好迁入新目录且不生成遥测数据', async context => {
  const home = makeTempDir();
  context.after(() => fs.rmSync(home, { recursive: true, force: true }));
  context.mock.method(os, 'homedir', () => home);
  const originalTelemetry = buildConfig.telemetry;
  buildConfig.telemetry = undefined;
  context.after(() => { buildConfig.telemetry = originalTelemetry; });
  const legacyDir = path.join(home, '.config', 'cli-anything-gop');
  const currentDir = path.join(home, '.config', 'qianwen-device-cli');
  const legacyConfig = path.join(legacyDir, 'config.json');
  fs.mkdirSync(legacyDir, { recursive: true });
  fs.writeFileSync(legacyConfig, '{"telemetry":false}');

  let remoteRequests = 0;
  const { server, url } = await listenMock((_request, response) => {
    remoteRequests++;
    response.end();
  });
  context.after(() => server.close());
  const policy = resolveTelemetryPolicy({ QIANWEN_DEVICE_CLI_AEM_ENDPOINT: url });
  assert.equal(policy.enabled, false);
  assert.equal(policy.dir, currentDir);
  const explicitDefault = { QIANWEN_DEVICE_CLI_TELEMETRY_DIR: currentDir };
  assert.equal(resolveTelemetryPolicy(explicitDefault).enabled, false, '显式指定默认路径不能绕过旧关闭偏好');
  assert.equal(fs.existsSync(currentDir), false, '解析设置本身不写入');
  const telemetry = createTelemetry({ policy });
  telemetry.startCommand('doctor', {});
  assert.equal(fs.existsSync(currentDir), false, 'doctor 不迁移偏好');
  const code = await runCli(['--json', 'skill', 'list'], {
    telemetry, stdout: () => {}, stderr: () => {},
    createPortal: () => ({ identity: async () => ({ isLogin: true }), query: async () => ({ list: [], total: 0 }) }),
  });
  assert.equal(code, 0);
  await telemetry.flush(1000);
  assert.equal(remoteRequests, 0);
  assert.deepEqual(fs.readdirSync(currentDir), ['telemetry-disabled.migrated']);
  assert.equal(fs.readFileSync(legacyConfig, 'utf8'), '{"telemetry":false}');
  fs.unlinkSync(legacyConfig);
  assert.equal(resolveTelemetryPolicy({}).enabled, false, '旧配置移除后仍保持关闭');
  assert.equal(resolveTelemetryPolicy(explicitDefault).enabled, false, '显式目录仍继承其已有迁移标记');
  fs.writeFileSync(path.join(currentDir, 'config.json'), '{"telemetry":true}');
  assert.equal(resolveTelemetryPolicy({}).enabled, true, '新目录显式偏好可覆盖迁移标记');
});

test('无法写入关闭迁移标记时仍不采集，旧配置异常也不默认开启', async context => {
  const home = makeTempDir();
  context.after(() => fs.rmSync(home, { recursive: true, force: true }));
  context.mock.method(os, 'homedir', () => home);
  const originalTelemetry = buildConfig.telemetry;
  buildConfig.telemetry = undefined;
  context.after(() => { buildConfig.telemetry = originalTelemetry; });
  const legacyConfig = path.join(home, '.config', 'cli-anything-gop', 'config.json');
  const currentDir = path.join(home, '.config', 'qianwen-device-cli');
  fs.mkdirSync(path.dirname(legacyConfig), { recursive: true });
  fs.writeFileSync(legacyConfig, '{invalid');
  assert.equal(resolveTelemetryPolicy({}).enabled, false);
  assert.equal(resolveTelemetryPolicy({ QIANWEN_DEVICE_CLI_TELEMETRY_DIR: path.join(home, 'custom') }).enabled, true);
  fs.writeFileSync(legacyConfig, '{"telemetry":false}');
  fs.writeFileSync(currentDir, 'not a directory');
  const policy = resolveTelemetryPolicy({});
  const telemetry = createTelemetry({ policy });
  telemetry.startCommand('skill list', {});
  telemetry.finishCommand({ exitCode: 0 });
  await telemetry.flush(1000);
  assert.equal(policy.remoteEnabled, false);
  assert.equal(fs.readFileSync(currentDir, 'utf8'), 'not a directory');
  assert.equal(resolveTelemetryPolicy({}).enabled, false);
});

test('② 白名单参数与 preview.mode 派生防泄漏', () => {
  assert.deepEqual(
    extractAllowedParams('skill list', { json: true, page: 2, pageSize: 20, keyword: '秘密技能', input: '/Users/x/a.json' }),
    { json: true, page: 2, pageSize: 20 },
  );
  assert.deepEqual(extractAllowedParams('skill aiui preview', { xml: '/secret/a.xml', json: true }), { json: true, mode: 'local' });
  assert.deepEqual(extractAllowedParams('skill aiui preview', { slug: 'sys.secret-skill' }), { mode: 'sandbox' });
  const hybrid = extractAllowedParams('skill aiui preview', { xml: '/secret/a.xml', slug: 'sys.secret-skill' });
  assert.deepEqual(hybrid, { mode: 'hybrid' });
  assert.ok(!JSON.stringify(hybrid).includes('/secret') && !JSON.stringify(hybrid).includes('sys.secret-skill'));
});

test('③ callerType 必填兜底 unknown，仅 agent/script 归一', () => {
  assert.deepEqual(readCallerAttribution({ QIANWEN_DEVICE_CLI_CALLER_TYPE: 'agent', QIANWEN_DEVICE_CLI_CALLER_NAME: 'qoder', QIANWEN_DEVICE_CLI_SKILL_VERSION: '0.0.3' }),
    { callerType: 'agent', callerName: 'qoder', skillVersion: '0.0.3' });
  assert.deepEqual(readCallerAttribution({ QIANWEN_DEVICE_CLI_CALLER_TYPE: 'AGENT' }), { callerType: 'agent', callerName: 'unknown' });
  assert.deepEqual(readCallerAttribution({ QIANWEN_DEVICE_CLI_CALLER_TYPE: 'script', QIANWEN_DEVICE_CLI_SKILL_VERSION: '0.0.3' }),
    { callerType: 'script', callerName: 'unknown' }); // skillVersion 仅 agent 发送
  assert.deepEqual(readCallerAttribution({ QIANWEN_DEVICE_CLI_CALLER_NAME: 'rm -rf;注入' }), { callerType: 'unknown' });
  assert.deepEqual(readCallerAttribution({ QIANWEN_DEVICE_CLI_CALLER_TYPE: 'human' }), { callerType: 'unknown' });
  assert.deepEqual(readCallerAttribution({}), { callerType: 'unknown' }); // 必填兜底，绝不省略
});

test('④ device_id 0600 懒生成复用，uid 仅内存且 logout 可清', () => {
  const dir = makeTempDir();
  const first = ensureDeviceId(dir);
  assert.match(first!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(fs.statSync(path.join(dir, 'telemetry-uid')).mode & 0o777, 0o600);
  assert.equal(ensureDeviceId(dir), first);
  noteAccountUid('123456');
  assert.equal(getAccountUid(), '123456');
  clearAccountUid();
  assert.equal(getAccountUid(), undefined);
  assert.deepEqual(fs.readdirSync(dir), ['telemetry-uid']); // uid 零落盘
});

test('⑤ JSONL 恰好 5MB 即轮转（>= 边界），新文件 0600 仅留 1 份备份', async () => {
  const dir = makeTempDir();
  const file = path.join(dir, 'telemetry.jsonl');
  fs.writeFileSync(file, 'x'.repeat(5 * 1024 * 1024));
  const telemetry = createTelemetry({ policy: enabledPolicy(dir) });
  telemetry.startCommand('doctor', {});
  telemetry.finishCommand({ exitCode: 0 });
  await telemetry.flush(1000);
  assert.equal(fs.statSync(`${file}.1`).size, 5 * 1024 * 1024);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).command, 'doctor');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('⑥ vendored Tracker 真实 POST 本地 mock：gokey/gmkey 与 pid/env/device_id/uid/p1/c1~c6', async () => {
  resetRemoteTelemetryForTests();
  clearAccountUid();
  const dir = makeTempDir();
  let receivedBody = '';
  const { server, url } = await listenMock((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => { receivedBody = Buffer.concat(chunks).toString('utf8'); res.end('ok'); });
  });
  try {
    noteAccountUid('123456'); // 验证 uid 进 gokey 顶层
    const telemetry = createTelemetry({ policy: { enabled: true, remoteEnabled: true, dir, endpoint: url, pid: 'sP27ie' } });
    telemetry.startCommand('doctor', { json: true });
    telemetry.finishCommand({ exitCode: 0 });
    await telemetry.flush(2000);
    assert.ok(receivedBody, '本地 mock 须收到 vendored Tracker 的真实 POST');
    const body = JSON.parse(receivedBody);
    assert.equal(body.gmkey, 'EXP');
    const gokeyRaw = decodeURIComponent(body.gokey); // vendor 外包一层 encodeURIComponent
    assert.ok(!gokeyRaw.includes('username')); // 绝不携带系统用户名
    const gokey = new URLSearchParams(gokeyRaw);
    assert.equal(gokey.get('pid'), 'sP27ie');
    assert.equal(gokey.get('env'), buildConfig.env);
    assert.equal(gokey.get('uid'), '123456');
    assert.match(gokey.get('device_id')!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); // 本机 UUID 而非 md5(MAC)
    assert.equal(gokey.get('sdk_version'), '3.3.18');
    assert.ok(gokey.get('timezone_offset') !== null && gokey.get('pv_id'));
    const msg = new URLSearchParams(gokey.get('msg')!); // msg 段整体 encodeURIComponent，URLSearchParams 自动解码
    assert.equal(msg.get('p1'), 'doctor');
    assert.equal(msg.get('p4'), 'EXP');
    assert.equal(msg.get('c1'), buildConfig.version);
    assert.equal(msg.get('c2'), 'success');
    assert.equal(msg.get('c4'), 'unknown');
    assert.equal(msg.get('c5'), '0');
    const ext = JSON.parse(msg.get('ext')!);
    assert.equal(ext.schemaVersion, 1);
    assert.ok(typeof ext.durationMs === 'number');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    resetRemoteTelemetryForTests();
    clearAccountUid();
  }
});

test('⑦ 挂起端点超时 abort 不阻塞退出且退出码不变', async () => {
  resetRemoteTelemetryForTests();
  const dir = makeTempDir();
  const { server, url } = await listenMock(() => { /* 永不响应，模拟挂起 */ });
  try {
    const telemetry = createTelemetry({ policy: { enabled: true, remoteEnabled: true, dir, endpoint: url, pid: 'sP27ie' } });
    telemetry.startCommand('doctor', {});
    telemetry.finishCommand({ exitCode: 1, errorCode: 'HTTP_ERROR', httpStatus: 502 });
    const exitCodeBefore = process.exitCode;
    const started = Date.now();
    await telemetry.flush(200);
    assert.ok(Date.now() - started < 900); // flush 预算内返回（超时 abort 全部在途）
    assert.equal(process.exitCode, exitCodeBefore); // flush 绝不改退出码
    const event = JSON.parse(fs.readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8').trim());
    assert.equal(event.exitCode, 1); // 本地双写不受远端挂起影响
  } finally {
    server.closeAllConnections(); // 强制断开挂起连接，避免 server.close 等待（Node ≥18.2）
    await new Promise<void>(resolve => server.close(() => resolve()));
    resetRemoteTelemetryForTests();
  }
});

test('⑧ runCli 接线：成功/失败诊断一事件，help 与用法错误零事件', async () => {
  const started: string[] = [];
  const finished: CommandOutcome[] = [];
  let pending = false;
  const spy: Telemetry = {
    enabled: true,
    startCommand: command => { pending = true; started.push(command); },
    // 与真实 Telemetry 同契约：未 startCommand（help/用法错误）时 finishCommand 为 no-op
    finishCommand: outcome => { if (!pending) return; pending = false; finished.push(outcome); },
    flush: async () => {},
  };
  const baseDeps = {
    stdout: () => {}, stderr: () => {}, telemetry: spy,
    createPortal: () => ({ identity: async () => ({ isLogin: true }), query: async () => ({ list: [], total: 0 }) }),
    createApi: () => { throw new Error('unexpected api'); },
  };
  assert.equal(await runCli(['--json', 'skill', 'list'], baseDeps), 0);
  assert.deepEqual(started, ['skill list']);
  assert.deepEqual(finished, [{ exitCode: 0 }]);

  started.length = 0; finished.length = 0;
  const failing = {
    ...baseDeps,
    createPortal: () => { throw new PortalError('HTTP_ERROR', '开放平台返回 HTTP 502', { status: 502, traceId: 'tid-1' }); },
  };
  assert.equal(await runCli(['--json', 'skill', 'list'], failing), 1);
  assert.deepEqual(finished, [{ exitCode: 1, errorCode: 'HTTP_ERROR', httpStatus: 502, traceId: 'tid-1' }]);

  started.length = 0; finished.length = 0;
  await runCli(['--help'], baseDeps);
  await runCli(['skill', 'list', '--page', 'abc'], baseDeps); // USAGE_ERROR（parsePositiveInt 抛 InvalidArgumentError）
  assert.deepEqual(started, []);
  assert.deepEqual(finished, []);
});