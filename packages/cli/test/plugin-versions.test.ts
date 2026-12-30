/**
 * 插件历史版本、草稿恢复与发布 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import {
  getPluginVersionDetail,
  listPluginVersions,
  publishPlugin,
  restorePluginDraft,
} from '../src/plugin/versions.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

test('历史恢复只调用 rollbackPluginVersion，不自动发布', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await restorePluginDraft(portal, 'p', 41);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/rollbackPluginVersion');
      assert.deepEqual(calls[0].body, { payload: [{ pluginCode: 'p', versionId: 41 }], timeout: 15000 });
    },
  );
});

test('非法 versionId 零 POST，恢复 false 报错', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await assert.rejects(() => restorePluginDraft(portal, 'p', -1), InvalidArgumentError);
      await assert.rejects(() => restorePluginDraft(portal, 'p', 1.5), InvalidArgumentError);
      await assert.rejects(() => restorePluginDraft(portal, 'p', '41' as unknown as number), InvalidArgumentError);
      assert.equal(calls.length, 0);
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => restorePluginDraft(portal, 'p', 41), PortalError);
    },
  );
});

test('历史分页发送 current/pageSize 且页长限制 1-100', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { total: 1, current: 2, pageSize: 10, list: [{ versionId: 41, version: '20261125000000' }] } }),
    async (portal, calls) => {
      const page = await listPluginVersions(portal, 'p', 2, 10);
      assert.equal(page.total, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/listPluginVersions');
      assert.deepEqual(calls[0].body, { payload: [{ pluginCode: 'p', current: 2, pageSize: 10 }] });
      await assert.rejects(() => listPluginVersions(portal, 'p', 0), InvalidArgumentError);
      await assert.rejects(() => listPluginVersions(portal, 'p', 1, 101), InvalidArgumentError);
      await assert.rejects(() => listPluginVersions(portal, 'p', 1, 0), InvalidArgumentError);
      assert.equal(calls.length, 1);
    },
  );
});

test('版本详情使用数值 versionId 且快照凭据被过滤', async () => {
  await withPortalFixture(
    () => ({
      success: true,
      data: {
        pluginCode: 'p', versionId: 41, version: '20261125000000', publishTime: 1,
        plugin: { code: 'p', name: '插件', authInfo: { bearerToken: 'secret' }, config: { agent: { apiKey: 'secret' } } },
        tools: [{ unionCode: 'p.t', name: '工具', requestParameters: [{ name: 'a', type: { name: 'STRING' } }] }],
      },
    }),
    async (portal, calls) => {
      const detail = await getPluginVersionDetail(portal, 'p', 41);
      assert.deepEqual(calls[0].body, { payload: [{ pluginCode: 'p', versionId: 41 }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/getPluginVersionDetail');
      const text = JSON.stringify(detail);
      assert.equal(text.includes('secret'), false);
      assert.equal((detail.plugin as Record<string, unknown>).code, 'p');
      assert.deepEqual(detail.tools, [{ unionCode: 'p.t', name: '工具', requestParameters: [{ name: 'a', type: 'STRING' }] }]);
      await assert.rejects(() => getPluginVersionDetail(portal, 'p', 0), InvalidArgumentError);
    },
  );
});

test('发布走 publishPluginV1，comment 限长，false 报错', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await publishPlugin(portal, 'p', '首发');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/publishPluginV1');
      assert.deepEqual(calls[0].body, { payload: [{ pluginCode: 'p', comment: '首发' }] });
      await publishPlugin(portal, 'p');
      assert.deepEqual(calls[1].body, { payload: [{ pluginCode: 'p' }] });
      await assert.rejects(() => publishPlugin(portal, 'p', 'x'.repeat(201)), InvalidArgumentError);
      assert.equal(calls.length, 2);
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => publishPlugin(portal, 'p'), PortalError);
    },
  );
});

test('plugin version restore 未加 --yes 零请求，确认后输出不发布标识', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const out: string[] = [];
      const denied = await runCli(['plugin', 'version', 'restore', 'p', '--id', '41', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(denied, 2);
      assert.equal(calls.length, 0);
      out.length = 0;
      const code = await runCli(['plugin', 'version', 'restore', 'p', '--id', '41', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.ok(calls[0].endpoint.endsWith('/rollbackPluginVersion'));
      const envelope = JSON.parse(out.join(''));
      assert.deepEqual(envelope.data, { draftRestored: true, onlineChanged: false });
    },
  );
});

test('plugin publish --yes 输出 published 且不猜版本号', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['plugin', 'publish', 'p', '--comment', '首发', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.ok(calls[0].endpoint.endsWith('/publishPluginV1'));
      const envelope = JSON.parse(out.join(''));
      assert.deepEqual(envelope.data, { published: true, version: null });
    },
  );
});