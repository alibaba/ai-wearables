/**
 * 构建产物的目标环境配置
 * @date 2026-11-24
 */
import { readFileSync } from 'node:fs';

import type { PortalEnv } from './auth/credentials.js';

const configUrl = new URL('./portal-config.json', import.meta.url);
const configText = readFileSync(configUrl, 'utf8');

export const buildConfig: {
  env: PortalEnv;
  origin: string;
  packageName: string;
  commandName: string;
  version: string;
  registry: string;
  /** package.json engines.node 的构建期快照，形如 >=18.17.0 */
  nodeEngine: string;
  /** AEM 应用 pid（pre/prod 共用 sP27ie，QIANWEN_DEVICE_CLI_AEM_PID 构建期覆盖）；空串时远端直报跳过 */
  aemPid: string;
  /** 仅 --test 构建写入 false：测试产物默认关闭埋点，防止单测污染真实 home 目录 */
  telemetry?: boolean;
} = JSON.parse(configText);
export const CLI_NAME = buildConfig.commandName;
export const CLI_VERSION = buildConfig.version;
