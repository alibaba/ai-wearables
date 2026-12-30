/**
 * 插件保存、JSON 导入、复制与删除预检（wire 契约对齐 glasses-open-platform services/plugin.ts）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

const PLUGIN_TYPES = ['open_api', 'mcp', 'agent', 'ui'] as const;
const MCP_TRANSPORTS = ['SSE', 'STREAMABLE', 'STATELESS'] as const;
const WRITE_TIMEOUT_MS = 15_000;

export interface PluginImportDetailItem {
  success: boolean;
  name: string;
  errorMsg?: string | null;
}

export interface PluginImportResult {
  total: number;
  succeeded: number;
  failed: number;
  detail: PluginImportDetailItem[];
}

export interface PluginDeleteCheck {
  deletable: boolean;
  referencedSkills: unknown[];
}

function requireNonEmptyString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidArgumentError(`输入缺少必填字符串字段 ${key}`);
  }
  return value;
}

function requirePluginType(value: unknown): void {
  if (typeof value !== 'string' || !(PLUGIN_TYPES as readonly string[]).includes(value)) {
    throw new InvalidArgumentError(`type 必须是 ${PLUGIN_TYPES.join('/')} 之一`);
  }
}

function requireObject(input: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = input[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new InvalidArgumentError(`输入字段 ${key} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function validateSaveConfig(type: string, config: Record<string, unknown>): void {
  if (type !== 'mcp') {
    return;
  }
  const mcp = config.mcp;
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) {
    throw new InvalidArgumentError('mcp 插件必须提供 config.mcp 对象');
  }
  const { transport, endpoint } = mcp as Record<string, unknown>;
  if (typeof transport !== 'string' || !(MCP_TRANSPORTS as readonly string[]).includes(transport)) {
    throw new InvalidArgumentError(`config.mcp.transport 必须是 ${MCP_TRANSPORTS.join('/')} 之一`);
  }
  if (typeof endpoint !== 'string' || endpoint.trim().length === 0) {
    throw new InvalidArgumentError('config.mcp.endpoint 必须是非空字符串');
  }
}

export async function savePlugin(portal: PortalApi, input: Record<string, unknown>): Promise<unknown> {
  requireNonEmptyString(input, 'name');
  requirePluginType(input.type);
  const config = requireObject(input, 'config');
  validateSaveConfig(input.type as string, config);
  if (input.pluginCode !== undefined && typeof input.pluginCode !== 'string') {
    throw new InvalidArgumentError('pluginCode 必须是字符串');
  }
  return portal.request<unknown>(
    'POST',
    'hsf/pluginFacade/savePlugin',
    { payload: [input], timeout: WRITE_TIMEOUT_MS },
    { timeoutMs: WRITE_TIMEOUT_MS },
  );
}

export async function importPluginsByJson(
  portal: PortalApi,
  input: Record<string, unknown>,
): Promise<PluginImportResult> {
  requirePluginType(input.type);
  const jsonConfig = requireObject(input, 'jsonConfig');
  const raw = await portal.request<Record<string, unknown>>(
    'POST',
    'hsf/pluginFacade/savePluginByJson',
    { payload: [{ type: input.type, jsonConfig }], timeout: WRITE_TIMEOUT_MS },
    { timeoutMs: WRITE_TIMEOUT_MS },
  );
  if (
    !raw || typeof raw !== 'object'
    || typeof raw.total !== 'number'
    || typeof raw.succeeded !== 'number'
    || typeof raw.failed !== 'number'
  ) {
    throw new PortalError('INVALID_RESPONSE', '插件导入返回结构异常');
  }
  let items: PluginImportDetailItem[] = [];
  if (typeof raw.detail === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw.detail);
      if (Array.isArray(parsed)) {
        items = parsed.filter(
          (item): item is PluginImportDetailItem =>
            Boolean(item) && typeof item === 'object'
            && typeof (item as Record<string, unknown>).success === 'boolean'
            && typeof (item as Record<string, unknown>).name === 'string',
        );
      }
    } catch {
      items = [];
    }
  }
  const result: PluginImportResult = {
    total: raw.total,
    succeeded: raw.succeeded,
    failed: raw.failed,
    detail: items.map(item => ({
      success: item.success,
      name: item.name,
      ...(item.errorMsg === undefined ? {} : { errorMsg: item.errorMsg }),
    })),
  };
  if (result.failed > 0 || result.detail.some(item => !item.success)) {
    throw new PortalError('IMPORT_FAILED', `插件导入存在失败项（${result.failed}/${result.total}）`, result.detail);
  }
  return result;
}

const COPY_OVERRIDE_KEYS = ['description', 'icon', 'baseUrl', 'authInfo', 'config'] as const;

export async function copyPlugin(portal: PortalApi, input: Record<string, unknown>): Promise<unknown> {
  const sourcePluginCode = requireNonEmptyString(input, 'sourcePluginCode');
  const params: Record<string, unknown> = { sourcePluginCode };
  if (input.name !== undefined) {
    params.name = requireNonEmptyString(input, 'name');
  }
  for (const key of COPY_OVERRIDE_KEYS) {
    if (input[key] !== undefined) {
      params[key] = input[key];
    }
  }
  return portal.request<unknown>(
    'POST',
    'hsf/pluginFacade/copyPlugin',
    { payload: [params], timeout: WRITE_TIMEOUT_MS },
    { timeoutMs: WRITE_TIMEOUT_MS },
  );
}

export async function checkPluginDelete(portal: PortalApi, pluginCode: string): Promise<PluginDeleteCheck> {
  const preview = await portal.request<PluginDeleteCheck>(
    'POST',
    'hsf/pluginFacade/checkDeletePlugin',
    { payload: [{ pluginCode }], timeout: WRITE_TIMEOUT_MS },
    { timeoutMs: WRITE_TIMEOUT_MS },
  );
  if (!preview || typeof preview.deletable !== 'boolean' || !Array.isArray(preview.referencedSkills)) {
    throw new PortalError('INVALID_RESPONSE', '删除预检返回结构异常');
  }
  return preview;
}

export async function deletePlugin(portal: PortalApi, pluginCode: string): Promise<void> {
  const preview = await checkPluginDelete(portal, pluginCode);
  if (!preview.deletable) {
    throw new PortalError('RESOURCE_REFERENCED', '插件被已发布 Skill 引用', {
      referencedSkills: preview.referencedSkills,
    });
  }
  const deleted = await portal.request<boolean>(
    'POST',
    'hsf/pluginFacade/deletePlugin',
    { payload: [{ pluginCode }] },
  );
  if (!deleted) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认插件删除');
  }
}

export async function queryCustomAgentEnabled(portal: PortalApi): Promise<unknown> {
  return portal.request<unknown>('POST', 'hsf/pluginFacade/queryCustomAgentEnabled', { payload: [] });
}