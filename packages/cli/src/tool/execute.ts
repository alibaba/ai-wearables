/**
 * 工具调试执行：内层 success 独立判定，失败不重试、不回显输入输出正文
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

const CALL_TIMEOUT_MS = 30_000;

export interface ToolCallRequest {
  unionCode: string;
  params?: Record<string, unknown>;
  context?: Record<string, string>;
}

export interface ToolCallResult {
  success: boolean;
  errorMsg?: string | null;
  toolInput?: Record<string, unknown> | null;
  toolOutput?: Record<string, unknown> | null;
}

export async function executeTool(portal: PortalApi, input: ToolCallRequest): Promise<ToolCallResult> {
  if (typeof input.unionCode !== 'string' || input.unionCode.trim().length === 0) {
    throw new InvalidArgumentError('unionCode 必须是非空字符串');
  }
  if (input.params !== undefined && (!input.params || typeof input.params !== 'object' || Array.isArray(input.params))) {
    throw new InvalidArgumentError('params 必须是 JSON 对象');
  }
  if (input.context !== undefined) {
    if (!input.context || typeof input.context !== 'object' || Array.isArray(input.context)) {
      throw new InvalidArgumentError('context 必须是 JSON 对象');
    }
    for (const value of Object.values(input.context)) {
      if (typeof value !== 'string') {
        throw new InvalidArgumentError('context 每个值必须是字符串');
      }
    }
  }
  const result = await portal.request<ToolCallResult>(
    'POST',
    'hsf/toolFacade/toolCall',
    { payload: [input], timeout: CALL_TIMEOUT_MS },
    { timeoutMs: CALL_TIMEOUT_MS },
  );
  if (!result || result.success !== true) {
    throw new PortalError('TOOL_EXECUTION_FAILED', result?.errorMsg || '工具执行失败');
  }
  return result;
}