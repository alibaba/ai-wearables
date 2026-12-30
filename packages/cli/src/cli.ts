/**
 * 千问 AI 硬件开放平台 CLI 命令定义与统一输出层
 * @date 2026-11-24
 */
import { Command, CommanderError } from 'commander';

import { clearSavedTicket, resolveCurrentTicket, type CredentialInspection, type PortalEnv } from './auth/credentials.js';
import { loginWithPkce } from './auth/login-flow.js';
import { PortalClient, PortalError, type PortalApi, type PortalGateway, type PortalIdentitySummary } from './client.js';
import { buildConfig, CLI_NAME, CLI_VERSION } from './build-config.js';
import { createCommandRuntime } from './command-runtime.js';
import { registerDebugCommands } from './debug/commands.js';
import { registerDeviceCommands } from './device/commands.js';
import { formatDoctorSummary, runDoctor } from './doctor.js';
import { registerLogCommands } from './log/commands.js';
import { registerPluginCommands } from './plugin/commands.js';
import { registerQaCommands } from './qa/commands.js';
import { registerSkillCommands } from './skill/commands.js';
import { registerToolCommands } from './tool/commands.js';
import { buildUpgradeInfo, fetchLatestVersionFromRegistry } from './upgrade.js';
import { createTelemetry, clearAccountUid, type Telemetry } from './telemetry/index.js';
import { commandPath, type CommandOutcome } from './telemetry/event.js';
import type { AiuiReadiness } from './aiui/readiness.js';
import type { AiuiRenderer } from './aiui/renderer.js';

export interface LogoutResult {
  loggedOut: true;
  cleared: boolean;
  envVarActive: boolean;
}

export interface CliDependencies {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  createPortal: (origin: string, env: PortalEnv) => PortalGateway;
  createApi: (origin: string, env: PortalEnv) => PortalApi;
  login: (
    origin: string,
    env: PortalEnv,
    options: { stderr: (text: string) => void },
  ) => Promise<PortalIdentitySummary>;
  logout: (env: PortalEnv) => LogoutResult;
  fetchLatestVersion?: () => Promise<string>;
  renderAiui?: AiuiRenderer;
  inspectCredentials?: (env: PortalEnv) => CredentialInspection;
  inspectAiui?: () => Promise<AiuiReadiness>;
  telemetry: Telemetry;
}

function buildPayload(fields: Record<string, unknown>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      payload[key] = value;
    }
  }
  return payload;
}

