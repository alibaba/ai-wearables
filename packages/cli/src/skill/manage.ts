/**
 * Skill 创建、复制、模板、基础信息与删除（wire 对齐 services/skill.ts）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

export interface CreateSkillResult {
  slug: string;
  displaySlug: string;
}

export interface AiuiTemplateSaveResult {
  templateId: number;
  affectedTemplates?: number[];
}

function requireNonEmptyString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidArgumentError(`${key}不能为空`);
  }
  return value;
}

function optionalDeviceCompact(input: Record<string, unknown>): string[] | undefined {
  if (input.deviceCompact === undefined) return undefined;
  if (!Array.isArray(input.deviceCompact) || input.deviceCompact.some(item => typeof item !== 'string')) {
    throw new InvalidArgumentError('deviceCompact 必须是字符串数组');
  }
  return input.deviceCompact as string[];
}

export async function createSkill(portal: PortalApi, input: Record<string, unknown>): Promise<CreateSkillResult> {
  const params: Record<string, unknown> = {
    name: requireNonEmptyString(input, 'name'),
    description: requireNonEmptyString(input, 'description'),
    slug: requireNonEmptyString(input, 'slug'),
  };
  const deviceCompact = optionalDeviceCompact(input);
  if (deviceCompact !== undefined) params.deviceCompact = deviceCompact;
  return portal.request<CreateSkillResult>('POST', 'hsf/skillFacade/createSkill', { payload: [params] });
}

export async function updateSkillInfo(
  portal: PortalApi,
  slug: string,
  name: string,
  description: string,
): Promise<void> {
  for (const [key, value] of Object.entries({ slug, name, description })) {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new InvalidArgumentError(`${key}不能为空`);
    }
  }
  const updated = await portal.request<boolean>(
    'POST',
    'hsf/skillFacade/quickUpdateSkillInfo',
    { payload: [{ slug, name, description }] },
  );
  if (updated !== true) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认 Skill 基础信息修改');
  }
}

export async function copySkill(portal: PortalApi, input: Record<string, unknown>): Promise<unknown> {
  const params: Record<string, unknown> = { slug: requireNonEmptyString(input, 'slug') };
  if (input.name !== undefined) params.name = requireNonEmptyString(input, 'name');
  if (input.description !== undefined) params.description = requireNonEmptyString(input, 'description');
  return portal.request<unknown>('POST', 'hsf/skillFacade/copySkill', { payload: [params] });
}

export async function deleteSkill(portal: PortalApi, slug: string): Promise<void> {
  const deleted = await portal.request<boolean>(
    'POST',
    'hsf/skillFacade/deleteSkill',
    { payload: [{ slug, confirmSlug: slug }] },
  );
  if (deleted !== true) {
    throw new PortalError('BUSINESS_ERROR', '平台未确认 Skill 删除');
  }
}

export async function listSkillTemplates(portal: PortalApi): Promise<unknown> {
  return portal.request<unknown>('POST', 'hsf/skillFacade/getSkillTemplates', { payload: [{}] });
}

export async function createSkillFromTemplate(
  portal: PortalApi,
  input: Record<string, unknown>,
): Promise<CreateSkillResult> {
  const params: Record<string, unknown> = {
    templateId: requireNonEmptyString(input, 'templateId'),
    slug: requireNonEmptyString(input, 'slug'),
    name: requireNonEmptyString(input, 'name'),
  };
  if (input.description !== undefined) params.description = requireNonEmptyString(input, 'description');
  const deviceCompact = optionalDeviceCompact(input);
  if (deviceCompact !== undefined) params.deviceCompact = deviceCompact;
  return portal.request<CreateSkillResult>('POST', 'hsf/skillFacade/createSkillFromTemplate', { payload: [params] });
}

export async function getSkillOptions(portal: PortalApi): Promise<unknown> {
  return portal.request<unknown>('POST', 'hsf/skillFacade/getSkillOptions', { payload: [{}] });
}

export function validateAiuiTemplateSave(
  slug: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const skillSlug = requireNonEmptyString({ skillSlug: slug }, 'skillSlug');
  const name = requireNonEmptyString(input, 'name');
  if (/[^A-Za-z0-9-]/.test(name)) {
    throw new InvalidArgumentError('模板名称只能包含英文字母、数字和中划线');
  }
  if (input.meta !== undefined) {
    throw new InvalidArgumentError('meta 由平台维护，不支持保存');
  }
  const contentFields = ['templateXml', 'dataSourceMock'].filter(field => input[field] !== undefined);
  if (contentFields.length !== 1) {
    throw new InvalidArgumentError('必须且只能提供 templateXml 或 dataSourceMock');
  }
  const contentField = contentFields[0];
  const content = input[contentField];
  const validContent = contentField === 'templateXml'
    ? typeof content === 'string'
    : content === null || (typeof content === 'object' && !Array.isArray(content));
  if (!validContent) {
    throw new InvalidArgumentError('模板内容类型不正确');
  }
  const templateId = input.templateId;
  if (templateId != null && (typeof templateId !== 'number' || !Number.isSafeInteger(templateId) || templateId < 1)) {
    throw new InvalidArgumentError('templateId 必须是安全范围内的正整数');
  }
  const params: Record<string, unknown> = { skillSlug, name, [contentField]: content };
  if (templateId != null) params.templateId = templateId;
  return params;
}

export async function saveAiuiTemplate(
  portal: PortalApi,
  params: Record<string, unknown>,
): Promise<AiuiTemplateSaveResult> {
  return portal.request<AiuiTemplateSaveResult>('POST', 'hsf/uiTemplateFacade/saveTemplate', { payload: [params] });
}
