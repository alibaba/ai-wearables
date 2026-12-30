/**
 * 设备登记、查询与开发者模式 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { PortalError } from '../src/client.js';
import {
  addDevice,
  buildDeviceScanUrl,
  deviceCandidates,
  listDevices,
  queryDeviceQr,
  removeDevice,
  setDeveloperMode,
  startDeviceQr,
} from '../src/device/manage.js';
import { querySkillQr, startSkillQr } from '../src/device/bindings.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

test('关闭开发者模式发送明确 false', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await setDeveloperMode(portal, 'd', false);
      assert.deepEqual(calls[0].body, { payload: [{ uuid: 'd', debug: false }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/configDevice');
      await setDeveloperMode(portal, 'd', true);
      assert.deepEqual(calls[1].body, { payload: [{ uuid: 'd', debug: true }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => setDeveloperMode(portal, 'd', true), PortalError);
    },
  );
});

test('candidates 空 payload 数组，list 可选 query', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ uuid: 'd', name: '眼镜' }] }),
    async (portal, calls) => {
      await deviceCandidates(portal);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/getDevicesFromDeviceCenter');
      assert.deepEqual(calls[0].body, { payload: [] });
      await listDevices(portal);
      assert.equal(calls[1].endpoint, '/api/qwDevice/hsf/deviceManageFacade/listDeviceForWeb');
      assert.deepEqual(calls[1].body, { payload: [{}] });
      await listDevices(portal, '眼镜');
      assert.deepEqual(calls[2].body, { payload: [{ query: '眼镜' }] });
    },
  );
});

test('add 内层 success=false 退出错误并保留 message', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { uuid: 'd', success: false, message: '设备已被其他账号登记' } }),
    async (portal, calls) => {
      await assert.rejects(
        () => addDevice(portal, 'd', true),
        (error: unknown) => {
          assert.ok(error instanceof PortalError);
          assert.equal(error.message, '设备已被其他账号登记');
          return true;
        },
      );
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/addDeviceForWeb');
      assert.deepEqual(calls[0].body, { payload: [{ uuid: 'd', debug: true }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: { uuid: 'd', success: true } }),
    async (portal, calls) => {
      const added = await addDevice(portal, 'd');
      assert.equal(added.success, true);
      assert.deepEqual(calls[0].body, { payload: [{ uuid: 'd' }] });
    },
  );
});

test('remove 的 payload 数组元素是字符串 uuid', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await removeDevice(portal, 'd');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/deleteDevice');
      assert.deepEqual(calls[0].body, { payload: ['d'] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => removeDevice(portal, 'd'), PortalError);
    },
  );
});

test('device list 摘要不默认输出 originUserId', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ uuid: 'd', debug: false, name: '眼镜', originUserId: 12345, originType: 'app_scan' }] }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['device', 'list', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const text = out.join('');
      assert.equal(text.includes('12345'), false);
      const envelope = JSON.parse(text);
      assert.deepEqual(envelope.data, [{ uuid: 'd', debug: false, name: '眼镜', originType: 'app_scan' }]);
    },
  );
});

test('device add/remove/mode 未确认零业务请求，mode 只接受 on/off', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const out: string[] = [];
      const deps = { stdout: (text: string) => out.push(text), stderr: () => {}, createApi: () => portal };
      assert.equal(await runCli(['device', 'add', 'd', '--json'], deps), 2);
      assert.equal(await runCli(['device', 'remove', 'd', '--json'], deps), 2);
      assert.equal(await runCli(['device', 'mode', 'd', '--debug', 'on', '--json'], deps), 2);
      assert.equal(await runCli(['device', 'mode', 'd', '--debug', 'maybe', '--yes', '--json'], deps), 2);
      assert.equal(calls.length, 0);
      const code = await runCli(['device', 'mode', 'd', '--debug', 'off', '--yes', '--json'], deps);
      assert.equal(code, 0);
      assert.deepEqual(calls[0].body, { payload: [{ uuid: 'd', debug: false }] });
    },
  );
});
test('两种二维码 Facade 分离，字符串状态原样保留', async () => {
  await withPortalFixture(
    () => ({ success: true, data: 'confirmed' }),
    async (portal, calls) => {
      assert.equal(await queryDeviceQr(portal, 'qr'), 'confirmed');
      assert.deepEqual(calls[0].body, { payload: [{ qrCodeId: 'qr' }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/queryQrCodeStatus');
      assert.equal(await querySkillQr(portal, 'qr2'), 'confirmed');
      assert.equal(calls[1].endpoint, '/api/qwDevice/hsf/realDeviceFacade/queryQrCodeStatus');
      assert.deepEqual(calls[1].body, { payload: [{ qrCodeId: 'qr2' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: 'some-future-status' }),
    async (portal) => {
      assert.equal(await queryDeviceQr(portal, 'qr'), 'some-future-status');
    },
  );
});

test('二维码 start 各自固定 payload，不自动绑定', async () => {
  await withPortalFixture(
    request => request.endpoint.includes('deviceManageFacade')
      ? { success: true, data: { qrCodeId: 'qr', qrCodeStatus: 'pending', developerId: 1 } }
      : { success: true, data: { skillSlug: 's', skillMode: 'debug', userId: 'u', qrCodeId: 'qr-s', qrCodeStatus: 'pending' } },
    async (portal, calls) => {
      const deviceQr = await startDeviceQr(portal);
      assert.equal(deviceQr.qrCodeId, 'qr');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/generateQrCode');
      assert.deepEqual(calls[0].body, { payload: [] });
      const skillQr = await startSkillQr(portal, 'abcde-s', 'published');
      assert.equal(skillQr.qrCodeId, 'qr-s');
      assert.equal(calls[1].endpoint, '/api/qwDevice/hsf/realDeviceFacade/generateQrCode');
      assert.deepEqual(calls[1].body, { payload: [{ skillSlug: 'abcde-s', skillMode: 'published' }] });
      assert.equal(calls.length, 2);
    },
  );
});

test('device qr 与 device skill qr 命令只 start/status', async t => {
  const pagePath = join(tmpdir(), 'qianwen-device-cli-device-qr-qr.html');
  fs.rmSync(pagePath, { force: true });
  t.after(() => fs.rmSync(pagePath, { force: true }));
  await withPortalFixture(
    request => request.endpoint.endsWith('/generateQrCode')
      ? { success: true, data: { qrCodeId: 'qr', qrCodeStatus: 'pending', developerId: 268980 } }
      : { success: true, data: 'scanned' },
    async (portal, calls) => {
      const out: string[] = [];
      const deps = { stdout: (text: string) => out.push(text), stderr: () => {}, createApi: () => portal };
      assert.equal(await runCli(['device', 'qr', 'start', '--json'], deps), 0);
      assert.equal(await runCli(['device', 'qr', 'status', 'qr', '--json'], deps), 0);
      assert.equal(await runCli(['device', 'skill', 'qr', 'start', 'abcde-s', '--mode', 'debug', '--json'], deps), 0);
      assert.equal(await runCli(['device', 'skill', 'qr', 'status', 'qr', '--json'], deps), 0);
      assert.equal(calls.length, 4);
      assert.equal(calls.some(call => call.endpoint.includes('directBind')), false);
      assert.equal(await runCli(['device', 'skill', 'qr', 'start', 'abcde-s', '--mode', 'wrong', '--json'], deps), 2);
      assert.equal(calls.length, 4);
    },
    { developerType: 1 },
  );
});

for (const [env, hostname] of [
  ['pre', 'pre-pages-fast.m.taobao.com'],
  ['prod', 'pages-fast.m.taobao.com'],
] as const) {
  test(`${env} 登记扫码 URL 使用对应 H5 地址并安全编码参数`, () => {
    const info = {
      qrCodeId: '会话 a&b/?#',
      qrCodeStatus: 'pending',
      developerId: 268980,
    };
    const scanUrl = buildDeviceScanUrl(info, 2, env);
    const url = new URL(scanUrl);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.hostname, hostname);
    assert.equal(url.pathname, '/wow/z/uniapp/1100391/wow-h5/device-panel/scan-code');
    assert.equal(url.searchParams.get('_ali_nav_bar_'), 'false');
    assert.equal(url.searchParams.get('qrCodeId'), info.qrCodeId);
    assert.equal(url.searchParams.get('developerId'), '268980');
    assert.equal(url.searchParams.get('developerType'), '2');
    assert.equal(url.hash, '');
    assert.equal(Array.from(url.searchParams.keys()).length, 4);
  });
}

test('登记扫码 URL 保留字符串开发者标识与个人账号类型', () => {
  const scanUrl = buildDeviceScanUrl({
    qrCodeId: 'qr',
    qrCodeStatus: 'future-state',
    developerId: '0268980',
  }, 1, 'pre');
  const url = new URL(scanUrl);
  assert.equal(url.searchParams.get('developerId'), '0268980');
  assert.equal(url.searchParams.get('developerType'), '1');
});

test('登记扫码 URL 拒绝缺失或空白必要标识', () => {
  const invalidSessions = [
    { qrCodeId: '', qrCodeStatus: 'pending', developerId: 268980 },
    { qrCodeId: ' ', qrCodeStatus: 'pending', developerId: 268980 },
    { qrCodeId: 'qr', qrCodeStatus: 'pending' },
    { qrCodeId: 'qr', qrCodeStatus: 'pending', developerId: '' },
    { qrCodeId: 'qr', qrCodeStatus: 'pending', developerId: ' ' },
  ];
  for (const info of invalidSessions) {
    assert.throws(
      () => buildDeviceScanUrl(info, 1, 'pre'),
      error => error instanceof PortalError && error.code === 'INVALID_RESPONSE',
    );
  }
});

test('登记二维码 JSON 保留原字段并产出内嵌二维码的本地 HTML', async t => {
  const pagePath = join(tmpdir(), 'qianwen-device-cli-device-qr-qr-json.html');
  fs.rmSync(pagePath, { force: true });
  t.after(() => fs.rmSync(pagePath, { force: true }));
  await withPortalFixture(
    () => ({ success: true, data: {
      qrCodeId: 'qr-json', qrCodeStatus: 'future-state', developerId: 268980,
    } }),
    async (portal, calls) => {
      const output: string[] = [];
      const diagnostics: string[] = [];
      const exitCode = await runCli(['device', 'qr', 'start', '--json'], {
        createApi: () => portal,
        stdout: text => output.push(text),
        stderr: text => diagnostics.push(text),
      });
      assert.equal(exitCode, 0);
      const envelope = JSON.parse(output.join(''));
      assert.equal(envelope.success, true);
      assert.equal(envelope.data.qrCodeId, 'qr-json');
      assert.equal(envelope.data.qrCodeStatus, 'future-state');
      assert.equal(envelope.data.developerId, 268980);
      assert.equal(envelope.data.developerType, 2);
      assert.equal(Object.hasOwn(envelope.data, 'scanUrl'), false);
      assert.doesNotMatch(output.join(''), /pages-fast\.m\.taobao\.com/);
      assert.equal(envelope.data.qrCodeSvg, undefined);
      const returnedPath = envelope.data.qrCodeHtml;
      assert.equal(returnedPath, pagePath);
      assert.equal(pagePath.endsWith('qianwen-device-cli-device-qr-qr-json.html'), true);
      assert.equal(fs.statSync(pagePath).mode & 0o777, 0o600);
      const html = fs.readFileSync(pagePath, 'utf8');
      assert.equal(html.includes('<svg'), true);
      assert.equal(html.includes('__QIANWEN_DEVICE_CLI_'), false);
      assert.doesNotMatch(html, /pages-fast\.m\.taobao\.com/);
      assert.equal(diagnostics.join(''), '');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/deviceManageFacade/generateQrCode');
      assert.deepEqual(calls[0].body, { payload: [] });
    },
    { developerType: 2 },
  );
});

test('登记二维码普通模式 stdout 为摘要 stderr 提示扫码页路径', async t => {
  const pagePath = join(tmpdir(), 'qianwen-device-cli-device-qr-qr-plain.html');
  fs.rmSync(pagePath, { force: true });
  t.after(() => fs.rmSync(pagePath, { force: true }));
  await withPortalFixture(
    () => ({ success: true, data: {
      qrCodeId: 'qr-plain', qrCodeStatus: 'pending', developerId: '268980',
    } }),
    async portal => {
      const output: string[] = [];
      const diagnostics: string[] = [];
      const exitCode = await runCli(['device', 'qr', 'start'], {
        createApi: () => portal,
        stdout: text => output.push(text),
        stderr: text => diagnostics.push(text),
      });
      assert.equal(exitCode, 0);
      const result = JSON.parse(output.join(''));
      assert.equal(result.developerType, 1);
      assert.equal(result.qrCodeSvg, undefined);
      assert.equal(Object.hasOwn(result, 'scanUrl'), false);
      assert.doesNotMatch(output.join('') + diagnostics.join(''), /pages-fast\.m\.taobao\.com/);
      assert.equal(diagnostics.join(''),
        `扫码页已生成：${result.qrCodeHtml}\n浏览器打开后以 App「我的-扫码」扫屏幕二维码。\n`);
      const stdoutText = output.join('');
      assert.equal(stdoutText.includes(String.fromCharCode(27)), false);
      assert.equal(stdoutText.includes('<svg'), false);
      assert.equal(result.qrCodeHtml, pagePath);
    },
    { developerType: 1 },
  );
});

test('登记二维码同会话重复 start 不覆盖已生成扫码页', async t => {
  const pagePath = join(tmpdir(), 'qianwen-device-cli-device-qr-qr-overwrite.html');
  fs.rmSync(pagePath, { force: true });
  t.after(() => fs.rmSync(pagePath, { force: true }));
  await withPortalFixture(
    () => ({ success: true, data: {
      qrCodeId: 'qr-overwrite', qrCodeStatus: 'pending', developerId: 268980,
    } }),
    async (portal, calls) => {
      const deps = { createApi: () => portal, stdout: () => {}, stderr: () => {} };
      assert.equal(await runCli(['device', 'qr', 'start', '--json'], deps), 0);
      const first = fs.readFileSync(pagePath, 'utf8');
      const output: string[] = [];
      const exitCode = await runCli(['device', 'qr', 'start', '--json'], {
        ...deps,
        stdout: text => output.push(text),
      });
      assert.equal(exitCode, 2);
      const envelope = JSON.parse(output.join(''));
      assert.equal(envelope.success, false);
      assert.equal(envelope.error.code, 'USAGE_ERROR');
      assert.equal(envelope.error.message.includes('不覆盖'), true);
      assert.equal(fs.readFileSync(pagePath, 'utf8'), first);
      assert.equal(calls.length, 2);
    },
    { developerType: 1 },
  );
});

for (const developerType of [undefined, 0, 3, '2']) {
  test(`登记二维码拒绝无效账号类型 ${String(developerType)} 且不创建会话`, async () => {
    await withPortalFixture(
      () => ({ success: true, data: {
        qrCodeId: 'qr', qrCodeStatus: 'pending', developerId: 268980,
      } }),
      async (portal, calls) => {
        const output: string[] = [];
        const exitCode = await runCli(['device', 'qr', 'start', '--json'], {
          createApi: () => portal,
          stdout: text => output.push(text),
          stderr: () => {},
        });
        assert.equal(exitCode, 1);
        const envelope = JSON.parse(output.join(''));
        assert.equal(envelope.success, false);
        assert.equal(envelope.error.code, 'INVALID_RESPONSE');
        assert.equal(calls.length, 0);
      },
      { developerType },
    );
  });
}

for (const developerId of [null, { value: '268980' }]) {
  test(`登记二维码拒绝非标量开发者标识 ${JSON.stringify(developerId)}`, async () => {
    await withPortalFixture(
      () => ({ success: true, data: {
        qrCodeId: 'qr', qrCodeStatus: 'pending', developerId,
      } }),
      async portal => {
        const output: string[] = [];
        const exitCode = await runCli(['device', 'qr', 'start', '--json'], {
          createApi: () => portal,
          stdout: text => output.push(text),
          stderr: () => {},
        });
        assert.equal(exitCode, 1);
        assert.equal(JSON.parse(output.join('')).error.code, 'INVALID_RESPONSE');
      },
      { developerType: 1 },
    );
  });
}

test('登记二维码编码失败保留已创建会话但不返回扫码 URL', async () => {
  const qrCodeId = 'x'.repeat(4000);
  await withPortalFixture(
    () => ({ success: true, data: {
      qrCodeId, qrCodeStatus: 'pending', developerId: 268980,
    } }),
    async (portal, calls) => {
      const output: string[] = [];
      const diagnostics: string[] = [];
      const exitCode = await runCli(['device', 'qr', 'start', '--json'], {
        createApi: () => portal,
        stdout: text => output.push(text),
        stderr: text => diagnostics.push(text),
      });
      assert.equal(exitCode, 1);
      const envelope = JSON.parse(output.join(''));
      assert.equal(envelope.success, false);
      assert.equal(envelope.error.code, 'QR_RENDER_FAILED');
      assert.equal(envelope.error.details.qrCodeId, qrCodeId);
      assert.equal(Object.hasOwn(envelope.error.details, 'scanUrl'), false);
      assert.doesNotMatch(output.join(''), /pages-fast\.m\.taobao\.com/);
      assert.equal(calls.length, 1);
      assert.equal(diagnostics.join(''), '');
    },
    { developerType: 1 },
  );
});
