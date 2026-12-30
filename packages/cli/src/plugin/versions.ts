/**
 * 插件历史版本查询、草稿恢复与发布（wire 对齐 services/plugin.ts）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';
import { summarizePlugin, summarizeTool } from '../resources.js';

const RESTORE_TIMEOUT_MS = 15_000;
const MAX_COMMENT_LENGTH = 200;

export interface PluginVersionDetailSummary {
  pluginCode?: unknown;
  versionId?: unknown;
  version?: unknown;
  comment?: unknown;
  publishTime?: unknown;
  plugin: Record<string, unknown> | null;
  tools: Record<string, unknown>[];
}

function requireVersionId(versionId: number): void {
  if (!Number.isInteger(versionId) || versionId < 1) {
    throw new InvalidArgumentError('versionId 必须是正整数');
  }
}

export async function listPluginVersions(
  portal: PortalApi,
  pluginCode: string,
  current?: number,
  pageSize?: number,
): Promise<Record<string, unknown>> {
  if (current !== undefined && (!Number.isInteger(current) || current < 1)) {
    throw new InvalidArgumentError('页码必须是大于等于 1 的整数');
  }
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)) {
    throw new InvalidArgumentError('页长必须是 1-100 的整数');
  }
  const params: Record<string, unknown> = { pluginCode };
  if (current !== undefined) params.current = current;
  if (pageSize !== undefined) params.pageSize = pageSize;
  const page = await portal.request<Record<string, unknown>>(
    'POST',
    'hsf/pluginFacade/listPluginVersions',
    { payload: [params] },
  );
  if (!page || typeof page !== 'object' || !Array.isArray(page.list)) {
    throw new PortalError('INVALID_RESPONSE', '插件历史返回结构异常');
  }
  return page;
}

export async function getPluginVersionDetail(
  portal: PortalApi,
  pluginCode: string,
  versionId: number,
): Promise<PluginVersionDetailSummary> {
  requireVersionId(versionId);
  const raw = await portal.request<Record<string, unknown>>(
    'POST',
    'hsf/pluginFacade/getPluginVersionDetail',
    { payload: [{ pluginCode, versionId }] },
  );
  if (!raw || typeof raw !== 'object') {
    throw new PortalError('INVALID_RESPONSE', '插件版本详情返回结构异常');
  }
  return {
    pluginCode: raw.pluginCode,
    versionId: raw.versionId,
    version: raw.version,
    comment: raw.comment,
    publishTime: raw.publishTime,
    plugin: raw.plugin ? summarizePlugin(raw.plugin) : null,
    tools: Array.isArray(raw.tools) ? raw.tools.map(tool => summarizeTool(tool)) : [],
  };
}

export async function restorePluginDraft(portal: PortalApi, pluginCode: string, versionId: number): Promise<void> {
  requireVersionId(versionId);
  const restored = await portal.request<boolean>(
    'POST',
    'hsf/pluginFacade/rollbackPluginVersion',
    { payload: [{ pluginCode, versionId }], timeout: RESTORE_TIMEOUT_MS },
    { timeoutMs: RESTORE_TIMEOUT_MS },
  );
  if (!restored) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认草稿恢复');
  }
}

export async function publishPlugin(portal: PortalApi, pluginCode: string, comment?: string): Promise<void> {
  if (comment !== undefined && (typeof comment !== 'string' || comment.length > MAX_COMMENT_LENGTH)) {
    throw new InvalidArgumentError(`comment 必须是不超过 ${MAX_COMMENT_LENGTH} 字符的字符串`);
  }
  const params: Record<string, unknown> = { pluginCode };
  if (comment !== undefined) params.comment = comment;
  const published = await portal.request<boolean>('POST', 'hsf/pluginFacade/publishPluginV1', { payload: [params] });
  if (!published) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认插件发布');
  }
}