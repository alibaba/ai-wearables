#!/usr/bin/env node
/**
 * CLI 可执行入口
 * @date 2026-11-24
 */
import { runCli } from './cli.js';
import { flushTelemetry } from './telemetry/index.js';

runCli(process.argv.slice(2)).then(
  async exitCode => {
    process.exitCode = exitCode; // 先锁退出码，flush 绝不改变退出语义
    await flushTelemetry(1000);
  },
  async err => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
    await flushTelemetry(1000);
  },
);
