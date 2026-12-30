/**
 * 已有 OSS objectKey 导入 Skill 的 wire 契约与部分失败判定测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import { importSkillObject } from '../src/skill/import.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

const KEY = 'pre/skill-import/account/fixture.zip';

test('导入用户提供的已有 objectKey，不默认覆盖、不发送 STS 请求', async () => {
  await withPortalFixture(
    () => ({
      success: true,
      data: { total: 1, succeeded: 1, failed: 0, detail: [{ success: true, name: 'fixture', slug: 's' }] },
    }),
    async (portal, calls) => {
      await importSkillObject(portal, KEY, false);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'POST');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/importSkill');
      assert.deepEqual(calls[0].body, { payload: [{ ossFilePath: KEY, overwrite: false }] });
    },
  );
});

test('外层成功与 failed=0 不能掩盖 detail 中失败项', async () => {
  await withPortalFixture(
    () => ({
      success: true,
      data: { total: 1, succeeded: 0, failed: 0, detail: [{ success: false, name: 'fixture', errorMsg: '格式错误' }] },
    }),
    async (portal, calls) => {
      await assert.rejects(
        () => importSkillObject(portal, KEY, false),
        (error: unknown) => {
          assert.ok(error instanceof PortalError);
          assert.equal(error.code, 'PARTIAL_FAILURE');
          assert.equal(error.message, '部分Skill导入失败');
          assert.deepEqual(error.details, [{ success: false, name: 'fixture', errorMsg: '格式错误' }]);
          return true;
        },
      );
      assert.equal(calls.length, 1);
    },
  );
});

test('failed>0 同样报部分失败，detail 数组不做 JSON.parse', async () => {
  await withPortalFixture(
    () => ({
      success: true,
      data: {
        total: 2, succeeded: 1, failed: 1,
        detail: [{ success: true, name: 'a', slug: 's-a' }, { success: false, name: 'b', errorMsg: '重名' }],
        changeToolSchemaJsonRemind: '请更新 tool_schema.json',
      },
    }),
    async (portal) => {
      await assert.rejects(() => importSkillObject(portal, KEY, true), PortalError);
    },
  );
  await withPortalFixture(
    () => ({
      success: true,
      data: {
        total: 1, succeeded: 1, failed: 0,
        detail: [{ success: true, name: 'a', slug: 'abcde-a', displaySlug: 'a', changeToolSchema: true, toolSchemaNewName: 'tool_schema.json' }],
        changeToolSchemaJsonRemind: '提示',
      },
    }),
    async (portal, calls) => {
      const result = await importSkillObject(portal, KEY, true);
      assert.equal(result.detail[0].slug, 'abcde-a');
      assert.equal(result.changeToolSchemaJsonRemind, '提示');
      assert.deepEqual(calls[0].body, { payload: [{ ossFilePath: KEY, overwrite: true }] });
    },
  );
});

test('空 KEY 或完整 signed URL 零 HTTP 请求', async () => {
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal, calls) => {
      await assert.rejects(() => importSkillObject(portal, '', false), InvalidArgumentError);
      await assert.rejects(() => importSkillObject(portal, '   ', false), InvalidArgumentError);
      await assert.rejects(
        () => importSkillObject(portal, 'https://bucket.oss.example.com/pre/fixture.zip?Signature=abc', false),
        InvalidArgumentError,
      );
      assert.equal(calls.length, 0);
    },
  );
});

test('skill import --overwrite 缺 --yes 零请求，普通导入可直接执行', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { total: 1, succeeded: 1, failed: 0, detail: [{ success: true, name: 'fixture', slug: 's' }] } }),
    async (portal, calls) => {
      const out: string[] = [];
      const denied = await runCli(['skill', 'import', '--oss-file-path', KEY, '--overwrite', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(denied, 2);
      assert.equal(calls.length, 0);
      out.length = 0;
      const code = await runCli(['skill', 'import', '--oss-file-path', KEY, '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].body, { payload: [{ ossFilePath: KEY, overwrite: false }] });
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.data.succeeded, 1);
    },
  );
});

test('skill import 部分失败命令级退出 1 且明细安全', async () => {
  await withPortalFixture(
    () => ({
      success: true,
      data: { total: 1, succeeded: 0, failed: 1, detail: [{ success: false, name: 'fixture', errorMsg: '格式错误' }] },
    }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'import', '--oss-file-path', KEY, '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 1);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.error.code, 'PARTIAL_FAILURE');
      assert.deepEqual(envelope.error.details, [{ success: false, name: 'fixture', errorMsg: '格式错误' }]);
    },
  );
});