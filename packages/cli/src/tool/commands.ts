/**
 * 工具命令注册：查询、创建、保存、启停、删除、枚举选项与智能映射
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { parsePositiveInt, readJsonObject, requireConfirmation, type RegisterCommands } from '../command-runtime.js';
import { summarizePage, summarizeParameter, summarizeTool } from '../resources.js';
import {
  createOpenApiTool,
  deleteTool,
  listContextFieldEnumByTool,
  listGopShortcutOptions,
  saveToolBaseInfo,
  saveToolRequestParams,
  saveToolResponseParams,
  setToolEnableStatus,
  toolParamIntelligentMap,
} from './configure.js';
import { executeTool } from './execute.js';
import { previewMcpTools, syncMcpTools, type McpSelection } from './mcp-sync.js';

export const registerToolCommands: RegisterCommands = (program, runtime) => {
  const toolCmd = program.command('tool').description('插件中的工具。');
  toolCmd
    .command('list <pluginCode>')
    .description('按插件查询工具。')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量', parsePositiveInt)
    .option('--keyword <keyword>', '关键词')
    .action(async (pluginCode: string, opts: { page: number; pageSize?: number; keyword?: string }) => {
      await runtime.readResource(
        'toolFacade',
        'listTools',
        { pluginCode, pageStart: opts.page, pageSize: opts.pageSize, keyword: opts.keyword },
        data => summarizePage(data, summarizeTool),
      );
    });
  toolCmd
    .command('get <unionCode>')
    .description('按 unionCode 查询工具详情。')
    .action(async (unionCode: string) => {
      await runtime.readResource('toolFacade', 'getToolDetail', { unionCode }, summarizeTool);
    });
  toolCmd
    .command('create')
    .description('在插件下创建 OpenAPI 工具。')
    .requiredOption('--input <file>', '工具配置 JSON 文件')
    .action(async (opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      const created = await createOpenApiTool(runtime.portal(), input);
      runtime.emitSuccess(summarizeTool(created));
    });
  toolCmd
    .command('update [code]')
    .description('保存工具基础信息（unionCode/name/description/openApi）。')
    .requiredOption('--input <file>', '基础信息 JSON 文件')
    .action(async (code: string | undefined, opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      if (code !== undefined) {
        if (input.unionCode !== undefined && input.unionCode !== code) {
          throw new InvalidArgumentError('位置参数 code 与输入文件 unionCode 不一致');
        }
        input.unionCode = code;
      }
      const saved = await saveToolBaseInfo(runtime.portal(), input);
      runtime.emitSuccess(summarizeTool(saved));
    });
  toolCmd
    .command('request-params <code>')
    .description('保存工具请求参数（原样发送，不包装枚举）。')
    .requiredOption('--input <file>', '{requestParameters:[...]} JSON 文件')
    .action(async (code: string, opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      const saved = await saveToolRequestParams(runtime.portal(), {
        unionCode: code,
        requestParameters: input.requestParameters,
      });
      runtime.emitSuccess(summarizeTool(saved));
    });
  toolCmd
    .command('response-params <code>')
    .description('保存工具响应参数（responseParameter 单对象）。')
    .requiredOption('--input <file>', '{responseParameter:{...}} JSON 文件')
    .action(async (code: string, opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      const saved = await saveToolResponseParams(runtime.portal(), {
        unionCode: code,
        responseParameter: input.responseParameter,
      });
      runtime.emitSuccess(summarizeTool(saved));
    });
  toolCmd
    .command('enable <code>')
    .description('启用工具（需显式 --yes）。')
    .option('--yes', '确认执行', false)
    .action(async (code: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '启用工具');
      await setToolEnableStatus(runtime.portal(), code, true);
      runtime.emitSuccess({ unionCode: code, enabled: true });
    });
  toolCmd
    .command('disable <code>')
    .description('禁用工具（需显式 --yes）。')
    .option('--yes', '确认执行', false)
    .action(async (code: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '禁用工具');
      await setToolEnableStatus(runtime.portal(), code, false);
      runtime.emitSuccess({ unionCode: code, enabled: false });
    });
  toolCmd
    .command('delete <code>')
    .description('删除工具（需显式 --yes）。')
    .option('--yes', '确认执行删除', false)
    .action(async (code: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '删除工具');
      await deleteTool(runtime.portal(), code);
      runtime.emitSuccess({ deleted: true, unionCode: code });
    });
  toolCmd
    .command('call <code>')
    .description('调试执行工具（可能触发第三方写业务，非 dry-run）。')
    .requiredOption('--input <file>', '{params?,context?} JSON 文件')
    .action(async (code: string, opts: { input: string }) => {
      const input = await readJsonObject(opts.input);
      const result = await executeTool(runtime.portal(), {
        unionCode: code,
        params: input.params as Record<string, unknown> | undefined,
        context: input.context as Record<string, string> | undefined,
      });
      runtime.emitSuccess({ unionCode: code, success: result.success });
    });
  const mcpCmd = toolCmd.command('mcp').description('MCP 远端工具差异预览与选择性同步。');
  mcpCmd
    .command('preview <pluginCode>')
    .description('预览远端 MCP 工具差异（只读，不写入）。')
    .option('--input <file>', '可选 {oauthProbeToken} JSON 文件（敏感 token 不走命令参数）')
    .action(async (pluginCode: string, opts: { input?: string }) => {
      const input = opts.input ? await readJsonObject(opts.input) : {};
      const preview = await previewMcpTools(runtime.portal(), pluginCode, {
        oauthProbeToken: typeof input.oauthProbeToken === 'string' ? input.oauthProbeToken : undefined,
      });
      runtime.emitSuccess(preview);
    });
  mcpCmd
    .command('sync <pluginCode>')
    .description('同步明确勾选的 MCP 工具（需显式 --yes，不自动发布）。')
    .requiredOption('--input <file>', '{tools:[{code,changeType}],oauthProbeToken?} JSON 文件')
    .option('--yes', '确认执行同步', false)
    .action(async (pluginCode: string, opts: { input: string; yes: boolean }) => {
      requireConfirmation(opts.yes, '同步 MCP 工具');
      const input = await readJsonObject(opts.input);
      if (!Array.isArray(input.tools)) {
        throw new InvalidArgumentError('输入文件必须包含 tools 数组');
      }
      const selections = input.tools as McpSelection[];
      if (selections.some(item => item.changeType === 'UNCHANGED')) {
        runtime.stderr('提示：UNCHANGED 项服务端按 UPDATE 处理，会改变草稿，可能需要重新调试。\n');
      }
      const synced = await syncMcpTools(runtime.portal(), pluginCode, selections, {
        oauthProbeToken: typeof input.oauthProbeToken === 'string' ? input.oauthProbeToken : undefined,
      });
      runtime.emitSuccess(synced.map(tool => summarizeTool(tool)));
    });
  toolCmd
    .command('context-options [code]')
    .description('查询上下文字段选项（按工具下发可用档位）。')
    .action(async (code?: string) => {
      const options = await listContextFieldEnumByTool(runtime.portal(), code);
      runtime.emitSuccess(options);
    });
  toolCmd
    .command('shortcut-options')
    .description('查询内置语法糖选项。')
    .action(async () => {
      const options = await listGopShortcutOptions(runtime.portal());
      runtime.emitSuccess(options);
    });
  toolCmd
    .command('param-map <code>')
    .description('工具入参智能映射（需显式 --yes）。')
    .option('--yes', '确认执行', false)
    .action(async (code: string, opts: { yes: boolean }) => {
      requireConfirmation(opts.yes, '智能映射');
      const mapped = await toolParamIntelligentMap(runtime.portal(), code);
      const list = Array.isArray(mapped) ? mapped : [];
      runtime.emitSuccess(list.map(parameter => summarizeParameter(parameter)));
    });
};