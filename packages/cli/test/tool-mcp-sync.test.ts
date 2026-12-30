/**
 * MCP 差异预览与选择性同步 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { previewMcpTools, syncMcpTools } from '../src/tool/mcp-sync.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

test('同步只发送用户明确选择的原始 code 与 changeType', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [] }),
    async (portal, calls) => {
      await syncMcpTools(portal, 'p', [{ code: 'weather', changeType: 'UPDATE' }]);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/syncSelectedMcpTools');
      assert.deepEqual(calls[0].body, {
        payload: [{ pluginCode: 'p', tools: [{ code: 'weather', changeType: 'UPDATE' }] }],
        timeout: 30000,
      });
    },
  );
});

test('空选择、重复 code、非法 changeType 零 POST', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [] }),
    async (portal, calls) => {
      await assert.rejects(() => syncMcpTools(portal, 'p', []), InvalidArgumentError);
      await assert.rejects(
        () => syncMcpTools(portal, 'p', [
          { code: 'a', changeType: 'ADD' },
          { code: 'a', changeType: 'UPDATE' },
        ]),
        InvalidArgumentError,
      );
      await assert.rejects(
        () => syncMcpTools(portal, 'p', [{ code: 'a', changeType: 'MERGE' as 'ADD' }]),
        InvalidArgumentError,
      );
      assert.equal(calls.length, 0);
    },
  );
});

test('预览归一化数组或 tools 包装及枚举对象，不触发写入', async () => {
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/previewMcpTools')) {
        return {
          success: true,
          data: {
            tools: [
              { code: 'weather', name: '天气', changeType: { name: 'ADD' }, inputSchema: { type: 'object' } },
              { toolCode: 'old', toolName: '旧工具', changeTypeName: 'DELETE' },
            ],
          },
        };
      }
      return { success: true, data: [] };
    },
    async (portal, calls) => {
      const preview = await previewMcpTools(portal, 'p');
      assert.deepEqual(preview, [
        { code: 'weather', name: '天气', description: null, changeType: 'ADD', inputSchema: { type: 'object' } },
        { code: 'old', name: '旧工具', description: null, changeType: 'DELETE', inputSchema: null },
      ]);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/previewMcpTools');
      assert.deepEqual(calls[0].body, { payload: [{ pluginCode: 'p' }], timeout: 30000 });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: [{ code: 'x', changeType: 'UNCHANGED' }] }),
    async (portal) => {
      const preview = await previewMcpTools(portal, 'p');
      assert.equal(preview[0].changeType, 'UNCHANGED');
      assert.equal(preview[0].name, 'x');
    },
  );
});

test('oauthProbeToken 仅经输入进入 payload，不回显', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [] }),
    async (portal, calls) => {
      await previewMcpTools(portal, 'p', { oauthProbeToken: 'probe-secret' });
      assert.deepEqual(calls[0].body, {
        payload: [{ pluginCode: 'p', oauthProbeToken: 'probe-secret' }],
        timeout: 30000,
      });
      await syncMcpTools(portal, 'p', [{ code: 'a', changeType: 'ADD' }], { oauthProbeToken: 'probe-secret' });
      assert.deepEqual(calls[1].body, {
        payload: [{ pluginCode: 'p', tools: [{ code: 'a', changeType: 'ADD' }], oauthProbeToken: 'probe-secret' }],
        timeout: 30000,
      });
    },
  );
});

test('tool mcp sync 未加 --yes 零请求拒绝', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-mcp-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify({ tools: [{ code: 'weather', changeType: 'UPDATE' }] }));
  try {
    await withPortalFixture(
      () => ({ success: true, data: [] }),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['tool', 'mcp', 'sync', 'p', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(calls.length, 0);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('tool mcp sync --yes 输出摘要且 UNCHANGED 提示改变草稿', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-mcp-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify({
    tools: [{ code: 'weather', changeType: 'UNCHANGED' }],
    oauthProbeToken: 'probe-secret',
  }));
  try {
    await withPortalFixture(
      () => ({ success: true, data: [{ unionCode: 'p.weather', name: '天气', status: { name: 'DRAFT' } }] }),
      async (portal, calls) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runCli(['tool', 'mcp', 'sync', 'p', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: text => err.push(text),
          createApi: () => portal,
        });
        assert.equal(code, 0);
        const envelope = JSON.parse(out.join(''));
        assert.deepEqual(envelope.data, [{ unionCode: 'p.weather', name: '天气', status: 'DRAFT' }]);
        assert.equal(out.join('').includes('probe-secret'), false);
        assert.equal(err.join('').includes('probe-secret'), false);
        assert.ok(err.join('').includes('UNCHANGED'));
        assert.deepEqual(calls[0].body, {
          payload: [{ pluginCode: 'p', tools: [{ code: 'weather', changeType: 'UNCHANGED' }], oauthProbeToken: 'probe-secret' }],
          timeout: 30000,
        });
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('tool mcp preview 输出归一化差异且不写入', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ code: 'weather', changeType: 'ADD' }] }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['tool', 'mcp', 'preview', 'p', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.data[0].code, 'weather');
      assert.equal(envelope.data[0].changeType, 'ADD');
      assert.equal(calls.length, 1);
      assert.ok(calls[0].endpoint.endsWith('/previewMcpTools'));
    },
  );
});
test('预览保留未知 changeType 原值，同步仍拒绝未知值', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ code: 'x', changeType: 'NEW_TYPE' }] }),
    async (portal) => {
      const preview = await previewMcpTools(portal, 'p');
      assert.equal(preview[0].changeType, 'NEW_TYPE');
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: [] }),
    async (portal, calls) => {
      await assert.rejects(
        () => syncMcpTools(portal, 'p', [{ code: 'x', changeType: 'NEW_TYPE' as 'ADD' }]),
        InvalidArgumentError,
      );
      assert.equal(calls.length, 0);
    },
  );
});
