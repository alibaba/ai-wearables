/**
 * MCP 远端工具差异预览与选择性同步（wire 对齐 services/tool.ts preview/sync）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import type { PortalApi } from '../client.js';

const MCP_TIMEOUT_MS = 30_000;
const CHANGE_TYPES = ['ADD', 'UPDATE', 'UNCHANGED', 'DELETE'] as const;

export type McpChangeType = (typeof CHANGE_TYPES)[number];

export interface McpSelection {
  code: string;
  changeType: McpChangeType;
}

export interface McpPreviewItem {
  code: string;
  name: string;
  description: string | null;
  changeType: string;
  inputSchema: unknown;
}

export interface McpProbeOptions {
  oauthProbeToken?: string;
}

function normalizePreviewItem(raw: unknown): McpPreviewItem {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const code = typeof record.code === 'string' && record.code
    ? record.code
    : typeof record.toolCode === 'string' ? record.toolCode : '';
  const name = typeof record.name === 'string' && record.name
    ? record.name
    : typeof record.toolName === 'string' && record.toolName ? record.toolName : code;
  const description = record.description ?? record.toolDescription ?? null;
  const changeTypeRaw = record.changeType ?? record.changeTypeName;
  const changeTypeName = typeof changeTypeRaw === 'string'
    ? changeTypeRaw
    : (changeTypeRaw && typeof changeTypeRaw === 'object'
      ? (changeTypeRaw as Record<string, unknown>).name
      : undefined);
  const changeType = typeof changeTypeName === 'string' && changeTypeName ? changeTypeName : 'UNCHANGED';
  return {
    code,
    name,
    description: typeof description === 'string' ? description : null,
    changeType,
    inputSchema: record.inputSchema ?? null,
  };
}

export async function previewMcpTools(
  portal: PortalApi,
  pluginCode: string,
  options: McpProbeOptions = {},
): Promise<McpPreviewItem[]> {
  const params: Record<string, unknown> = { pluginCode };
  if (options.oauthProbeToken !== undefined) {
    params.oauthProbeToken = options.oauthProbeToken;
  }
  const raw = await portal.request<unknown>(
    'POST',
    'hsf/toolFacade/previewMcpTools',
    { payload: [params], timeout: MCP_TIMEOUT_MS },
    { timeoutMs: MCP_TIMEOUT_MS },
  );
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).tools)
      ? (raw as Record<string, unknown>).tools as unknown[]
      : []);
  return list.map(normalizePreviewItem);
}

export async function syncMcpTools(
  portal: PortalApi,
  pluginCode: string,
  selections: McpSelection[],
  options: McpProbeOptions = {},
): Promise<unknown[]> {
  if (!selections.length) {
    throw new InvalidArgumentError('至少选择一个 MCP 工具');
  }
  if (new Set(selections.map(item => item.code)).size !== selections.length) {
    throw new InvalidArgumentError('工具 code 不能重复');
  }
  for (const item of selections) {
    if (typeof item.code !== 'string' || item.code.trim().length === 0) {
      throw new InvalidArgumentError('工具 code 必须是非空字符串');
    }
    if (!(CHANGE_TYPES as readonly string[]).includes(item.changeType)) {
      throw new InvalidArgumentError(`changeType 必须是 ${CHANGE_TYPES.join('/')} 之一`);
    }
  }
  const params: Record<string, unknown> = { pluginCode, tools: selections };
  if (options.oauthProbeToken !== undefined) {
    params.oauthProbeToken = options.oauthProbeToken;
  }
  const raw = await portal.request<unknown>(
    'POST',
    'hsf/toolFacade/syncSelectedMcpTools',
    { payload: [params], timeout: MCP_TIMEOUT_MS },
    { timeoutMs: MCP_TIMEOUT_MS },
  );
  return Array.isArray(raw) ? raw : [];
}