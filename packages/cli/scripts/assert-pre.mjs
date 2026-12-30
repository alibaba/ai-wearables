/**
 * 预发通道产物守卫：只允许预发环境产物走预发发布
 * @date 2026-12-18
 */
import { readFileSync } from 'node:fs';

const configPath = process.argv[2] ?? new URL('../dist/portal-config.json', import.meta.url);
const { env } = JSON.parse(readFileSync(configPath, 'utf8'));
if (env !== 'pre') {
  console.error(`错误: 预发通道要求产物环境为 pre，实际 ${env}，禁止发布`);
  process.exit(1);
}