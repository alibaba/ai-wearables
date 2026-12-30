/**
 * Skill 批量文件 actions 校验、一次提交与安全下载测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { applySkillFiles, downloadSkillFile, validateFileActions } from '../src/skill/files.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

function withTempDir<T>(exercise: (directory: string) => Promise<T>): Promise<T> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-files-'));
  return exercise(directory).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}

test('update 缺省 fileName 按前端约定取路径基名，显式值优先', () => {
  assert.deepEqual(
    validateFileActions([
      { action: 'update', filePath: 'docs/guide.md', content: 'x' },
      { action: 'update', filePath: 'SKILL.md', fileName: '自定义.md', content: 'y' },
    ]),
    [
      { action: 'update', filePath: 'docs/guide.md', fileName: 'guide.md', content: 'x' },
      { action: 'update', filePath: 'SKILL.md', fileName: '自定义.md', content: 'y' },
    ],
  );
});

test('文件动作校验保留空内容并拒绝穿越与缺字段', () => {
  assert.deepEqual(
    validateFileActions([{ action: 'update', filePath: 'notes.md', content: '' }]),
    [{ action: 'update', filePath: 'notes.md', fileName: 'notes.md', content: '' }],
  );
  assert.throws(() => validateFileActions([{ action: 'rename', filePath: 'notes.md', newFilePath: '../escape.md' }]));
  assert.throws(() => validateFileActions([{ action: 'update', filePath: 'notes.md' }]));
  assert.throws(() => validateFileActions([{ action: 'move', filePath: 'notes.md' }]));
  assert.throws(() => validateFileActions({ actions: [] }));
  assert.throws(() => validateFileActions([]));
  for (const filePath of ['/abs.md', 'a\\b.md', 'a//b.md', './a.md', 'a/../b.md', '']) {
    assert.throws(() => validateFileActions([{ action: 'delete', filePath }]), InvalidArgumentError);
  }
  assert.throws(() => validateFileActions([{ action: 'rename', filePath: 'a.md' }]));
  assert.deepEqual(
    validateFileActions([
      { action: 'delete', filePath: 'old.md', fileName: 'old.md' },
      { action: 'rename', filePath: 'a.md', newFilePath: 'docs/b.md' },
    ]),
    [
      { action: 'delete', filePath: 'old.md', fileName: 'old.md' },
      { action: 'rename', filePath: 'a.md', newFilePath: 'docs/b.md' },
    ],
  );
});

test('整批一次发送 updateSkillFiles，空内容不被丢弃', async () => {
  await withPortalFixture(
    () => ({ success: true }),
    async (portal, calls) => {
      const actions = validateFileActions([
        { action: 'update', filePath: 'notes.md', content: '' },
        { action: 'delete', filePath: 'old.md' },
      ]);
      await applySkillFiles(portal, 'abcde-s', actions);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/updateSkillFiles');
      assert.deepEqual(calls[0].body, {
        payload: [{
          slug: 'abcde-s',
          actions: [
            { action: 'update', filePath: 'notes.md', fileName: 'notes.md', content: '' },
            { action: 'delete', filePath: 'old.md' },
          ],
        }],
      });
    },
  );
});

test('skill file apply 未加 --yes 或非法 actions 零请求', async () => {
  await withTempDir(async directory => {
    const file = path.join(directory, 'actions.json');
    fs.writeFileSync(file, JSON.stringify({ actions: [{ action: 'update', filePath: 'a.md', content: 'x' }] }));
    await withPortalFixture(
      () => ({ success: true }),
      async (portal, calls) => {
        const out: string[] = [];
        const denied = await runCli(['skill', 'file', 'apply', 'abcde-s', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(denied, 2);
        assert.equal(calls.length, 0);
        out.length = 0;
        const code = await runCli(['skill', 'file', 'apply', 'abcde-s', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(calls.length, 1);
        assert.deepEqual(JSON.parse(out.join('')).data, { slug: 'abcde-s', applied: true });
      },
    );
    fs.writeFileSync(file, JSON.stringify({ actions: [{ action: 'update', filePath: '../escape.md', content: 'x' }] }));
    await withPortalFixture(
      () => ({ success: true }),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['skill', 'file', 'apply', 'abcde-s', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(calls.length, 0);
      },
    );
  });
});

test('下载写入 0600 新文件，空内容有效，不覆盖已有文件', async () => {
  await withTempDir(async directory => {
    const out = path.join(directory, 'download.md');
    await withPortalFixture(
      () => ({ success: true, data: '# 内容' }),
      async (portal, calls) => {
        await downloadSkillFile(portal, 'abcde-s', 'docs/a.md', out);
        assert.equal(fs.readFileSync(out, 'utf8'), '# 内容');
        assert.equal(fs.statSync(out).mode & 0o777, 0o600);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/getFileContent');
        assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-s', filePath: 'docs/a.md' }] });
        await assert.rejects(() => downloadSkillFile(portal, 'abcde-s', 'docs/a.md', out));
        assert.equal(fs.readFileSync(out, 'utf8'), '# 内容');
      },
    );
    const emptyOut = path.join(directory, 'empty.md');
    await withPortalFixture(
      () => ({ success: true, data: '' }),
      async (portal) => {
        await downloadSkillFile(portal, 'abcde-s', 'docs/empty.md', emptyOut);
        assert.equal(fs.readFileSync(emptyOut, 'utf8'), '');
      },
    );
    const missingParent = path.join(directory, 'missing-dir', 'x.md');
    await withPortalFixture(
      () => ({ success: true, data: 'x' }),
      async (portal) => {
        await assert.rejects(() => downloadSkillFile(portal, 'abcde-s', 'docs/a.md', missingParent));
        assert.equal(fs.existsSync(missingParent), false);
      },
    );
  });
});

test('skill file download 命令受控输出', async () => {
  await withTempDir(async directory => {
    const out = path.join(directory, 'result.md');
    await withPortalFixture(
      () => ({ success: true, data: '正文' }),
      async (portal) => {
        const stdout: string[] = [];
        const code = await runCli(['skill', 'file', 'download', 'abcde-s', 'docs/a.md', '--out', out, '--json'], {
          stdout: text => stdout.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(fs.readFileSync(out, 'utf8'), '正文');
        const envelope = JSON.parse(stdout.join(''));
        assert.equal(envelope.data.downloaded, true);
        assert.equal(stdout.join('').includes('正文'), false);
      },
    );
  });
});
test('skill file download 输出文件已存在退出码 2', async () => {
  await withTempDir(async directory => {
    const out = path.join(directory, 'exists.md');
    fs.writeFileSync(out, 'old');
    await withPortalFixture(
      () => ({ success: true, data: 'new' }),
      async (portal) => {
        const stdout: string[] = [];
        const code = await runCli(['skill', 'file', 'download', 'abcde-s', 'docs/a.md', '--out', out, '--json'], {
          stdout: text => stdout.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(JSON.parse(stdout.join('')).error.code, 'USAGE_ERROR');
        assert.equal(fs.readFileSync(out, 'utf8'), 'old');
      },
    );
  });
});
