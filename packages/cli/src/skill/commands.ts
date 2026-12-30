/**
 * Skill 命令注册：既有查询迁移与创建/复制/模板/基础信息/删除
 * @date 2026-11-25
 */
import { InvalidArgumentError, type Command } from 'commander';
import { parsePositiveInt, readJsonObject, readTextFile, requireConfirmation, withStreamSignal, type CommandRuntime } from '../command-runtime.js';
import { captureAiuiPreview, chooseAiuiPreviewMode, previewAiui, serveAiuiWorkbench, type AiuiPreviewCommandOptions } from '../aiui/preview.js';
import type { AiuiRenderer } from '../aiui/renderer.js';
import {
  copySkill,
  createSkill,
  createSkillFromTemplate,
  deleteSkill,
  getSkillOptions,
  listSkillTemplates,
  saveAiuiTemplate,
  updateSkillInfo,
  validateAiuiTemplateSave,
} from './manage.js';
import { applySkillFiles, downloadSkillFile, validateFileActions } from './files.js';
import { importSkillObject } from './import.js';
import {
  detectSkillPrivacy,
  formatVerdict,
  getLatestFormatValidation,
  getLatestSecurityScan,
  listToolsForSkill,
  publishSkillReferencedPlugins,
  refreshSkillToolVersions,
  scanVerdict,
  startFormatValidation,
  startSecurityScan,
  type SecurityScan,
} from './checks.js';
import { PortalError } from '../client.js';
import { summarizePage, withSkillPlatformUrl } from '../resources.js';
import {
  listSkillVersions,
  rejectPlatformOnly,
} from './releases.js';

const defaultRenderer: AiuiRenderer = async (source, options) => {
  const { renderAiui } = await import('../aiui/renderer.js');
  return renderAiui(source, options);
};

