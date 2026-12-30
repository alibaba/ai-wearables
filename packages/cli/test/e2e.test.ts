/**
 * 编译后 CLI 入口与可选真实预发端到端测试
 * @date 2026-11-24
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI_ENTRY = fileURLToPath(new URL('../src/index.js', import.meta.url));
const CONFIG_ENTRY = fileURLToPath(new URL('../src/portal-config.json', import.meta.url));

test('built CLI reports AUTH_REQUIRED from outside repo when no credentials exist', () => {
  if (!fs.existsSync(CLI_ENTRY)) {
    assert.fail(`Test CLI entry not built: ${CLI_ENTRY}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-e2e-'));
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file',
      QIANWEN_DEVICE_CLI_CREDENTIALS_DIR: tmpDir,
    };
    delete env.QIANWEN_DEVICE_CLI_QWEN_TICKET;

    let failed = false;
    try {
      execFileSync(process.execPath, [CLI_ENTRY, '--json', 'skill', 'list'], {
        cwd: tmpDir,
        env,
        encoding: 'utf8',
      });
    } catch (err: any) {
      failed = true;
      assert.equal(err.status, 1);
      const parsed = JSON.parse(err.stdout);
      assert.equal(parsed.success, false);
      assert.equal(parsed.error.code, 'AUTH_REQUIRED');
    }
    assert.equal(failed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('built CLI doctor runs offline from outside repo and reports missing credentials', () => {
  if (!fs.existsSync(CLI_ENTRY)) {
    assert.fail(`Test CLI entry not built: ${CLI_ENTRY}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-e2e-doctor-'));
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file',
      QIANWEN_DEVICE_CLI_CREDENTIALS_DIR: tmpDir,
    };
    delete env.QIANWEN_DEVICE_CLI_QWEN_TICKET;
    const stdout = execFileSync(process.execPath, [CLI_ENTRY, '--json', 'doctor', '--offline'], {
      cwd: tmpDir,
      env,
      encoding: 'utf8',
    });
    const payload = JSON.parse(stdout);
    assert.equal(payload.success, true);
    assert.equal(payload.data.ok, false);
    assert.equal(payload.data.offline, true);
    const checks = payload.data.checks as Array<{ id: string; status: string; details?: { skipped?: boolean } }>;
    assert.deepEqual(checks.map(item => item.id), ['cli', 'node', 'credential', 'auth', 'aiuiEngine', 'aiuiBrowser', 'install']);
    assert.equal(checks.find(item => item.id === 'credential')?.status, 'missing');
    // 无票据是本地事实，--offline 不得把它掩盖成 skipped
    assert.equal(checks.find(item => item.id === 'auth')?.status, 'missing');
    assert.equal(checks.find(item => item.id === 'install')?.details?.skipped, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('real pre-env authenticated read when QIANWEN_DEVICE_CLI_TEST_PRE=1', { skip: process.env.QIANWEN_DEVICE_CLI_TEST_PRE !== '1' }, () => {
  assert.ok(process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET, '真实预发验收需要 QIANWEN_DEVICE_CLI_QWEN_TICKET');
  const buildConfig = JSON.parse(fs.readFileSync(CONFIG_ENTRY, 'utf8'));
  assert.equal(buildConfig.env, 'pre', '真实预发验收要求 pre 测试构建');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-e2e-pre-'));
  try {
    const statusOut = execFileSync(process.execPath, [CLI_ENTRY, '--json', 'auth', 'status'], {
      cwd: tmpDir,
      encoding: 'utf8',
    });
    const statusBody = JSON.parse(statusOut);
    assert.equal(statusBody.success, true);
    assert.equal(statusBody.data.isLogin, true);

    const skillOut = execFileSync(
      process.execPath,
      [CLI_ENTRY, '--json', 'skill', 'list', '--page-size', '1'],
      { cwd: tmpDir, encoding: 'utf8' },
    );
    const skillBody = JSON.parse(skillOut);
    assert.equal(skillBody.success, true);
    assert.ok(Array.isArray(skillBody.data.list));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
