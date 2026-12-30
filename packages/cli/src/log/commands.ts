/**
 * 设备会话日志命令注册：提交、状态、等待（显式 taskId 与 condition）
 * @date 2026-11-25
 */
import { parsePositiveInt, readJsonObject, writePrivateJson, type RegisterCommands } from '../command-runtime.js';
import { PortalError } from '../client.js';
import {
  getSessionDetail,
  queryHistoryTask,
  submitHistoryTask,
  validateCondition,
  waitHistoryTask,
} from './history.js';

export const registerLogCommands: RegisterCommands = (program, runtime) => {
  const logCmd = program.command('log').description('设备会话运行日志查询。');
  logCmd
    .command('submit')
    .description('提交日志查询任务（返回 taskId，不代表完成）。')
    .requiredOption('--input <file>', 'condition JSON（uuid/startTime/endTime 必填）')
    .action(async (opts: { input: string }) => {
      const condition = validateCondition(await readJsonObject(opts.input));
      const submitted = await submitHistoryTask(runtime.portal(), condition);
      runtime.emitSuccess(submitted);
    });
  logCmd
    .command('status <taskId>')
    .description('查询任务状态与当前页（进行中也是成功查询）。')
    .requiredOption('--input <file>', '原 condition JSON 文件')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量', parsePositiveInt, 20)
    .action(async (taskId: string, opts: { input: string; page: number; pageSize: number }) => {
      const condition = validateCondition(await readJsonObject(opts.input));
      const task = await queryHistoryTask(runtime.portal(), taskId, condition, opts.page, opts.pageSize, true);
      runtime.emitSuccess(task);
    });
  logCmd
    .command('wait <taskId>')
    .description('等待任务终态（每秒至多查询一次，默认总超时 60 秒）。')
    .requiredOption('--input <file>', '原 condition JSON 文件')
    .option('--page <page>', '页码', parsePositiveInt, 1)
    .option('--page-size <pageSize>', '每页数量', parsePositiveInt, 20)
    .option('--timeout-seconds <seconds>', '总超时秒数', parsePositiveInt, 60)
    .action(async (taskId: string, opts: { input: string; page: number; pageSize: number; timeoutSeconds: number }) => {
      const condition = validateCondition(await readJsonObject(opts.input));
      const task = await waitHistoryTask(runtime.portal(), taskId, condition, opts.page, opts.pageSize, true, {
        timeoutSeconds: opts.timeoutSeconds,
      });
      runtime.emitSuccess(task);
    });
  logCmd
    .command('detail <traceId>')
    .description('查询链路详情（需显式 --task-id；不存在/无权返回 null）。')
    .requiredOption('--task-id <taskId>', '日志查询任务 ID')
    .action(async (traceId: string, opts: { taskId: string }) => {
      const detail = await getSessionDetail(runtime.portal(), traceId, opts.taskId);
      runtime.emitSuccess(detail);
    });
  logCmd
    .command('export <traceId>')
    .description('导出链路详情到本地新文件（含用户问题/回复等敏感内容，0600，不覆盖）。')
    .requiredOption('--task-id <taskId>', '日志查询任务 ID')
    .requiredOption('--out <file>', '本地输出文件路径（父目录须存在）')
    .action(async (traceId: string, opts: { taskId: string; out: string }) => {
      const detail = await getSessionDetail(runtime.portal(), traceId, opts.taskId);
      if (detail === null) {
        throw new PortalError('NOT_FOUND_OR_DENIED', '链路不存在或当前身份无权访问');
      }
      writePrivateJson(opts.out, detail);
      runtime.emitSuccess({ traceId, output: opts.out, exported: true });
    });
};