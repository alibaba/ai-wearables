/**
 * OpenAPI 工具创建与保存（wire 契约对齐 glasses-open-platform services/tool.ts）
 * 仅创建出口递归包装字符串枚举；三个保存原样发送，不做枚举包装或补节点。
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;
const MAP_TIMEOUT_MS = 10_000;

export interface ToolParameterInput {
  name: string;
  description?: string;
  required?: boolean;
  position?: string;
  type?: string;
  subParameters?: ToolParameterInput[] | null;
  from?: string;
  defaultValue?: string | null;
  gopShortcut?: string | null;
  contextField?: string | null;
  contextConfig?: Record<string, string> | null;
  script?: { language: string; content: string } | null;
}

export interface ResponseParameterInput {
  name?: string | null;
  description?: string;
  type?: string;
  subParameters?: ResponseParameterInput[] | null;
}

export function encodeToolParameter(parameter: ToolParameterInput | null | undefined): Record<string, unknown> | null {
  if (!parameter) return null;
  const encoded: Record<string, unknown> = { ...parameter };
  for (const field of ['type', 'position', 'from'] as const) {
    const value = parameter[field];
    if (value) encoded[field] = { name: value };
    else delete encoded[field];
  }
  encoded.subParameters = Array.isArray(parameter.subParameters)
    ? parameter.subParameters.map(encodeToolParameter)
    : null;
  return encoded;
}

export function encodeResponseParameter(parameter: ResponseParameterInput | null | undefined): Record<string, unknown> | null {
  if (!parameter) return null;
  const encoded: Record<string, unknown> = { name: parameter.name ?? null };
  if (parameter.description !== undefined) encoded.description = parameter.description;
  if (parameter.type) encoded.type = { name: parameter.type };
  encoded.subParameters = Array.isArray(parameter.subParameters)
    ? parameter.subParameters.map(encodeResponseParameter)
    : null;
  return encoded;
}

function requireNonEmptyString(input: Record<string, unknown>, key: string): void {
  const value = input[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidArgumentError(`输入缺少必填字符串字段 ${key}`);
  }
}

export async function createOpenApiTool(portal: PortalApi, input: Record<string, unknown>): Promise<unknown> {
  for (const key of ['pluginCode', 'toolCode', 'name', 'endpoint']) {
    requireNonEmptyString(input, key);
  }
  if (typeof input.method !== 'string' || !(HTTP_METHODS as readonly string[]).includes(input.method)) {
    throw new InvalidArgumentError(`method 必须是 ${HTTP_METHODS.join('/')} 之一`);
  }
  const requestParameters = Array.isArray(input.requestParameters)
    ? (input.requestParameters as ToolParameterInput[]).map(encodeToolParameter)
    : undefined;
  const responseParameter = input.responseParameter
    ? encodeResponseParameter(input.responseParameter as ResponseParameterInput)
    : undefined;
  const wrapped = { ...input, requestParameters, responseParameter };
  return portal.request<unknown>('POST', 'hsf/toolFacade/createOpenApiTool', { payload: [wrapped] });
}

export async function saveToolBaseInfo(portal: PortalApi, saveRequest: Record<string, unknown>): Promise<unknown> {
  requireNonEmptyString(saveRequest, 'unionCode');
  return portal.request<unknown>('POST', 'hsf/toolFacade/saveToolBaseInfo', { payload: [saveRequest] });
}

export async function saveToolRequestParams(portal: PortalApi, params: Record<string, unknown>): Promise<unknown> {
  requireNonEmptyString(params, 'unionCode');
  if (!Array.isArray(params.requestParameters)) {
    throw new InvalidArgumentError('requestParameters 必须是数组');
  }
  return portal.request<unknown>('POST', 'hsf/toolFacade/saveToolRequestParams', { payload: [params] });
}

export async function saveToolResponseParams(portal: PortalApi, params: Record<string, unknown>): Promise<unknown> {
  requireNonEmptyString(params, 'unionCode');
  const responseParameter = params.responseParameter;
  if (!responseParameter || typeof responseParameter !== 'object' || Array.isArray(responseParameter)) {
    throw new InvalidArgumentError('responseParameter 必须是 JSON 对象');
  }
  return portal.request<unknown>('POST', 'hsf/toolFacade/saveToolResponseParams', { payload: [params] });
}

export async function setToolEnableStatus(portal: PortalApi, unionCode: string, enable: boolean): Promise<void> {
  const saved = await portal.request<boolean>(
    'POST',
    'hsf/toolFacade/saveToolEnableStatus',
    { payload: [{ unionCode, enableStatus: enable ? 1 : 0 }] },
  );
  if (!saved) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认工具启停状态');
  }
}

export async function deleteTool(portal: PortalApi, unionCode: string): Promise<void> {
  const deleted = await portal.request<boolean>('POST', 'hsf/toolFacade/deleteTool', { payload: [{ unionCode }] });
  if (!deleted) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认工具删除');
  }
}

export async function listGopShortcutOptions(portal: PortalApi): Promise<unknown> {
  return portal.request<unknown>('POST', 'hsf/toolFacade/listGopShortcutOptions', { payload: [] });
}

export async function listContextFieldEnumByTool(portal: PortalApi, unionCode?: string): Promise<unknown> {
  return portal.request<unknown>(
    'POST',
    'hsf/toolFacade/listContextFieldEnumByTool',
    { payload: [unionCode ? { unionCode } : {}] },
  );
}

export async function toolParamIntelligentMap(portal: PortalApi, unionCode: string): Promise<unknown> {
  return portal.request<unknown>(
    'POST',
    'hsf/toolFacade/toolParamIntelligentMap',
    { payload: [{ unionCode }], timeout: MAP_TIMEOUT_MS },
    { timeoutMs: MAP_TIMEOUT_MS },
  );
}