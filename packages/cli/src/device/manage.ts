/**
 * 账号设备登记、查询与开发者模式（wire 对齐 services/device.ts）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';
import type { PortalEnv } from '../auth/credentials.js';

export interface AddDeviceResult {
  uuid: string;
  success: boolean;
  message?: string | null;
}

function requireUuid(uuid: string): void {
  if (typeof uuid !== 'string' || !uuid.trim()) {
    throw new InvalidArgumentError('uuid 不能为空');
  }
}

export async function deviceCandidates(portal: PortalApi): Promise<unknown[]> {
  const devices = await portal.request<unknown[]>(
    'POST',
    'hsf/deviceManageFacade/getDevicesFromDeviceCenter',
    { payload: [] },
  );
  return Array.isArray(devices) ? devices : [];
}

export async function listDevices(portal: PortalApi, query?: string): Promise<unknown[]> {
  const params: Record<string, unknown> = {};
  if (query !== undefined) params.query = query;
  const devices = await portal.request<unknown[]>(
    'POST',
    'hsf/deviceManageFacade/listDeviceForWeb',
    { payload: [params] },
  );
  return Array.isArray(devices) ? devices : [];
}

export async function addDevice(portal: PortalApi, uuid: string, debug?: boolean): Promise<AddDeviceResult> {
  requireUuid(uuid);
  const params: Record<string, unknown> = { uuid };
  if (debug !== undefined) params.debug = debug;
  const added = await portal.request<AddDeviceResult>(
    'POST',
    'hsf/deviceManageFacade/addDeviceForWeb',
    { payload: [params] },
  );
  if (!added || added.success !== true) {
    throw new PortalError('BUSINESS_ERROR', added?.message || '设备登记失败', {
      uuid,
      message: added?.message ?? null,
    });
  }
  return added;
}

export async function setDeveloperMode(portal: PortalApi, uuid: string, debug: boolean): Promise<void> {
  requireUuid(uuid);
  const changed = await portal.request<boolean>(
    'POST',
    'hsf/deviceManageFacade/configDevice',
    { payload: [{ uuid, debug }] },
  );
  if (!changed) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认模式变更');
  }
}

export async function removeDevice(portal: PortalApi, uuid: string): Promise<void> {
  requireUuid(uuid);
  const removed = await portal.request<boolean>(
    'POST',
    'hsf/deviceManageFacade/deleteDevice',
    { payload: [uuid] },
  );
  if (!removed) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认设备移除');
  }
}

export interface DeviceQrInfo {
  qrCodeId: string;
  qrCodeStatus: string;
  developerId?: number | string;
}

const DEVICE_SCAN_PAGE_URLS = {
  pre: 'https://pre-pages-fast.m.taobao.com/wow/z/uniapp/1100391/wow-h5/device-panel/scan-code?_ali_nav_bar_=false',
  prod: 'https://pages-fast.m.taobao.com/wow/z/uniapp/1100391/wow-h5/device-panel/scan-code?_ali_nav_bar_=false',
};

export function buildDeviceScanUrl(
  info: DeviceQrInfo,
  developerType: 1 | 2,
  env: PortalEnv,
): string {
  const developerId = info.developerId;
  if (
    !info.qrCodeId.trim()
    || (typeof developerId !== 'number' && typeof developerId !== 'string')
    || !String(developerId).trim()
  ) {
    throw new PortalError('INVALID_RESPONSE', '设备二维码缺少有效会话或开发者标识');
  }

  const url = new URL(DEVICE_SCAN_PAGE_URLS[env]);
  url.searchParams.set('qrCodeId', info.qrCodeId);
  url.searchParams.set('developerId', String(developerId));
  url.searchParams.set('developerType', String(developerType));
  return url.toString();
}

export async function startDeviceQr(portal: PortalApi): Promise<DeviceQrInfo> {
  const info = await portal.request<DeviceQrInfo>(
    'POST',
    'hsf/deviceManageFacade/generateQrCode',
    { payload: [] },
  );
  if (!info || typeof info.qrCodeId !== 'string') {
    throw new PortalError('INVALID_RESPONSE', '设备二维码返回结构异常');
  }
  return info;
}

export async function queryDeviceQr(portal: PortalApi, qrCodeId: string): Promise<string> {
  if (typeof qrCodeId !== 'string' || !qrCodeId.trim()) {
    throw new InvalidArgumentError('qrCodeId 不能为空');
  }
  return portal.request<string>(
    'POST',
    'hsf/deviceManageFacade/queryQrCodeStatus',
    { payload: [{ qrCodeId }] },
  );
}