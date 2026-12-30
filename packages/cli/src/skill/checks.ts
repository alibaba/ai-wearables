/**
 * Skill 格式/安全/隐私检查与工具依赖刷新、依赖发布（wire 对齐 services/skill.ts、services/tool.ts）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import type { PortalApi } from '../client.js';

export interface SecurityScan {
  asyncStatus: string;
  riskCount: number;
  gopExtBizNo?: string;
  createTime: string;
}

export type ScanVerdict = 'passed' | 'failed' | 'pending';

export function scanVerdict(records: SecurityScan[]): ScanVerdict {
  if (records.some(item => item.asyncStatus === 'FAIL' || item.asyncStatus === 'EXCEPTION')) return 'failed';
  if (records.length && records.every(item => item.asyncStatus === 'PASS')) return 'passed';
  return 'pending';
}

function hasBlockingViolation(checkItem: unknown): boolean {
  if (!checkItem || typeof checkItem !== 'object') return false;
  const item = checkItem as Record<string, unknown>;
  const violations = Array.isArray(item.violations) ? item.violations
    : Array.isArray(item.toolVersionViolations) ? item.toolVersionViolations : [];
  return violations.length > 0 || item.result === 'FAIL';
}

/**
 * 以校验明细为判据：getLatestFormatValidation 的 passed 表示法与 start 不同（实测 "1"），
 * 不能作为判定依据；口径对齐前端 resolveItem（有违规即阻断，无违规时 FAIL 阻断、WARN 放行）。
 */
export function formatVerdict(validation: Record<string, unknown> | null): ScanVerdict {
  if (!validation) return 'pending';
  if (validation.passed === 'false') return 'failed';
  if (typeof validation.errorCount === 'number' && validation.errorCount > 0) return 'failed';
  const checkItems = validation.checkItems;
  if (!Array.isArray(checkItems) || checkItems.length === 0) {
    return validation.passed === 'true' ? 'passed' : 'pending';
  }
  return checkItems.some(hasBlockingViolation) ? 'failed' : 'passed';
}

export async function startFormatValidation(portal: PortalApi, slug: string): Promise<Record<string, unknown>> {
  return portal.request<Record<string, unknown>>(
    'POST',
    'hsf/skillFacade/startFormatValidation',
    { payload: [{ slug }] },
  );
}

export async function getLatestFormatValidation(portal: PortalApi, slug: string): Promise<Record<string, unknown> | null> {
  return portal.request<Record<string, unknown> | null>(
    'POST',
    'hsf/skillFacade/getLatestFormatValidation',
    { payload: [{ slug }] },
  );
}

export async function startSecurityScan(portal: PortalApi, slug: string): Promise<Record<string, unknown>[]> {
  const records = await portal.request<Record<string, unknown>[]>(
    'POST',
    'hsf/skillFacade/startSecurityScan',
    { payload: [{ slug }] },
  );
  return Array.isArray(records) ? records : [];
}

export async function getLatestSecurityScan(portal: PortalApi, slug: string): Promise<SecurityScan[]> {
  const records = await portal.request<SecurityScan[]>(
    'POST',
    'hsf/skillFacade/getLatestSecurityScan',
    { payload: [{ slug }] },
  );
  return Array.isArray(records) ? records : [];
}

export async function detectSkillPrivacy(portal: PortalApi, slug: string): Promise<Record<string, unknown>> {
  return portal.request<Record<string, unknown>>(
    'POST',
    'hsf/skillFacade/detectSkillPrivacy',
    { payload: [{ slug }] },
  );
}

export async function listToolsForSkill(portal: PortalApi, params?: { keyword?: string }): Promise<unknown> {
  return portal.request<unknown>('POST', 'hsf/toolFacade/listToolsForSkill', { payload: [params ?? {}] });
}

export async function refreshSkillToolVersions(portal: PortalApi, slug: string): Promise<Record<string, unknown>> {
  return portal.request<Record<string, unknown>>(
    'POST',
    'hsf/skillFacade/refreshSkillToolVersions',
    { payload: [{ slug }] },
  );
}

export async function publishSkillReferencedPlugins(
  portal: PortalApi,
  slug: string,
  pluginCodes: string[],
  comment?: string,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(pluginCodes) || pluginCodes.length === 0
    || pluginCodes.some(code => typeof code !== 'string' || code.trim().length === 0)) {
    throw new InvalidArgumentError('pluginCodes 必须是非空字符串数组（显式缩小发布范围）');
  }
  if (comment !== undefined && (typeof comment !== 'string' || comment.length > 200)) {
    throw new InvalidArgumentError('comment 必须是不超过 200 字符的字符串');
  }
  const params: Record<string, unknown> = { slug, pluginCodes };
  if (comment !== undefined) params.comment = comment;
  return portal.request<Record<string, unknown>>(
    'POST',
    'hsf/skillFacade/publishSkillReferencedPlugins',
    { payload: [params] },
  );
}