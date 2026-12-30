/**
 * Skill 版本分页查询；提审、工作区恢复与下架已交回平台
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';
import { skillPlatformUrl } from '../resources.js';

/** 提审/回滚/下架已交回平台，调用即拒绝并给出平台地址，不发起任何请求。 */
export function rejectPlatformOnly(slug: string, action: string): never {
  const platformUrl = skillPlatformUrl(slug);
  throw new PortalError('PLATFORM_ONLY', `${action}已交回平台，请在平台操作：${platformUrl}`, { platformUrl });
}

export async function listSkillVersions(
  portal: PortalApi,
  slug: string,
  current?: number,
  pageSize?: number,
): Promise<Record<string, unknown>> {
  if (current !== undefined && (!Number.isInteger(current) || current < 1)) {
    throw new InvalidArgumentError('页码必须是大于等于 1 的整数');
  }
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)) {
    throw new InvalidArgumentError('页长必须是 1-100 的整数');
  }
  const params: Record<string, unknown> = { slug };
  if (current !== undefined) params.current = current;
  if (pageSize !== undefined) params.pageSize = pageSize;
  const page = await portal.request<Record<string, unknown>>(
    'POST',
    'hsf/skillFacade/pageSkillVersions',
    { payload: [params] },
  );
  if (!page || typeof page !== 'object' || !Array.isArray(page.list)) {
    throw new PortalError('INVALID_RESPONSE', 'Skill 版本分页返回结构异常');
  }
  return page;
}