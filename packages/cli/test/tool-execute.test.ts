/**
 * 工具执行内层失败判定与 tool call 命令输出边界测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import { executeTool } from '../src/tool/execute.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

test('外层成功内层失败抛业务错误且仅一次请求', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { success: false, errorMsg: '库存不足', toolOutput: null } }),
    async (portal, calls) => {
      await assert.rejects(
        () => executeTool(portal, { unionCode: 'p.stock', params: { count: 2 } }),
        (error: unknown) => error instanceof PortalError && error.message === '库存不足',
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/toolCall');
      assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.stock', params: { count: 2 } }], timeout: 30000 });
    },
  );
});

test('执行成功保留嵌套 params 与完整结果', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { success: true, toolInput: { a: 1 }, toolOutput: { b: 2 } } }),
    async (portal, calls) => {
      const result = await executeTool(portal, {
        unionCode: 'p.t',
        params: { nested: { list: [1, 'x'] } },
        context: { deviceId: 'd1' },
      });
      assert.equal(result.success, true);
      assert.deepEqual(result.toolOutput, { b: 2 });
      assert.deepEqual(calls[0].body, {
        payload: [{ unionCode: 'p.t', params: { nested: { list: [1, 'x'] } }, context: { deviceId: 'd1' } }],
        timeout: 30000,
      });
    },
  );
});

test('空输出成功不被当作失败', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { success: true } }),
    async (portal) => {
      const result = await executeTool(portal, { unionCode: 'p.t' });
      assert.equal(result.success, true);
    },
  );
});

test('context 值非字符串时零 POST 用法错误', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { success: true } }),
    async (portal, calls) => {
      await assert.rejects(
        () => executeTool(portal, { unionCode: 'p.t', context: { n: 1 as unknown as string } }),
        InvalidArgumentError,
      );
      assert.equal(calls.length, 0);
    },
  );
});

test('tool call 命令不回显 toolInput/toolOutput，文件不能覆盖 unionCode', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-call-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify({ unionCode: 'other.code', params: { count: 2 } }));
  try {
    await withPortalFixture(
      () => ({ success: true, data: { success: true, toolInput: { secretIn: 'x' }, toolOutput: { secretOut: 'y' } } }),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['tool', 'call', 'p.stock', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        const text = out.join('');
        assert.equal(text.includes('secretIn'), false);
        assert.equal(text.includes('secretOut'), false);
        const envelope = JSON.parse(text);
        assert.equal(envelope.data.success, true);
        assert.deepEqual(calls[0].body, { payload: [{ unionCode: 'p.stock', params: { count: 2 } }], timeout: 30000 });
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('tool call 内层失败退出码 1', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-call-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify({}));
  try {
    await withPortalFixture(
      () => ({ success: true, data: { success: false, errorMsg: '库存不足' } }),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['tool', 'call', 'p.stock', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 1);
        assert.equal(calls.length, 1);
        const envelope = JSON.parse(out.join(''));
        assert.equal(envelope.error.code, 'TOOL_EXECUTION_FAILED');
        assert.equal(envelope.error.message, '库存不足');
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});