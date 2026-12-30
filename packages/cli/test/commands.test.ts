/**
 * CLI 资源查询命令、敏感字段过滤与 JSON 契约测试
 * @date 2026-11-24
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { runCli, type CliDependencies } from '../src/cli.js';
import { PortalError } from '../src/client.js';
import { buildConfig } from '../src/build-config.js';

test('CLI version flags report the package version without business calls', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  for (const flag of ['-V', '--cli-version']) {
    const output: string[] = [];
    const errors: string[] = [];
    const code = await runCli([flag], {
      stdout: text => { output.push(text); },
      stderr: text => { errors.push(text); },
      createPortal: () => { throw new Error('unexpected portal'); },
      createApi: () => { throw new Error('unexpected API'); },
      login: async () => { throw new Error('unexpected login'); },
    });
    assert.equal(code, 0);
    assert.equal(output.join(''), `${manifest.version}\n`);
    assert.deepEqual(errors, []);
  }
});

interface QueryCase {
  args: string[];
  service: string;
  operation: string;
  fields: Record<string, unknown>;
  response: unknown;
  expected: unknown;
}

const QUERY_CASES: QueryCase[] = [
  {
    args: ['skill', 'list', '--page', '2', '--keyword', '例'],
    service: 'skillFacade',
    operation: 'pageSkill',
    fields: { current: 2, nameKeyword: '例' },
    response: { list: [], total: 0 },
    expected: { list: [], total: 0 },
  },
  {
    args: ['skill', 'get', 'full-slug'],
    service: 'skillFacade',
    operation: 'getSkillBySlug',
    fields: { slug: 'full-slug' },
    response: { slug: 'full-slug' },
    expected: { slug: 'full-slug', platformUrl: `${buildConfig.origin}/aistudio/skill-editor?slug=full-slug` },
  },
  {
    args: ['skill', 'files', 's'],
    service: 'skillFacade',
    operation: 'getFileTree',
    fields: { slug: 's' },
    response: [],
    expected: [],
  },
  {
    args: ['skill', 'file', 'get', 's', 'docs/a.md'],
    service: 'skillFacade',
    operation: 'getFileContent',
    fields: { slug: 's', filePath: 'docs/a.md' },
    response: '',
    expected: '',
  },
  {
    args: ['plugin', 'list', '--page-size', '3'],
    service: 'pluginFacade',
    operation: 'listPlugins',
    fields: { pageStart: 1, pageSize: 3 },
    response: { total: 1, list: [{ type: { name: 'OPEN_API' } }] },
    expected: { total: 1, list: [{ type: 'open_api' }] },
  },
  {
    args: ['plugin', 'get', 'p'],
    service: 'pluginFacade',
    operation: 'getPluginDetail',
    fields: { pluginCode: 'p' },
    response: {
      code: 'p',
      releasedStatus: { name: 'PUBLISHED' },
      authInfo: { bearerToken: 'private' },
      config: { agent: { apiKey: 'private' } },
    },
    expected: { code: 'p', releasedStatus: 'PUBLISHED', platformUrl: `${buildConfig.origin}/aistudio/plugin/detail/p` },
  },
  {
    args: ['tool', 'list', 'p', '--page', '3'],
    service: 'toolFacade',
    operation: 'listTools',
    fields: { pluginCode: 'p', pageStart: 3 },
    response: { list: [{ unionCode: 'p.t' }] },
    expected: { list: [{ unionCode: 'p.t' }] },
  },
  {
    args: ['tool', 'get', 'p.t'],
    service: 'toolFacade',
    operation: 'getToolDetail',
    fields: { unionCode: 'p.t' },
    response: {
      requestParameters: [
        { type: { name: 'OBJECT' }, subParameters: [{ name: 'key', defaultValue: 'private' }] },
      ],
    },
    expected: {
      requestParameters: [
        { type: 'OBJECT', subParameters: [{ name: 'key' }] },
      ],
    },
  },
];

test('all 8 query commands map arguments, strip sensitive fields, and emit JSON envelope', async () => {
  for (const item of QUERY_CASES) {
    const out: string[] = [];
    const err: string[] = [];
    let called: [string, string, Record<string, unknown>] | null = null;

    const deps: Partial<CliDependencies> = {
      stdout: text => out.push(text),
      stderr: text => err.push(text),
      createPortal: () => ({
        async identity() {
          return { isLogin: true };
        },
        async query(service, operation, fields) {
          called = [service, operation, fields];
          return item.response;
        },
      }),
    };

    const code = await runCli(['--json', ...item.args], deps);
    assert.equal(code, 0, `failed for ${item.args.join(' ')}: ${err.join('')}`);
    assert.deepEqual(called, [item.service, item.operation, item.fields]);
    assert.deepEqual(JSON.parse(out.join('')), { success: true, data: item.expected });
  }
});

test('help exposes no runtime environment option', async () => {
  const out: string[] = [];
  const code = await runCli(['--help'], {
    stdout: text => out.push(text),
    stderr: () => {},
  });
  assert.equal(code, 0);
  assert.equal(out.join('').includes('--env'), false);
});

test('runtime environment selection is rejected as a usage error', async () => {
  const out: string[] = [];
  const code = await runCli(['--json', '--env', 'prod', 'auth', 'status'], {
    stdout: text => out.push(text),
    stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query() { return null; },
    }),
  });
  assert.equal(code, 2);
  const parsed = JSON.parse(out.join(''));
  assert.equal(parsed.error.code, 'USAGE_ERROR');
});

test('usage errors return exit code 2 and structured JSON in --json mode', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(['--json', 'skill', 'list', '--page', '0'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
  });
  assert.equal(code, 2);
  const parsed = JSON.parse(out.join(''));
  assert.equal(parsed.success, false);
  assert.equal(parsed.error.code, 'USAGE_ERROR');
});

for (const [domain, operation, ...args] of [
  ['skill', 'create', '--input', '/missing.json'],
  ['skill', 'update', 'abcde-weather', '--name', '新名称', '--description', '新描述'],
  ['plugin', 'save', '--input', '/missing.json'],
]) {
  test(`${domain} ${operation} 缺 --yes 时在读取文件或访问平台前拒绝`, async () => {
    const output: string[] = [];
    let platformRequested = false;
    const code = await runCli(['--json', domain, operation, ...args], {
      stdout: text => output.push(text),
      stderr: () => {},
      createApi: () => {
        platformRequested = true;
        throw new Error('unexpected platform access');
      },
    });
    assert.equal(code, 2);
    const result = JSON.parse(output.join(''));
    assert.equal(result.error.code, 'USAGE_ERROR');
    assert.match(result.error.message, /--yes/);
    assert.equal(platformRequested, false);
  });
}

test('--json after -- terminator is treated as literal argument, not JSON output mode', async () => {
  const out: string[] = [];
  const err: string[] = [];
  let requestedSlug: string | undefined;
  const code = await runCli(['skill', 'get', '--', '--json'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query(_service, _op, fields) {
        requestedSlug = String(fields.slug);
        return { slug: fields.slug };
      },
    }),
  });
  assert.equal(code, 0);
  assert.equal(requestedSlug, '--json');
  const parsed = JSON.parse(out.join(''));
  assert.equal('success' in parsed, false, '非 --json 模式不应包 {success,data} envelope');
  assert.equal(parsed.slug, '--json');
  assert.deepEqual(err, []);
});

test('non-JSON error output prints code/details clearly and does not duplicate Commander usage errors', async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(['skill', 'get', 'abc'], {
    stdout: text => out.push(text),
    stderr: text => err.push(text),
    createPortal: () => {
      throw new PortalError('HTTP_ERROR', '开放平台返回 HTTP 500', { status: 500, traceId: 'tr-1' });
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(out, []);
  const text = err.join('');
  assert.match(text, /\[HTTP_ERROR\]/);
  assert.match(text, /"traceId": "tr-1"/);

  const errUsage: string[] = [];
  const usageCode = await runCli(['skill', 'list', '--unknown-flag'], {
    stdout: () => {},
    stderr: text => errUsage.push(text),
  });
  assert.equal(usageCode, 2);
  const usageText = errUsage.join('');
  assert.equal(usageText.match(/unknown option/g)?.length, 1);
});
