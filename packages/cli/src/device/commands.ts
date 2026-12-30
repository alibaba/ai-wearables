/**
 * 设备命令注册：登记、查询与开发者模式（共享设备模式会影响其他开发者）
 * @date 2026-11-25
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InvalidArgumentError } from 'commander';
import QRCode from 'qrcode';

import { buildConfig } from '../build-config.js';
import { PortalError } from '../client.js';
import { requireConfirmation, parsePositiveInt, writePrivateFile, type RegisterCommands } from '../command-runtime.js';
import { summarizeDevice } from '../resources.js';
import {
  addDevice,
  buildDeviceScanUrl,
  deviceCandidates,
  listDevices,
  queryDeviceQr,
  removeDevice,
  setDeveloperMode,
  startDeviceQr,
} from './manage.js';
import {
  installDeviceSkill,
  listDeviceSkills,
  listUserDeviceBindings,
  pageDeviceBindings,
  parseSkillMode,
  querySkillQr,
  startSkillQr,
  uninstallDeviceSkill,
  type SkillMode,
} from './bindings.js';
import { renderDeviceQrPage } from './qr-page.js';

function parseOnOff(raw: string): boolean {
  if (raw === 'on') return true;
  if (raw === 'off') return false;
  throw new InvalidArgumentError('--debug 只接受 on/off');
}

export const registerDeviceCommands: RegisterCommands = (program, runtime) => {
  const deviceCmd = program.command('device').description('账号设备登记与开发者模式。');
  deviceCmd
    .command('list')
    .description('查询当前账号已登记的设备。')
    .option('--query <query>', '关键词')
    .action(async (opts: { query?: string }) => {
      const devices = await listDevices(runtime.portal(), opts.query);
      runtime.emitSuccess(devices.map(device => summarizeDevice(device)));
    });
  deviceCmd
    .command('candidates')
    .description('查询设备中心名下可登记设备。')
    .action(async () => {
      const devices = await deviceCandidates(runtime.portal());
      runtime.emitSuccess(devices);
    });
  deviceCmd
    .command('add <uuid>')
    .description('把设备登记到当前开放平台账号（需显式 --yes）。')
    .option('--debug', '登记时开启开发者模式', false)
    .option('--yes', '确认执行登记', false)
    .action(async (uuid: string, opts: { debug: boolean; yes: boolean }) => {
      requireConfirmation(opts.yes, '登记设备');
      const added = await addDevice(runtime.portal(), uuid, opts.debug ? true : undefined);
      runtime.emitSuccess(added);
    });
  deviceCmd
    .command('remove <uuid>')
    .description('从当前平台账号移除登记（需显式 --yes，不解除终端用户设备绑定）。')
    .option('--yes', '确认执行移除', false)
    .action(async (uuid: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '移除设备登记');
      await removeDevice(runtime.portal(), uuid);
      runtime.emitSuccess({ removed: true, uuid });
    });
  deviceCmd
    .command('mode <uuid>')
    .description('开关开发者模式（需显式 --yes；共享设备会影响其他开发者）。')
    .requiredOption('--debug <onOff>', 'on/off', parseOnOff)
    .option('--yes', '确认执行模式变更', false)
    .action(async (uuid: string, opts: { debug: boolean; yes: boolean }) => {
      requireConfirmation(opts.yes, '变更开发者模式');
      await setDeveloperMode(runtime.portal(), uuid, opts.debug);
      runtime.emitSuccess({ uuid, debug: opts.debug });
    });
  const deviceQrCmd = deviceCmd.command('qr').description('APP 扫码登记设备二维码（不代表 Skill 安装）。');
  deviceQrCmd
    .command('start')
    .description('生成登记扫码页（本地 HTML 内嵌二维码），结果返回 qrCodeHtml 路径。')
    .action(async () => {
      const portal = runtime.portal();
      const identity = await portal.identity();
      const developerType = identity.developerType;
      if (developerType !== 1 && developerType !== 2) {
        throw new PortalError('INVALID_RESPONSE', '账号信息未返回有效开发者类型');
      }

      const info = await startDeviceQr(portal);
      const scanUrl = buildDeviceScanUrl(info, developerType, buildConfig.env);
      const { qrCodeId, qrCodeStatus, developerId } = info;
      const result = { qrCodeId, qrCodeStatus, developerId, developerType };

      let qrSvg: string;
      try {
        qrSvg = await QRCode.toString(scanUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 });
      } catch {
        throw new PortalError('QR_RENDER_FAILED', '二维码生成失败', result);
      }
      const html = renderDeviceQrPage({
        ...info,
        developerType,
        env: buildConfig.env,
        qrSvg,
        generatedAt: new Date().toISOString(),
      });
      const pagePath = join(tmpdir(), `qianwen-device-cli-device-qr-${info.qrCodeId}.html`);
      writePrivateFile(pagePath, html);
      runtime.emitSuccess({ ...result, qrCodeHtml: pagePath });
      if (!runtime.json) {
        runtime.stderr(`扫码页已生成：${pagePath}\n浏览器打开后以 App「我的-扫码」扫屏幕二维码。\n`);
      }
    });
  deviceQrCmd
    .command('status <qrCodeId>')
    .description('查询登记二维码扫码状态（字符串原样返回）。')
    .action(async (qrCodeId: string) => {
      const status = await queryDeviceQr(runtime.portal(), qrCodeId);
      runtime.emitSuccess({ qrCodeId, status });
    });
  const deviceSkillCmd = deviceCmd.command('skill').description('真机 Skill 绑定。');
  deviceSkillCmd
    .command('list <uuid>')
    .description('查询设备已绑定的 Skill。')
    .requiredOption('--mode <mode>', 'debug/published', parseSkillMode)
    .action(async (uuid: string, opts: { mode: SkillMode }) => {
      const list = await listDeviceSkills(runtime.portal(), uuid, opts.mode);
      runtime.emitSuccess(list);
    });
  deviceSkillCmd
    .command('bindings <slug>')
    .description('查询 Skill 的设备绑定（默认用户绑定列表，显式 --page 走分页）。')
    .requiredOption('--mode <mode>', 'debug/published', parseSkillMode)
    .option('--uuid <uuid>', '限定设备 uuid')
    .option('--all', '包含全部用户绑定（isAll=true）', false)
    .option('--page <page>', '显式分页页码', parsePositiveInt)
    .option('--page-size <pageSize>', '每页数量', parsePositiveInt, 20)
    .action(async (slug: string, opts: { mode: SkillMode; uuid?: string; all: boolean; page?: number; pageSize: number }) => {
      if (opts.page !== undefined && opts.all) {
        throw new InvalidArgumentError('--all 与显式分页不能混用');
      }
      if (opts.page !== undefined) {
        const page = await pageDeviceBindings(runtime.portal(), {
          skillSlug: slug,
          skillMode: opts.mode,
          uuid: opts.uuid,
          current: opts.page,
          pageSize: opts.pageSize,
        });
        runtime.emitSuccess(page);
        return;
      }
      const list = await listUserDeviceBindings(runtime.portal(), {
        skillSlug: slug,
        skillMode: opts.mode,
        uuid: opts.uuid ?? null,
        isAll: opts.all,
      });
      runtime.emitSuccess(list);
    });
  deviceSkillCmd
    .command('install <uuid> <slug>')
    .description('把 Skill 绑定到已登记设备（需显式 --yes；绑定不等于真机执行成功）。')
    .requiredOption('--mode <mode>', 'debug/published', parseSkillMode)
    .option('--yes', '确认执行绑定', false)
    .action(async (uuid: string, slug: string, opts: { mode: SkillMode; yes: boolean }) => {
      requireConfirmation(opts.yes, '绑定 Skill 到设备');
      await installDeviceSkill(runtime.portal(), uuid, slug, opts.mode);
      runtime.emitSuccess({ bound: true, uuid, skillSlug: slug, skillMode: opts.mode, executionVerified: false });
    });
  deviceSkillCmd
    .command('uninstall <uuid> <slug>')
    .description('解除设备 Skill 绑定（需显式 --yes，非本人 Skill 禁止移除）。')
    .requiredOption('--mode <mode>', 'debug/published', parseSkillMode)
    .option('--yes', '确认执行解绑', false)
    .action(async (uuid: string, slug: string, opts: { mode: SkillMode; yes: boolean }) => {
      requireConfirmation(opts.yes, '解除 Skill 绑定');
      await uninstallDeviceSkill(runtime.portal(), uuid, slug, opts.mode);
      runtime.emitSuccess({ unbound: true, uuid, skillSlug: slug, skillMode: opts.mode });
    });
  const skillQrCmd = deviceSkillCmd.command('qr').description('真机 Skill 安装二维码。');
  skillQrCmd
    .command('start <slug>')
    .description('生成真机测试二维码（published 未经真机验证不隐式调用）。')
    .requiredOption('--mode <mode>', 'debug/published', parseSkillMode)
    .action(async (slug: string, opts: { mode: 'debug' | 'published' }) => {
      const info = await startSkillQr(runtime.portal(), slug, opts.mode);
      runtime.emitSuccess(info);
    });
  skillQrCmd
    .command('status <qrCodeId>')
    .description('查询 Skill 二维码扫码状态（不解释为安装完成）。')
    .action(async (qrCodeId: string) => {
      const status = await querySkillQr(runtime.portal(), qrCodeId);
      runtime.emitSuccess({ qrCodeId, status });
    });
};