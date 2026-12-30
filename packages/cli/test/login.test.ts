/**
 * PKCE 设备授权、退避轮询、两段式登录与凭据存储测试
 * @date 2026-11-24
 */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';

import { CliAuthorizationClient, type AuthorizationRequest, type AuthorizationPollResult } from '../src/auth/client.js';
import {
  FileCredentialBackend,
  clearSavedTicket,
  inspectCredentials,
  resolveCurrentTicket,
  saveValidatedTicket,
} from '../src/auth/credentials.js';
import { beginLogin, completeLogin, executeLoopbackLogin, loginWithPkce, openSystemBrowser } from '../src/auth/login-flow.js';
import { startLoopbackServer } from '../src/auth/loopback.js';
import { createPkcePair } from '../src/auth/pkce.js';
import { runCli } from '../src/cli.js';
import { PortalError } from '../src/client.js';

function sampleRequest(expiresIn = 30, interval = 3): AuthorizationRequest {
  return {
    requestId: 'req-001',
    deviceSecret: 'secret-001',
    pairingCode: 'ABCD-2345',
    authorizationUrl: 'https://pre-device.qianwen.com/cli-auth#request=req-001',
    expiresIn,
    interval,
  };
}

test('createPkcePair produces RFC 7636 S256 verifier and challenge', () => {
  const { verifier, challenge } = createPkcePair();
  assert.ok(verifier.length >= 43);
  assert.equal(challenge.includes('='), false);
  const expected = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
  assert.equal(challenge, expected);
});

test('CliAuthorizationClient sends secrets in JSON body only', async () => {
  const recorded: Array<[string | undefined, unknown, string | undefined]> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      recorded.push([req.url, payload, req.headers['user-agent']]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/qwDevice/cli-auth/requests') {
        res.end(JSON.stringify({
          success: true,
          data: {
            requestId: 'req-xyz',
            deviceSecret: 'dev-sec-xyz',
            pairingCode: 'WXYZ-6789',
            authorizationUrl: 'https://pre-device.qianwen.com/cli-auth#request=req-xyz',
            expiresIn: 300,
            interval: 3,
          },
        }));
      } else {
        res.end(JSON.stringify({
          success: true,
          data: { status: 'consumed', ticket: 'issued-ticket' },
        }));
      }
    });
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const client = new CliAuthorizationClient(`http://127.0.0.1:${address.port}`);
    const req = await client.create('test-challenge', 'S256');
    const poll = await client.poll(req.requestId, req.deviceSecret, 'test-verifier');
    assert.equal(req.requestId, 'req-xyz');
    assert.equal(req.pairingCode, 'WXYZ-6789');
    assert.equal(poll.status, 'consumed');
    assert.equal(poll.ticket, 'issued-ticket');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const expectedUserAgent = `qianwen-device-cli/${manifest.version}`;
  assert.deepEqual(recorded, [
    ['/api/qwDevice/cli-auth/requests', { challenge: 'test-challenge', challengeMethod: 'S256' }, expectedUserAgent],
    ['/api/qwDevice/cli-auth/poll', { requestId: 'req-xyz', deviceSecret: 'dev-sec-xyz', verifier: 'test-verifier' }, expectedUserAgent],
  ]);
});

test('beginLogin prints pairing code to stderr and falls back when browser open fails', async () => {
  const errLines: string[] = [];
  const auth = {
    async create() {
      return sampleRequest();
    },
    async poll(): Promise<AuthorizationPollResult> {
      return { status: 'pending' };
    },
  };

  const { request, verifier } = await beginLogin(auth, {
    openBrowser: () => false,
    stderr: text => errLines.push(text),
  });

  const combined = errLines.join('');
  assert.ok(verifier.length >= 43);
  assert.ok(combined.includes(request.pairingCode));
  assert.ok(combined.includes(request.authorizationUrl));
  assert.ok(combined.includes('手动'));
});

test('completeLogin handles pending, slow_down, transient network retry, and saves only after identity check', async () => {
  const results: Array<AuthorizationPollResult | Error> = [
    { status: 'pending' },
    { status: 'slow_down' },
    new PortalError('NETWORK_ERROR', 'temporary'),
    { status: 'consumed', ticket: 'valid-ticket' },
  ];
  let idx = 0;
  const sleeps: number[] = [];
  let now = 0;
  const saved: Array<[string, string]> = [];

  const identity = await completeLogin(
    {
      async create() { return sampleRequest(); },
      async poll() {
        const next = results[idx++];
        if (next instanceof Error) throw next;
        return next;
      },
    },
    sampleRequest(120, 0),
    'test-verifier',
    'pre',
    'https://pre-device.qianwen.com',
    {
      sleep: async ms => {
        sleeps.push(ms);
        now += ms;
      },
      now: () => now,
      random: () => 0,
      verifyTicket: async () => ({ isLogin: true, nickname: 'dev' }),
      saveTicket: (env, ticket) => saved.push([env, ticket]),
    },
  );

  assert.deepEqual(identity, { isLogin: true, nickname: 'dev' });
  assert.deepEqual(sleeps, [1000, 1000, 6000, 12000]);
  assert.deepEqual(saved, [['pre', 'valid-ticket']]);
});

test('completeLogin rejects terminal states and bad ticket without saving credentials', async () => {
  const cases: Array<[AuthorizationPollResult, string]> = [
    [{ status: 'denied' }, 'LOGIN_DENIED'],
    [{ status: 'expired' }, 'LOGIN_EXPIRED'],
    [{ status: 'consumed' }, 'LOGIN_FAILED'],
    [{ status: 'unknown_status' }, 'INVALID_RESPONSE'],
  ];

  for (const [pollResult, expectedCode] of cases) {
    let saveCalls = 0;
    let now = 0;
    await assert.rejects(
      () => completeLogin(
        {
          async create() { return sampleRequest(); },
          async poll() { return pollResult; },
        },
        sampleRequest(30, 1),
        'verifier',
        'pre',
        'https://pre-device.qianwen.com',
        {
          sleep: async ms => { now += ms; },
          now: () => now,
          random: () => 0,
          verifyTicket: async () => ({ isLogin: true }),
          saveTicket: () => { saveCalls += 1; },
        },
      ),
      (err: unknown) => err instanceof PortalError && err.code === expectedCode,
    );
    assert.equal(saveCalls, 0);
  }
});

