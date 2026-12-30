/**
 * 发布产物环境守卫：预发产物不得进入 npm 包
 * @date 2026-11-27
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const GUARD_SCRIPT = path.resolve(process.cwd(), 'scripts/assert-prod.mjs');

function runGuard(env: string, script: string = GUARD_SCRIPT) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gop-publish-guard-'));
  try {
    const configPath = path.join(tempDir, 'portal-config.json');
    fs.writeFileSync(configPath, JSON.stringify({ env, origin: `https://${env}.portal.test` }));
    return spawnSync(process.execPath, [script, configPath], { encoding: 'utf8' });
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test('守卫拒绝预发产物并说明原因', () => {
  const result = runGuard('pre');
  assert.equal(result.status, 1, '预发产物必须以非零退出阻断发布');
  assert.ok(result.stderr.includes('禁止发布'), `缺少阻断文案: ${result.stderr}`);
  assert.ok(result.stderr.includes('pre'), '须指出实际产物环境');
});

test('守卫放行正式产物', () => {
  const result = runGuard('prod');
  assert.equal(result.status, 0, result.stderr);
});

const MAIN_GUARD_SCRIPT = path.resolve(process.cwd(), 'scripts/assert-on-main.mjs');

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} 失败: ${result.stderr}`);
}

function createRepoWithOrigin(): { root: string; work: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gop-main-guard-'));
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  git(root, ['init', '--bare', '--initial-branch=main', origin]);
  git(root, ['clone', origin, work]);
  git(work, ['config', 'user.email', 'fixture@example.com']);
  git(work, ['config', 'user.name', 'fixture']);
  fs.writeFileSync(path.join(work, 'file.txt'), 'base\n');
  git(work, ['add', '.']);
  git(work, ['commit', '-m', 'base']);
  git(work, ['push', 'origin', 'HEAD:master']);
  return { root, work };
}

function releaseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GOP_RELEASE_CHANNEL;
  delete env.QIANWEN_DEVICE_CLI_RELEASE_CHANNEL;
  return { ...env, ...overrides };
}

function runMainGuard(work: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [MAIN_GUARD_SCRIPT], {
    cwd: work, encoding: 'utf8', env: releaseEnv(env),
  });
}

test('分支守卫放行已合入 origin/master 的提交', () => {
  const { root, work } = createRepoWithOrigin();
  try {
    const result = runMainGuard(work);
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('分支守卫阻断未合入 origin/master 的提交并说明原因', () => {
  const { root, work } = createRepoWithOrigin();
  try {
    fs.writeFileSync(path.join(work, 'file.txt'), 'local only\n');
    git(work, ['commit', '-am', 'local only']);
    const result = runMainGuard(work);
    assert.equal(result.status, 1, '未合入 master 的提交必须以非零退出阻断发布');
    assert.ok(result.stderr.includes('禁止发布'), `缺少阻断文案: ${result.stderr}`);
    assert.ok(result.stderr.includes('origin/master'), `须指出目标分支: ${result.stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('分支守卫在无法获取 origin/master 时失败关闭', () => {
  const { root, work } = createRepoWithOrigin();
  try {
    git(work, ['remote', 'set-url', 'origin', path.join(root, 'missing.git')]);
    const result = runMainGuard(work);
    assert.equal(result.status, 1, '无法确认是否已合入 master 时必须阻断发布');
    assert.ok(result.stderr.includes('禁止发布'), `缺少阻断文案: ${result.stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ----------------------------- 显式预发通道 ----------------------------- */

const PRE_GUARD_SCRIPT = path.resolve(process.cwd(), 'scripts/assert-pre.mjs');
const TAG_SCRIPT = path.resolve(process.cwd(), 'scripts/tag-release.mjs');

test('预发守卫放行预发产物', () => {
  const result = runGuard('pre', PRE_GUARD_SCRIPT);
  assert.equal(result.status, 0, result.stderr);
});

test('预发守卫拒绝正式产物并说明原因', () => {
  const result = runGuard('prod', PRE_GUARD_SCRIPT);
  assert.equal(result.status, 1, '预发通道不得放行正式产物');
  assert.ok(result.stderr.includes('禁止发布'), `缺少阻断文案: ${result.stderr}`);
  assert.ok(result.stderr.includes('prod'), '须指出实际产物环境');
});

test('预发通道跳过 master 校验但必须显式警告', () => {
  const { root, work } = createRepoWithOrigin();
  try {
    fs.writeFileSync(path.join(work, 'file.txt'), 'local only\n');
    git(work, ['commit', '-am', 'local only']);
    const result = runMainGuard(work, { QIANWEN_DEVICE_CLI_RELEASE_CHANNEL: 'pre' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stderr.includes('预发通道'), `须显式警告跳过校验: ${result.stderr}`);
    const retiredSwitch = runMainGuard(work, { GOP_RELEASE_CHANNEL: 'pre' });
    assert.equal(retiredSwitch.status, 1, '旧变量不再跳过正式守卫');
    assert.match(retiredSwitch.stderr, /origin\/master/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('发版打标按通道区分预发与正式', () => {
  const { root, work } = createRepoWithOrigin();
  try {
    fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.0.7' }));
    const pre = spawnSync(process.execPath, [TAG_SCRIPT], {
      cwd: work, encoding: 'utf8', env: releaseEnv({ QIANWEN_DEVICE_CLI_RELEASE_CHANNEL: 'pre' }),
    });
    assert.equal(pre.status, 0, pre.stderr);
    git(work, ['rev-parse', '--verify', 'refs/tags/v0.0.7-pre']);
    const prod = spawnSync(process.execPath, [TAG_SCRIPT], {
      cwd: work, encoding: 'utf8', env: releaseEnv({ GOP_RELEASE_CHANNEL: 'pre' }),
    });
    assert.equal(prod.status, 0, prod.stderr);
    git(work, ['rev-parse', '--verify', 'refs/tags/v0.0.7']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});