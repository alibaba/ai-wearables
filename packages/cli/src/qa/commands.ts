/**
 * 互动答疑命令注册：向平台答疑机器人提问（非 Skill 创作与沙箱调试）
 * @date 2026-11-27
 */
import { withStreamSignal, type RegisterCommands } from '../command-runtime.js';
import { consumeQaAnswer, streamQaQuery, validateQaQuery } from './robot.js';

export const registerQaCommands: RegisterCommands = (program, runtime) => {
  const qaCmd = program.command('qa').description('开放平台互动答疑（平台使用问题，非 Skill 创作与沙箱调试）。');
  qaCmd
    .command('ask <query>')
    .description('向平台答疑机器人提问（SSE，完成事件才算成功）。')
    .action(async (query: string) => {
      const text = validateQaQuery(query);
      const portal = runtime.portal();
      const result = await withStreamSignal(async signal => {
        const events = streamQaQuery(portal, text, { signal });
        return consumeQaAnswer(events, data => runtime.emitEvent(data), { signal });
      });
      runtime.emitSuccess(result);
    });
};