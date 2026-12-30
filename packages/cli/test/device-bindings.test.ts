/**
 * 真机 Skill 安装、绑定查询与移除 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import {
  installDeviceSkill,
  listDeviceSkills,
  listUserDeviceBindings,
  pageDeviceBindings,
  uninstallDeviceSkill,
} from '../src/device/bindings.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

test('安装发送 skillSlug 字段，debug/published 独立', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await installDeviceSkill(portal, 'd', 's', 'debug');
      assert.deepEqual(calls[0].body, { payload: [{ uuid: 'd', skillSlug: 's', skillMode: 'debug' }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/realDeviceFacade/directBind');
      await installDeviceSkill(portal, 'd', 's', 'published');
      assert.deepEqual(calls[1].body, { payload: [{ uuid: 'd', skillSlug: 's', skillMode: 'published' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => installDeviceSkill(portal, 'd', 's', 'debug'), PortalError);
    },
  );
});

test('设备 Skill 列表 payload 为 [uuid, skillMode] 顺序数组', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ skillSlug: 's', skillMode: 'debug', uuid: 'd', userId: 'u', createTime: 1 }] }),
    async (portal, calls) => {
      const list = await listDeviceSkills(portal, 'd', 'debug');
      assert.equal(list.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/realDeviceFacade/listSkillsByUuid');
      assert.deepEqual(calls[0].body, { payload: ['d', 'debug'] });
    },
  );
});

test('绑定查询保留显式 null 与 isAll=false', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [] }),
    async (portal, calls) => {
      await listUserDeviceBindings(portal, { skillSlug: null, skillMode: 'debug', uuid: null, isAll: false });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/realDeviceFacade/listUserDeviceBindings');
      assert.deepEqual(calls[0].body, { payload: [{ skillSlug: null, skillMode: 'debug', uuid: null, isAll: false }] });
      await listUserDeviceBindings(portal, { skillSlug: 's', skillMode: 'published', isAll: true });
      assert.deepEqual(calls[1].body, { payload: [{ skillSlug: 's', skillMode: 'published', isAll: true }] });
    },
  );
});

test('显式分页走 pageDeviceBindings，页码大于等于 1', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { total: 0, current: 2, pageSize: 10, list: [] } }),
    async (portal, calls) => {
      const page = await pageDeviceBindings(portal, { skillSlug: 's', skillMode: 'debug', uuid: 'd', current: 2, pageSize: 10 });
      assert.equal(page.current, 2);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/realDeviceFacade/pageDeviceBindings');
      assert.deepEqual(calls[0].body, { payload: [{ skillSlug: 's', skillMode: 'debug', uuid: 'd', current: 2, pageSize: 10 }] });
      await assert.rejects(
        () => pageDeviceBindings(portal, { skillSlug: 's', skillMode: 'debug', current: 0, pageSize: 10 }),
        InvalidArgumentError,
      );
      assert.equal(calls.length, 1);
    },
  );
});

test('移除先查同模式绑定，isMySkill=false 禁止执行', async () => {
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/listSkillsByUuid')) {
        return { success: true, data: [{ skillSlug: 's', skillMode: 'debug', uuid: 'd', userId: 'other', createTime: 1, isMySkill: false }] };
      }
      return { success: true, data: true };
    },
    async (portal, calls) => {
      await assert.rejects(
        () => uninstallDeviceSkill(portal, 'd', 's', 'debug'),
        (error: unknown) => error instanceof PortalError && error.code === 'NOT_MY_SKILL',
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/realDeviceFacade/listSkillsByUuid');
    },
  );
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/listSkillsByUuid')) {
        return { success: true, data: [{ skillSlug: 's', skillMode: 'debug', uuid: 'd', userId: 'u', createTime: 1 }] };
      }
      return { success: true, data: true };
    },
    async (portal, calls) => {
      await uninstallDeviceSkill(portal, 'd', 's', 'debug');
      assert.equal(calls.length, 2);
      assert.equal(calls[1].endpoint, '/api/qwDevice/hsf/realDeviceFacade/unbind');
      assert.deepEqual(calls[1].body, { payload: [{ uuid: 'd', skillSlug: 's', skillMode: 'debug' }] });
    },
  );
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/listSkillsByUuid')) {
        return { success: true, data: [] };
      }
      return { success: true, data: false };
    },
    async (portal) => {
      await assert.rejects(() => uninstallDeviceSkill(portal, 'd', 's', 'debug'), PortalError);
    },
  );
});

test('device skill 命令 mode 必填、--all 与分页隔离、安装不声称执行成功', async () => {
  await withPortalFixture(
    request => {
      if (request.endpoint.endsWith('/listUserDeviceBindings')) {
        return { success: true, data: [] };
      }
      return { success: true, data: true };
    },
    async (portal, calls) => {
      const out: string[] = [];
      const deps = { stdout: (text: string) => out.push(text), stderr: () => {}, createApi: () => portal };
      assert.equal(await runCli(['device', 'skill', 'bindings', 's', '--json'], deps), 2);
      assert.equal(await runCli(['device', 'skill', 'bindings', 's', '--mode', 'debug', '--all', '--page', '2', '--json'], deps), 2);
      assert.equal(calls.length, 0);
      assert.equal(await runCli(['device', 'skill', 'bindings', 's', '--mode', 'debug', '--json'], deps), 0);
      assert.deepEqual(calls[0].body, { payload: [{ skillSlug: 's', skillMode: 'debug', uuid: null, isAll: false }] });
      assert.equal(await runCli(['device', 'skill', 'install', 'd', 's', '--mode', 'debug', '--json'], deps), 2);
      assert.equal(calls.length, 1);
      out.length = 0;
      assert.equal(await runCli(['device', 'skill', 'install', 'd', 's', '--mode', 'debug', '--yes', '--json'], deps), 0);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.data.bound, true);
      assert.equal(envelope.data.executionVerified, false);
    },
  );
});