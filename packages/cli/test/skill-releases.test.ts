/**
 * Skill 版本查询 wire 契约与提审/回滚/下架交回平台的拒绝语义测试
 * @date 2026-11-27
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildConfig } from '../src/build-config.js';
import { listSkillVersions } from '../src/skill/releases.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

const PLATFORM_ONLY_COMMANDS = [
  ['skill', 'version', 'create'],
  ['skill', 'version', 'restore'],
  ['skill', 'publish'],
  ['skill', 'approval', 'cancel'],
  ['skill', 'offline'],
];

test('版本分页查询固定路径与分页参数', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { total: 1, current: 1, pageSize: 20, list: [{ version: 'v1' }] } }),
    async (portal, calls) => {
      const page = await listSkillVersions(portal, 's', 1, 20);
      assert.equal(page.total, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/pageSkillVersions');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 's', current: 1, pageSize: 20 }] });
    },
  );
});

test('提审/回滚/下架命令调用即拒绝且零请求', async () => {
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal, calls) => {
      for (const command of PLATFORM_ONLY_COMMANDS) {
        const out: string[] = [];
        const code = await runCli([...command, 'abc-weather', '--json'], {
          stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
        });
        assert.equal(code, 1, `${command.join(' ')} 应退出 1`);
        const envelope = JSON.parse(out.join(''));
        assert.equal(envelope.success, false);
        assert.equal(envelope.error.code, 'PLATFORM_ONLY');
      }
      assert.equal(calls.length, 0);
    },
  );
});

test('拒绝信息给出完整 slug 的平台编辑器地址且不创建客户端', async () => {
  const out: string[] = [];
  const code = await runCli(['skill', 'publish', 'abc-weather', '--json'], {
    stdout: text => out.push(text),
    stderr: () => {},
    createApi: () => { throw new Error('拒绝路径不应创建客户端'); },
  });
  assert.equal(code, 1);
  const envelope = JSON.parse(out.join(''));
  const platformUrl = `${buildConfig.origin}/aistudio/skill-editor?slug=abc-weather`;
  assert.equal(envelope.error.details.platformUrl, platformUrl);
  assert.ok(envelope.error.message.includes(platformUrl));
});

test('version list 命令保留可用', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { total: 1, current: 1, pageSize: 20, list: [{ version: 'v1' }] } }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'version', 'list', 'abc-weather', '--json'], {
        stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(JSON.parse(out.join('')).data.total, 1);
      assert.equal(calls.length, 1);
    },
  );
});