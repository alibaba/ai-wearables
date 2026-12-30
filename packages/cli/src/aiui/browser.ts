/**
 * AIUI 预览浏览器发现与启动策略（--browser-path → QIANWEN_DEVICE_CLI_BROWSER_PATH → channel: 'chrome' → 系统 Chromium/Edge 探测）
 * @date 2026-12-01
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LaunchOptions } from 'playwright-core';

export interface BrowserDiscoveryEnv {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  isExecutable?: (filePath: string) => boolean;
}

export type BrowserLaunchTarget =
  | { source: 'flag' | 'env' | 'system'; executablePath: string }
  | { source: 'channel'; channel: 'chrome' };

const BASE_LAUNCH_OPTIONS: LaunchOptions = {
  headless: true,
  chromiumSandbox: true,
  handleSIGINT: false,
  handleSIGTERM: false,
};

/** 判定路径是否为可执行文件；doctor 只读探测与浏览器发现共用同一口径。 */
export function isExecutableFile(filePath: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function systemCandidatePaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    ];
  }
  if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
      .filter((dir): dir is string => typeof dir === 'string' && dir.trim().length > 0);
    const relatives = [
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
      ['Chromium', 'Application', 'chrome.exe'],
      ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
    ];
    const paths: string[] = [];
    for (const rel of relatives) {
      for (const root of roots) {
        paths.push(path.win32.join(root, ...rel));
      }
    }
    return paths;
  }
  const names = [
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
    'microsoft-edge',
    'microsoft-edge-stable',
    'msedge',
  ];
  const pathDirs = (env.PATH || '')
    .split(path.delimiter)
    .map(dir => dir.trim())
    .filter(Boolean);
  const searchDirs = Array.from(new Set([...pathDirs, '/usr/bin', '/usr/local/bin', '/snap/bin']));
  const candidates: string[] = [];
  for (const name of names) {
    for (const dir of searchDirs) {
      candidates.push(path.posix.join(dir, name));
    }
  }
  return candidates;
}

/** 探测本机常见路径上的 Chrome / Chromium / Edge 可执行文件。 */
export function detectSystemBrowsers(options: BrowserDiscoveryEnv = {}): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const check = options.isExecutable ?? (filePath => isExecutableFile(filePath, platform));
  const found: string[] = [];
  const seen = new Set<string>();
  for (const candidate of systemCandidatePaths(platform, env)) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (check(candidate)) {
      found.push(candidate);
    }
  }
  return found;
}

/**
 * 按优先级生成浏览器启动候选：
 * 1. --browser-path（显式参数，不回退）
 * 2. QIANWEN_DEVICE_CLI_BROWSER_PATH（显式环境变量，不回退）
 * 3. Playwright channel: 'chrome'
 * 4. 系统已安装的 Chrome / Chromium / Edge 可执行路径
 */
export function resolveBrowserLaunchTargets(
  browserPath?: string,
  options: BrowserDiscoveryEnv = {},
): BrowserLaunchTarget[] {
  const flagPath = browserPath?.trim();
  if (flagPath) {
    return [{ source: 'flag', executablePath: flagPath }];
  }
  const env = options.env ?? process.env;
  const envPath = env.QIANWEN_DEVICE_CLI_BROWSER_PATH?.trim();
  if (envPath) {
    return [{ source: 'env', executablePath: envPath }];
  }
  const targets: BrowserLaunchTarget[] = [{ source: 'channel', channel: 'chrome' }];
  for (const executablePath of detectSystemBrowsers(options)) {
    targets.push({ source: 'system', executablePath });
  }
  return targets;
}

export function toLaunchOptions(target: BrowserLaunchTarget): LaunchOptions {
  if (target.source === 'channel') {
    return { ...BASE_LAUNCH_OPTIONS, channel: target.channel };
  }
  return { ...BASE_LAUNCH_OPTIONS, executablePath: target.executablePath };
}

export async function launchAiuiBrowser<T>(
  launch: (options: LaunchOptions) => Promise<T>,
  options: { browserPath?: string; signal?: AbortSignal } & BrowserDiscoveryEnv = {},
): Promise<T> {
  const targets = resolveBrowserLaunchTargets(options.browserPath, options);
  let lastError: unknown;
  for (const target of targets) {
    if (options.signal?.aborted) {
      throw lastError ?? new Error('aborted');
    }
    try {
      return await launch(toLaunchOptions(target));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error('No browser available');
}
