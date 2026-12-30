/**
 * 沙箱调试命令注册：多轮聊天与工具直调（可能产生外部副作用，非 dry-run）
 * @date 2026-11-25
 */
import { InvalidArgumentError } from 'commander';

import { parsePositiveInt, readJsonObject, withStreamSignal, type RegisterCommands } from '../command-runtime.js';
import { consumeSandbox, streamSandboxChat, streamSandboxDirect } from './sandbox.js';

export const registerDebugCommands: RegisterCommands = (program, runtime) => {
  const debugCmd = program.command('debug').description('沙箱调试（可能触发设备指令与外部副作用）。');
  debugCmd
    .command('chat <slug>')
    .description('沙箱多轮聊天（SSE，完成事件才算成功）。')
    .requiredOption('--query <query>', '用户提示词')
    .option('--session-id <sessionId>', '续传会话 ID（数字）', parsePositiveInt)
    .option('--context <file>', 'requestContext JSON 文件（值均为字符串）')
    .action(async (slug: string, opts: { query: string; sessionId?: number; context?: string }) => {
      const context = opts.context ? await readJsonObject(opts.context) : undefined;
      const portal = runtime.portal();
      const result = await withStreamSignal(async signal => {
        const events = streamSandboxChat(portal, {
          slug,
          query: opts.query,
          sessionId: opts.sessionId,
          requestContext: context as Record<string, string> | undefined,
        }, { signal });
        return consumeSandbox(events, data => runtime.emitEvent(data), { signal });
      });
      runtime.emitSuccess(result);
    });
  debugCmd
    .command('invoke <toolCode>')
    .description('网关事件直调工具（SSE，不经过模型对话）。')
    .requiredOption('--input <file>', 'params JSON 对象文件')
    .option('--slug <slug>', 'skillSlug 请求头（屏显模板渲染需要）')
    .option('--device-id <deviceId>', '显式指定的设备 uuid')
    .action(async (toolCode: string, opts: { input: string; slug?: string; deviceId?: string }) => {
      const params = await readJsonObject(opts.input);
      if (opts.slug !== undefined && !opts.slug.trim()) {
        throw new InvalidArgumentError('slug 不能为空');
      }
      const portal = runtime.portal();
      const result = await withStreamSignal(async signal => {
        const events = streamSandboxDirect(portal, {
          toolCode,
          params,
          deviceId: opts.deviceId,
          slug: opts.slug,
        }, { signal });
        return consumeSandbox(events, data => runtime.emitEvent(data), { signal });
      });
      runtime.emitSuccess(result);
    });
};