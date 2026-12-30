/**
 * 打包前按发布通道构建并校验产物环境；默认正式通道，预发须显式开启
 * @date 2026-12-18
 */
import { execFileSync } from 'node:child_process';

const channel = process.env.QIANWEN_DEVICE_CLI_RELEASE_CHANNEL === 'pre' ? 'pre' : 'prod';

execFileSync(process.execPath, ['scripts/build.mjs', channel], { stdio: 'inherit' });
execFileSync(process.execPath, [`scripts/assert-${channel}.mjs`], { stdio: 'inherit' });

if (channel === 'pre') {
  console.error('警告: 正在打包预发产物，安装后 CLI 将指向预发环境');
}