export const registerSkillCommands = (program: Command, runtime: CommandRuntime, render: AiuiRenderer = defaultRenderer): void => {
  const skillCmd = program.command('skill').description('Skill、文件树与文件内容。');
  skillCmd
    .command('list')
    .description('分页查询 Skill。')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量', parsePositiveInt)
    .option('--keyword <keyword>', '名称关键词')
    .action(async (opts: { page: number; pageSize?: number; keyword?: string }) => {
      await runtime.readResource('skillFacade', 'pageSkill', {
        current: opts.page,
        pageSize: opts.pageSize,
        nameKeyword: opts.keyword,
      }, data => summarizePage(data, withSkillPlatformUrl));
    });
  skillCmd
    .command('get <slug>')
    .description('按完整 slug 查看详情。')
    .action(async (slug: string) => {
      await runtime.readResource('skillFacade', 'getSkillBySlug', { slug }, data => {
        if (data === null) {
          throw new PortalError('NOT_FOUND_OR_DENIED', 'Skill 不存在或当前身份无权访问');
        }
        return withSkillPlatformUrl(data);
      });
    });
  skillCmd
    .command('files <slug>')
    .description('读取 Skill 文件树。')
    .action(async (slug: string) => {
      await runtime.readResource('skillFacade', 'getFileTree', { slug });
    });
  const skillFileCmd = skillCmd.command('file').description('Skill 文件。');
  skillFileCmd
    .command('get <slug> <filePath>')
    .description('读取指定文件的内容。')
    .action(async (slug: string, filePath: string) => {
      await runtime.readResource('skillFacade', 'getFileContent', { slug, filePath });
    });
  skillFileCmd
    .command('apply <slug>')
    .description('批量提交文件动作（需显式 --yes，整批一次发送）。')
    .requiredOption('--input <file>', '{actions:[...]} JSON 文件')
    .option('--yes', '确认执行写入', false)
    .action(async (slug: string, opts: { input: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '写入 Skill 文件');
      const input = await readJsonObject(opts.input);
      const actions = validateFileActions(input.actions);
      await applySkillFiles(runtime.portal(), slug, actions);
      runtime.emitSuccess({ slug, applied: true });
    });
  skillFileCmd
    .command('download <slug> <filePath>')
    .description('下载单个 Skill 文件到本地新文件（0600，不覆盖）。')
    .requiredOption('--out <file>', '本地输出文件路径（父目录须存在）')
    .action(async (slug: string, filePath: string, opts: { out: string }) => {
      await downloadSkillFile(runtime.portal(), slug, filePath, opts.out);
      runtime.emitSuccess({ slug, filePath, downloaded: true });
    });
  skillCmd
    .command('create')
    .description('创建 Skill（需显式 --yes，返回服务端完整 slug）。')
    .requiredOption('--input <file>', '{name,description,slug,deviceCompact?} JSON 文件')
    .option('--yes', '确认创建 Skill', false)
    .action(async (opts: { input: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '创建 Skill');
      const input = await readJsonObject(opts.input);
      const created = await createSkill(runtime.portal(), input);
      runtime.emitSuccess(created);
    });
  skillCmd
    .command('update <slug>')
    .description('快捷修改 Skill 名称与描述（需显式 --yes）。')
    .requiredOption('--name <name>', '新名称')
    .requiredOption('--description <description>', '新描述')
    .option('--yes', '确认修改 Skill', false)
    .action(async (slug: string, opts: { name: string; description: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '修改 Skill');
      await updateSkillInfo(runtime.portal(), slug, opts.name, opts.description);
      runtime.emitSuccess({ updated: true, slug });
    });
  skillCmd
    .command('copy <slug>')
    .description('复制本人普通 Skill 为副本。')
    .option('--name <name>', '副本名称')
    .option('--description <description>', '副本描述')
    .action(async (slug: string, opts: { name?: string; description?: string }) => {
      const copied = await copySkill(runtime.portal(), { slug, name: opts.name, description: opts.description });
      runtime.emitSuccess(copied);
    });
  skillCmd
    .command('delete <slug>')
    .description('删除 Skill（需显式 --yes，发送二次确认字段）。')
    .option('--yes', '确认执行删除', false)
    .action(async (slug: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '删除 Skill');
      await deleteSkill(runtime.portal(), slug);
      runtime.emitSuccess({ deleted: true, slug });
    });
  const templateCmd = skillCmd.command('template').description('Skill 模板。');
  templateCmd
    .command('list')
    .description('查询 Skill 模板列表。')
    .action(async () => {
      const templates = await listSkillTemplates(runtime.portal());
      runtime.emitSuccess(templates);
    });
  templateCmd
    .command('create')
    .description('从模板创建 Skill。')
    .requiredOption('--input <file>', '{templateId,slug,name,description?,deviceCompact?} JSON 文件')
    .action(async (opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      const created = await createSkillFromTemplate(runtime.portal(), input);
      runtime.emitSuccess(created);
    });
  skillCmd
    .command('import')
    .description('导入已上传 OSS 的 Skill 压缩包（objectKey，非本地文件）。')
    .requiredOption('--oss-file-path <key>', '已完成上传的 OSS objectKey')
    .option('--overwrite', '覆盖同名 Skill（需同时 --yes）', false)
    .option('--yes', '确认执行覆盖导入', false)
    .action(async (opts: { ossFilePath: string; overwrite: boolean; yes: boolean }) => {
      if (opts.overwrite) {
        requireConfirmation(opts.yes, '覆盖导入 Skill');
      }
      const result = await importSkillObject(runtime.portal(), opts.ossFilePath, opts.overwrite);
      runtime.emitSuccess(result);
    });
  skillCmd
    .command('options')
    .description('查询可见性与适用设备等选项。')
    .action(async () => {
      const options = await getSkillOptions(runtime.portal());
      runtime.emitSuccess(options);
    });
  skillCmd
    .command('categories')
    .description('查询公开市场类目字典（提审 categoryCode 来源）。')
    .action(async () => {
      await runtime.readResource('marketOpsFacade', 'getMarketDict', {}, data => {
        if (data && typeof data === 'object' && Array.isArray((data as { categories?: unknown }).categories)) {
          return { categories: (data as { categories: unknown[] }).categories };
        }
        throw new PortalError('INVALID_RESPONSE', '类目字典返回结构异常');
      });
    });
  const aiuiCmd = skillCmd.command('aiui').description('AIUI 屏显模板（waft-lite DSL）。');
  aiuiCmd
    .command('preview')
    .description('用真实 Waft-Lite WASM 打开交互工作台：--xml 离线、--slug 线上、两者混调；--json 返回工作台与 PNG。')
    .option('--xml <file>', '本地 XML 模板；省略时须指定 --slug')
    .option('--data <file>', '预览数据 JSON 对象；省略时使用空对象（需配合 --xml）')
    .option('--slug <slug>', '线上 Skill slug：云端模板、沙箱对话、TTS/ASR 与传图；可与 --xml 混合联调')
    .option('--template-name <name>', '本地草稿模板名（匹配云端 Render）；默认 template.xml 取父目录名，否则取 XML 文件名')
    .option('--org-id <id>', '沙箱对话组织 ID（正整数）', parsePositiveInt)
    .option('--out <file>', '新建 PNG；.html 仅作旧报告兼容（需 --xml），禁止覆盖')
    .option('--snapshot', '只截一帧 PNG，不保留工作台（需 --out FRAME.png）')
    .option('--no-open', '前台运行但不打开浏览器')
    .option('--compare <file>', '旧 .html 模式：上一轮报告')
    .option('--label <text>', '旧 .html 模式：本轮说明')
    .option('--browser-path <file>', '已安装 Chrome/Chromium/Edge 的可执行文件（也可设 QIANWEN_DEVICE_CLI_BROWSER_PATH）')
    .action(async (options: AiuiPreviewCommandOptions) => {
      const mode = chooseAiuiPreviewMode(options, runtime.json);
      if (mode.kind === 'interactive') {
        await withStreamSignal(signal => serveAiuiWorkbench(options, signal, runtime.stderr));
      } else if (mode.kind === 'legacy') {
        const result = await withStreamSignal(signal => previewAiui({ ...options, xml: options.xml!, out: mode.out }, render, signal));
        runtime.emitSuccess(result);
        runtime.stderr(`预览已生成，请双击 HTML 或在浏览器打开：${result.htmlPath}\n`);
      } else {
        const result = await withStreamSignal(signal => captureAiuiPreview(options, mode.kind === 'hosted', signal));
        runtime.emitSuccess(result);
      }
    });
  aiuiCmd
    .command('list <slug>')
    .description('查询 Skill 已入库的屏显模板（templateName 与 dataSource 字段合同事实）。')
    .action(async (slug: string) => {
      await runtime.readResource('uiTemplateFacade', 'listTemplates', { skillSlug: slug });
    });
  aiuiCmd
    .command('save <slug>')
    .description('保存 AIUI 模板（无 templateId 创建，有 ID 修改；需 --yes）。')
    .option('--input <file>', '{name,templateId?,templateXml|dataSourceMock} JSON 文件（传 - 读 stdin）；与 --xml/--data 互斥')
    .option('--name <name>', '模板名称（仅字母、数字、中划线；配合 --xml 或 --data 使用）')
    .option('--xml <file>', '本地 XML 模板文件（免 JSON 转义；与 --input、--data 互斥）')
    .option('--data <file>', '本地 dataSourceMock JSON 文件（传 - 读 stdin；与 --input、--xml 互斥）')
    .option('--template-id <id>', '已有模板 ID（更新时传入；配合 --xml 或 --data 使用）', parsePositiveInt)
    .option('--yes', '确认保存模板', false)
    .action(async (
      slug: string,
      opts: { input?: string; name?: string; xml?: string; data?: string; templateId?: number; yes: boolean },
    ) => {
      requireConfirmation(opts.yes, '保存 AIUI 模板');
      const hasInput = opts.input !== undefined;
      const hasDirect = opts.name !== undefined || opts.xml !== undefined || opts.data !== undefined || opts.templateId !== undefined;
      if (hasInput && hasDirect) {
        throw new InvalidArgumentError('--input 与 --name/--xml/--data/--template-id 互斥，请二选一');
      }
      if (!hasInput && !hasDirect) {
        throw new InvalidArgumentError('请提供 --input <file>，或提供 --name 配合 --xml / --data');
      }
      let input: Record<string, unknown>;
      if (hasInput) {
        input = await readJsonObject(opts.input!);
      } else {
        if (opts.xml !== undefined && opts.data !== undefined) {
          throw new InvalidArgumentError('--xml 与 --data 互斥，单次仅可保存其一');
        }
        if (opts.xml === undefined && opts.data === undefined) {
          throw new InvalidArgumentError('直读模式必须提供 --xml 或 --data 之一');
        }
        if (opts.name === undefined) {
          throw new InvalidArgumentError('直读模式必须提供 --name');
        }
        input = {
          name: opts.name,
          ...(opts.templateId !== undefined ? { templateId: opts.templateId } : {}),
          ...(opts.xml !== undefined
            ? { templateXml: readTextFile(opts.xml) }
            : { dataSourceMock: await readJsonObject(opts.data!) }),
        };
      }
      const params = validateAiuiTemplateSave(slug, input);
      const portal = runtime.portal();
      const saved = await saveAiuiTemplate(portal, params);
      runtime.emitSuccess(saved);
    });
  const validateCmd = skillCmd.command('validate').description('格式校验。');
  validateCmd
    .command('start <slug>')
    .description('触发格式校验（passed 为字符串，失败退出非零）。')
    .action(async (slug: string) => {
      const validation = await startFormatValidation(runtime.portal(), slug);
      if (formatVerdict(validation) === 'failed') {
        throw new PortalError('VALIDATION_FAILED', '格式校验未通过', {
          passed: validation.passed,
          warningCount: validation.warningCount,
          errorCount: validation.errorCount,
          checkItems: validation.checkItems,
        });
      }
      runtime.emitSuccess(validation);
    });
  validateCmd
    .command('status <slug>')
    .description('查询最新格式校验（只读，不自动发布依赖）。')
    .action(async (slug: string) => {
      const validation = await getLatestFormatValidation(runtime.portal(), slug);
      runtime.emitSuccess({ validation, verdict: formatVerdict(validation) });
    });
  const scanCmd = skillCmd.command('scan').description('安全扫描。');
  scanCmd
    .command('start <slug>')
    .description('触发安全扫描（返回触发记录，不承诺已完成）。')
    .action(async (slug: string) => {
      const records = await startSecurityScan(runtime.portal(), slug);
      if (scanVerdict(records as unknown as SecurityScan[]) === 'failed') {
        throw new PortalError('SCAN_FAILED', '安全扫描触发失败', records);
      }
      runtime.emitSuccess(records);
    });
  scanCmd
    .command('status <slug>')
    .description('查询最新安全扫描记录与判定。')
    .action(async (slug: string) => {
      const records = await getLatestSecurityScan(runtime.portal(), slug);
      runtime.emitSuccess({ records, verdict: scanVerdict(records) });
    });
  const privacyCmd = skillCmd.command('privacy').description('敏感权限检测。');
  privacyCmd
    .command('detect <slug>')
    .description('同步检测敏感权限（会更新服务端 privacyDraft，发布前须重新检测）。')
    .action(async (slug: string) => {
      const result = await detectSkillPrivacy(runtime.portal(), slug);
      runtime.emitSuccess(result);
    });
  const toolsCmd = skillCmd.command('tools').description('Skill 引用的工具依赖。');
  toolsCmd
    .command('list')
    .description('查询可选工具候选（按插件归组）。')
    .option('--keyword <keyword>', '关键词')
    .action(async (opts: { keyword?: string }) => {
      const result = await listToolsForSkill(runtime.portal(), opts.keyword ? { keyword: opts.keyword } : undefined);
      runtime.emitSuccess(result);
    });
  toolsCmd
    .command('refresh <slug>')
    .description('刷新引用工具版本（需显式 --yes，可能写回工作区文件）。')
    .option('--yes', '确认执行刷新', false)
    .action(async (slug: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '刷新工具版本');
      const result = await refreshSkillToolVersions(runtime.portal(), slug);
      if (result.changed === true) {
        runtime.stderr('提示：工作区文件已更新，请重新读取文件并重新校验。\n');
      }
      runtime.emitSuccess(result);
    });
  toolsCmd
    .command('publish <slug>')
    .description('发布显式选择的引用插件并锁定版本（需 --input 与 --yes）。')
    .requiredOption('--input <file>', '{pluginCodes:[...],comment?} JSON 文件')
    .option('--yes', '确认执行依赖发布', false)
    .action(async (slug: string, opts: { input: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '发布引用插件');
      const input = await readJsonObject(opts.input);
      const result = await publishSkillReferencedPlugins(
        runtime.portal(),
        slug,
        input.pluginCodes as string[],
        typeof input.comment === 'string' ? input.comment : undefined,
      );
      if (result.changed === true) {
        runtime.stderr('提示：工作区文件已更新，请重新读取文件并重新校验。\n');
      }
      runtime.emitSuccess(result);
    });
  const skillVersionCmd = skillCmd.command('version').description('Skill 版本查询（创建/恢复已交回平台）。');
  skillVersionCmd
    .command('create <slug>')
    .description('已交回平台：请在平台创建候选版本。')
    .action(async (slug: string) => {
      rejectPlatformOnly(slug, '创建候选版本');
    });
  skillVersionCmd
    .command('list <slug>')
    .description('分页查询 Skill 版本。')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量（1-100）', parsePositiveInt)
    .action(async (slug: string, opts: { page: number; pageSize?: number }) => {
      const page = await listSkillVersions(runtime.portal(), slug, opts.page, opts.pageSize);
      runtime.emitSuccess(page);
    });
  skillVersionCmd
    .command('restore <slug>')
    .description('已交回平台：请在平台把历史版本写回工作区。')
    .action(async (slug: string) => {
      rejectPlatformOnly(slug, '恢复历史版本到工作区');
    });
  skillCmd
    .command('publish <slug>')
    .description('已交回平台：请在平台提交版本审核。')
    .action(async (slug: string) => {
      rejectPlatformOnly(slug, '提交版本审核');
    });
  const approvalCmd = skillCmd.command('approval').description('版本审批（已交回平台）。');
  approvalCmd
    .command('cancel <slug>')
    .description('已交回平台：请在平台取消版本审批。')
    .action(async (slug: string) => {
      rejectPlatformOnly(slug, '取消版本审批');
    });
  skillCmd
    .command('offline <slug>')
    .description('已交回平台：请在平台提交下架申请。')
    .action(async (slug: string) => {
      rejectPlatformOnly(slug, '提交下架申请');
    });
};