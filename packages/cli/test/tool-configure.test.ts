/**
 * 工具创建递归枚举包装、三个保存原样发送与启停/删除/枚举查询 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import {
  createOpenApiTool,
  deleteTool,
  encodeResponseParameter,
  encodeToolParameter,
  listContextFieldEnumByTool,
  listGopShortcutOptions,
  saveToolBaseInfo,
  saveToolRequestParams,
  saveToolResponseParams,
  setToolEnableStatus,
  toolParamIntelligentMap,
} from '../src/tool/configure.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

test('创建包装保留空字符串常量与来源，叶子子节点缺省 null', () => {
  const encoded = encodeToolParameter({
    name: 'body', type: 'OBJECT', position: 'BODY', from: 'MODEL',
    subParameters: [{ name: 'token', type: 'STRING', from: 'CONSTANT', defaultValue: '' }],
  });
  assert.deepEqual(encoded, {
    name: 'body', type: { name: 'OBJECT' }, position: { name: 'BODY' }, from: { name: 'MODEL' },
    subParameters: [{
      name: 'token', type: { name: 'STRING' }, from: { name: 'CONSTANT' },
      defaultValue: '', subParameters: null,
    }],
  });
  assert.equal(encodeToolParameter(null), null);
  assert.equal(encodeToolParameter(undefined), null);
  assert.equal(encodeResponseParameter(undefined), null);
  assert.equal(encodeResponseParameter(null), null);
});

test('创建专用包装递归请求/响应，叶子子节点缺省 null', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { unionCode: 'p.lookup', code: 'lookup', name: '查询' } }),
    async (portal, calls) => {
      await createOpenApiTool(portal, {
        pluginCode: 'p', toolCode: 'lookup', name: '查询', endpoint: '/lookup', method: 'POST',
        requestParameters: [{ name: 'token', type: 'STRING', position: 'HEADER', from: 'CONSTANT', defaultValue: '' }],
        responseParameter: { type: 'OBJECT', subParameters: [{ name: 'value', type: 'STRING' }] },
      });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/createOpenApiTool');
      assert.deepEqual(calls[0].body, {
        payload: [{
          pluginCode: 'p', toolCode: 'lookup', name: '查询', endpoint: '/lookup', method: 'POST',
          requestParameters: [{
            name: 'token', type: { name: 'STRING' }, position: { name: 'HEADER' },
            from: { name: 'CONSTANT' }, defaultValue: '', subParameters: null,
          }],
          responseParameter: {
            name: null, type: { name: 'OBJECT' },
            subParameters: [{ name: 'value', type: { name: 'STRING' }, subParameters: null }],
          },
        }],
      });
    },
  );
});

test('三个保存固定 HTTP 路径且原样发送，不复用创建包装', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { unionCode: 'p.lookup', code: 'lookup', name: '查询' } }),
    async (portal, calls) => {
      const base = { unionCode: 'p.lookup', name: '查询', openApi: { endpoint: '/lookup', method: 'POST' as const } };
      const request = {
        unionCode: 'p.lookup',
        requestParameters: [{ name: 'token', type: 'STRING' as const, from: 'CONSTANT' as const, defaultValue: '' }],
      };
      const response = { unionCode: 'p.lookup', responseParameter: { type: 'STRING' as const } };
      await saveToolBaseInfo(portal, base);
      await saveToolRequestParams(portal, request);
      await saveToolResponseParams(portal, response);
      assert.deepEqual(calls.map(call => call.endpoint), [
        '/api/qwDevice/hsf/toolFacade/saveToolBaseInfo',
        '/api/qwDevice/hsf/toolFacade/saveToolRequestParams',
        '/api/qwDevice/hsf/toolFacade/saveToolResponseParams',
      ]);
      assert.deepEqual(calls.map(call => call.body), [
        { payload: [base] }, { payload: [request] }, { payload: [response] },
      ]);
    },
  );
});

test('基础保存业务失败只发一次请求，不切换 BFF 独有路径', async () => {
  await withPortalFixture(
    () => ({ success: false, errorCode: 500, errorMessage: '保存失败' }),
    async (portal, calls) => {
      await assert.rejects(
        () => saveToolBaseInfo(portal, { unionCode: 'p.t', name: 'n' }),
        PortalError,
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/saveToolBaseInfo');
    },
  );
});

test('创建缺少必填字段或非法 method 时零 POST', async () => {
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal, calls) => {
      const valid = { pluginCode: 'p', toolCode: 't', name: 'n', endpoint: '/e', method: 'GET' };
      const badInputs: Record<string, unknown>[] = [
        { ...valid, pluginCode: undefined },
        { ...valid, toolCode: '' },
        { ...valid, name: undefined },
        { ...valid, endpoint: '' },
        { ...valid, method: 'PATCH' },
        { ...valid, method: undefined },
      ];
      for (const input of badInputs) {
        await assert.rejects(() => createOpenApiTool(portal, input), InvalidArgumentError);
      }
      assert.equal(calls.length, 0);
    },
  );
});

test('启停发送 enableStatus 数字 1/0，false 结果报错', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await setToolEnableStatus(portal, 'p.t', true);
      await setToolEnableStatus(portal, 'p.t', false);
      assert.deepEqual(calls.map(call => call.body), [
        { payload: [{ unionCode: 'p.t', enableStatus: 1 }] },
        { payload: [{ unionCode: 'p.t', enableStatus: 0 }] },
      ]);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/saveToolEnableStatus');
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => setToolEnableStatus(portal, 'p.t', true), PortalError);
    },
  );
});

test('删除工具发送 unionCode 且 false 结果报错', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await deleteTool(portal, 'p.t');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/deleteTool');
      assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.t' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => deleteTool(portal, 'p.t'), PortalError);
    },
  );
});

test('枚举查询空 payload，按工具档位带 unionCode 或空对象', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ code: 'X', name: '选项' }] }),
    async (portal, calls) => {
      await listGopShortcutOptions(portal);
      await listContextFieldEnumByTool(portal, 'p.t');
      await listContextFieldEnumByTool(portal);
      assert.deepEqual(calls.map(call => call.endpoint), [
        '/api/qwDevice/hsf/toolFacade/listGopShortcutOptions',
        '/api/qwDevice/hsf/toolFacade/listContextFieldEnumByTool',
        '/api/qwDevice/hsf/toolFacade/listContextFieldEnumByTool',
      ]);
      assert.deepEqual(calls.map(call => call.body), [
        { payload: [] },
        { payload: [{ unionCode: 'p.t' }] },
        { payload: [{}] },
      ]);
    },
  );
});

test('智能映射 JSON timeout 与客户端超时均为 10000', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ name: 'token', type: { name: 'STRING' } }] }),
    async (portal, calls) => {
      const mapped = await toolParamIntelligentMap(portal, 'p.t');
      assert.deepEqual(mapped, [{ name: 'token', type: { name: 'STRING' } }]);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/toolParamIntelligentMap');
      assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.t' }], timeout: 10000 });
    },
  );
});

test('tool create 命令输出摘要且不回显敏感配置', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-tool-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify({
    pluginCode: 'p', toolCode: 't', name: 'n', endpoint: '/e', method: 'GET',
  }));
  try {
    await withPortalFixture(
      () => ({ success: true, data: { unionCode: 'p.t', name: 'n', status: { name: 'DRAFT' }, requestParameters: [{ name: 'a', type: { name: 'STRING' } }] } }),
      async (portal) => {
        const out: string[] = [];
        const code = await runCli(['tool', 'create', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        const envelope = JSON.parse(out.join(''));
        assert.equal(envelope.data.unionCode, 'p.t');
        assert.equal(envelope.data.status, 'DRAFT');
        assert.deepEqual(envelope.data.requestParameters, [{ name: 'a', type: 'STRING' }]);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('tool enable 未加 --yes 时零请求拒绝', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['tool', 'enable', 'p.t', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 2);
      assert.equal(calls.length, 0);
    },
  );
});

test('tool param-map 输出参数摘要', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ name: 'token', type: { name: 'STRING' }, required: true, secretLike: 'x' }] }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['tool', 'param-map', 'p.t', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const envelope = JSON.parse(out.join(''));
      assert.deepEqual(envelope.data, [{ name: 'token', type: 'STRING', required: true }]);
    },
  );
});

test('tool update [code] 支持可选位置参数并与输入 unionCode 一致性校验', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-tool-update-'));
  const noCodeFile = path.join(directory, 'no-code.json');
  const withCodeFile = path.join(directory, 'with-code.json');
  fs.writeFileSync(noCodeFile, JSON.stringify({ name: '新名称', description: '新描述' }));
  fs.writeFileSync(withCodeFile, JSON.stringify({ unionCode: 'p.t', name: '新名称' }));
  try {
    await withPortalFixture(
      () => ({ success: true, data: { unionCode: 'p.t', name: '新名称' } }),
      async (portal, calls) => {
        // 位置参数补齐 unionCode
        const out1: string[] = [];
        assert.equal(await runCli(['--json', 'tool', 'update', 'p.t', '--input', noCodeFile], {
          stdout: text => out1.push(text), stderr: () => {}, createApi: () => portal,
        }), 0);
        assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.t', name: '新名称', description: '新描述' }] });

        // 位置参数与 JSON 内 unionCode 一致
        assert.equal(await runCli(['--json', 'tool', 'update', 'p.t', '--input', withCodeFile], {
          stdout: () => {}, stderr: () => {}, createApi: () => portal,
        }), 0);
        assert.equal(calls.length, 2);

        // 省略位置参数保持兼容
        assert.equal(await runCli(['--json', 'tool', 'update', '--input', withCodeFile], {
          stdout: () => {}, stderr: () => {}, createApi: () => portal,
        }), 0);
        assert.equal(calls.length, 3);

        // 位置参数与 JSON 内 unionCode 冲突时退出 2 且零请求
        const outConflict: string[] = [];
        assert.equal(await runCli(['--json', 'tool', 'update', 'p.other', '--input', withCodeFile], {
          stdout: text => outConflict.push(text), stderr: () => {}, createApi: () => portal,
        }), 2);
        assert.equal(JSON.parse(outConflict.join('')).error.code, 'USAGE_ERROR');
        assert.equal(calls.length, 3);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});