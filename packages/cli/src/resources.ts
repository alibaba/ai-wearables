/**
 * 开发者可见的插件、工具和参数摘要（过滤敏感凭证字段）
 * @date 2026-11-24
 */
import { buildConfig } from './build-config.js';
import { PortalError } from './client.js';

function selectFields(
  record: unknown,
  fields: readonly string[],
  enumFields: readonly string[] = [],
): Record<string, unknown> {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new PortalError('INVALID_RESPONSE', '平台返回的资源结构异常');
  }
  const source = record as Record<string, unknown>;
  const selected: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in source) {
      selected[field] = source[field];
    }
  }
  for (const enumField of enumFields) {
    if (enumField in source) {
      const value = source[enumField];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        selected[enumField] = (value as Record<string, unknown>).name;
      } else {
        selected[enumField] = value;
      }
    }
  }
  return selected;
}

export function pluginPlatformUrl(pluginCode: string): string {
  return `${buildConfig.origin.replace(/\/+$/, '')}/aistudio/plugin/detail/${encodeURIComponent(pluginCode)}`;
}

export function skillPlatformUrl(slug: string): string {
  return `${buildConfig.origin.replace(/\/+$/, '')}/aistudio/skill-editor?slug=${encodeURIComponent(slug)}`;
}

export function withSkillPlatformUrl(record: unknown): unknown {
  if (record && typeof record === 'object' && !Array.isArray(record)) {
    const source = record as Record<string, unknown>;
    if (typeof source.slug === 'string' && source.slug) {
      return { ...source, platformUrl: skillPlatformUrl(source.slug) };
    }
  }
  return record;
}

export function summarizePlugin(plugin: unknown): Record<string, unknown> {
  const summary = selectFields(
    plugin,
    [
      'name',
      'code',
      'description',
      'onlineVersion',
      'latestVersion',
      'versionCount',
      'toolCount',
      'official',
      'skillSlug',
      'gmtModified',
    ],
    ['type', 'status', 'releasedStatus', 'headStatus'],
  );
  if (typeof summary.type === 'string') {
    summary.type = summary.type.toLowerCase();
  }
  if (typeof summary.code === 'string') {
    summary.platformUrl = pluginPlatformUrl(summary.code);
  }
  return summary;
}

export function summarizeParameter(parameter: unknown): Record<string, unknown> {
  const summary = selectFields(
    parameter,
    ['name', 'description', 'required'],
    ['position', 'type', 'from'],
  );
  const source = parameter as Record<string, unknown>;
  if (Array.isArray(source.subParameters)) {
    summary.subParameters = source.subParameters
      .filter(Boolean)
      .map(child => summarizeParameter(child));
  }
  return summary;
}

export function summarizeTool(tool: unknown): Record<string, unknown> {
  const summary = selectFields(
    tool,
    [
      'unionCode',
      'code',
      'name',
      'description',
      'tags',
      'enableSkill',
      'enableMA',
      'enableStatus',
      'gmtModified',
    ],
    ['status'],
  );
  const source = tool as Record<string, unknown>;
  if (Array.isArray(source.requestParameters)) {
    summary.requestParameters = source.requestParameters
      .filter(Boolean)
      .map(param => summarizeParameter(param));
  }
  if (source.responseParameters !== undefined && source.responseParameters !== null) {
    summary.responseParameters = summarizeParameter(source.responseParameters);
  }
  return summary;
}

export function summarizeDevice(device: unknown): Record<string, unknown> {
  return selectFields(device, ['uuid', 'name', 'icon', 'debug', 'developerId', 'originType']);
}

export function summarizePage(
  page: unknown,
  summarizeItem: (record: unknown) => unknown,
): Record<string, unknown> {
  const summary = selectFields(page, ['total', 'current', 'pageSize']);
  const source = page as Record<string, unknown>;
  if (!Array.isArray(source.list)) {
    throw new PortalError('INVALID_RESPONSE', '平台响应缺少分页资源列表');
  }
  summary.list = source.list.map(record => summarizeItem(record));
  return summary;
}
