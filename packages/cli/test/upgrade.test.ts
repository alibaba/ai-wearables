/**
 * CLI 版本单一来源与 upgrade 只读检测命令测试
 * @date 2026-11-27
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { buildConfig } from '../src/build-config.js';
import { runCli } from '../src/cli.js';
import { CLI_USER_AGENT } from '../src/client.js';
import {
  PACKAGE,
  REGISTRY,
  buildUpgradeInfo,
  compareVersions,
  fetchLatestVersionFromRegistry,
} from '../src/upgrade.js';

const packageJson = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string; publishConfig: { registry: string } };

const EXPECTED_REGISTRY = 'https://registry.npmjs.org';
const UPGRADE_COMMAND = `npm install -g qianwen-device-cli --registry=${EXPECTED_REGISTRY}`;

test('CLI_USER_AGENT 版本与 buildConfig.version 单一来源一致', () => {
  assert.equal(CLI_USER_AGENT, `qianwen-device-cli/${buildConfig.version}`);
});

test('buildConfig.registry 与 package.json publishConfig.registry 单一来源一致', () => {
  assert.equal(buildConfig.registry, packageJson.publishConfig.registry);
  assert.equal(REGISTRY, EXPECTED_REGISTRY);
});

test('compareVersions 逐段数值比较：小于、大于、相等', () => {
  assert.ok(compareVersions('0.0.1', '0.0.2') < 0);
  assert.ok(compareVersions('0.1.0', '0.0.9') > 0);
  assert.equal(compareVersions('0.0.1', '0.0.1'), 0);
  assert.ok(compareVersions('0.0.10', '0.0.9') > 0, '须按数值而非字典序比较');
});

test('compareVersions 支持 SemVer prerelease 比较', () => {
  assert.ok(compareVersions('0.1.0-pre.0', '0.1.0-pre.1') < 0);
  assert.ok(compareVersions('0.1.0-pre.1', '0.1.0-pre.10') < 0, '数字标识须按数值比较');
  assert.ok(compareVersions('0.1.0-pre.10', '0.1.0') < 0, '预发版低于同 core 正式版');
  assert.ok(compareVersions('0.1.0', '0.1.0-pre.0') > 0);
  assert.ok(compareVersions('0.1.0-alpha', '0.1.0-pre.0') < 0);
  assert.ok(compareVersions('0.1.0-pre', '0.1.0-pre.0') < 0);
  assert.ok(compareVersions('0.1.0-1', '0.1.0-alpha') < 0, '数字标识低于非数字标识');
  assert.equal(compareVersions('0.1.0-pre.0', '0.1.0-pre.0'), 0);
});

test('compareVersions 非法格式抛错', () => {
  for (const bad of ['1.0', 'v1.0.0', '1.0.0-', '1.0.0-beta..1', '', 'a.b.c', '1.0.0.0']) {
    assert.throws(() => compareVersions(bad, '0.0.1'), /版本/);
    assert.throws(() => compareVersions('0.0.1', bad), /版本/);
  }
});

test('buildUpgradeInfo 有新版本时 upgradeAvailable=true 且给出升级命令字面量', () => {
  const info = buildUpgradeInfo('0.0.1', '0.0.2');
  assert.deepEqual(info, {
    current: '0.0.1',
    latest: '0.0.2',
    upgradeAvailable: true,
    registry: REGISTRY,
    upgradeCommand: UPGRADE_COMMAND,
  });
});

test('buildUpgradeInfo 版本相等时 upgradeAvailable=false', () => {
  const info = buildUpgradeInfo('0.0.1', '0.0.1');
  assert.equal(info.upgradeAvailable, false);
  assert.equal(info.current, '0.0.1');
  assert.equal(info.latest, '0.0.1');
  assert.equal(info.upgradeCommand, UPGRADE_COMMAND);
});

test('upgrade --json 经注入 fetchLatestVersion 输出统一成功 envelope', async () => {
  const versionParts = buildConfig.version.split('.').map(Number);
  versionParts[2] += 1;
  const latestVersion = versionParts.join('.');
  const out: string[] = [];
  const code = await runCli(['--json', 'upgrade'], {
    stdout: text => out.push(text),
    stderr: () => {},
    fetchLatestVersion: async () => latestVersion,
  });
  assert.equal(code, 0);
  const payload = JSON.parse(out.join(''));
  assert.equal(payload.success, true);
  assert.equal(payload.data.current, buildConfig.version);
  assert.equal(payload.data.latest, latestVersion);
  assert.equal(payload.data.upgradeAvailable, true);
  assert.equal(payload.data.registry, REGISTRY);
  assert.equal(payload.data.upgradeCommand, UPGRADE_COMMAND);
});

test('fetchLatestVersion 抛错时退出 1 且 error.code=UPGRADE_CHECK_FAILED', async () => {
  const out: string[] = [];
  const code = await runCli(['--json', 'upgrade'], {
    stdout: text => out.push(text),
    stderr: () => {},
    fetchLatestVersion: async () => {
      throw new Error('网络异常');
    },
  });
  assert.equal(code, 1);
  const payload = JSON.parse(out.join(''));
  assert.equal(payload.success, false);
  assert.equal(payload.error.code, 'UPGRADE_CHECK_FAILED');
});

test('upgrade --help 指向 npm 的最新版本检测', async () => {
  const out: string[] = [];
  const code = await runCli(['upgrade', '--help'], {
    stdout: text => out.push(text),
    stderr: () => {},
  });
  assert.equal(code, 0);
  assert.match(out.join(''), /检测 npm 最新版本/);
});

test('latest 版本格式异常时退出 1 且 error.code=UPGRADE_CHECK_FAILED', async () => {
  const out: string[] = [];
  const code = await runCli(['--json', 'upgrade'], {
    stdout: text => out.push(text),
    stderr: () => {},
    fetchLatestVersion: async () => '1.0',
  });
  assert.equal(code, 1);
  assert.equal(JSON.parse(out.join('')).error.code, 'UPGRADE_CHECK_FAILED');
});

test('--cli-version 输出 package.json 版本（单一来源）', async () => {
  const out: string[] = [];
  const code = await runCli(['--cli-version'], {
    stdout: text => out.push(text),
    stderr: () => {},
  });
  assert.equal(code, 0);
  assert.equal(out.join('').trim(), packageJson.version);
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('fetchLatestVersionFromRegistry 请求 npm latest 端点并取 version', async () => {
  const calls: string[] = [];
  const version = await fetchLatestVersionFromRegistry(async url => {
    calls.push(String(url));
    return jsonResponse({ version: '0.0.2' });
  });
  assert.equal(version, '0.0.2');
  assert.deepEqual(calls, [`${EXPECTED_REGISTRY}/qianwen-device-cli/latest`]);
  assert.equal(REGISTRY, EXPECTED_REGISTRY);
  assert.equal(PACKAGE, 'qianwen-device-cli');
});

test('fetchLatestVersionFromRegistry 非 200 抛 UPGRADE_CHECK_FAILED', async () => {
  await assert.rejects(
    () => fetchLatestVersionFromRegistry(async () => new Response('boom', { status: 500 })),
    (error: unknown) =>
      error instanceof Error && (error as { code?: string }).code === 'UPGRADE_CHECK_FAILED',
  );
});

test('fetchLatestVersionFromRegistry 非 JSON 响应抛 UPGRADE_CHECK_FAILED', async () => {
  await assert.rejects(
    () => fetchLatestVersionFromRegistry(async () => new Response('<html>不是 JSON</html>', { status: 200 })),
    (error: unknown) =>
      error instanceof Error && (error as { code?: string }).code === 'UPGRADE_CHECK_FAILED',
  );
});

test('fetchLatestVersionFromRegistry 兼容预发版本号', async () => {
  const version = await fetchLatestVersionFromRegistry(async () => jsonResponse({ version: '0.1.0-pre.0' }));
  assert.equal(version, '0.1.0-pre.0');
});

test('fetchLatestVersionFromRegistry version 缺失或格式异常抛 UPGRADE_CHECK_FAILED', async () => {
  for (const body of [{}, { version: '' }, { version: '1.0' }, { version: 'v1.0.0' }, { version: '1.0.0-' }, { version: '1.0.0-beta..1' }, { version: 123 }]) {
    await assert.rejects(
      () => fetchLatestVersionFromRegistry(async () => jsonResponse(body)),
      (error: unknown) =>
        error instanceof Error && (error as { code?: string }).code === 'UPGRADE_CHECK_FAILED',
      `body=${JSON.stringify(body)} 应被拒绝`,
    );
  }
});

test('fetchLatestVersionFromRegistry 网络异常抛 UPGRADE_CHECK_FAILED', async () => {
  await assert.rejects(
    () => fetchLatestVersionFromRegistry(async () => {
      throw new Error('fetch failed');
    }),
    (error: unknown) =>
      error instanceof Error && (error as { code?: string }).code === 'UPGRADE_CHECK_FAILED',
  );
});
