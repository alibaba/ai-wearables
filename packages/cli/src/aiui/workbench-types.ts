/**
 * AIUI 工作台 Node 宿主与浏览器端共享类型契约
 * @date 2026-12-29
 */
export type WorkbenchMode = 'template-preview' | 'sandbox-debug';
export type WorkbenchStage = 'starting' | 'mounting' | 'ready' | 'error' | 'stopped';
export type WorkbenchError = 'isolation' | 'boot' | 'boot-timeout' | 'render' | 'render-timeout' | 'oom' | 'source';

export interface WorkbenchDraftInfo {
  name?: string;
  fileName: string;
  dataFile?: string;
}

export interface WorkbenchBootstrap {
  mode: WorkbenchMode;
  cliName: string;
  slug: string | null;
  draft: WorkbenchDraftInfo | null;
}

export interface AiuiWorkbenchBridge {
  stage: WorkbenchStage;
  revision: number;
  error?: WorkbenchError;
  imageIssue: boolean;
  diagnostics: string[];
  capture(): string;
}

export interface WorkbenchUI {
  update(patch: Record<string, unknown>): void;
  write(id: string, value: string): void;
  confirmReload(canKeep: boolean): Promise<'cancel' | 'replace' | 'keep'>;
}

declare global {
  interface Window {
    __aiuiWorkbench: AiuiWorkbenchBridge;
  }
}
