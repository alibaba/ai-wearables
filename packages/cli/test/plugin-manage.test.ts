/**
 * 插件保存/导入/复制/删除预检的 HTTP 契约与命令行为测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import { buildConfig } from '../src/build-config.js';
import {
  checkPluginDelete,
  copyPlugin,
  deletePlugin,
  importPluginsByJson,
  queryCustomAgentEnabled,
  savePlugin,
} from '../src/plugin/manage.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

const SAVE_INPUT = {
  name: '示例插件',
  type: 'open_api',
  config: { openApi: { configParameters: { key: 'value' } } },
};

test('被线上 Skill 引用的插件不可删除', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { deletable: false, referencedSkills: [{ slug: 's', version: '1', name: 'Skill' }] } }),
    async (portal, calls) => {
      await assert.rejects(() => deletePlugin(portal, 'plugin-fixture'), PortalError);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/checkDeletePlugin');
      assert.deepEqual(calls[0].body, { payload: [{ pluginCode: 'plugin-fixture' }], timeout: 15000 });
    },
  );
});

test('保存缺少必填字段或类型非法时零 POST', async () => {
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal, calls) => {
      const badInputs: Record<string, unknown>[] = [
        { type: 'open_api', config: {} },
        { name: 'n', config: {} },
        { name: 'n', type: 'open_api' },
        { name: 'n', type: 'rest', config: {} },
        { name: 'n', type: 'open_api', config: 'not-object' },
        { name: 'n', type: 'mcp', config: { mcp: { endpoint: '/sse' } } },
      ];
      for (const input of badInputs) {
        await assert.rejects(() => savePlugin(portal, input), InvalidArgumentError);
      }
      assert.equal(calls.length, 0);
    },
  );
});

test('保存按前端 JSON 包装发送并返回原始插件', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { code: 'p-new', name: '示例插件', authInfo: { bearerToken: 'secret' } } }),
    async (portal, calls) => {
      const result = await savePlugin(portal, { ...SAVE_INPUT, pluginCode: 'p-new' });
      assert.deepEqual(result, { code: 'p-new', name: '示例插件', authInfo: { bearerToken: 'secret' } });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'POST');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/savePlugin');
      assert.deepEqual(calls[0].body, { payload: [{ ...SAVE_INPUT, pluginCode: 'p-new' }], timeout: 15000 });
    },
  );
});

test('预检通过后删除返回 false 仍报错', async () => {
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/checkDeletePlugin')) {
        return { success: true, data: { deletable: true, referencedSkills: [] } };
      }
      return { success: true, data: false };
    },
    async (portal, calls) => {
      await assert.rejects(() => deletePlugin(portal, 'p'), PortalError);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].endpoint, '/api/qwDevice/hsf/pluginFacade/deletePlugin');
      assert.deepEqual(calls[1].body, { payload: [{ pluginCode: 'p' }] });
    },
  );
});

test('预检通过且删除确认后完成两步请求', async () => {
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/checkDeletePlugin')) {
        return { success: true, data: { deletable: true, referencedSkills: [] } };
      }
      return { success: true, data: true };
    },
    async (portal, calls) => {
      await deletePlugin(portal, 'p');
      assert.equal(calls.length, 2);
    },
  );
});

test('删除预检单独返回引用明细', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { deletable: false, referencedSkills: [{ slug: 's' }] } }),
    async (portal) => {
      const preview = await checkPluginDelete(portal, 'p');
      assert.equal(preview.deletable, false);
      assert.deepEqual(preview.referencedSkills, [{ slug: 's' }]);
    },
  );
});

test('JSON 导入保留对象 jsonConfig 并解析 detail 字符串', async () => {
  const jsonConfig = { plugins: [{ name: 'a' }] };
  await withPortalFixture(
    () => ({
      success: true,
      data: { total: 2, succeeded: 2, failed: 0, detail: '[{"success":true,"name":"a"},{"success":true,"name":"b"}]' },
    }),
    async (portal, calls) => {
      const result = await importPluginsByJson(portal, { type: 'open_api', jsonConfig });
      assert.equal(result.total, 2);
      assert.deepEqual(result.detail, [{ success: true, name: 'a' }, { success: true, name: 'b' }]);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/savePluginByJson');
      assert.deepEqual(calls[0].body, { payload: [{ type: 'open_api', jsonConfig }], timeout: 15000 });
    },
  );
});

test('导入外层成功但逐项失败时整体报错并保留明细', async () => {
  await withPortalFixture(
    () => ({
      success: true,
      data: { total: 2, succeeded: 1, failed: 1, detail: '[{"success":true,"name":"a"},{"success":false,"name":"b","errorMsg":"重复"}]' },
    }),
    async (portal) => {
      await assert.rejects(
        () => importPluginsByJson(portal, { type: 'open_api', jsonConfig: {} }),
        (err: unknown) => {
          assert.ok(err instanceof PortalError);
          assert.deepEqual(err.details, [{ success: true, name: 'a' }, { success: false, name: 'b', errorMsg: '重复' }]);
          return true;
        },
      );
    },
  );
});

test('导入 jsonConfig 为字符串时零 POST', async () => {
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal, calls) => {
      await assert.rejects(
        () => importPluginsByJson(portal, { type: 'open_api', jsonConfig: '{"a":1}' }),
        InvalidArgumentError,
      );
      assert.equal(calls.length, 0);
    },
  );
});

test('复制使用 sourcePluginCode/name 且只带显式覆盖字段', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { code: 'copy-1', name: '副本' } }),
    async (portal, calls) => {
      const result = await copyPlugin(portal, { sourcePluginCode: 'src', name: '副本', description: '覆盖描述' });
      assert.deepEqual(result, { code: 'copy-1', name: '副本' });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/copyPlugin');
      assert.deepEqual(calls[0].body, {
        payload: [{ sourcePluginCode: 'src', name: '副本', description: '覆盖描述' }],
        timeout: 15000,
      });
    },
  );
});

test('自定义 Agent 灰度查询发送空 payload', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { customAgentEnabled: true, audioEnabled: false, audioVideoEnabled: false } }),
    async (portal, calls) => {
      const result = await queryCustomAgentEnabled(portal);
      assert.deepEqual(result, { customAgentEnabled: true, audioEnabled: false, audioVideoEnabled: false });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/pluginFacade/queryCustomAgentEnabled');
      assert.deepEqual(calls[0].body, { payload: [] });
    },
  );
});

test('plugin save 命令输出摘要且不回显 bearerToken', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-plugin-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify(SAVE_INPUT));
  try {
    await withPortalFixture(
      () => ({
        success: true,
        data: { code: 'p-new', name: '示例插件', type: { name: 'OPEN_API' }, authInfo: { bearerToken: 'secret' }, config: { agent: { apiKey: 'secret' } } },
      }),
      async (portal) => {
        const out: string[] = [];
        const code = await runCli(['plugin', 'save', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        const envelope = JSON.parse(out.join(''));
        assert.equal(envelope.success, true);
        assert.equal(envelope.data.code, 'p-new');
        assert.equal(envelope.data.type, 'open_api');
        assert.equal('authInfo' in envelope.data, false);
        assert.equal('config' in envelope.data, false);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('plugin delete 未加 --yes 时在预检请求之前拒绝', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['plugin', 'delete', 'p', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 2);
      assert.equal(calls.length, 0);
      assert.equal(JSON.parse(out.join('')).error.code, 'USAGE_ERROR');
    },
  );
});

test('plugin delete --yes 完成预检与删除', async () => {
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/checkDeletePlugin')) {
        return { success: true, data: { deletable: true, referencedSkills: [] } };
      }
      return { success: true, data: true };
    },
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['plugin', 'delete', 'p', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 2);
      assert.equal(JSON.parse(out.join('')).success, true);
    },
  );
});

test('plugin save 创建成功输出平台 URL', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-plugin-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify(SAVE_INPUT));
  try {
    await withPortalFixture(
      () => ({ success: true, data: { code: 'p-new', name: '示例插件', type: { name: 'OPEN_API' } } }),
      async (portal) => {
        const out: string[] = [];
        const code = await runCli(['plugin', 'save', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        const envelope = JSON.parse(out.join(''));
        assert.equal(
          envelope.data.platformUrl,
          `${buildConfig.origin}/aistudio/plugin/detail/p-new`,
        );
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('plugin copy 成功输出副本平台 URL', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { code: 'p-copy', name: '副本', type: { name: 'OPEN_API' } } }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['plugin', 'copy', 'p-src', '--name', '副本', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const envelope = JSON.parse(out.join(''));
      assert.equal(
        envelope.data.platformUrl,
        `${buildConfig.origin}/aistudio/plugin/detail/p-copy`,
      );
    },
  );
});

test('plugin list 每项输出平台 URL', async () => {
  const out: string[] = [];
  const code = await runCli(['plugin', 'list', '--json'], {
    stdout: text => out.push(text),
    stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query() {
        return { total: 1, current: 1, pageSize: 10, list: [{ code: 'p1', name: '插件一', type: { name: 'OPEN_API' } }] };
      },
    }),
  });
  assert.equal(code, 0);
  const envelope = JSON.parse(out.join(''));
  assert.equal(
    envelope.data.list[0].platformUrl,
    `${buildConfig.origin}/aistudio/plugin/detail/p1`,
  );
});

test('plugin get 输出平台 URL', async () => {
  const out: string[] = [];
  const code = await runCli(['plugin', 'get', 'p1', '--json'], {
    stdout: text => out.push(text),
    stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query() {
        return { code: 'p1', name: '插件一', type: { name: 'OPEN_API' } };
      },
    }),
  });
  assert.equal(code, 0);
  const envelope = JSON.parse(out.join(''));
  assert.equal(
    envelope.data.platformUrl,
    `${buildConfig.origin}/aistudio/plugin/detail/p1`,
  );
});

test('plugin delete 被已发布 Skill 引用时透传 referencedSkills 到 RESOURCE_REFERENCED details', async () => {
  const referencedSkills = [{ slug: 'abc-weather', name: '天气助手' }];
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/checkDeletePlugin')) {
        return { success: true, data: { deletable: false, referencedSkills } };
      }
      throw new Error('被引用时不得调用 deletePlugin');
    },
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['--json', 'plugin', 'delete', 'p-ref', '--yes'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 1);
      assert.equal(calls.length, 1);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.success, false);
      assert.equal(envelope.error.code, 'RESOURCE_REFERENCED');
      assert.deepEqual(envelope.error.details, { referencedSkills });
    },
  );
});