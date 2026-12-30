/**
 * 发版后自动创建并推送版本 tag
 * @date 2026-12-08
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const TAG_SCRIPT = path.resolve(process.cwd(), 'scripts/tag-release.mjs');

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} 失败: ${result.stderr}`);
}

function createRepo(version: string): { root: string; work: string; origin: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-tag-release-'));
  const origin = path.join(root, 'origin.git');
  const work = path.join(root, 'work');
  git(root, ['init', '--bare', '--initial-branch=main', origin]);
  git(root, ['clone', origin, work]);
  git(work, ['config', 'user.email', 'fixture@example.com']);
  git(work, ['config', 'user.name', 'fixture']);
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'fixture', version }));
  git(work, ['add', '.']);
  git(work, ['commit', '-m', 'base']);
  git(work, ['push', 'origin', 'HEAD:main']);
  return { root, work, origin };
}

function runTagScript(work: string) {
  return spawnSync(process.execPath, [TAG_SCRIPT], { cwd: work, encoding: 'utf8' });
}

test('发版后创建 v<version> tag 并推送到 origin', () => {
  const { root, work, origin } = createRepo('1.2.3');
  try {
    const result = runTagScript(work);
    assert.equal(result.status, 0, result.stderr);

    const local = spawnSync('git', ['rev-parse', 'v1.2.3'], { cwd: work, encoding: 'utf8' });
    assert.equal(local.status, 0, `本地必须存在 tag: ${local.stderr}`);
    const remote = spawnSync('git', ['rev-parse', 'v1.2.3'], { cwd: origin, encoding: 'utf8' });
    assert.equal(remote.status, 0, `tag 必须推送到 origin: ${remote.stderr}`);
    assert.equal(remote.stdout.trim(), local.stdout.trim(), '远端 tag 须与本地指向同一提交');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('同名 tag 已存在时拒绝重复创建', () => {
  const { root, work, origin } = createRepo('1.2.3');
  try {
    git(work, ['tag', 'v1.2.3']);
    const result = runTagScript(work);
    assert.equal(result.status, 1, '已存在的 tag 不得被覆盖');
    assert.ok(result.stderr.includes('v1.2.3'), `须指出冲突的 tag: ${result.stderr}`);

    const remote = spawnSync('git', ['rev-parse', 'v1.2.3'], { cwd: origin, encoding: 'utf8' });
    assert.notEqual(remote.status, 0, '冲突时不得向 origin 推送 tag');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tag 推送失败时以非零退出并给出补救命令', () => {
  const { root, work } = createRepo('1.2.3');
  try {
    git(work, ['remote', 'set-url', 'origin', path.join(root, 'missing.git')]);
    const result = runTagScript(work);
    assert.equal(result.status, 1, '推送失败必须可见，不能静默成功');
    assert.ok(result.stderr.includes('git push origin v1.2.3'), `须给出补救命令: ${result.stderr}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