export async function runCli(
  argv: string[],
  customDeps: Partial<CliDependencies> = {},
): Promise<number> {
  const deps: CliDependencies = {
    stdout: text => process.stdout.write(text),
    stderr: text => process.stderr.write(text),
    createPortal: (origin, env) => new PortalClient(origin, resolveCurrentTicket(env) || ''),
    createApi: (origin, env) => new PortalClient(origin, resolveCurrentTicket(env) || ''),
    login: (origin, env, options) => loginWithPkce(origin, env, options),
    logout: env => ({
      loggedOut: true,
      cleared: clearSavedTicket(env),
      envVarActive: Boolean(process.env.QIANWEN_DEVICE_CLI_QWEN_TICKET),
    }),
    telemetry: createTelemetry(),
    ...customDeps,
  };

  const terminatorIndex = argv.indexOf('--');
  const optionTokens = terminatorIndex === -1 ? argv : argv.slice(0, terminatorIndex);
  const jsonRequested = optionTokens.includes('--json');
  let commanderWroteErr = false;
  const program = new Command();

  program
    .name(CLI_NAME)
    .description('千问 AI 硬件开放平台开发者 CLI：管理登录、Skill 与 AIUI 预览、插件与工具、沙箱调试、设备、真机日志与平台答疑。')
    .version(CLI_VERSION, '-V, --cli-version', '输出 CLI 版本号。')
    .option('--json', '以 JSON 返回业务结果。', false)
    .exitOverride()
    .configureOutput({
      writeOut: text => deps.stdout(text),
      writeErr: text => {
        if (!jsonRequested) {
          commanderWroteErr = true;
          deps.stderr(text);
        }
      },
    });

  // 埋点采集：preAction 只对进入 action 的命令触发；原始 opts 交由 event.ts 白名单过滤（preview.mode 派生枚举）
  program.hook('preAction', (_thisCommand, actionCommand) => {
    deps.telemetry.startCommand(commandPath(actionCommand), { ...program.opts(), ...actionCommand.opts() });
  });

  const emitSuccess = (data: unknown) => {
    const opts = program.opts<{ json: boolean }>();
    if (opts.json) {
      deps.stdout(`${JSON.stringify({ success: true, data })}\n`);
    } else {
      deps.stdout(`${JSON.stringify(data, null, 2)}\n`);
    }
  };

  const readResource = async (
    service: string,
    operation: string,
    fields: Record<string, unknown>,
    summarize?: (data: unknown) => unknown,
  ) => {
    const { env, origin } = buildConfig;
    const portal = deps.createPortal(origin, env);
    const result = await portal.query(service, operation, buildPayload(fields));
    emitSuccess(summarize ? summarize(result) : result);
  };

  const runtime = createCommandRuntime({
    createApi: () => deps.createApi(buildConfig.origin, buildConfig.env),
    readResource,
    emitSuccess,
    stdout: deps.stdout,
    stderr: deps.stderr,
    json: jsonRequested,
  });

  // auth
  const authCmd = program.command('auth').description('开发者登录状态。');
  authCmd
    .command('login')
    .description('通过系统浏览器和 PKCE 完成千问登录。')
    .action(async () => {
      const { env, origin } = buildConfig;
      const identity = await deps.login(origin, env, { stderr: deps.stderr });
      emitSuccess(identity);
    });
  authCmd
    .command('status')
    .description('查询当前身份摘要。')
    .action(async () => {
      const { env, origin } = buildConfig;
      const portal = deps.createPortal(origin, env);
      const identity = await portal.identity();
      emitSuccess(identity);
    });
  authCmd
    .command('logout')
    .description('清除当前环境已保存的本机凭据（不影响浏览器登录态）。')
    .action(() => {
      clearAccountUid(); // 排空内存 uid，防同进程后续误归因
      const { env } = buildConfig;
      const result = deps.logout(env);
      if (result.envVarActive && !jsonRequested) {
        deps.stderr('提示：当前终端仍设置了 QIANWEN_DEVICE_CLI_QWEN_TICKET 环境变量，如需彻底清除请执行 unset QIANWEN_DEVICE_CLI_QWEN_TICKET。\n');
      }
      emitSuccess(result);
    });

  // upgrade（只读检测，auth 同款内联注册；不执行安装、无需登录）
  program
    .command('upgrade')
    .description('检测 npm 最新版本（只读，不执行安装）。')
    .action(async () => {
      try {
        const fetchLatest = deps.fetchLatestVersion ?? fetchLatestVersionFromRegistry;
        const latest = await fetchLatest();
        emitSuccess(buildUpgradeInfo(buildConfig.version, latest));
      } catch (err: unknown) {
        if (err instanceof PortalError && err.code === 'UPGRADE_CHECK_FAILED') {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new PortalError('UPGRADE_CHECK_FAILED', `检测最新版本失败：${message}`);
      }
    });

  // doctor（只读自检，auth/upgrade 同款内联注册；不安装、不写文件、不启动浏览器）
  program
    .command('doctor')
    .description('只读自检本机环境：版本与目标环境、Node、凭据与登录态、AIUI 预览器、安装与可升级状态。')
    .option('--offline', '跳过联网检查（门户身份与最新版本）', false)
    .action(async (options: { offline: boolean }) => {
      const fetchLatest = deps.fetchLatestVersion ?? fetchLatestVersionFromRegistry;
      const report = await runDoctor({
        env: buildConfig.env,
        origin: buildConfig.origin,
        current: buildConfig.version,
        nodeRequirement: buildConfig.nodeEngine,
        offline: options.offline,
        createPortal: customDeps.createPortal ?? ((origin, env) => {
          const ticket = resolveCurrentTicket(env, undefined, true);
          return new PortalClient(origin, ticket || '');
        }),
        fetchLatestVersion: fetchLatest,
        credentials: deps.inspectCredentials,
        aiui: deps.inspectAiui,
      });
      emitSuccess(report);
      if (!jsonRequested) {
        deps.stderr(formatDoctorSummary(report));
      }
    });

  // skill
  registerSkillCommands(program, runtime, deps.renderAiui);

  // plugin
  registerPluginCommands(program, runtime);

  // tool
  registerToolCommands(program, runtime);

  // debug
  registerDebugCommands(program, runtime);

  // log
  registerLogCommands(program, runtime);

  // device
  registerDeviceCommands(program, runtime);

  // qa
  registerQaCommands(program, runtime);

  let exitCode = 0;
  let outcome: CommandOutcome = { exitCode: 0 };
  try {
    if (argv.length === 0) {
      deps.stdout(program.helpInformation());
      return 0;
    }
    await program.parseAsync(argv, { from: 'user' });
  } catch (err: unknown) {
    if (err instanceof CommanderError) {
      if (err.code === 'commander.helpDisplayed' || err.code === 'commander.version') {
        return 0;
      }
      if (jsonRequested) {
        deps.stdout(`${JSON.stringify({ success: false, error: { code: 'USAGE_ERROR', message: err.message } })}\n`);
      } else if (!commanderWroteErr) {
        deps.stderr(`${err.message}\n`);
      }
      exitCode = 2;
      outcome = { exitCode: 2 };
    } else if (err instanceof PortalError) {
      if (jsonRequested) {
        const error: Record<string, unknown> = { code: err.code, message: err.message };
        if (err.details !== undefined) {
          error.details = err.details;
        }
        deps.stdout(`${JSON.stringify({ success: false, error })}\n`);
      } else {
        deps.stderr(`错误 [${err.code}]：${err.message}\n`);
        if (err.details !== undefined) {
          deps.stderr(`${JSON.stringify(err.details, null, 2)}\n`);
        }
      }
      exitCode = 1;
      const details = err.details as { status?: number; traceId?: string } | undefined;
      outcome = {
        exitCode: 1, errorCode: err.code,
        ...(details?.status !== undefined ? { httpStatus: details.status } : {}),
        ...(details?.traceId ? { traceId: details.traceId } : {}),
      };
    } else {
      const message = err instanceof Error ? err.message : String(err);
      if (jsonRequested) {
        deps.stdout(`${JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message } })}\n`);
      } else {
        deps.stderr(`错误 [INTERNAL_ERROR]：${message}\n`);
      }
      exitCode = 1;
      outcome = { exitCode: 1, errorCode: 'INTERNAL_ERROR' };
    }
  }
  deps.telemetry.finishCommand(outcome); // 用法错误/help 时 pending 为空，天然无事件
  return exitCode;
}
