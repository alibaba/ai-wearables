/**
 * 设备会话日志查询任务提交、分页与等待终态测试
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
  getSessionDetail,
  queryHistoryTask,
  submitHistoryTask,
  validateCondition,
  waitHistoryTask,
  type SessionHistoryCondition,
} from '../src/log/history.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

const CONDITION: SessionHistoryCondition = {
  uuid: 'd', startTime: '2026-11-25 09:00:00', endTime: '2026-11-25 10:00:00',
};

function withInputFile<T>(value: unknown, exercise: (file: string) => Promise<T>): Promise<T> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-log-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return exercise(file).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}

test('空页仍是有效查询结果，不回退页码', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'SUCCESS', page: { total: 10, current: 3, pageSize: 10, list: [] } } }),
    async (portal, calls) => {
      const task = await queryHistoryTask(portal, 't', CONDITION, 3, 10, true);
      assert.equal(task.page?.current, 3);
      assert.deepEqual(task.page?.list, []);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/devToolSessionHistoryFacade/querySessionHistoryTask');
      assert.deepEqual(calls[0].body, {
        payload: [{ taskId: 't', condition: CONDITION, reverse: true, current: 3, pageSize: 10 }],
      });
    },
  );
});

test('提交任务发送 condition 并返回 taskId', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 'task-1', status: 'QUERYING' } }),
    async (portal, calls) => {
      const submitted = await submitHistoryTask(portal, CONDITION);
      assert.equal(submitted.taskId, 'task-1');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/devToolSessionHistoryFacade/submitSessionHistoryTask');
      assert.deepEqual(calls[0].body, { payload: [{ condition: CONDITION }] });
    },
  );
});

test('条件校验必填字段、时间格式与 executorType 枚举', () => {
  assert.deepEqual(validateCondition({ ...CONDITION }), CONDITION);
  assert.throws(() => validateCondition({ startTime: CONDITION.startTime, endTime: CONDITION.endTime }), InvalidArgumentError);
  assert.throws(() => validateCondition({ ...CONDITION, startTime: '2026/11/25 09:00' }), InvalidArgumentError);
  assert.throws(() => validateCondition({ ...CONDITION, executorType: '官方技能' }), InvalidArgumentError);
  const withOptional = validateCondition({ ...CONDITION, keyword: '天气', skill: 's', executorType: 'skill_ecosystem' });
  assert.equal(withOptional.executorType, 'skill_ecosystem');
});

test('非法分页零 POST', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'QUERYING' } }),
    async (portal, calls) => {
      await assert.rejects(() => queryHistoryTask(portal, 't', CONDITION, 0, 10, true), InvalidArgumentError);
      await assert.rejects(() => queryHistoryTask(portal, 't', CONDITION, 1, 0, true), InvalidArgumentError);
      assert.equal(calls.length, 0);
    },
  );
});

test('等待 QUERYING→SUCCESS 每秒至多一次，使用可注入时钟', async () => {
  let clock = 0;
  const sleeps: number[] = [];
  let queries = 0;
  await withPortalFixture(
    () => {
      queries += 1;
      return {
        success: true,
        data: queries < 2
          ? { taskId: 't', status: 'QUERYING' }
          : { taskId: 't', status: 'SUCCESS', page: { total: 0, current: 1, pageSize: 20, list: [] } },
      };
    },
    async (portal) => {
      const task = await waitHistoryTask(portal, 't', CONDITION, 1, 20, true, {
        timeoutSeconds: 60,
        now: () => clock,
        sleep: async ms => {
          sleeps.push(ms);
          clock += ms;
        },
      });
      assert.equal(task.status, 'SUCCESS');
      assert.deepEqual(sleeps, [1000]);
      assert.equal(queries, 2);
    },
  );
});

test('QUERYING 且 page 为 null 是合法进行中状态，wait 继续轮询到终态', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'QUERYING', page: null } }),
    async (portal) => {
      const task = await queryHistoryTask(portal, 't', CONDITION, 1, 20, true);
      assert.equal(task.status, 'QUERYING');
      assert.equal(task.page, undefined);
    },
  );
  let polls = 0;
  let clock = 0;
  await withPortalFixture(
    () => {
      polls += 1;
      return polls < 2
        ? { success: true, data: { taskId: 't', status: 'QUERYING', page: null } }
        : { success: true, data: { taskId: 't', status: 'SUCCESS', page: { total: 0, current: 1, pageSize: 20, list: [] } } };
    },
    async (portal) => {
      const task = await waitHistoryTask(portal, 't', CONDITION, 1, 20, true, {
        now: () => clock,
        sleep: async ms => { clock += ms; },
      });
      assert.equal(task.status, 'SUCCESS');
      assert.equal(polls, 2);
    },
  );
});

test('等待 FAILED/超时退出错误并保留 taskId，SUCCESS 无 page 报 INVALID_RESPONSE', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'FAILED' } }),
    async (portal) => {
      await assert.rejects(
        () => waitHistoryTask(portal, 't', CONDITION, 1, 20, true, { now: () => 0, sleep: async () => {} }),
        (error: unknown) => {
          assert.ok(error instanceof PortalError);
          assert.equal(error.code, 'TASK_FAILED');
          assert.deepEqual(error.details, { taskId: 't' });
          return true;
        },
      );
    },
  );
  let clock = 0;
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'QUERYING' } }),
    async (portal, calls) => {
      await assert.rejects(
        () => waitHistoryTask(portal, 't', CONDITION, 1, 20, true, {
          timeoutSeconds: 2,
          now: () => clock,
          sleep: async ms => {
            clock += ms;
          },
        }),
        (error: unknown) => {
          assert.ok(error instanceof PortalError);
          assert.equal(error.code, 'TASK_TIMEOUT');
          assert.deepEqual(error.details, { taskId: 't' });
          return true;
        },
      );
      assert.ok(calls.length <= 3);
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'SUCCESS' } }),
    async (portal) => {
      await assert.rejects(
        () => waitHistoryTask(portal, 't', CONDITION, 1, 20, true, { now: () => 0, sleep: async () => {} }),
        (error: unknown) => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
      );
    },
  );
});

test('未知任务状态不猜测成功', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { taskId: 't', status: 'WEIRD' } }),
    async (portal) => {
      await assert.rejects(
        () => queryHistoryTask(portal, 't', CONDITION, 1, 20, true),
        (error: unknown) => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
      );
    },
  );
});

test('log submit/status/wait 命令显式 taskId 与 condition', async () => {
  await withInputFile(CONDITION, async file => {
    await withPortalFixture(
      request => {
        if (request.endpoint.endsWith('/submitSessionHistoryTask')) {
          return { success: true, data: { taskId: 'task-1', status: 'QUERYING' } };
        }
        return { success: true, data: { taskId: 'task-1', status: 'SUCCESS', page: { total: 0, current: 1, pageSize: 20, list: [] } } };
      },
      async (portal, calls) => {
        const out: string[] = [];
        const submitCode = await runCli(['log', 'submit', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(submitCode, 0);
        assert.equal(JSON.parse(out.join('')).data.taskId, 'task-1');
        out.length = 0;
        const statusCode = await runCli(['log', 'status', 'task-1', '--input', file, '--page', '2', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(statusCode, 0);
        assert.deepEqual(calls[1].body, {
          payload: [{ taskId: 'task-1', condition: CONDITION, reverse: true, current: 2, pageSize: 20 }],
        });
        out.length = 0;
        const waitCode = await runCli(['log', 'wait', 'task-1', '--input', file, '--timeout-seconds', '5', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(waitCode, 0);
        assert.equal(JSON.parse(out.join('')).data.status, 'SUCCESS');
      },
    );
  });
});
test('详情要求显式 taskId，null 照实返回不重建任务', async () => {
  await withPortalFixture(
    () => ({ success: true, data: null }),
    async (portal, calls) => {
      await assert.rejects(() => getSessionDetail(portal, 'trace', ''), InvalidArgumentError);
      assert.equal(calls.length, 0);
      assert.equal(await getSessionDetail(portal, 'trace', 'task'), null);
      assert.deepEqual(calls[0].body, { payload: [{ traceId: 'trace', taskId: 'task' }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/devToolSessionHistoryFacade/querySessionDetail');
      assert.equal(calls.length, 1);
    },
  );
});

test('log detail 允许 null，log export 拒绝 null 且受控写文件', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-log-export-'));
  const out = path.join(directory, 'detail.json');
  try {
    await withPortalFixture(
      () => ({ success: true, data: null }),
      async (portal, calls) => {
        const stdout: string[] = [];
        const detailCode = await runCli(['log', 'detail', 'trace', '--task-id', 'task', '--json'], {
          stdout: text => stdout.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(detailCode, 0);
        assert.equal(JSON.parse(stdout.join('')).data, null);
        stdout.length = 0;
        const exportCode = await runCli(['log', 'export', 'trace', '--task-id', 'task', '--out', out, '--json'], {
          stdout: text => stdout.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(exportCode, 1);
        assert.equal(fs.existsSync(out), false);
        assert.equal(calls.length, 2);
      },
    );
    await withPortalFixture(
      () => ({ success: true, data: { traceId: 'trace', executor: { skillExecution: null }, deviceResult: null } }),
      async (portal) => {
        const stdout: string[] = [];
        const code = await runCli(['log', 'export', 'trace', '--task-id', 'task', '--out', out, '--json'], {
          stdout: text => stdout.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(fs.statSync(out).mode & 0o777, 0o600);
        const written = JSON.parse(fs.readFileSync(out, 'utf8'));
        assert.equal(written.deviceResult, null);
        assert.equal('estimatedTtsMs' in written, false);
        const envelope = JSON.parse(stdout.join(''));
        assert.equal(envelope.data.exported, true);
        const again = await runCli(['log', 'export', 'trace', '--task-id', 'task', '--out', out, '--json'], {
          stdout: () => {},
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(again, 2);
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('log detail/export 缺 --task-id 零业务请求', async () => {
  await withPortalFixture(
    () => ({ success: true, data: null }),
    async (portal, calls) => {
      const stdout: string[] = [];
      const code = await runCli(['log', 'detail', 'trace', '--json'], {
        stdout: text => stdout.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 2);
      assert.equal(calls.length, 0);
    },
  );
});
