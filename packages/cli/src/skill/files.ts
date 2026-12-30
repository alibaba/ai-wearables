/**
 * Skill 批量文件动作校验、一次提交与单文件安全下载
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { PortalError, type PortalApi } from '../client.js';
import { writePrivateFile } from '../command-runtime.js';

export type FileAction =
  | { action: 'update'; filePath: string; fileName: string; content: string }
  | { action: 'delete'; filePath: string; fileName?: string }
  | { action: 'rename'; filePath: string; fileName?: string; newFilePath: string };

function assertSkillPath(filePath: unknown): asserts filePath is string {
  if (typeof filePath !== 'string' || !filePath || filePath.startsWith('/') || filePath.includes('\\')) {
    throw new InvalidArgumentError('文件路径必须是 Skill 内相对路径');
  }
  if (filePath.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw new InvalidArgumentError('文件路径不能包含空段或路径穿越');
  }
}

export function validateFileActions(actions: unknown): FileAction[] {
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new InvalidArgumentError('actions 必须是非空数组');
  }
  return actions.map((raw): FileAction => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new InvalidArgumentError('每个文件动作必须是 JSON 对象');
    }
    const item = raw as Record<string, unknown>;
    assertSkillPath(item.filePath);
    const fileName = item.fileName;
    if (fileName !== undefined && typeof fileName !== 'string') {
      throw new InvalidArgumentError('fileName 必须是字符串');
    }
    const optionalName = fileName === undefined ? {} : { fileName };
    if (item.action === 'update') {
      if (typeof item.content !== 'string') {
        throw new InvalidArgumentError('update 动作必须提供字符串 content（可为空）');
      }
      // 平台要求 update 必带 fileName；前端约定取路径基名。
      const resolvedName = fileName ?? (item.filePath.split('/').pop() || item.filePath);
      return { action: 'update', filePath: item.filePath, fileName: resolvedName, content: item.content };
    }
    if (item.action === 'delete') {
      return { action: 'delete', filePath: item.filePath, ...optionalName };
    }
    if (item.action === 'rename') {
      assertSkillPath(item.newFilePath);
      return { action: 'rename', filePath: item.filePath, ...optionalName, newFilePath: item.newFilePath };
    }
    throw new InvalidArgumentError('action 必须是 update/delete/rename 之一');
  });
}

export async function applySkillFiles(portal: PortalApi, slug: string, actions: FileAction[]): Promise<void> {
  await portal.request<void>('POST', 'hsf/skillFacade/updateSkillFiles', { payload: [{ slug, actions }] });
}

export async function downloadSkillFile(
  portal: PortalApi,
  slug: string,
  filePath: string,
  out: string,
): Promise<void> {
  assertSkillPath(filePath);
  const content = await portal.request<string>(
    'POST',
    'hsf/skillFacade/getFileContent',
    { payload: [{ slug, filePath }] },
  );
  if (typeof content !== 'string') {
    throw new PortalError('INVALID_RESPONSE', '平台返回的文件内容不是字符串');
  }
  writePrivateFile(out, content);
}