/**
 * 设备会话日志查询任务：显式 taskId/condition，空页如实返回，不自动重建任务
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

const EXECUTOR_TYPES = ['skill_ecosystem', 'skill_official', 'default'] as const;
const TIME_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const TASK_STATUSES = ['QUERYING', 'SUCCESS', 'FAILED'] as const;

export interface SessionHistoryCondition {
  uuid: string;
  startTime: string;
  endTime: string;
  keyword?: string;
  skill?: string;
  executorType?: (typeof EXECUTOR_TYPES)[number];
}

export interface HistoryPage {
  total: number;
  current: number;
  pageSize: number;
  list: unknown[];
}

export interface HistoryTask {
  taskId: string;
  status: (typeof TASK_STATUSES)[number];
  page?: HistoryPage;
}

export interface WaitOptions {
  timeoutSeconds?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export function validateCondition(input: Record<string, unknown>): SessionHistoryCondition {
  for (const key of ['uuid', 'startTime', 'endTime'] as const) {
    if (typeof input[key] !== 'string' || !(input[key] as string).trim()) {
      throw new InvalidArgumentError(`condition.${key} 必填`);
    }
  }
  for (const key of ['startTime', 'endTime'] as const) {
    if (!TIME_PATTERN.test(input[key] as string)) {
      throw new InvalidArgumentError(`condition.${key} 格式必须是 yyyy-MM-dd HH:mm:ss`);
    }
  }
  const condition: SessionHistoryCondition = {
    uuid: input.uuid as string,
    startTime: input.startTime as string,
    endTime: input.endTime as string,
  };
  for (const key of ['keyword', 'skill'] as const) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'string') {
        throw new InvalidArgumentError(`condition.${key} 必须是字符串`);
      }
      condition[key] = input[key] as string;
    }
  }
  if (input.executorType !== undefined) {
    if (!(EXECUTOR_TYPES as readonly string[]).includes(input.executorType as string)) {
      throw new InvalidArgumentError(`condition.executorType 必须是 ${EXECUTOR_TYPES.join('/')} 之一`);
    }
    condition.executorType = input.executorType as SessionHistoryCondition['executorType'];
  }
  return condition;
}

function assertTask(raw: unknown): HistoryTask {
  if (!raw || typeof raw !== 'object') {
    throw new PortalError('INVALID_RESPONSE', '日志任务返回结构异常');
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.taskId !== 'string' || !(TASK_STATUSES as readonly string[]).includes(record.status as string)) {
    throw new PortalError('INVALID_RESPONSE', '日志任务状态无法识别');
  }
  const task: HistoryTask = { taskId: record.taskId, status: record.status as HistoryTask['status'] };
  if (record.page !== undefined && record.page !== null) {
    const page = record.page as Record<string, unknown>;
    if (!page || typeof page !== 'object' || !Array.isArray(page.list)) {
      throw new PortalError('INVALID_RESPONSE', '日志任务分页结构异常');
    }
    task.page = page as unknown as HistoryPage;
  } else if (record.status === 'SUCCESS') {
    // 平台仅在 QUERYING 期间返回 page:null；终态成功缺页仍是结构异常。
    throw new PortalError('INVALID_RESPONSE', '日志任务分页结构异常');
  }
  return task;
}

export async function submitHistoryTask(
  portal: PortalApi,
  condition: SessionHistoryCondition,
): Promise<{ taskId: string; status: string }> {
  const submitted = await portal.request<{ taskId: string; status: string }>(
    'POST',
    'hsf/devToolSessionHistoryFacade/submitSessionHistoryTask',
    { payload: [{ condition }] },
  );
  if (!submitted || typeof submitted.taskId !== 'string') {
    throw new PortalError('INVALID_RESPONSE', '日志任务提交未返回 taskId');
  }
  return submitted;
}

export async function queryHistoryTask(
  portal: PortalApi,
  taskId: string,
  condition: SessionHistoryCondition,
  current: number,
  pageSize: number,
  reverse: boolean,
): Promise<HistoryTask> {
  if (!Number.isInteger(current) || current < 1) {
    throw new InvalidArgumentError('页码必须是大于等于 1 的整数');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new InvalidArgumentError('页长必须是大于等于 1 的整数');
  }
  const raw = await portal.request<unknown>(
    'POST',
    'hsf/devToolSessionHistoryFacade/querySessionHistoryTask',
    { payload: [{ taskId, condition, reverse, current, pageSize }] },
  );
  return assertTask(raw);
}

export async function getSessionDetail(
  portal: PortalApi,
  traceId: string,
  taskId: string,
): Promise<Record<string, unknown> | null> {
  if (typeof traceId !== 'string' || !traceId.trim()) {
    throw new InvalidArgumentError('traceId 不能为空');
  }
  if (typeof taskId !== 'string' || !taskId.trim()) {
    throw new InvalidArgumentError('CLI 要求显式 --task-id（HTTP 字段可选）');
  }
  return portal.request<Record<string, unknown> | null>(
    'POST',
    'hsf/devToolSessionHistoryFacade/querySessionDetail',
    { payload: [{ traceId, taskId }] },
  );
}

export async function waitHistoryTask(
  portal: PortalApi,
  taskId: string,
  condition: SessionHistoryCondition,
  current: number,
  pageSize: number,
  reverse: boolean,
  options: WaitOptions = {},
): Promise<HistoryTask> {
  const timeoutSeconds = options.timeoutSeconds ?? 60;
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1) {
    throw new InvalidArgumentError('timeout-seconds 必须是正整数');
  }
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const deadline = now() + timeoutSeconds * 1000;
  while (true) {
    const task = await queryHistoryTask(portal, taskId, condition, current, pageSize, reverse);
    if (task.status === 'FAILED') {
      throw new PortalError('TASK_FAILED', '会话查询任务失败', { taskId });
    }
    if (task.status === 'SUCCESS') {
      if (!task.page) {
        throw new PortalError('INVALID_RESPONSE', '任务成功但缺少分页数据');
      }
      return task;
    }
    if (now() >= deadline) {
      throw new PortalError('TASK_TIMEOUT', '会话查询等待超时，请缩小时间范围后重试', { taskId });
    }
    await sleep(1000);
  }
}