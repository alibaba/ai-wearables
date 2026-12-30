/**
 * AIUI 本地预览器只读就绪探测：Waft-Lite 内核资源与本机浏览器候选（不启动浏览器、不建服务、不写文件）
 * @date 2026-12-03
 */
import fs from 'node:fs';

import { isExecutableFile, resolveBrowserLaunchTargets, type BrowserLaunchTarget } from './browser.js';
import { readAiuiEngineMetadata } from './renderer.js';
import { resolveWaftAssetPath, WAFT_ASSET_SPECS } from './waft-assets.js';

export interface AiuiEngineReadiness {
  ready: boolean;
  version?: string;
  wasmSha256?: string;
  problem?: string;
}

export interface AiuiBrowserReadiness {
  status: 'ok' | 'warn' | 'missing';
  source: 'env' | 'system' | 'channel';
  executablePath?: string;
  candidates: number;
  problem?: string;
}

export interface AiuiReadiness {
  engine: AiuiEngineReadiness;
  browser: AiuiBrowserReadiness;
}

/** 探测本地预览器就绪状态；任何失败都收敛为可读结论，绝不抛出。 */
export async function inspectAiuiReadiness(): Promise<AiuiReadiness> {
  const engine = await inspectEngine();
  const browser = inspectBrowser();
  return { engine, browser };
}

async function inspectEngine(): Promise<AiuiEngineReadiness> {
  try {
    for (const asset of WAFT_ASSET_SPECS) {
      fs.accessSync(resolveWaftAssetPath(asset.relativePath), fs.constants.R_OK);
    }
    const { version, wasmSha256 } = await readAiuiEngineMetadata();
    return { ready: true, version, wasmSha256 };
  } catch (err) {
    const problem = err instanceof Error ? err.message : String(err);
    return { ready: false, problem };
  }
}

function inspectBrowser(): AiuiBrowserReadiness {
  const targets = resolveBrowserLaunchTargets();
  const primary = targets[0];
  // 显式 QIANWEN_DEVICE_CLI_BROWSER_PATH 不回退，坏了就是 missing
  if (primary.source === 'env') {
    const executablePath = primary.executablePath;
    if (isExecutableFile(executablePath)) {
      return { status: 'ok', source: 'env', executablePath, candidates: 1 };
    }
    return {
      status: 'missing',
      source: 'env',
      executablePath,
      candidates: 0,
      problem: 'QIANWEN_DEVICE_CLI_BROWSER_PATH 指向的文件不存在或不可执行（显式指定不回退）',
    };
  }
  const system = targets.filter(
    (target): target is Extract<BrowserLaunchTarget, { executablePath: string }> => target.source === 'system',
  );
  if (system.length > 0) {
    const executablePath = system[0].executablePath;
    return { status: 'ok', source: 'system', executablePath, candidates: system.length };
  }
  // 只剩 Playwright channel 候选，不启动浏览器就无法证明可用，如实记为未确认
  return {
    status: 'warn',
    source: 'channel',
    candidates: 0,
    problem: '未探测到本机 Chrome/Chromium/Edge，预览将尝试 Playwright channel:chrome（未验证）',
  };
}