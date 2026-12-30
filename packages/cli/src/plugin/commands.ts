/**
 * 插件命令注册：查询、保存、导入、复制、删除预检与删除
 * @date 2026-11-25
 */
import { parsePositiveInt, readJsonObject, requireConfirmation, type RegisterCommands } from '../command-runtime.js';
import { summarizePage, summarizePlugin } from '../resources.js';
import {
  checkPluginDelete,
  copyPlugin,
  deletePlugin,
  importPluginsByJson,
  queryCustomAgentEnabled,
  savePlugin,
} from './manage.js';
import { getPluginVersionDetail, listPluginVersions, publishPlugin, restorePluginDraft } from './versions.js';

export const registerPluginCommands: RegisterCommands = (program, runtime) => {
  const pluginCmd = program.command('plugin').description('开发者插件。');
  pluginCmd
    .command('list')
    .description('分页查询插件。')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量', parsePositiveInt)
    .option('--keyword <keyword>', '关键词')
    .action(async (opts: { page: number; pageSize?: number; keyword?: string }) => {
      await runtime.readResource(
        'pluginFacade',
        'listPlugins',
        { pageStart: opts.page, pageSize: opts.pageSize, keyword: opts.keyword },
        data => summarizePage(data, summarizePlugin),
      );
    });
  pluginCmd
    .command('get <pluginCode>')
    .description('查看插件详情。')
    .action(async (pluginCode: string) => {
      await runtime.readResource('pluginFacade', 'getPluginDetail', { pluginCode }, summarizePlugin);
    });
  pluginCmd
    .command('save')
    .description('保存插件（需显式 --yes；输入含 pluginCode 则更新，否则创建）。')
    .requiredOption('--input <file>', '插件配置 JSON 文件')
    .option('--yes', '确认保存插件', false)
    .action(async (opts: { input: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '保存插件');
      const input = await readJsonObject(opts.input);
      const saved = await savePlugin(runtime.portal(), input);
      runtime.emitSuccess(summarizePlugin(saved));
    });
  pluginCmd
    .command('import')
    .description('按 JSON 批量导入插件。')
    .requiredOption('--input <file>', '{type,jsonConfig} JSON 文件')
    .action(async (opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      const result = await importPluginsByJson(runtime.portal(), input);
      runtime.emitSuccess(result);
    });
  pluginCmd
    .command('copy <code>')
    .description('复制插件为草稿副本。')
    .requiredOption('--name <name>', '副本插件名称')
    .option('--input <file>', '可选覆盖字段 JSON（description/icon/baseUrl/authInfo/config）')
    .action(async (code: string, opts: { name: string; input?: string }) => {
      const overrides = opts.input ? await readJsonObject(opts.input) : {};
      const copied = await copyPlugin(runtime.portal(), {
        ...overrides,
        sourcePluginCode: code,
        name: opts.name,
      });
      runtime.emitSuccess(summarizePlugin(copied));
    });
  pluginCmd
    .command('delete-check <code>')
    .description('删除预检：查看插件是否被线上 Skill 引用。')
    .action(async (code: string) => {
      const preview = await checkPluginDelete(runtime.portal(), code);
      runtime.emitSuccess(preview);
    });
  pluginCmd
    .command('delete <code>')
    .description('删除插件（先预检，需显式 --yes）。')
    .option('--yes', '确认执行删除', false)
    .action(async (code: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '删除插件');
      await deletePlugin(runtime.portal(), code);
      runtime.emitSuccess({ deleted: true, pluginCode: code });
    });
  const versionCmd = pluginCmd.command('version').description('插件历史版本。');
  versionCmd
    .command('list <code>')
    .description('分页查询插件历史版本（按发布时间倒序）。')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量（1-100）', parsePositiveInt)
    .action(async (code: string, opts: { page: number; pageSize?: number }) => {
      const page = await listPluginVersions(runtime.portal(), code, opts.page, opts.pageSize);
      runtime.emitSuccess(page);
    });
  versionCmd
    .command('get <code>')
    .description('查看历史版本冻结快照（摘要脱敏）。')
    .requiredOption('--id <versionId>', '版本记录 ID（数值）', parsePositiveInt)
    .action(async (code: string, opts: { id: number }) => {
      const detail = await getPluginVersionDetail(runtime.portal(), code, opts.id);
      runtime.emitSuccess(detail);
    });
  versionCmd
    .command('restore <code>')
    .description('把历史版本写回草稿（需显式 --yes，不改线上版本、不发布）。')
    .requiredOption('--id <versionId>', '版本记录 ID（数值）', parsePositiveInt)
    .option('--yes', '确认执行恢复', false)
    .action(async (code: string, opts: { id: number; yes: boolean }) => {
      requireConfirmation(opts.yes, '恢复插件草稿');
      await restorePluginDraft(runtime.portal(), code, opts.id);
      runtime.emitSuccess({ draftRestored: true, onlineChanged: false });
    });
  pluginCmd
    .command('publish <code>')
    .description('基于草稿发布插件新版本（需显式 --yes）。')
    .option('--comment <comment>', '发布说明（不超过 200 字符）')
    .option('--yes', '确认执行发布', false)
    .action(async (code: string, opts: { comment?: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '发布插件');
      await publishPlugin(runtime.portal(), code, opts.comment);
      runtime.emitSuccess({ published: true, version: null });
    });
  pluginCmd
    .command('agent-enabled')
    .description('查询自定义 Agent 灰度能力开关。')
    .action(async () => {
      const enabled = await queryCustomAgentEnabled(runtime.portal());
      runtime.emitSuccess(enabled);
    });
};