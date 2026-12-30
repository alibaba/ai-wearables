/**
 * 已有 OSS objectKey 的 Skill 导入（本地上传暂停，仅复用 importSkill HTTP）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';

export interface SkillImportDetailItem {
  success: boolean;
  name: string;
  slug?: string | null;
  displaySlug?: string | null;
  relativePath?: string | null;
  errorMsg?: string | null;
  changeToolSchema?: boolean;
  toolSchemaNewName?: string | null;
}

export interface SkillImportResult {
  total: number;
  succeeded: number;
  failed: number;
  detail: SkillImportDetailItem[];
  changeToolSchemaJsonRemind?: string;
}

export async function importSkillObject(
  portal: PortalApi,
  ossFilePath: string,
  overwrite: boolean,
): Promise<SkillImportResult> {
  if (typeof ossFilePath !== 'string' || !ossFilePath.trim() || /^[a-z][a-z0-9+.-]*:\/\//i.test(ossFilePath.trim())) {
    throw new InvalidArgumentError('必须提供已有 OSS objectKey，不能使用完整 URL');
  }
  const result = await portal.request<SkillImportResult>(
    'POST',
    'hsf/skillFacade/importSkill',
    { payload: [{ ossFilePath, overwrite }] },
  );
  if (!result || typeof result !== 'object' || !Array.isArray(result.detail)) {
    throw new PortalError('INVALID_RESPONSE', 'Skill 导入返回结构异常');
  }
  if (result.failed > 0 || result.detail.some(item => item.success !== true)) {
    throw new PortalError('PARTIAL_FAILURE', '部分Skill导入失败', result.detail);
  }
  return result;
}