/**
 * 发布产物环境守卫：只允许正式环境产物进入 npm 包
 * @date 2026-11-27
 */
import { readFileSync } from 'node:fs';

const configPath = process.argv[2] ?? new URL('../dist/portal-config.json', import.meta.url);
const { env } = JSON.parse(readFileSync(configPath, 'utf8'));
if (env !== 'prod') {
  console.error(`错误: 产物环境为 ${env}，禁止发布`);
  process.exit(1);
}