test('FileCredentialBackend encrypts tickets per env with 0600 permissions and env var takes precedence', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-cred-test-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    backend.save('pre', 'pre-secret-ticket');
    backend.save('prod', 'prod-secret-ticket');

    const rawFile = fs.readFileSync(path.join(tempDir, 'credentials.pre.enc'), 'utf8');
    assert.equal(rawFile.includes('pre-secret-ticket'), false);
    assert.equal(backend.load('pre'), 'pre-secret-ticket');
    assert.equal(backend.load('prod'), 'prod-secret-ticket');

    const oldTicket = process.env.GOP_QWEN_TICKET;
    const currentTicket = process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    try {
      process.env.GOP_QWEN_TICKET = 'retired-var-ticket';
      delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
      assert.equal(resolveCurrentTicket('pre', backend), 'pre-secret-ticket', '旧变量不得覆盖本机票据');
      process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = 'override-ticket';
      assert.equal(resolveCurrentTicket('pre', backend), 'override-ticket');
    } finally {
      if (oldTicket === undefined) delete process.env.GOP_QWEN_TICKET;
      else process.env.GOP_QWEN_TICKET = oldTicket;
      if (currentTicket === undefined) delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
      else process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET = currentTicket;
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('auth login --json keeps stdout valid JSON while writing pairing instructions to stderr', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(['--json', 'auth', 'login'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    login: async (_origin, _env, options) => {
      options.stderr('配对码：ABCD-2345\n');
      return { isLogin: true, nickname: 'dev' };
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(out.join('')), {
    success: true,
    data: { isLogin: true, nickname: 'dev' },
  });
  assert.ok(err.join('').includes('ABCD-2345'));
});

test('pre build logs sanitized request/response diagnostics to stderr on 403, while prod stays silent', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(403, {
      'Content-Type': 'application/json',
      'EagleEye-TraceId': 'trace-403-demo',
    });
    res.end(JSON.stringify({ message: 'missing csrf token' }));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const preErr: string[] = [];
    const preClient = new CliAuthorizationClient(`http://127.0.0.1:${address.port}`, {
      env: 'pre',
      stderr: text => preErr.push(text),
    });
    await assert.rejects(
      () => preClient.create('challenge-demo', 'S256'),
      (err: unknown) => err instanceof PortalError && err.code === 'ACCESS_DENIED',
    );
    const preLog = preErr.join('');
    assert.ok(preLog.includes('[pre][warn][cli-auth]'));
    assert.ok(preLog.includes('/api/qwDevice/cli-auth/requests'));
    assert.ok(preLog.includes('status=403'));
    assert.ok(preLog.includes('trace-403-demo'));
    assert.ok(preLog.includes('missing csrf token'));

    const prodErr: string[] = [];
    const prodClient = new CliAuthorizationClient(`http://127.0.0.1:${address.port}`, {
      env: 'prod',
      stderr: text => prodErr.push(text),
    });
    await assert.rejects(
      () => prodClient.create('challenge-demo', 'S256'),
      (err: unknown) => err instanceof PortalError && err.code === 'ACCESS_DENIED',
    );
    assert.equal(prodErr.join(''), '');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('FileCredentialBackend delete removes only target env ticket idempotently', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-logout-test-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    backend.save('pre', 'pre-ticket');
    backend.save('prod', 'prod-ticket');

    assert.equal(backend.delete('pre'), true);
    assert.equal(backend.load('pre'), null);
    assert.equal(backend.load('prod'), 'prod-ticket');
    assert.equal(backend.delete('pre'), false);
    assert.ok(fs.existsSync(path.join(tempDir, 'master.key')), 'logout must retain the shared installation key');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('auth logout --json clears saved credentials and reports env var status', async () => {
  const out: string[] = [];
  const err: string[] = [];
  let logoutEnv: string | null = null;
  const code = await runCli(['--json', 'auth', 'logout'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    logout: env => {
      logoutEnv = env;
      return { loggedOut: true, cleared: true, envVarActive: false };
    },
  });
  assert.equal(code, 0);
  assert.equal(logoutEnv, 'pre');
  assert.deepEqual(JSON.parse(out.join('')), {
    success: true,
    data: { loggedOut: true, cleared: true, envVarActive: false },
  });
  assert.equal(err.join(''), '');
});

test('startLoopbackServer rejects mismatched state and resolves valid callback code', async () => {
  const handle = await startLoopbackServer('expected-state-123');
  try {
    assert.match(handle.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const badResp = await fetch(`${handle.redirectUri}?code=abc&state=wrong-state`);
    assert.equal(badResp.status, 400);

    const codePromise = handle.waitForCode(5000);
    const okResp = await fetch(`${handle.redirectUri}?code=valid-code-xyz&state=expected-state-123`);
    assert.equal(okResp.status, 200);
    const html = await okResp.text();
    assert.ok(html.includes('CLI 授权已完成'));
    assert.equal(await codePromise, 'valid-code-xyz');
  } finally {
    await handle.close();
  }
});

test('executeLoopbackLogin exchanges callback authCode directly without manual pairing code', async () => {
  let capturedCreateOpts: { redirectUri?: string; state?: string } | undefined;
  const pollCalls: Array<string | undefined> = [];
  const saved: Array<[string, string]> = [];
  const errLines: string[] = [];

  const auth = {
    async create(_challenge: string, _method?: string, options?: { redirectUri?: string; state?: string }) {
      capturedCreateOpts = options;
      return {
        ...sampleRequest(30, 3),
        mode: 'loopback' as const,
      };
    },
    async poll(_reqId: string, _secret: string, _verifier: string, authCode?: string) {
      pollCalls.push(authCode);
      if (authCode === undefined) {
        return { status: 'pending' };
      }
      return { status: 'consumed', ticket: 'loopback-ticket-999' };
    },
  };

  const identity = await executeLoopbackLogin(auth, 'pre', 'https://pre-device.qianwen.com', {
    stderr: text => errLines.push(text),
    openBrowser: () => {
      // 模拟浏览器点击确认后跳回本机 loopback 回调
      const redirectUri = capturedCreateOpts?.redirectUri || '';
      const state = capturedCreateOpts?.state || '';
      void fetch(`${redirectUri}?code=cb-code-777&state=${encodeURIComponent(state)}`);
      return true;
    },
    now: () => Date.now(),
    random: () => 0,
    sleep: async () => { await new Promise<void>(resolve => { setImmediate(resolve); }); },
    verifyTicket: async (_origin, ticket) => {
      assert.equal(ticket, 'loopback-ticket-999');
      return { isLogin: true, nickname: 'loop-dev' };
    },
    saveTicket: (env, ticket) => saved.push([env, ticket]),
  });

  assert.deepEqual(identity, { isLogin: true, nickname: 'loop-dev' });
  assert.ok(pollCalls.includes('cb-code-777'), '拿到回调后必须用 authCode 领取 ticket');
  assert.ok(pollCalls.every(code => code === undefined || code === 'cb-code-777'), '探测轮询不得携带其他 authCode');
  assert.deepEqual(saved, [['pre', 'loopback-ticket-999']]);
  assert.equal(errLines.join('').includes('配对码：'), false);
});

const UNSAFE_AUTHORIZATION_URLS = [
  '', 'not-a-url', 'javascript:alert(1)', 'file:///tmp/ticket',
  'http://device.qianwen.com/auth', 'http://127.0.0.1:8080/auth',
  'https://device.qianwen.com/a b', 'https://device.qianwen.com/a\nb',
  'https://device.qianwen.com/a\u0000b', 'https://device.qianwen.com/a\u001bb',
  'https://device.qianwen.com/a\u007fb', 'https://device.qianwen.com/a\u0085b',
  'https://device.qianwen.com/a\u00a0b',
];

function withBrowserLauncher(
  platform: NodeJS.Platform,
  exercise: (calls: Array<{ command: string; args?: readonly string[]; options?: childProcess.SpawnOptions }>, child: childProcess.ChildProcess) => void,
): void {
  const actualPlatform = process.platform;
  const calls: Array<{ command: string; args?: readonly string[]; options?: childProcess.SpawnOptions }> = [];
  const child = new childProcess.ChildProcess();
  const launcher = mock.method(childProcess, 'spawn', (command: string, args?: readonly string[], options?: childProcess.SpawnOptions) => {
    calls.push({ command, args, options });
    return child;
  });
  Object.defineProperty(process, 'platform', { value: platform });
  syncBuiltinESMExports();
  try {
    exercise(calls, child);
  } finally {
    Object.defineProperty(process, 'platform', { value: actualPlatform });
    launcher.mock.restore();
    syncBuiltinESMExports();
  }
}

test('openSystemBrowser keeps HTTPS query separators in one Windows argument without a shell', () => {
  withBrowserLauncher('win32', (calls) => {
    const url = 'https://device.qianwen.com/auth?a=1&b=2#request=req-001';
    assert.equal(openSystemBrowser(url), true);
    assert.deepEqual(calls, [{
      command: 'rundll32',
      args: ['url.dll,FileProtocolHandler', url],
      options: { detached: true, stdio: 'ignore', shell: false },
    }]);
  });
});

test('openSystemBrowser preserves the macOS and Linux HTTPS launchers', () => {
  for (const [platform, command] of [['darwin', 'open'], ['linux', 'xdg-open']] as const) {
    withBrowserLauncher(platform, (calls) => {
      const url = sampleRequest().authorizationUrl;
      assert.equal(openSystemBrowser(url), true);
      assert.equal(calls[0].command, command);
      assert.deepEqual(calls[0].args, [url]);
    });
  }
});

test('openSystemBrowser rejects unsafe URLs without starting a process', () => {
  withBrowserLauncher('win32', (calls) => {
    for (const url of UNSAFE_AUTHORIZATION_URLS) {
      assert.equal(openSystemBrowser(url), false, JSON.stringify(url));
    }
    assert.equal(calls.length, 0);
  });
});

test('openSystemBrowser handles asynchronous launcher failure without an uncaught error', () => {
  withBrowserLauncher('linux', (_calls, child) => {
    assert.equal(openSystemBrowser(sampleRequest().authorizationUrl), true);
    assert.doesNotThrow(() => child.emit('error', new Error('launcher unavailable')));
  });
});

test('beginLogin validates server authorization URLs before opening or printing them', async () => {
  for (const authorizationUrl of UNSAFE_AUTHORIZATION_URLS) {
    let browserCalls = 0;
    const stderr: string[] = [];
    const auth = {
      async create() { return { ...sampleRequest(), authorizationUrl }; },
      async poll() { return { status: 'pending' }; },
    };
    await assert.rejects(
      () => beginLogin(auth, { openBrowser: () => { browserCalls++; return true; }, stderr: text => stderr.push(text) }),
      (error: unknown) => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
      JSON.stringify(authorizationUrl),
    );
    assert.equal(browserCalls, 0);
    assert.deepEqual(stderr, []);
  }
});

test('executeLoopbackLogin validates authorization URLs in both modes without changing HTTP callbacks', async () => {
  for (const mode of ['loopback', 'pairing'] as const) {
    let browserCalls = 0;
    const stderr: string[] = [];
    let callback: { redirectUri?: string; state?: string } = {};
    const auth = {
      async create(_challenge: string, _method?: string, options?: { redirectUri?: string; state?: string }) {
        assert.match(options?.redirectUri || '', /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
        callback = options || {};
        return { ...sampleRequest(1, 0), mode, authorizationUrl: 'http://127.0.0.1:8080/auth' };
      },
      async poll() { throw new PortalError('INVALID_RESPONSE', 'invalid URL reached polling'); },
    };
    await assert.rejects(
      () => executeLoopbackLogin(auth, 'pre', 'https://pre-device.qianwen.com', {
        openBrowser: () => {
          browserCalls++;
          if (mode === 'loopback') {
            void fetch(`${callback.redirectUri}?code=test&state=${callback.state}`);
          }
          return true;
        },
        stderr: text => stderr.push(text),
      }),
      (error: unknown) => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
    );
    assert.equal(browserCalls, 0);
    assert.deepEqual(stderr, []);
  }
});

test('默认文件凭据按环境导入、使用独立密钥，退出不恢复旧票据', async context => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-migration-'));
  const originalEnv = process.env;
  context.after(() => {
    process.env = originalEnv;
    fs.rmSync(home, { recursive: true, force: true });
  });
  context.mock.method(os, 'homedir', () => home);
  process.env = { ...originalEnv, QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file' };
  delete process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR;
  delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;

  const oldDir = path.join(home, '.config', 'cli-anything-gop');
  const newDir = path.join(home, '.config', 'qianwen-device-cli');
  const legacy = new FileCredentialBackend(oldDir);
  const current = new FileCredentialBackend(newDir);
  legacy.save('pre', 'legacy-pre');
  legacy.save('prod', 'legacy-prod');
  assert.equal(inspectCredentials('pre').storedTicketPresent, true);
  assert.equal(fs.existsSync(newDir), false, '凭据探测不迁移或创建目录');

  const checkedTickets: string[] = [];
  const fetchIdentity = context.mock.method(globalThis, 'fetch', async (_input: unknown, options: RequestInit) => {
    const headers = new Headers(options.headers);
    checkedTickets.push(headers.get('x-qwen-ticket') ?? '');
    return new Response(JSON.stringify({ retCode: 0, retValue: { isLogin: true } }));
  });
  const doctorDeps = {
    stdout: () => {}, stderr: () => {}, fetchLatestVersion: async () => '0.1.0',
  };
  try {
    assert.equal(await runCli(['--json', 'doctor', '--offline'], doctorDeps), 0);
    assert.deepEqual(checkedTickets, []);
    assert.equal(await runCli(['--json', 'doctor'], doctorDeps), 0);
    assert.deepEqual(checkedTickets, ['legacy-pre']);
    assert.equal(fs.existsSync(newDir), false, '在线诊断也不能导入凭据');
  } finally {
    fetchIdentity.mock.restore();
  }

  saveValidatedTicket('prod', 'new-prod');
  const newKey = fs.readFileSync(path.join(newDir, 'master.key'));
  assert.notDeepEqual(newKey, fs.readFileSync(path.join(oldDir, 'master.key')));
  const lockDir = path.join(newDir, 'credential-migration.file.lock');
  fs.mkdirSync(lockDir);
  assert.throws(() => resolveCurrentTicket('pre'), { name: 'PortalError', code: 'CREDENTIAL_ERROR' });
  assert.equal(current.load('pre'), null, '只有取得锁才允许保存导入的票据');
  fs.rmdirSync(lockDir);
  assert.equal(resolveCurrentTicket('pre'), 'legacy-pre');
  assert.equal(current.load('pre'), 'legacy-pre');
  assert.deepEqual(fs.readFileSync(path.join(newDir, 'master.key')), newKey);
  assert.equal(resolveCurrentTicket('prod'), 'new-prod');
  process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = newDir;
  fs.mkdirSync(lockDir);
  assert.throws(() => saveValidatedTicket('pre', 'concurrent-login'), { name: 'PortalError', code: 'CREDENTIAL_ERROR' });
  fs.rmdirSync(lockDir);
  assert.equal(clearSavedTicket('pre'), true);
  delete process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR;
  assert.equal(resolveCurrentTicket('pre'), null, '显式在同一目录退出后，切回默认目录也不能回退票据');
  assert.equal(legacy.load('pre'), 'legacy-pre', '旧库只读');
  assert.equal(resolveCurrentTicket('prod'), 'new-prod');
});

test('显式文件凭据目录不自动继承旧默认票据', context => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-custom-'));
  const originalEnv = process.env;
  context.after(() => {
    process.env = originalEnv;
    fs.rmSync(home, { recursive: true, force: true });
  });
  context.mock.method(os, 'homedir', () => home);
  const oldDir = path.join(home, '.config', 'cli-anything-gop');
  const legacy = new FileCredentialBackend(oldDir);
  legacy.save('pre', 'legacy-pre');
  process.env = {
    ...originalEnv, QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file',
    QIANWEN_DEVICE_CLI_CREDENTIALS_DIR: path.join(home, 'custom'),
  };
  delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  assert.equal(resolveCurrentTicket('pre'), null);
  process.env.QIANWEN_DEVICE_CLI_CREDENTIALS_DIR = oldDir;
  assert.equal(resolveCurrentTicket('pre'), 'legacy-pre', '显式复用原目录仍有效');
});

test('macOS 只在实际用票时迁移 Keychain service，退出抑制旧账户回退', { skip: process.platform !== 'darwin' }, context => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-keychain-'));
  const originalEnv = process.env;
  context.mock.method(os, 'homedir', () => home);
  process.env = { ...originalEnv };
  delete process.env.QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND;
  delete process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
  const keychain = new Map([['cli-anything-gop:pre', 'legacy-pre']]);
  let rejectWrites = false;
  const security = mock.method(childProcess, 'execFileSync', (file: string, args: string[]) => {
    assert.equal(file, 'security');
    const record = `${args[args.indexOf('-s') + 1]}:${args[args.indexOf('-a') + 1]}`;
    switch (args[0]) {
      case 'find-generic-password': {
        const ticket = keychain.get(record);
        if (ticket === undefined) throw Object.assign(new Error('not found'), { status: 44 });
        return ticket;
      }
      case 'add-generic-password':
        if (rejectWrites) throw new Error('fixture Keychain read-only');
        keychain.set(record, args[args.indexOf('-w') + 1]);
        return Buffer.alloc(0);
      case 'delete-generic-password':
        if (!keychain.delete(record)) throw Object.assign(new Error('not found'), { status: 44 });
        return '';
      default: throw new Error('unexpected security action');
    }
  });
  syncBuiltinESMExports();
  context.after(() => {
    security.mock.restore();
    syncBuiltinESMExports();
    process.env = originalEnv;
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.equal(inspectCredentials('pre').storedTicketPresent, true);
  assert.equal(keychain.has('qianwen-device-cli:pre'), false);
  assert.equal(resolveCurrentTicket('pre'), 'legacy-pre');
  assert.equal(keychain.get('qianwen-device-cli:pre'), 'legacy-pre');
  rejectWrites = true;
  assert.throws(() => clearSavedTicket('pre'), { name: 'PortalError', code: 'CREDENTIAL_ERROR' });
  assert.equal(keychain.get('qianwen-device-cli:pre'), 'legacy-pre', '不能落退出标记时保留新票据');
  rejectWrites = false;
  assert.equal(clearSavedTicket('pre'), true);
  fs.rmSync(path.join(home, '.config'), { recursive: true, force: true });
  assert.equal(resolveCurrentTicket('pre'), null, '清理配置目录不应恢复旧 Keychain 票据');
  assert.equal(keychain.has('qianwen-device-cli:pre'), false);
  assert.equal(keychain.get('cli-anything-gop:pre'), 'legacy-pre');
});

function legacyEncode(dirPath: string, ticket: string): string {
  const material = `cli-anything-gop:${os.hostname()}:${os.userInfo().username}:${dirPath}`;
  const key = crypto.createHash('sha256').update(material, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(ticket, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
}

test('FileCredentialBackend persists a private random installation key and reuses it across logins', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-master-key-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    backend.save('pre', 'secret-ticket');
    const keyPath = path.join(tempDir, 'master.key');
    assert.ok(fs.existsSync(keyPath), 'installation key must be persisted separately');
    const key = fs.readFileSync(keyPath);
    assert.equal(key.length, 32);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
    }
    backend.save('prod', 'another-ticket');
    assert.deepEqual(fs.readFileSync(keyPath), key);
    assert.equal(new FileCredentialBackend(tempDir).load('pre'), 'secret-ticket');
    assert.equal(new FileCredentialBackend(tempDir).load('prod'), 'another-ticket');
    const [version, iv, tag, ciphertext] = fs.readFileSync(path.join(tempDir, 'credentials.pre.enc'), 'utf8').split('.');
    assert.equal(version, 'v2');
    const publicKey = crypto.createHash('sha256')
      .update(`cli-anything-gop:${os.hostname()}:${os.userInfo().username}:${tempDir}`, 'utf8').digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', publicKey, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    assert.throws(() => Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('FileCredentialBackend read and delete do not create a missing installation key', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-no-key-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    assert.equal(backend.load('pre'), null);
    assert.equal(backend.delete('pre'), false);
    assert.deepEqual(fs.readdirSync(tempDir), []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('FileCredentialBackend rejects ciphertext copied without its installation key', () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-key-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-key-b-'));
  try {
    new FileCredentialBackend(dirA).save('pre', 'ticket-from-a');
    new FileCredentialBackend(dirB).save('prod', 'ticket-from-b');
    fs.copyFileSync(path.join(dirA, 'credentials.pre.enc'), path.join(dirB, 'credentials.pre.enc'));
    assert.throws(
      () => new FileCredentialBackend(dirB).load('pre'),
      (error: unknown) => error instanceof PortalError && error.code === 'CREDENTIAL_ERROR',
    );
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('FileCredentialBackend reports a missing key and lets a fresh login create one', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-key-missing-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    backend.save('pre', 'ticket');
    fs.rmSync(path.join(tempDir, 'master.key'), { force: true });
    assert.throws(
      () => backend.load('pre'),
      (error: unknown) => error instanceof PortalError && error.code === 'CREDENTIAL_ERROR' && error.message.includes('auth login'),
    );
    assert.equal(fs.existsSync(path.join(tempDir, 'master.key')), false);
    backend.save('pre', 'fresh-ticket');
    assert.equal(backend.load('pre'), 'fresh-ticket');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('FileCredentialBackend does not silently replace a corrupt or unreadable key', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-key-corrupt-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    backend.save('pre', 'ticket');
    const keyPath = path.join(tempDir, 'master.key');
    fs.writeFileSync(keyPath, 'short-key');
    assert.throws(() => backend.load('pre'), PortalError);
    assert.throws(() => backend.save('prod', 'new-ticket'), PortalError);
    assert.equal(fs.readFileSync(keyPath, 'utf8'), 'short-key');
    fs.rmSync(keyPath);
    fs.mkdirSync(keyPath);
    assert.throws(() => backend.save('prod', 'new-ticket'), PortalError);
    assert.equal(fs.statSync(keyPath).isDirectory(), true);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('FileCredentialBackend invalidates legacy and malformed credentials until a fresh login', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-legacy-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    const target = path.join(tempDir, 'credentials.pre.enc');
    for (const raw of [legacyEncode(tempDir, 'legacy-ticket'), 'garbage', 'v2...', 'v3.a.b.c']) {
      fs.writeFileSync(target, raw, { mode: 0o600 });
      assert.throws(
        () => backend.load('pre'),
        (error: unknown) => error instanceof PortalError && error.code === 'CREDENTIAL_ERROR' && error.message.includes('auth login'),
      );
    }
    backend.save('pre', 'fresh-ticket');
    assert.equal(backend.load('pre'), 'fresh-ticket');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('FileCredentialBackend refuses ciphertext with a modified authentication tag', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-tampered-'));
  try {
    const backend = new FileCredentialBackend(tempDir);
    backend.save('pre', 'ticket');
    const target = path.join(tempDir, 'credentials.pre.enc');
    const parts = fs.readFileSync(target, 'utf8').split('.');
    assert.equal(parts[0], 'v2');
    const tag = Buffer.from(parts[2], 'base64url');
    tag[0] ^= 1;
    parts[2] = tag.toString('base64url');
    fs.writeFileSync(target, parts.join('.'));
    assert.throws(
      () => backend.load('pre'),
      (error: unknown) => error instanceof PortalError && error.code === 'CREDENTIAL_ERROR',
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('FileCredentialBackend tightens existing file permissions when saving', { skip: process.platform === 'win32' }, () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-permissions-'));
  try {
    const target = path.join(tempDir, 'credentials.pre.enc');
    fs.writeFileSync(target, 'old', { mode: 0o644 });
    new FileCredentialBackend(tempDir).save('pre', 'private-ticket');
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

async function withLoginEnvironment(
  environment: Partial<Record<'SSH_CONNECTION' | 'QIANWEN_DEVICE_CLI_NO_LOOPBACK', string>>,
  exercise: () => Promise<void>,
): Promise<void> {
  const previousSsh = process.env.SSH_CONNECTION;
  const previousDisabled = process.env.QIANWEN_DEVICE_CLI_NO_LOOPBACK;
  delete process.env.SSH_CONNECTION;
  delete process.env.QIANWEN_DEVICE_CLI_NO_LOOPBACK;
  Object.assign(process.env, environment);
  try {
    await exercise();
  } finally {
    if (previousSsh === undefined) delete process.env.SSH_CONNECTION;
    else process.env.SSH_CONNECTION = previousSsh;
    if (previousDisabled === undefined) delete process.env.QIANWEN_DEVICE_CLI_NO_LOOPBACK;
    else process.env.QIANWEN_DEVICE_CLI_NO_LOOPBACK = previousDisabled;
  }
}

test('startLoopbackServer marks supported listen errors and loginWithPkce falls back once', async t => {
  for (const code of ['EADDRINUSE', 'EACCES', 'EPERM']) {
    await t.test(code, async context => {
      const failure = Object.assign(new Error('listen unavailable'), { code });
      context.mock.method(http.Server.prototype, 'listen', function (this: http.Server) {
        queueMicrotask(() => this.emit('error', failure));
        return this;
      });
      context.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected HTTP request'); });
      await assert.rejects(
        () => startLoopbackServer('fixture-state'),
        error => error instanceof PortalError && error.code === 'LOOPBACK_UNAVAILABLE',
      );
      const creating = context.mock.method(CliAuthorizationClient.prototype, 'create', async (_challenge: string, _method?: string, options?: { redirectUri?: string; state?: string }) => {
        assert.equal(options, undefined);
        return sampleRequest(30, 1);
      });
      context.mock.method(CliAuthorizationClient.prototype, 'poll', async () => ({ status: 'consumed', ticket: 'fixture-ticket' }));
      let clock = 0;
      const saved: Array<[string, string]> = [];
      const output: string[] = [];
      const options = {
        openBrowser: () => false,
        stderr: (text: string) => { output.push(text); },
        now: () => clock,
        sleep: async (ms: number) => { clock += ms; },
        random: () => 0,
        verifyTicket: async (_origin: string, ticket: string) => {
          assert.equal(ticket, 'fixture-ticket');
          return { isLogin: true };
        },
        saveTicket: (env: string, ticket: string) => { saved.push([env, ticket]); },
      };
      await withLoginEnvironment({}, async () => {
        const identity = await loginWithPkce('https://pre-device.qianwen.com', 'pre', options);
        assert.deepEqual(identity, { isLogin: true });
      });
      assert.equal(creating.mock.callCount(), 1);
      assert.equal(clock, 1000);
      assert.deepEqual(saved, [['pre', 'fixture-ticket']]);
      assert.ok(output.join('').includes('配对码：'));
    });
  }
});

test('loginWithPkce preserves unrecognized listen errors without creating authorization', async t => {
  for (const failure of [new Error('unexpected listener failure'), new TypeError('invalid listener')]) {
    await t.test(failure.name, async context => {
      context.mock.method(http.Server.prototype, 'listen', function (this: http.Server) {
        queueMicrotask(() => this.emit('error', failure));
        return this;
      });
      const creating = context.mock.method(CliAuthorizationClient.prototype, 'create', async () => {
        throw new Error('unexpected fallback authorization');
      });
      await withLoginEnvironment({}, async () => {
        await assert.rejects(
          () => loginWithPkce('https://pre-device.qianwen.com', 'pre', { stderr: () => {} }),
          error => error === failure,
        );
      });
      assert.equal(creating.mock.callCount(), 0);
    });
  }
});

test('loginWithPkce propagates post-listen errors and releases the listener', async t => {
  const failures = [
    new TypeError('invalid authorization response'),
    Object.assign(new Error('authorization failed'), { code: 'EACCES' }),
    new PortalError('LOGIN_CANCELLED', 'fixture cancellation'),
    new PortalError('LOGIN_TIMEOUT', 'fixture timeout'),
    new PortalError('CREDENTIAL_ERROR', 'fixture credential error'),
  ];
  for (const failure of failures) {
    await t.test(failure.message, async context => {
      const originalClose = http.Server.prototype.close;
      let closed = 0;
      context.mock.method(http.Server.prototype, 'close', function (this: http.Server, callback?: (error?: Error) => void) {
        closed++;
        return originalClose.call(this, callback);
      });
      const creating = context.mock.method(CliAuthorizationClient.prototype, 'create', async () => { throw failure; });
      await withLoginEnvironment({}, async () => {
        await assert.rejects(
          () => loginWithPkce('https://pre-device.qianwen.com', 'pre', { stderr: () => {} }),
          error => error === failure,
        );
      });
      assert.equal(creating.mock.callCount(), 1);
      assert.equal(closed, 1);
    });
  }
});

test('CliAuthorizationClient validates timing before opening or printing authorization', async t => {
  let response: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ success: true, data: response }), {
    headers: { 'Content-Type': 'application/json' },
  }));
  const client = new CliAuthorizationClient('https://pre-device.qianwen.com', { env: 'prod' });
  let opened = 0;
  const output: string[] = [];
  const invalidValues: unknown[] = ['not-a-number', 'NaN', 'Infinity', '', '  ', null, true, [], {}, -1, 2_147_483.648];
  for (const field of ['expiresIn', 'interval']) {
    const values = field === 'expiresIn' ? [...invalidValues, 0] : invalidValues;
    for (const value of values) {
      response = { ...sampleRequest(), [field]: value };
      await assert.rejects(
        () => beginLogin(client, { openBrowser: () => { opened++; return false; }, stderr: text => { output.push(text); } }),
        error => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
        `${field}=${JSON.stringify(value)}`,
      );
    }
  }
  assert.equal(opened, 0);
  assert.deepEqual(output, []);
});

test('CliAuthorizationClient normalizes valid timing without truncating fractions', async t => {
  let response: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ success: true, data: response })));
  const client = new CliAuthorizationClient('https://pre-device.qianwen.com', { env: 'prod' });
  const cases: Array<[unknown, unknown, number, number]> = [
    [300, 3, 300, 3],
    ['300', '3', 300, 3],
    [0.5, 0, 0.5, 1],
    [30, 0.5, 30, 1],
    [30, 2.5, 30, 2.5],
    [2_147_483.647, 2_147_483.647, 2_147_483.647, 2_147_483.647],
  ];
  for (const [expiresIn, interval, expectedExpiresIn, expectedInterval] of cases) {
    response = { ...sampleRequest(), expiresIn, interval };
    const request = await client.create('fixture-challenge');
    assert.equal(request.expiresIn, expectedExpiresIn);
    assert.equal(request.interval, expectedInterval);
  }
});

test('completeLogin preserves fractional authorization expiry', async () => {
  let clock = 0;
  let polls = 0;
  const waits: number[] = [];
  const request = sampleRequest(0.5, 1);
  await assert.rejects(
    () => completeLogin({
      async create() { return request; },
      async poll() { polls++; return { status: 'pending' }; },
    }, request, 'fixture-verifier', 'pre', 'https://pre-device.qianwen.com', {
      now: () => clock,
      sleep: async ms => { waits.push(ms); clock += ms; },
      random: () => 0,
    }),
    error => error instanceof PortalError && error.code === 'LOGIN_TIMEOUT',
  );
  assert.deepEqual(waits, [500]);
  assert.equal(clock, 500);
  assert.equal(polls, 0);
});

test('completeLogin applies the timing interval floor but preserves larger fractions', async () => {
  for (const [interval, expectedWait] of [[0, 1000], [0.5, 1000], [2.5, 2500]]) {
    let clock = 0;
    const waits: number[] = [];
    const request = sampleRequest(10, interval);
    const identity = await completeLogin({
      async create() { return request; },
      async poll() { return { status: 'consumed', ticket: 'fixture-ticket' }; },
    }, request, 'fixture-verifier', 'pre', 'https://pre-device.qianwen.com', {
      now: () => clock,
      sleep: async ms => { waits.push(ms); clock += ms; },
      random: () => 0,
      verifyTicket: async () => ({ isLogin: true }),
      saveTicket: () => {},
    });
    assert.deepEqual(identity, { isLogin: true });
    assert.deepEqual(waits, [expectedWait]);
    assert.ok(waits.every(Number.isFinite));
  }
});

test('completeLogin stops at the polling deadline without a final expired request', async () => {
  let clock = 0;
  let polls = 0;
  let saved = 0;
  const waits: number[] = [];
  const request = sampleRequest(10, 3);
  await assert.rejects(
    () => completeLogin({
      async create() { return request; },
      async poll() { polls++; return { status: 'pending' }; },
    }, request, 'fixture-verifier', 'pre', 'https://pre-device.qianwen.com', {
      now: () => clock,
      sleep: async ms => { waits.push(ms); clock += ms; },
      random: () => 0,
      saveTicket: () => { saved++; },
    }),
    error => error instanceof PortalError && error.code === 'LOGIN_TIMEOUT',
  );
  assert.deepEqual(waits, [3000, 3000, 3000, 1000]);
  assert.equal(polls, 3);
  assert.equal(saved, 0);
});

test('loginWithPkce headless and disabled modes bypass loopback and use pairing options', async t => {
  const environments = [{ SSH_CONNECTION: 'fixture-ssh' }, { QIANWEN_DEVICE_CLI_NO_LOOPBACK: '1' }];
  for (const environment of environments) {
    await t.test(JSON.stringify(environment), async context => {
      context.mock.method(http.Server.prototype, 'listen', () => { throw new Error('unexpected listener'); });
      context.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected HTTP request'); });
      const creating = context.mock.method(CliAuthorizationClient.prototype, 'create', async (_challenge: string, _method?: string, options?: { redirectUri?: string; state?: string }) => {
        assert.equal(options, undefined);
        return sampleRequest(30, 1);
      });
      context.mock.method(CliAuthorizationClient.prototype, 'poll', async () => ({ status: 'consumed', ticket: 'fixture-ticket' }));
      let clock = 0;
      const saved: string[] = [];
      const options = {
        openBrowser: () => false,
        stderr: () => {},
        now: () => clock,
        sleep: async (ms: number) => { clock += ms; },
        random: () => 0,
        verifyTicket: async () => ({ isLogin: true }),
        saveTicket: (_env: string, ticket: string) => { saved.push(ticket); },
      };
      await withLoginEnvironment(environment, async () => {
        const identity = await loginWithPkce('https://pre-device.qianwen.com', 'pre', options);
        assert.deepEqual(identity, { isLogin: true });
      });
      assert.equal(creating.mock.callCount(), 1);
      assert.equal(clock, 1000);
      assert.deepEqual(saved, ['fixture-ticket']);
    });
  }
});

test('startLoopbackServer close settles a pending waitForCode and releases signal listeners', async () => {
  const sigintBefore = process.listenerCount('SIGINT');
  const sigtermBefore = process.listenerCount('SIGTERM');

  const loopback = await startLoopbackServer('close-settles-state');
  const waiting = loopback.waitForCode(2000);
  await loopback.close();

  await assert.rejects(
    waiting,
    (error: unknown) => error instanceof PortalError && error.code === 'LOOPBACK_CLOSED',
  );
  assert.equal(process.listenerCount('SIGINT'), sigintBefore);
  assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);
});

test('executeLoopbackLogin aborts immediately when the server reports a terminal state during the callback wait', async () => {
  const cases: Array<[AuthorizationPollResult, string]> = [
    [{ status: 'denied' }, 'LOGIN_DENIED'],
    [{ status: 'expired' }, 'LOGIN_EXPIRED'],
    [{ status: 'consumed' }, 'LOGIN_FAILED'],
  ];

  for (const [pollResult, expectedCode] of cases) {
    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');
    const pollCalls: Array<string | undefined> = [];
    let saved = 0;
    let clock = 0;

    const auth = {
      async create() {
        return { ...sampleRequest(10, 1), mode: 'loopback' as const };
      },
      async poll(_requestId: string, _deviceSecret: string, _verifier: string, authCode?: string) {
        pollCalls.push(authCode);
        return pollResult;
      },
    };

    await assert.rejects(
      () => executeLoopbackLogin(auth, 'pre', 'https://pre-device.qianwen.com', {
        openBrowser: () => false,
        stderr: () => {},
        now: () => clock,
        sleep: async (ms: number) => { clock += ms; },
        random: () => 0,
        verifyTicket: async () => ({ isLogin: true }),
        saveTicket: () => { saved += 1; },
      }),
      (error: unknown) => error instanceof PortalError && error.code === expectedCode,
      expectedCode,
    );

    assert.deepEqual(pollCalls, [undefined], '探测轮询不得携带 authCode，避免消费一次性 ticket');
    assert.equal(saved, 0);
    assert.equal(process.listenerCount('SIGINT'), sigintBefore);
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);
  }
});

test('executeLoopbackLogin keeps waiting for the callback when a status poll fails before the authCode arrives', async () => {
  const pollCalls: Array<string | undefined> = [];
  let callback: { redirectUri?: string; state?: string } = {};

  const auth = {
    async create(_challenge: string, _method?: string, options?: { redirectUri?: string; state?: string }) {
      callback = options || {};
      return { ...sampleRequest(10, 1), mode: 'loopback' as const };
    },
    async poll(_requestId: string, _deviceSecret: string, _verifier: string, authCode?: string) {
      pollCalls.push(authCode);
      if (authCode === undefined) {
        // 记录已 APPROVED 但回调码未到：ai-gop 抛 INVALID_PARAM → BFF 400 → CLI HTTP_ERROR
        if (pollCalls.length === 1) {
          void fetch(`${callback.redirectUri}?code=cb-777&state=${encodeURIComponent(callback.state || '')}`);
        }
        throw new PortalError('HTTP_ERROR', '开放平台返回 HTTP 400');
      }
      return { status: 'consumed', ticket: 'ticket-after-poll-error' };
    },
  };

  const identity = await executeLoopbackLogin(auth, 'pre', 'https://pre-device.qianwen.com', {
    openBrowser: () => false,
    stderr: () => {},
    now: () => 0,
    random: () => 0,
    sleep: async () => {
      await new Promise<void>(resolve => { setImmediate(resolve); });
    },
    verifyTicket: async (_origin, ticket) => ({ isLogin: true, nickname: ticket }),
    saveTicket: () => {},
  });

  assert.deepEqual(identity, { isLogin: true, nickname: 'ticket-after-poll-error' });
  assert.ok(pollCalls.includes(undefined), '等待回调期间必须有不带 authCode 的探测轮询');
  assert.ok(pollCalls.includes('cb-777'), '回调到达后必须用 authCode 领取');
});

test('executeLoopbackLogin retries the authCode claim when the server answers slow_down', async () => {
  const claimAttempts: string[] = [];
  let callback: { redirectUri?: string; state?: string } = {};
  let clock = 0;

  const auth = {
    async create(_challenge: string, _method?: string, options?: { redirectUri?: string; state?: string }) {
      callback = options || {};
      return { ...sampleRequest(10, 1), mode: 'loopback' as const };
    },
    async poll(_requestId: string, _deviceSecret: string, _verifier: string, authCode?: string) {
      if (authCode === undefined) {
        return { status: 'pending' };
      }
      claimAttempts.push(authCode);
      if (claimAttempts.length === 1) {
        return { status: 'slow_down' };
      }
      return { status: 'consumed', ticket: 'ticket-after-slow-down' };
    },
  };

  const identity = await executeLoopbackLogin(auth, 'pre', 'https://pre-device.qianwen.com', {
    openBrowser: () => {
      void fetch(`${callback.redirectUri}?code=cb-999&state=${encodeURIComponent(callback.state || '')}`);
      return true;
    },
    stderr: () => {},
    now: () => clock,
    random: () => 0,
    sleep: async (ms: number) => {
      clock += ms;
      await new Promise<void>(resolve => { setImmediate(resolve); });
    },
    verifyTicket: async (_origin, ticket) => ({ isLogin: true, nickname: ticket }),
    saveTicket: () => {},
  });

  assert.deepEqual(identity, { isLogin: true, nickname: 'ticket-after-slow-down' });
  assert.deepEqual(claimAttempts, ['cb-999', 'cb-999'], '频控响应必须重试而不是判定授权失败');
});

test('loopback waitForCode and completeLogin defaultSleep handle SIGTERM cleanly and release port/listeners', async () => {
  const sigintBefore = process.listenerCount('SIGINT');
  const sigtermBefore = process.listenerCount('SIGTERM');

  const loopback = await startLoopbackServer('sigterm-state');
  try {
    const waiting = loopback.waitForCode(10_000);
    process.emit('SIGTERM');
    await assert.rejects(
      waiting,
      (error: unknown) => error instanceof PortalError && error.code === 'LOGIN_CANCELLED',
    );
  } finally {
    await loopback.close();
  }
  assert.equal(process.listenerCount('SIGINT'), sigintBefore);
  assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);

  const request = sampleRequest(30, 10);
  const pendingLogin = completeLogin({
    async create() { return request; },
    async poll() { return { status: 'pending' }; },
  }, request, 'fixture-verifier', 'pre', 'https://pre-device.qianwen.com');
  setTimeout(() => { process.emit('SIGTERM'); }, 20);
  await assert.rejects(
    pendingLogin,
    (error: unknown) => error instanceof PortalError && error.code === 'LOGIN_CANCELLED',
  );
  assert.equal(process.listenerCount('SIGINT'), sigintBefore);
  assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);
});

test('startLoopbackServer closes promptly with lingering preconnect socket and disables keep-alive', async () => {
  const loopback = await startLoopbackServer('preconnect-state');
  const port = Number(new URL(loopback.redirectUri).port);
  let lingeringSocket: net.Socket | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const notFound = await fetch(`http://127.0.0.1:${port}/favicon.ico`);
    assert.equal(notFound.status, 404);
    assert.equal(notFound.headers.get('connection'), 'close');
    await notFound.text();

    const badResp = await fetch(`${loopback.redirectUri}?code=abc&state=wrong`);
    assert.equal(badResp.status, 400);
    assert.equal(badResp.headers.get('connection'), 'close');
    await badResp.text();

    const waiting = loopback.waitForCode(5000);
    const okResp = await fetch(`${loopback.redirectUri}?code=ok-code&state=preconnect-state`);
    assert.equal(okResp.status, 200);
    assert.equal(okResp.headers.get('connection'), 'close');
    await okResp.text();
    assert.equal(await waiting, 'ok-code');

    // 模拟浏览器 speculative preconnect：已建 TCP 连接但未发送任何 HTTP 请求头
    lingeringSocket = net.connect(port, '127.0.0.1');
    lingeringSocket.on('error', () => {});
    await new Promise<void>(resolve => lingeringSocket!.once('connect', resolve));

    let closed = false;
    const closePromise = loopback.close().then(() => { closed = true; });
    await Promise.race([
      closePromise,
      new Promise<void>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('loopback.close() hung on lingering TCP socket')), 1000);
      }),
    ]);
    assert.equal(closed, true);
    // 幂等重复调用
    await loopback.close();
  } finally {
    if (timer) clearTimeout(timer);
    lingeringSocket?.destroy();
    await loopback.close();
  }
});
