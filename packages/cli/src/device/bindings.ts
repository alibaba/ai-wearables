/**
 * 真机 Skill 绑定与二维码（realDeviceFacade，wire 对齐 services/skill.ts）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

export type SkillMode = 'debug' | 'published';

export function parseSkillMode(raw: string): SkillMode {
  if (raw === 'debug' || raw === 'published') return raw;
  throw new InvalidArgumentError('--mode 只接受 debug/published');
}

export interface SkillQrInfo {
  skillSlug: string;
  skillMode: string;
  userId?: string;
  qrCodeId: string;
  qrCodeStatus: string;
}

export async function startSkillQr(portal: PortalApi, skillSlug: string, skillMode: SkillMode): Promise<SkillQrInfo> {
  if (typeof skillSlug !== 'string' || !skillSlug.trim()) {
    throw new InvalidArgumentError('skillSlug 不能为空');
  }
  const info = await portal.request<SkillQrInfo>(
    'POST',
    'hsf/realDeviceFacade/generateQrCode',
    { payload: [{ skillSlug, skillMode }] },
  );
  if (!info || typeof info.qrCodeId !== 'string') {
    throw new PortalError('INVALID_RESPONSE', 'Skill 二维码返回结构异常');
  }
  return info;
}

export async function querySkillQr(portal: PortalApi, qrCodeId: string): Promise<string> {
  if (typeof qrCodeId !== 'string' || !qrCodeId.trim()) {
    throw new InvalidArgumentError('qrCodeId 不能为空');
  }
  return portal.request<string>(
    'POST',
    'hsf/realDeviceFacade/queryQrCodeStatus',
    { payload: [{ qrCodeId }] },
  );
}

export interface DeviceBinding {
  skillSlug: string;
  skillMode: string;
  uuid: string;
  userId: string;
  createTime: number;
  isMySkill?: boolean;
  skillName?: string;
  description?: string;
  icon?: string;
}

function requireNonEmpty(value: string, key: string): void {
  if (typeof value !== 'string' || !value.trim()) {
    throw new InvalidArgumentError(`${key} 不能为空`);
  }
}

export async function listDeviceSkills(portal: PortalApi, uuid: string, skillMode: SkillMode): Promise<DeviceBinding[]> {
  requireNonEmpty(uuid, 'uuid');
  const list = await portal.request<DeviceBinding[]>(
    'POST',
    'hsf/realDeviceFacade/listSkillsByUuid',
    { payload: [uuid, skillMode] },
  );
  return Array.isArray(list) ? list : [];
}

export interface UserBindingsQuery {
  skillSlug?: string | null;
  skillMode: SkillMode;
  uuid?: string | null;
  isAll?: boolean;
}

export async function listUserDeviceBindings(portal: PortalApi, input: UserBindingsQuery): Promise<unknown[]> {
  const list = await portal.request<unknown[]>(
    'POST',
    'hsf/realDeviceFacade/listUserDeviceBindings',
    { payload: [{ ...input }] },
  );
  return Array.isArray(list) ? list : [];
}

export interface BindingsPageQuery {
  skillSlug: string;
  skillMode: SkillMode;
  uuid?: string;
  current: number;
  pageSize: number;
}

export async function pageDeviceBindings(portal: PortalApi, input: BindingsPageQuery): Promise<Record<string, unknown>> {
  requireNonEmpty(input.skillSlug, 'skillSlug');
  if (!Number.isInteger(input.current) || input.current < 1) {
    throw new InvalidArgumentError('页码必须是大于等于 1 的整数');
  }
  if (!Number.isInteger(input.pageSize) || input.pageSize < 1) {
    throw new InvalidArgumentError('页长必须是大于等于 1 的整数');
  }
  const params: Record<string, unknown> = {
    skillSlug: input.skillSlug,
    skillMode: input.skillMode,
    current: input.current,
    pageSize: input.pageSize,
  };
  if (input.uuid !== undefined) params.uuid = input.uuid;
  const page = await portal.request<Record<string, unknown>>(
    'POST',
    'hsf/realDeviceFacade/pageDeviceBindings',
    { payload: [params] },
  );
  if (!page || typeof page !== 'object' || !Array.isArray(page.list)) {
    throw new PortalError('INVALID_RESPONSE', '绑定分页返回结构异常');
  }
  return page;
}

export async function installDeviceSkill(
  portal: PortalApi,
  uuid: string,
  skillSlug: string,
  skillMode: SkillMode,
): Promise<void> {
  requireNonEmpty(uuid, 'uuid');
  requireNonEmpty(skillSlug, 'skillSlug');
  const bound = await portal.request<boolean>(
    'POST',
    'hsf/realDeviceFacade/directBind',
    { payload: [{ uuid, skillSlug, skillMode }] },
  );
  if (!bound) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认 Skill 绑定');
  }
}

export async function uninstallDeviceSkill(
  portal: PortalApi,
  uuid: string,
  skillSlug: string,
  skillMode: SkillMode,
): Promise<void> {
  requireNonEmpty(uuid, 'uuid');
  requireNonEmpty(skillSlug, 'skillSlug');
  const bindings = await listDeviceSkills(portal, uuid, skillMode);
  const existing = bindings.find(binding => binding.skillSlug === skillSlug);
  if (existing && existing.isMySkill === false) {
    throw new PortalError('NOT_MY_SKILL', '非本人 Skill 只能查看，不能移除');
  }
  const unbound = await portal.request<boolean>(
    'POST',
    'hsf/realDeviceFacade/unbind',
    { payload: [{ uuid, skillSlug, skillMode }] },
  );
  if (!unbound) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认 Skill 解绑');
  }
}