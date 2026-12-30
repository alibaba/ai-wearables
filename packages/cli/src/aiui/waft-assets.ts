/**
 * 内置 Waft-Lite WASM 资源定位与类型定义（避免运行时依赖私有 npm 包）
 * @date 2026-12-15
 */
import { fileURLToPath } from 'node:url';

export interface UiActionEvent {
  mode: string;
  [key: string]: unknown;
}

export interface WaftLiteModule {
  _bootAnimCompleted?: boolean;
  ccall(
    ident: string,
    returnType: 'number' | 'string' | 'boolean' | null,
    argTypes: ReadonlyArray<'number' | 'string' | 'boolean'>,
    args: ReadonlyArray<number | string | boolean>,
  ): unknown;
  destroy(): void;
  setCorsProxy(prefix: string): void;
  getWaftStatus(category: string): unknown;
  /** Emscripten 虚拟文件系统（相机缩略图写 MEMFS 真实路径，内核经 libc 读回）。 */
  FS?: { mkdirTree(p: string): void; writeFile(p: string, d: Uint8Array): void };
}

export interface WaftLiteConfig {
  canvas?: HTMLCanvasElement;
  initTimeoutMs?: number;
  onBootAnimComplete?: () => void;
  onWaftStatus?: (category: string, data: unknown) => void;
  onAbort?: (reason: unknown) => void;
  print?: (text: string) => void;
  printErr?: (text: string) => void;
  onUiAction?: (event: UiActionEvent) => void;
  onCameraRequest?: (action: string, detail?: { target?: 'capture' | 'record' | 'aitalk'; mute?: boolean }) => void;
  locateFile?: (path: string, prefix: string) => string;
}

export type CreateWaftLite = (config?: WaftLiteConfig) => Promise<WaftLiteModule>;

export const WAFT_ASSET_SPECS = [
  { route: '/waft/index.js', relativePath: 'index.js', mime: 'text/javascript; charset=utf-8' },
  { route: '/waft/dist/waft-lite-wasm.js', relativePath: 'dist/waft-lite-wasm.js', mime: 'text/javascript; charset=utf-8' },
  { route: '/waft/dist/waft-lite-wasm.wasm', relativePath: 'dist/waft-lite-wasm.wasm', mime: 'application/wasm' },
  { route: '/waft/dist/waft-lite-wasm.data', relativePath: 'dist/waft-lite-wasm.data', mime: 'application/octet-stream' },
  { route: '/waft/dist/build-info.json', relativePath: 'dist/build-info.json', mime: 'application/json; charset=utf-8' },
] as const;

export function resolveWaftAssetPath(relativePath: string): string {
  return fileURLToPath(new URL(`../../lib/waft-lite/${relativePath}`, import.meta.url));
}
