/**
 * AIUI 双工作台浏览器控制器：宿主首屏绑定模式（模板预览 / 沙箱联调）。
 * 本地模式不请求云端；沙箱模式按轮次分开报网络/工具/屏显三态，来源在选源处构造、
 * 内核确认后才原子提交；混调热更只前进候选修订，不替换已确认画面。
 * @date 2026-12-17
 */
import type { CreateWaftLite, UiActionEvent, WaftLiteModule } from '../src/aiui/waft-assets.ts';
import type { AiuiSourceRevision } from '../src/aiui/source.ts';
import type { AiuiWorkbenchBridge, WorkbenchError, WorkbenchStage as Stage, WorkbenchUI } from '../src/aiui/workbench-types.ts';
import {
  createSandboxStreamAccumulator, pickRoundScreen, resolveScreenTarget,
  UI_TOOL_DSL_MAP, UI_TOOL_NAMES,
  type ChatDisplayBlock, type RemoteTemplateItem, type ResolvedScreenTarget,
  type ScreenDataOrigin, type ScreenProvenance, type ScreenTemplateOrigin, type ToolCallRecord,
} from '../src/aiui/simulator-templates.ts';

const SCREEN_WIDTH = 640;
const CONTENT_HEIGHT = 290;
const FALLBACK_Y = 142;
const SOURCE_LIMIT = 1024 * 1024;
const DISK_SCENE = '磁盘数据';
const shortcut = new Map([
  ['enter', 10], ['escape', 27], ['arrowup', 17], ['arrowdown', 18], ['arrowleft', 20], ['arrowright', 19],
  ['home', 2], ['m', 100], ['b', 200],
]);
const nativeOnlyKeys = new Set(['l', 'x', 't', 'c', 'v']);
const failureText: Record<WorkbenchError, string> = {
  isolation: '当前页面未启用跨源隔离，请通过 CLI 打开的本地 URL 使用工作台。',
  boot: '模拟器启动失败，请查看内核日志或重试。',
  'boot-timeout': '等待模拟器及启动动画超时。',
  render: '内核未能渲染当前模板，请检查 XML 或从入口重跑。',
  'render-timeout': '未收到当前模板的渲染确认，请检查 XML 后重试。',
  oom: '模拟器内存不足（多张大图或 GIF 累积解码导致），请减小素材尺寸/数量，或点击「从入口重跑」恢复。',
  source: '读取预览源失败，请确认本地服务仍在运行。',
};

type Engine = { module: WaftLiteModule; stop(): void; fatal: boolean; oom: boolean; observing: boolean; rendered: boolean; rejected: boolean };
type HostState = { revision: number; sourceError?: string; cursor: number; diagnostics: Array<{ code: string; host?: string }> };
interface CloudTemplateSummary {
  templateId: number; name: string; uri: string; pageType: string; flags: number | null;
  isHomepage: boolean; templateXml: string | null; dataSourceMock: Record<string, unknown>;
}
interface SessionInfo {
  hasLocalSource: boolean; localTemplateName: string | null; slug: string | null; orgId?: number;
  authenticated: boolean; nickname?: string; env: string; origin: string; authHint?: string;
}
type SourceResponse = { empty?: boolean; revision: number; xml: string; dataSource: Record<string, unknown>; uri: string; xmlSha256?: string; dataSha256?: string };
interface ScreenContent {
  uri: string; xml: string | null; dataSource: Record<string, unknown>;
  nativeRender?: Array<Record<string, unknown>>;
  provenance?: ScreenProvenance;
  /** 设备经纬度本地叠加：不改变原模板/数据标签，仅另注。 */
  deviceOverlay?: boolean;
}
type RoundScreenState = 'pending' | 'rendered' | 'none' | 'unmatched' | 'failed';
interface Round {
  id: string; kind: 'chat' | 'invoke'; userText: string; startedAt: number;
  image?: { previewUrl: string; name: string };
  blocks: ChatDisplayBlock[]; toolCalls: ToolCallRecord[]; finalText: string;
  status: 'streaming' | 'complete' | 'error'; errorText?: string;
  screenState: RoundScreenState; screenNote?: string;
  snapshot?: ScreenContent; retryContent?: ScreenContent;
}
interface PendingImage { name: string; mimeType: string; previewUrl: string; dataBase64: string; status: 'uploading' | 'done' | 'error'; captureImageUrl?: string }
type CameraReport =
  | { type: 'capOn' | 'capOff' | 'captureStart' | 'recordStart' }
  | { type: 'thumbnail'; path: string; id: string; width: number; height: number }
  | { type: 'captureDone'; path: string }
  | { type: 'recordStop'; path: string; durationMs: number }
  | { type: 'error'; code: number }
  | { type: 'setReady'; ready: boolean };

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/* 模式由宿主在首屏绑定（body data-workbench），不由 query、认证结果或 XML 推导。 */
const mode = (document.body.dataset.workbench ?? 'template-preview') as 'template-preview' | 'sandbox-debug';
const sandboxMode = mode === 'sandbox-debug';

const status = element('status');
const screen = element('viewfinder');
const viewfinderLoading = element('viewfinder-loading');
const viewfinderLoadingText = element('viewfinder-loading-text');
const viewportError = element('viewport-error');
const inspect = element<HTMLButtonElement>('inspect');
const inspectInfo = element('inspect-info');
const editor = element<HTMLTextAreaElement>('data-source');
const ui = (window as Window & typeof globalThis & { workbenchUI: WorkbenchUI }).workbenchUI;
function onChoice(id: string, callback: (value: string) => void) {
  document.querySelector('[data-ui="' + id + '"]')!.addEventListener('choice', event => callback((event as CustomEvent<string>).detail));
}
const editorNotice = element('editor-notice');
const reload = element('disk-update');
const stopButton = element<HTMLButtonElement>('stop');
const sourceNotice = element('source-notice');
const chatInput = element<HTMLTextAreaElement>('chat-input');
const keys = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-key]'));
let appliedText: string | undefined;
let appliedRevision = 0;
let appliedScene = '';
let loadingDisk = false;
let action: 'apply' | 'reset' | null = null;
let sceneFailed = false;
const scenarios = new Map<string, string>();
const initialScenes = new Map<string, string>();
const captureMode = new URLSearchParams(location.search).get('capture') === '1';
const MAX_DIAGNOSTICS = 5;
const bridge: AiuiWorkbenchBridge = { stage: 'starting', revision: 0, imageIssue: false, diagnostics: [], capture };
window.__aiuiWorkbench = bridge;
let canvas = element<HTMLCanvasElement>('waft-canvas');
let engine: Engine | undefined;
let source: AiuiSourceRevision | undefined;
let selected = DISK_SCENE;
let diskJson = '{}';
let revisionAvailable = 0;
let cursor = 0;
let userActivity = false;
let cropY = FALLBACK_Y;
let applying = false;
let stopped = false;
let entryMayHaveNavigated = false;
let frameRequest = 0;
let stateTimeout: number | undefined;
const session = new AbortController();

/* ----------------------------- 云端会话 / 轮次 / 设备态 ----------------------------- */
let sessionInfo: SessionInfo | undefined;
let sessionError = false;
let online = false;
let cloudTemplates: CloudTemplateSummary[] = [];
let remoteTemplates: RemoteTemplateItem[] = [];
let defaultTemplateId: number | null = null;
let hasUiTemplates = false;
let chatSessionId: number | undefined;
let streaming = false;
let renderingRound = false;
let roundSeed = 0;
let rounds: Round[] = [];
let replayRoundId: string | null = null;
let deviceModel: 'S1' | 'G1' = 'S1';
let deviceState = { lat: 30.29388, lng: 10.58672 };
let currentScreen: ScreenContent | undefined;
let currentScreenRoundId: string | null = null;
let lastLiveChip = { text: '初始预览', state: 'initial' };
let currentUri: string | undefined;
let currentXml: string | null = null;
let pendingImage: PendingImage | undefined;

/** 在途轮次（传输或落屏）期间拒绝新派发与回看，避免晚到屏显串帧。 */
function busy(): boolean {
  return streaming || renderingRound;
}

/* ----------------------------- 日志与脱敏 ----------------------------- */
function safeText(text: string): string {
  return text.slice(0, 2400)
    .replace(/([a-z][\w+.-]*:\/\/[^\s<>"'?]+)\?[^\s<>"']*/gi, '$1?[已隐藏]')
    .replace(/\b(ticket|cookie|authorization|password|token|secret|signature|verifier)\s*[:=]\s*[^\s&,;]+/gi, '$1=[已隐藏]')
    .slice(0, 1200);
}

function boundedDetails(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return safeText(value).slice(0, 180);
  if (typeof value !== 'object' || value === null) return value;
  if (depth > 3) return '[已省略]';
  if (Array.isArray(value)) return value.slice(0, 8).map(item => boundedDetails(item, depth + 1));
  return Object.fromEntries(Object.entries(value).slice(0, 12).map(([name, field]) => [
    name.slice(0, 80), /token|ticket|cookie|authorization|password|secret|signature|verifier/i.test(name)
      ? '[已隐藏]' : boundedDetails(field, depth + 1),
  ]));
}

function recordDiagnostic(text: string) {
  const sanitized = safeText(text).replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!sanitized) return;
  if (bridge.diagnostics[bridge.diagnostics.length - 1] === sanitized) return;
  bridge.diagnostics.push(sanitized);
  if (bridge.diagnostics.length > MAX_DIAGNOSTICS) {
    bridge.diagnostics.splice(0, bridge.diagnostics.length - MAX_DIAGNOSTICS);
  }
}

type Level = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';
const logSources = { 'action-log': 'UI Action', 'image-log': '图片加载', 'kernel-log': '按键与内核' };
const feed = element('log-feed');
let query = '';
let logLevel = '';
let logSource = '';
const newLogs = element('log-new');
const logDock = element('logs-region');
const logBody = element('log-body');
let logOrder = 0;
let roundFilter = '';
function filterByRound(id: string) {
  roundFilter = id;
  const tag = element('log-round');
  tag.hidden = !id;
  if (id) {
    tag.textContent = '仅第 ' + (roundIndex(id) + 1) + ' 轮 ×';
    if (logBody.hidden) element('logs-heading').click();
  }
  feed.scrollTop = 0;
  filterLogs();
}
let unseen = 0;

function filterLogs() {
  const items = feed.querySelectorAll('li');
  let shown = 0;
  let errors = 0;
  for (const row of items) {
    if (row.dataset.level === 'ERROR') errors++;
    row.hidden = Boolean((roundFilter && row.dataset.round !== roundFilter) || (logSource && row.parentElement?.id !== logSource)
      || (logLevel && row.dataset.level !== logLevel)
      || (query && !row.textContent?.toLowerCase().includes(query)));
    if (!row.hidden) shown++;
  }
  element('errors').textContent = errors ? errors + ' 个错误' : '';
  element('log-empty').hidden = shown > 0;
  element('log-empty').textContent = items.length ? '没有符合条件的日志' : '暂无日志';
  ui.update({ logClearDisabled: !items.length });
}

let pendingFilter = false;
function log(target: keyof typeof logSources, text: string, level: Level = 'INFO', roundId?: string) {
  if (captureMode) return;
  const output = element(target);
  const item = document.createElement('li');
  const stamp = new Date();
  const time = stamp.toTimeString().slice(0, 8) + '.' + String(stamp.getMilliseconds()).padStart(3, '0');
  item.dataset.level = level;
  if (roundId) item.dataset.round = roundId;
  item.style.order = String(--logOrder);
  for (const value of [time, level, logSources[target], safeText(text)]) {
    const cell = document.createElement('span');
    cell.textContent = value;
    item.append(cell);
  }
  output.prepend(item);
  if (output.childElementCount > 100) output.lastElementChild?.remove();
  if (feed.scrollTop > 4) {
    newLogs.hidden = false;
    newLogs.textContent = ++unseen + ' 条新日志 ↑';
  }
  if (!pendingFilter) {
    pendingFilter = true;
    queueMicrotask(() => { pendingFilter = false; filterLogs(); });
  }
}

// 平台 ColResizer 的拖动、双击复位与键盘步长。两条分界线均调整后侧面板。
function connectDivider(handle: HTMLElement, read: () => number, write: (value: number | null) => void) {
  const vertical = handle.getAttribute('aria-orientation') === 'vertical';
  const pos = (event: PointerEvent) => vertical ? event.clientX : event.clientY;
  let drag: { id: number; start: number; size: number } | undefined;
  handle.onpointerdown = event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId, start:pos(event), size:read()};
    handle.classList.add('dragging');
  };
  handle.onpointermove = event => {
    if (drag?.id === event.pointerId) write(drag.size + drag.start - pos(event));
  };
  const end = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    handle.classList.remove('dragging');
  };
  handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = end;
  handle.ondblclick = () => write(null);
  handle.onkeydown = event => {
    const [more, less] = vertical ? ['ArrowLeft','ArrowRight'] : ['ArrowUp','ArrowDown'];
    if (event.key !== more && event.key !== less) return;
    event.preventDefault();
    write(read() + (event.key === more ? 16 : -16));
  };
}

function dividerSetting(key: string) {
  const name = 'aiui.' + (sandboxMode ? 'sandbox.' : 'preview.') + key;
  let value: number | null = null;
  try {
    const stored = Number(localStorage.getItem(name));
    if (Number.isFinite(stored) && stored > 0) value = stored;
  } catch { /* 浏览器禁用存储时仅在本页生效 */ }
  return {
    get: () => value,
    set(next: number | null) {
      value = next;
      try {
        if (next === null) localStorage.removeItem(name);
        else localStorage.setItem(name, String(next));
      } catch { /* 保留内存值 */ }
    },
  };
}

function dividerRange(handle: HTMLElement, size: number, min: number, max: number) {
  const value = Math.max(min, Math.min(max, Math.round(size)));
  handle.setAttribute('aria-valuemin', String(min));
  handle.setAttribute('aria-valuemax', String(max));
  handle.setAttribute('aria-valuenow', String(value));
  return value;
}

function connectLogs() {
  const heading = element('logs-heading');
  const grip = element('log-grip');
  const expand = element('log-expand');
  const narrow = matchMedia('(max-width:959px)');
  let manualLogs = false;
  let height = 156;
  const savedHeight = dividerSetting('logHeight');
  const rightRatio = dividerSetting('rightRatio');
  const divider = element('column-grip');
  const card = divider.parentElement!;
  let rightWidth = 0;
  const resizeColumns = () => {
    if (narrow.matches) return;
    const width = card.clientWidth;
    const ratio = rightRatio.get() ?? (sandboxMode ? 6 / 13 : 1 / 2.6);
    rightWidth = dividerRange(divider, width * ratio, 375, width - 488);
    card.style.setProperty('--right-width', rightWidth + 'px');
  };
  connectDivider(divider, () => rightWidth, requested => {
    const width = card.clientWidth;
    if (!width || narrow.matches) return;
    rightRatio.set(requested === null ? null : Math.min(width - 488, Math.max(375, requested)) / width);
    resizeColumns();
  });
  let restoreOpen = true;
  let savedScroll = 0;
  const resize = () => {
    const min = innerWidth <= 680 ? 205 : narrow.matches ? 132 : 80;
    const max = Math.max(min, Math.floor(innerHeight * .65));
    height = dividerRange(grip, savedHeight.get() ?? (innerHeight >= 900 ? 156 : 120), min, max);
    logBody.style.height = height + 'px';
    if (logBody.hidden) {
      grip.setAttribute('aria-valuemin','0');
      grip.setAttribute('aria-valuenow','0');
    }
  };
  const show = (open: boolean, full = false) => {
    const wasFull = logDock.classList.contains('full');
    if (full && !wasFull) { restoreOpen = !logBody.hidden; savedScroll = feed.scrollTop; }
    logDock.classList.toggle('full', full);
    ui.update({full});
    for (const el of document.querySelectorAll<HTMLElement>('main > :not(#logs-region)')) el.inert = full;
    if (full) { logDock.setAttribute('role','dialog'); logDock.setAttribute('aria-modal','true'); }
    else { logDock.removeAttribute('role'); logDock.removeAttribute('aria-modal'); }
    logBody.hidden = !open;
    heading.setAttribute('aria-expanded', String(open));
    if (wasFull !== full) {
      if (!full) feed.scrollTop = savedScroll;
      expand.focus({preventScroll:true});
    }
    grip.hidden = full;
    resize();
  };
  const responsive = () => {
    if (!manualLogs && !logDock.classList.contains('full')) show(!sandboxMode && !narrow.matches && innerHeight >= 768);
    else resize();
    resizeColumns();
  };
  narrow.addEventListener('change', responsive);
  responsive();
  window.addEventListener('resize', responsive);
  heading.onclick = () => { manualLogs = true; show(logBody.hidden); };
  expand.onclick = () => {
    manualLogs = true;
    if (logDock.classList.contains('full')) show(restoreOpen);
    else show(true, true);
  };
  window.addEventListener('keydown', event => {
    if (!logDock.classList.contains('full')) return;
    if (event.key === 'Escape' && !logDock.querySelector('.ant-select-open')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      show(restoreOpen);
    } else if (event.key === 'Tab') {
      const stops = Array.from(logDock.querySelectorAll<HTMLElement>('button:enabled,input:enabled,[tabindex="0"]'))
        .filter(node => node.tabIndex >= 0 && node.getClientRects().length);
      if (!stops.length) return;
      const atEdge = event.shiftKey ? stops[0] : stops[stops.length - 1];
      if (document.activeElement === atEdge || !logDock.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
      }
    }
  }, true);
  connectDivider(grip, () => logBody.hidden ? 0 : height, requested => {
    if (requested !== null && logBody.hidden && requested < 4) return;
    manualLogs = true;
    if (requested !== null && requested <= 0) { show(false); return; }
    savedHeight.set(requested === null ? null : Math.min(Math.round(requested), Math.floor(innerHeight * .65)));
    show(true);
  });
  const top = () => { feed.scrollTop = 0; unseen = 0; newLogs.hidden = true; };
  feed.onscroll = () => { if (feed.scrollTop <= 4) top(); };
  newLogs.onclick = top;
  element('log-round').onclick = () => filterByRound('');
  onChoice('log-search', text => { query = text.trim().toLowerCase(); filterLogs(); top(); });
  onChoice('log-level', value => { logLevel = value; filterLogs(); top(); });
  onChoice('log-source', value => { logSource = value; filterLogs(); top(); });
  element('log-clear').onclick = () => {
    for (const list of feed.querySelectorAll('ul')) list.replaceChildren();
    filterByRound('');
    top();
  };
  filterLogs();
}

function recordAction(event: UiActionEvent) {
  log('action-log', `${event.mode} · ${JSON.stringify(boundedDetails(event))}`);
}

/* ----------------------------- 阶段与控件可用性 ----------------------------- */
function setStage(stage: Stage, text: string, error?: WorkbenchError) {
  bridge.stage = stage;
  bridge.error = error;
  if (stage === 'error' || stage === 'ready') log('kernel-log', text, stage === 'error' ? 'ERROR' : 'INFO');
  status.dataset.stage = stage;
  status.textContent = text;
  const loading = stage === 'starting' || stage === 'mounting';
  viewfinderLoading.hidden = !loading;
  if (loading) viewfinderLoadingText.textContent = stage === 'starting' ? '正在加载 Waft-Lite 内核...' : '正在渲染模板...';
  for (const control of keys) control.disabled = stage !== 'ready';
  inspect.disabled = stage !== 'ready';
  // 预览数据区只属于本地模板预览；沙箱页（含混调）不提供 Mock 编辑，控件保持禁用。
  updateSceneStatus();
  updateChatControls();
}

function updateChatControls() {
  const blocked = !sandboxMode || !online || busy() || stopped || replayRoundId !== null;
  ui.update({
    chatBlocked: blocked,
    chatSendDisabled: blocked || !chatInput.value.trim() || pendingImage?.status === 'uploading',
    voiceDisabled: blocked || recognizing,
    uploadDisabled: blocked || pendingImage?.status === 'uploading',
  });
}

/** 沙箱状态条：连接失败 / 未登录 / 已连接三态分开，不误报。 */
function updateSandboxStatus() {
  if (!sandboxMode) return;
  const conn = element('sandbox-connection');
  const hint = element('cloud-hint');
  const envBadge = element('sandbox-env');
  envBadge.textContent = sessionInfo?.env === 'prod' ? '正式' : sessionInfo?.env === 'pre' ? '预发' : '环境待确认';
  if (sessionError || !sessionInfo) {
    conn.dataset.state = 'error';
    conn.textContent = '连接失败';
    hint.textContent = '平台连接失败：无法确认登录态与目标环境，请检查网络或本地服务后重启联调。';
    hint.hidden = false;
  } else if (!sessionInfo.authenticated) {
    conn.dataset.state = 'offline';
    conn.textContent = '未登录';
    hint.textContent = `${sessionInfo.authHint ?? '请执行 qianwen-device-cli auth login 完成登录后重试'}；登录后重启联调即可对话。离线按键与本地草稿模拟不受影响。`;
    hint.hidden = false;
  } else {
    conn.dataset.state = 'online';
    conn.textContent = '已连接';
    hint.hidden = true;
  }
}

function fail(error: WorkbenchError) {
  if (!stopped) setStage('error', failureText[error], error);
}

function showViewportError() {
  viewportError.hidden = false;
}

function hideViewportError() {
  viewportError.hidden = true;
}

/* ----------------------------- 画面来源与状态标签 ----------------------------- */
function templateOriginLabel(origin: ScreenTemplateOrigin): string {
  switch (origin.kind) {
    case 'local-draft': return `本地草稿 · ${origin.name ?? '未命名'}${origin.revision === undefined ? '' : ` · v${origin.revision}`}`;
    case 'cloud-template': return `云端模板 · ${origin.name}`;
    case 'markdown': return 'Markdown';
    case 'builtin-dsl': return `内置屏显 · ${origin.toolName}`;
    case 'native': return '原生屏显';
  }
}

function dataOriginLabel(data: ScreenDataOrigin): string {
  switch (data) {
    case 'sandbox-render': return '本轮沙箱返回 · Render';
    case 'sandbox-reference': return '本轮沙箱返回 · 具名引用';
    case 'cloud-mock': return '云端模板 Mock';
    case 'local-preview': return '本地预览数据';
    case 'empty': return '空对象';
    case 'tool-content': return '沙箱工具内容';
    case 'tool-args': return '沙箱工具入参';
    case 'reply-fallback': return '本轮回复兜底';
  }
}

function setScreenChip(text: string, state: string) {
  const chip = element('screen-state');
  chip.textContent = text;
  chip.dataset.state = state;
}

function updateProvenanceLines(content: ScreenContent) {
  const prov = content.provenance;
  const templateLine = element('prov-template');
  const dataLine = element('prov-data');
  if (!prov) { templateLine.textContent = '–'; dataLine.textContent = '–'; return; }
  let templateLabel = templateOriginLabel(prov.template);
  if (source && prov.template.kind === 'cloud-template') templateLabel += ' · 本轮未命中草稿';
  templateLine.textContent = templateLabel;
  let dataLabel = dataOriginLabel(prov.data);
  if (content.deviceOverlay) dataLabel += '（叠加设备环境）';
  dataLine.textContent = dataLabel;
  dataLine.dataset.origin = prov.data;
}

function roundIndex(roundId: string): number {
  return rounds.findIndex(item => item.id === roundId);
}

/** 无新屏显/未匹配：保留此前确认画面，但明确标注不是本轮结果。 */
function markStaleScreen() {
  if (!sandboxMode) return;
  if (!currentScreen) { setScreenChip('无已确认画面', 'stale'); return; }
  setScreenChip(currentScreenRoundId === null ? '仍显示初始画面' : '仍显示前一轮画面', 'stale');
}

/* ----------------------------- 取景 / 截图 / 快捷键 ----------------------------- */
function contentOffset(module: WaftLiteModule): number {
  try {
    const offset = module.ccall('wasm_get_content_offset_y', 'number', [], []);
    if (typeof offset === 'number' && Number.isFinite(offset) && offset > 0) {
      return Math.min(Math.floor(offset), canvas.height - CONTENT_HEIGHT);
    }
  } catch { /* This SDK may not export an offset before its first frame. */ }
  return FALLBACK_Y;
}

function updateViewfinder() {
  if (engine) {
    const offset = contentOffset(engine.module);
    if (offset !== cropY) {
      cropY = offset;
      canvas.style.transform = `translateY(${-100 * offset / canvas.height}%)`;
    }
  }
  frameRequest = requestAnimationFrame(updateViewfinder);
}

function capture(): string {
  if (bridge.stage !== 'ready' || !engine || engine.fatal || engine.rejected) throw new Error('当前画面未确认');
  const pixels = canvas.getContext('2d');
  if (!pixels || canvas.width !== SCREEN_WIDTH || canvas.height < CONTENT_HEIGHT + FALLBACK_Y) throw new Error('不支持的画布');
  const crop = document.createElement('canvas');
  crop.width = SCREEN_WIDTH;
  crop.height = CONTENT_HEIGHT;
  const result = crop.getContext('2d')!;
  result.putImageData(pixels.getImageData(0, contentOffset(engine.module), SCREEN_WIDTH, CONTENT_HEIGHT), 0, 0);
  return crop.toDataURL('image/png');
}

function sendKey(key: number) {
  if (bridge.stage !== 'ready' || !engine) return;
  entryMayHaveNavigated = true;
  const accepted = engine.module.ccall('wasm_send_key', 'number', ['number', 'number'], [key, 2]);
  log('kernel-log', `按键 ${key} · ${accepted === 1 ? '已入队' : '未入队'}`);
  if (key === 2) showHomeToast();
}

function installShortcuts() {
  window.addEventListener('pointerdown', event => { userActivity ||= event.isTrusted; }, { passive: true });
  window.addEventListener('keydown', event => {
    userActivity ||= event.isTrusted;
    const key = event.key.toLowerCase();
    if (!shortcut.has(key) && !nativeOnlyKeys.has(key)) return;
    const target = event.target;
    if (logDock.classList.contains('full') || document.querySelector('.ant-modal-wrap:not(.ant-modal-wrap-hidden), .ant-dropdown-open, .ant-select-open')) return;
    if (event.key === 'Escape' && document.querySelector('.ant-tooltip:not(.ant-tooltip-hidden) .guide-body')) return;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input,textarea,select,dialog[open],[role=separator]'))) return;
    // The SDK also registers a window capture listener; only one may drive the device.
    event.stopImmediatePropagation();
    if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (target instanceof Element && target.closest('button,summary,a')) return;
    const code = shortcut.get(key);
    if (code === undefined || bridge.stage !== 'ready') return;
    event.preventDefault();
    sendKey(code);
  }, true);
}

function statusRecord(category: string, value: unknown) {
  if (category !== 'elementInspect' || inspect.getAttribute('aria-pressed') !== 'true') return;
  const hit = value as { hit?: boolean; tag?: string; line?: number; x?: number; y?: number; w?: number; h?: number } | null;
  inspectInfo.textContent = hit?.hit
    ? `${hit.tag ?? '元素'} · 第 ${hit.line ?? '–'} 行 · ${hit.w}×${hit.h} @ (${hit.x},${hit.y})`
    : '未命中 DSL 元素';
}

async function waitFor(check: () => boolean, timeout: number): Promise<boolean> {
  const end = performance.now() + timeout;
  do {
    if (check()) return true;
    await new Promise<void>(resolve => setTimeout(resolve, 25));
  } while (!stopped && performance.now() < end);
  return false;
}

function twoFrames(): Promise<void> {
  return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/* ----------------------------- 内核启动 ----------------------------- */
let popCloseStarted = false;
let popUnloaded = false;
let popNoPage = false;
let popAck: (() => void) | null = null;

async function newEngine(): Promise<Engine> {
  if (engine) {
    engine.stop();
    engine = undefined;
    const replacement = canvas.cloneNode() as HTMLCanvasElement;
    canvas.replaceWith(replacement);
    canvas = replacement;
    cropY = FALLBACK_Y;
    canvas.style.removeProperty('transform');
  }
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('isolation');
  let appReady = false;
  let homeReady = false;
  let active = true;
  const state = { fatal: false, oom: false, observing: false, rendered: false, rejected: false };
  let initialized: Engine | undefined;
  const readLine = (line: string, fromErr = false) => {
    if (!active || stopped) return;
    const isOom = /Out of memory|lv_realloc|lv_mem\.c|tmp_buf != NULL/i.test(line);
    if (isOom) state.oom = true;
    const isRejected = /DSL render failed|Failed to render DSL|render fail\w* md5=|wasm_test_open_dsl .*-> rejected/i.test(line);
    if (state.observing) {
      if (/render ok md5=|DSL rendered successfully/i.test(line)) state.rendered = true;
      if (isRejected) state.rejected = true;
      if (/\[(?:W|E|Warn|Error)\]/i.test(line) && /(?:image|gif|jpe?g|png|texture).*(?:fail|unsupported|decoder|unknown|invalid|error)/i.test(line)) {
        bridge.imageIssue = true;
        log('image-log', line, /\[(E|Error)\]/i.test(line) ? 'ERROR' : 'WARN');
      }
    }
    // pop 双确认进度（close_page 入队后由内核 print 行推进；窗口先于 ccall 建立）。
    if (popAck) {
      if (/no page to pop/.test(line)) { popNoPage = true; popAck(); }
      else {
        if (/pm_close_page:|\] on-hide/.test(line)) popCloseStarted = true;
        if (/page_on_unload|\] on-unload/.test(line)) popUnloaded = true;
        if (popCloseStarted && popUnloaded) popAck();
      }
    }
    if (fromErr || isOom || isRejected || /\[(?:W|E|Warn|Error)\]/i.test(line)) {
      recordDiagnostic(line);
    }
    const level: Level = isOom || isRejected || /\[(E|Error)\]/i.test(line) ? 'ERROR'
      : /\[(W|Warn)\]/i.test(line) ? 'WARN' : /\[(D|Debug)\]/i.test(line) ? 'DEBUG' : 'INFO';
    log('kernel-log', line, level);
  };
  const entry = './waft/index.js';
  const { default: createWaftLite } = await import(/* @vite-ignore */ entry) as { default: CreateWaftLite };
  const module = await createWaftLite({
    canvas, initTimeoutMs: 60000,
    onBootAnimComplete: () => { homeReady = true; },
    onWaftStatus: (category, data) => {
      if (!active || stopped) return;
      if (category === 'app' && hasCompleted(data)) appReady = true;
      statusRecord(category, data);
    },
    onUiAction: event => { if (active && !stopped) handleUiAction(event); },
    onCameraRequest: (action, detail) => { if (active && !stopped) handleCameraRequest(action, detail); },
    onAbort: () => {
      state.fatal = true;
      if (initialized) initialized.fatal = true;
      if (active) fail(state.oom ? 'oom' : initialized ? 'render' : 'boot');
    },
    print: line => readLine(line, false),
    printErr: line => readLine(line, true),
  }).catch(error => {
    if (state.oom) throw new Error('oom');
    throw error;
  });
  initialized = Object.assign(state, {
    module,
    stop() { active = false; module.destroy(); },
  });
  try {
    module.setCorsProxy(new URL('./api/proxy?url=', location.href).href);
    appReady ||= hasCompleted(module.getWaftStatus('app'));
    homeReady ||= module._bootAnimCompleted === true;
    if (!await waitFor(() => state.fatal || (appReady && homeReady), 12000)) throw new Error('boot-timeout');
    if (state.fatal || stopped) throw new Error('boot');
    return initialized;
  } catch (error) {
    initialized.stop();
    if (state.oom) throw new Error('oom');
    throw error;
  }
}

function hasCompleted(data: unknown) {
  return typeof data === 'object' && data !== null && 'initStatus' in data && data.initStatus === 'completed';
}

/* ----------------------------- 引擎 FIFO 装载队列 ----------------------------- */
let loadChain: Promise<void> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const next = loadChain.then(job, job);
  loadChain = next.then(() => undefined, () => undefined);
  return next;
}

/** 同 URI 重注入 changed XML 前弹掉旧页：close_page 双确认（on-hide+on-unload / no page to pop / 1200ms 兜底）。 */
function popCurrentPage(): Promise<void> {
  const mod = engine?.module;
  if (!mod) return Promise.resolve();
  return new Promise<void>(resolve => {
    let done = false;
    let timer: number | undefined;
    const settle = () => {
      if (done) return;
      done = true;
      popAck = null;
      if (timer !== undefined) clearTimeout(timer);
      // close 确已发生才补缓冲：无页可弹/入队被拒时没有 uncover 重绘，无需等待。
      if (popCloseStarted) window.setTimeout(resolve, 120);
      else resolve();
    };
    // 等待窗口先于 ccall 建立：内核 print 回调同步，no page to pop 可能在 ccall 返回前打出。
    popCloseStarted = false; popUnloaded = false; popNoPage = false;
    popAck = settle;
    timer = window.setTimeout(settle, 1200);
    let queued: unknown;
    try { queued = mod.ccall('wasm_test_close_page', 'number', [], []); }
    catch (error) { log('kernel-log', `close_page 调用异常，跳过 pop：${(error as Error).message}`); settle(); return; }
    if (queued === 0) { log('kernel-log', '内核拒绝 close_page 入队（队列已满），跳过 pop 直接注入'); settle(); }
  });
}

interface RenderOptions {
  rebuild?: boolean; revision?: number; statusText?: string; readyText?: string;
  replay?: boolean; roundId?: string; initialLabel?: string;
}

/** 内核确认本次目标后才原子提交当前画面与来源；失败不提交候选，避免把未确认像素当成功结果。 */
function commitScreen(content: ScreenContent, opts: RenderOptions) {
  currentScreen = content;
  currentScreenRoundId = opts.roundId ?? (opts.initialLabel ? null : currentScreenRoundId);
  hideViewportError();
  if (!sandboxMode) return;
  updateProvenanceLines(content);
  // 本地草稿落屏即刷新候选提示：命中最新修订后「下次命中时生效」提示立即清除。
  if (source && content.provenance?.template.kind === 'local-draft') {
    const shown = content.provenance.template;
    element('draft-notice').textContent = shown.revision !== undefined && shown.revision < source.revision
      ? `草稿已更新至 v${source.revision}，当前仍为 v${shown.revision}，下次命中时生效`
      : '';
  }
  if (opts.initialLabel) {
    lastLiveChip = { text: opts.initialLabel, state: 'initial' };
    setScreenChip(opts.initialLabel, 'initial');
  } else if (opts.roundId) {
    const text = `实时 · 第 ${roundIndex(opts.roundId) + 1} 轮`;
    lastLiveChip = { text, state: 'live' };
    setScreenChip(text, 'live');
  }
}

function renderScreen(content: ScreenContent, opts: RenderOptions = {}): Promise<boolean> {
  return enqueue(async () => {
    if (stopped) return false;
    let phase: 'boot' | 'render' = 'boot';
    try {
      const rebuild = opts.rebuild || !engine || engine.fatal || engine.rejected;
      if (rebuild) {
        bridge.diagnostics.length = 0;
        setStage('starting', '启动 Waft-Lite 模拟器');
        engine = await newEngine();
        bridge.imageIssue = false;
        currentUri = undefined; currentXml = null;
      }
      phase = 'render';
      setStage('mounting', opts.statusText ?? '正在渲染模板...');
      const target = engine!;
      if (content.nativeRender?.length) {
        // 原生百科页走 GMA AGDS Render，逐 payload 注入保留分片身份与顺序。
        for (const payload of content.nativeRender) {
          target.module.ccall('wasm_test_gma_recv', null, ['number', 'number', 'number', 'string', 'number'], [2, 0x0D, 0x01, JSON.stringify(payload), 1]);
        }
        currentUri = content.uri; currentXml = null;
        await twoFrames();
        if (stopped) return false;
        if (target.fatal) { fail(target.oom ? 'oom' : 'render'); showViewportError(); return false; }
        if (!opts.replay) commitScreen(content, opts);
        setStage('ready', opts.readyText ?? '可交互 · 原生页已注入');
        return true;
      }
      const xml = content.xml ?? '';
      // DSL URI 前缀自校验：内核对非 waft://lite/dsl 的 URI 只打一行警告就丢弃注入（静默失败）。
      if (!content.uri.startsWith('waft://lite/dsl/')) throw new Error(`DSL 页面 URI 不合法（${content.uri}）：须以 waft://lite/dsl/ 开头`);
      const sameUriXmlChanged = !rebuild && currentUri === content.uri && currentXml !== null && currentXml !== xml;
      if (sameUriXmlChanged) await popCurrentPage();
      if (stopped) return false;
      const freshParse = rebuild || sameUriXmlChanged || currentUri !== content.uri;
      target.observing = true; target.rendered = false; target.rejected = false;
      target.module.ccall('wasm_test_open_dsl', null, ['string', 'string', 'string'], [xml, JSON.stringify(content.dataSource), content.uri]);
      currentUri = content.uri; currentXml = xml;
      if (freshParse && !await waitFor(() => target.fatal || target.rejected || target.rendered, 10000)) {
        fail('render-timeout'); showViewportError(); return false;
      }
      await twoFrames();
      if (stopped) return false;
      if (target.fatal || target.rejected) { fail(target.oom ? 'oom' : 'render'); showViewportError(); return false; }
      entryMayHaveNavigated = /(?:waft|emit):\/\/|auto-exit-ms/i.test(xml);
      if (opts.revision !== undefined) {
        bridge.revision = opts.revision;
        ui.update({version: '磁盘版本 ' + opts.revision});
        element('revision').textContent = sandboxMode ? `v${opts.revision}` : `磁盘版本 ${opts.revision}`;
      }
      if (!opts.replay) commitScreen(content, opts);
      setStage('ready', opts.readyText ?? (freshParse ? '可交互 · WASM 就绪' : '可交互 · 入口数据重绑已提交'));
      return true;
    } catch (error) {
      const cause = (error as Error).message;
      fail(engine?.oom || cause === 'oom' ? 'oom' : cause === 'isolation' || cause === 'boot-timeout' ? cause : phase);
      if (phase === 'render') showViewportError();
      return false;
    }
  });
}

function rebindCurrent(data: Record<string, unknown>): Promise<boolean> {
  if (!currentScreen || currentScreen.nativeRender || currentScreen.xml === null) return Promise.resolve(false);
  // 设备环境重绑继承原来源，只标注叠加项，不重新归类整份数据。
  return renderScreen(
    { uri: currentScreen.uri, xml: currentScreen.xml, dataSource: data, provenance: currentScreen.provenance, deviceOverlay: true },
    { statusText: '重绑数据', readyText: '可交互 · 数据重绑已提交' },
  );
}

/* ----------------------------- 本地源与磁盘热更 ----------------------------- */
function parseScenario(value: string): Record<string, unknown> {
  if (new TextEncoder().encode(value).length > SOURCE_LIMIT) throw new Error('JSON 不能超过 1 MiB');
  let data: unknown;
  try { data = JSON.parse(value); }
  catch { throw new Error('JSON 语法无效'); }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('请输入 JSON 对象');
  return data as Record<string, unknown>;
}

function draftDisplayName(): string | null {
  return sessionInfo?.localTemplateName ?? (element('draft-name').textContent || null);
}

function draftProvenance(revision: number, data: Record<string, unknown>): ScreenProvenance {
  return {
    template: { kind: 'local-draft', name: draftDisplayName(), revision },
    data: Object.keys(data).length > 0 ? 'local-preview' : 'empty',
  };
}

function updateSceneStatus() {
  if (sandboxMode) return;
  const busy = !source || stopped || applying || loadingDisk || bridge.stage === 'starting' || bridge.stage === 'mounting';
  const applied = !sceneFailed && bridge.stage === 'ready' && appliedRevision === source?.revision
    && appliedScene === selected && appliedText === editor.value;
  const label = element('scene-status');
  label.textContent = stopped ? '已停止' : loadingDisk ? '正在载入' : busy ? '应用中…' :
    sceneFailed ? '应用失败' : applied ? '已应用' : '待应用';
  label.dataset.kind = sceneFailed ? 'error' : applied ? 'ok' : 'pending';
  ui.update({ busy, applied, running:action, invalid:editor.hasAttribute('aria-invalid') });
}

function editorError(message: string) {
  editor.setAttribute('aria-invalid','true');
  editorNotice.textContent = message;
  updateSceneStatus();
  requestAnimationFrame(() => editorNotice.scrollIntoView({block:'nearest'}));
}

function clearEditorError() {
  editor.removeAttribute('aria-invalid');
  editorNotice.textContent = '';
  sceneFailed = false;
}

async function applyScenario(fresh: boolean, trigger: 'apply' | 'reset' | null = null) {
  if (!source || applying || stopped) return;
  let data: Record<string, unknown>;
  clearEditorError();
  const submitted = editor.value;
  try { data = parseScenario(submitted); }
  catch (error) { sceneFailed = true; editorError((error as Error).message); return; }
  applying = true;
  action = trigger;
  updateSceneStatus();
  const input = source;
  const rebuild = fresh || !engine || engine.fatal || engine.rejected || entryMayHaveNavigated;
  try {
    const success = await renderScreen({
      uri: input.uri, xml: input.xml, dataSource: data,
      provenance: draftProvenance(input.revision, data),
    }, {
      rebuild, revision: input.revision,
      statusText: rebuild ? '等待模板落屏' : '重绑入口数据',
      readyText: rebuild ? '可交互 · WASM 就绪' : '可交互 · 入口数据重绑已提交',
      ...(sandboxMode ? { initialLabel: '草稿初始预览' } : {}),
    });
    if (success) {
      appliedText = submitted;
      appliedRevision = input.revision;
      appliedScene = selected;
    } else if (!stopped) {
      sceneFailed = true;
      editorNotice.textContent = '本次渲染未确认，请检查模板或从入口重跑。';
      editorNotice.scrollIntoView({block:'nearest'});
    }
  } finally { applying = false; action = null; updateSceneStatus(); }
}

function activateScene(name: string) {
  selected = name;
  clearEditorError();
  ui.update({scene:name, scenes:[...scenarios.keys()]});
  ui.write('data-source', scenarios.get(name)!);
  updateSceneStatus();
}

function putScene(name: string, text: string) {
  initialScenes.set(name, text);
  scenarios.set(name, text);
}

async function getJson<T>(route: string): Promise<T> {
  const signal = AbortSignal.any([session.signal, AbortSignal.timeout(5000)]);
  const response = await fetch(`./api/${route}`, { signal });
  if (!response.ok) throw new Error('source');
  return await response.json() as T;
}

function diskModified() {
  const draft = scenarios.get(DISK_SCENE);
  return draft !== undefined && draft !== diskJson;
}

async function reloadFromDisk() {
  if (loadingDisk || applying || stopped || source?.revision === revisionAvailable) return;
  loadingDisk = true;
  updateSceneStatus();
  try {
    const draft = scenarios.get(DISK_SCENE);
    if (diskModified() && draft !== undefined) {
      const choice = await ui.confirmReload(scenarios.size < 20);
      if (choice === 'cancel' || stopped) return;
      if (choice === 'keep') {
        let index = 1;
        while (scenarios.has('磁盘修改副本 ' + index)) index++;
        putScene('磁盘修改副本 ' + index, draft);
        ui.update({scenes:[...scenarios.keys()]});
      }
    }
    await loadSource(true);
  } catch { sourceNotice.textContent = '读取失败，已保留当前内容。请检查文件后重试。'; }
  finally { loadingDisk = false; updateSceneStatus(); }
}

async function loadSource(clearDiskDraft: boolean) {
  const raw = await getJson<SourceResponse>(captureMode ? 'source?initial=1' : 'source');
  if (raw.empty) { source = undefined; return; }
  if (stopped || (!clearDiskDraft && (selected !== DISK_SCENE || diskModified() || applying || loadingDisk))) return;
  source = raw as AiuiSourceRevision;
  diskJson = JSON.stringify(source.dataSource, null, 2);
  putScene(DISK_SCENE, diskJson);
  if (clearDiskDraft || selected === DISK_SCENE) activateScene(DISK_SCENE);
  reload.hidden = true;
  sourceNotice.textContent = '';
  await applyScenario(true);
}

/** 混调候选热更：只前进修订，不触发本地场景重绑，不替换已确认画面。 */
async function refreshDraftCandidate(state: HostState) {
  const draftNotice = element('draft-notice');
  if (state.sourceError) { draftNotice.textContent = state.sourceError; return; }
  if (source && state.revision !== source.revision) {
    const next = await getJson<SourceResponse>('source').catch(() => undefined);
    // 候选按修订号单向前进：较晚返回的旧轮询不得覆盖较新结果。
    if (next && !next.empty && next.revision > source.revision) source = next as AiuiSourceRevision;
  }
  if (source) { element('revision').textContent = `v${source.revision}`; ui.update({version: '候选版本 ' + source.revision}); }
  const shown = currentScreen?.provenance?.template;
  if (source && shown?.kind === 'local-draft' && shown.revision !== undefined && shown.revision < source.revision) {
    draftNotice.textContent = `草稿已更新至 v${source.revision}，当前仍为 v${shown.revision}，下次命中时生效`;
  } else {
    draftNotice.textContent = '';
  }
}

async function pollState() {
  if (stopped) return;
  try {
    const activity = userActivity;
    userActivity = false;
    const state = await getJson<HostState>(`state?after=${cursor}${activity ? '&active=1' : ''}`);
    cursor = state.cursor;
    for (const item of state.diagnostics) log('image-log', `${item.code}${item.host ? ` · ${item.host}` : ''}`, item.code === 'IMAGE_LOADED' ? 'INFO' : 'WARN');
    revisionAvailable = state.revision;
    if (sandboxMode) {
      if (source) await refreshDraftCandidate(state);
    } else if (state.sourceError) {
      sourceNotice.textContent = state.sourceError;
    } else if (source && state.revision !== source.revision && !loadingDisk) {
      const edited = selected !== DISK_SCENE || diskModified();
      if (edited) {
        sourceNotice.textContent = '磁盘有新版本；保留当前场景及 JSON。';
        reload.hidden = false;
      } else if (!applying) await loadSource(false);
    } else sourceNotice.textContent = '';
  } catch {
    if (!stopped) {
      const notice = sandboxMode ? element('draft-notice') : sourceNotice;
      notice.textContent = '本地服务暂不可访问；会话到期后请重新启动预览。';
    }
  } finally {
    if (!stopped) stateTimeout = window.setTimeout(() => { void pollState(); }, 3000);
  }
}

/* ----------------------------- 云端会话引导 ----------------------------- */
async function refreshTemplates() {
  const notice = element('template-list-notice');
  try {
    const result = await getJson<{ templates: CloudTemplateSummary[]; defaultTemplateId: number | null }>('templates');
    cloudTemplates = result.templates;
    defaultTemplateId = result.defaultTemplateId;
    remoteTemplates = cloudTemplates.map(t => ({ name: t.name, uri: t.uri, templateXml: t.templateXml, dataSourceMock: t.dataSourceMock }));
    hasUiTemplates = remoteTemplates.length > 0;
    notice.hidden = true;
  } catch (error) {
    // 列表失败 ≠ 没有模板：独立提示，不阻断对话，本轮可能记为未匹配。
    notice.textContent = '模板列表加载失败：本轮可能记为未匹配模板，对话不受影响。';
    notice.hidden = false;
    log('action-log', `模板列表拉取失败：${(error as Error).message}`, 'ERROR');
  }
}

async function refreshSkillName() {
  const target = element('sandbox-name');
  try {
    const info = await getJson<{ name: string | null }>('skill');
    target.textContent = info.name ?? '';
  } catch {
    target.textContent = '';
  }
}

async function loadCloudSession(renderInitial: boolean) {
  try { sessionInfo = await getJson<SessionInfo>('session'); sessionError = false; }
  catch { sessionInfo = undefined; sessionError = true; }
  online = !!sessionInfo?.slug && !!sessionInfo.authenticated;
  if (sessionInfo?.slug) await refreshTemplates();
  if (online) await refreshSkillName();
  updateSandboxStatus();
  updateChatControls();
  if (renderInitial) await renderInitialCloudScreen();
}

const AUTH_HINT_XML = `<view width="100%" height="100%" bg-color="#000000" flex-flow="column" flex-main="center" flex-cross="center" row-gap="10"><label text="未登录开放平台" color="#00FF00" font-size="28" font-weight="bold" width="560" text-align="center"/><label text="请执行 qianwen-device-cli auth login" color="#00A300" font-size="18" width="560" text-align="center" long-mode="wrap"/><label text="登录后重启预览即可对话" color="#00A300" font-size="16" width="560" text-align="center"/></view>`;

async function renderInitialCloudScreen() {
  if (source) return;
  if (online) {
    const preferred = cloudTemplates.find(t => t.templateId === defaultTemplateId)
      ?? cloudTemplates.find(t => t.isHomepage) ?? cloudTemplates[0];
    if (preferred?.templateXml) {
      const mock = preferred.dataSourceMock ?? {};
      await renderScreen({
        uri: preferred.uri, xml: preferred.templateXml,
        dataSource: { ...mock, latitude: deviceState.lat, longitude: deviceState.lng },
        provenance: { template: { kind: 'cloud-template', name: preferred.name }, data: Object.keys(mock).length > 0 ? 'cloud-mock' : 'empty' },
        deviceOverlay: true,
      }, { statusText: '渲染云端首页', initialLabel: '模板初始预览 · 尚未发起调试' });
      return;
    }
  }
  if (sessionInfo?.slug && !sessionInfo.authenticated) {
    await renderScreen({
      uri: 'waft://lite/dsl/cli-sim/auth-hint', xml: AUTH_HINT_XML, dataSource: {},
      provenance: { template: { kind: 'builtin-dsl', toolName: '登录提示' }, data: 'empty' },
    }, { statusText: '渲染登录提示页', initialLabel: '未登录提示页' });
    return;
  }
  await renderHomeFallback();
}

function renderHomeFallback(): Promise<boolean> {
  return enqueue(async () => {
    if (stopped) return false;
    try {
      if (!engine || engine.fatal) { setStage('starting', '启动 Waft-Lite 模拟器'); engine = await newEngine(); bridge.imageIssue = false; }
      if (sandboxMode) {
        lastLiveChip = { text: '模拟器初始画面', state: 'initial' };
        setScreenChip('模拟器初始画面', 'initial');
        element('prov-template').textContent = '–';
        element('prov-data').textContent = '–';
      }
      setStage('ready', '可交互 · 内核桌面');
      return true;
    } catch (error) {
      const cause = (error as Error).message;
      fail(engine?.oom || cause === 'oom' ? 'oom' : cause === 'isolation' || cause === 'boot-timeout' ? cause : 'boot');
      return false;
    }
  });
}

/** 轮末再读一次宿主最新合法修订：修订和值作为同一快照进入渲染队列；读取失败保留已知合法候选。 */
async function latestDraftContext(): Promise<{ name: string | null; uri: string; xml: string; dataSource: Record<string, unknown>; revision: number } | null> {
  if (!source) return null;
  if (sandboxMode && !captureMode) {
    const next = await getJson<SourceResponse>('source').catch(() => undefined);
    if (next && !next.empty && next.revision > source.revision) {
      source = next as AiuiSourceRevision;
      element('revision').textContent = `v${source.revision}`;
      ui.update({ version: '候选版本 ' + source.revision });
    }
  }
  const snapshot = source;
  return { name: sessionInfo?.localTemplateName ?? null, uri: snapshot.uri, xml: snapshot.xml, dataSource: snapshot.dataSource, revision: snapshot.revision };
}

/* ----------------------------- 沙箱轮次（chat / invoke） ----------------------------- */
async function readSse(response: Response, onFrame: (event: string, data: string) => void): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = 'message';
      const dataLines: string[] = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (dataLines.length) onFrame(event, dataLines.join('\n'));
    }
  }
}

function dispatchChat(query: string, image?: PendingImage): boolean {
  const text = query.trim();
  if (!text) return false;
  if (!sandboxMode || !online) { log('action-log', '未绑定技能或未登录，对话不可用'); return false; }
  if (replayRoundId !== null) { log('action-log', 'warn 历史回看中，先返回实时再发送', 'WARN'); return false; }
  if (busy()) { log('action-log', 'warn 流式进行中，拒绝新的对话派发', 'WARN'); return false; }
  const round: Round = {
    id: `dbg-${++roundSeed}`, kind: 'chat', userText: text, startedAt: Date.now(),
    image: image?.previewUrl ? { previewUrl: image.previewUrl, name: image.name } : undefined,
    blocks: [], toolCalls: [], finalText: '', status: 'streaming', screenState: 'pending',
  };
  rounds.push(round);
  streaming = true;
  renderRounds(); updateChatControls();
  const requestContext: Record<string, string> = {};
  if (Number.isFinite(deviceState.lat)) requestContext.latitude = String(deviceState.lat);
  if (Number.isFinite(deviceState.lng)) requestContext.longitude = String(deviceState.lng);
  if (image?.captureImageUrl) requestContext.captureImageUrl = image.captureImageUrl;
  const body: Record<string, unknown> = { query: text };
  if (chatSessionId !== undefined) body.sessionId = chatSessionId;
  if (Object.keys(requestContext).length) body.requestContext = requestContext;
  void runRound(round, 'chat', body, true);
  return true;
}

function dispatchInvoke(toolCode: string, params: Record<string, unknown>): boolean {
  if (!sandboxMode || !online) { log('action-log', '未绑定技能或未登录，网关直调不可用'); return false; }
  if (replayRoundId !== null) { log('action-log', 'warn 历史回看中，先返回实时再直调', 'WARN'); return false; }
  if (busy()) { log('action-log', 'warn 流式进行中，拒绝新的直调派发', 'WARN'); return false; }
  const round: Round = { id: `gw-${++roundSeed}`, kind: 'invoke', userText: `网关直调 · ${toolCode}`, startedAt: Date.now(), blocks: [], toolCalls: [], finalText: '', status: 'streaming', screenState: 'pending' };
  rounds.push(round);
  streaming = true;
  renderRounds(); updateChatControls();
  void runRound(round, 'invoke', { toolCode, params }, false);
  return true;
}

function cloneScreen(content: ScreenContent): ScreenContent {
  return {
    uri: content.uri, xml: content.xml, dataSource: { ...content.dataSource },
    nativeRender: content.nativeRender, provenance: content.provenance, deviceOverlay: content.deviceOverlay,
  };
}

async function runRound(round: Round, endpoint: 'chat' | 'invoke', body: Record<string, unknown>, trackSessionId: boolean) {
  const label = '第 ' + (roundIndex(round.id) + 1) + ' 轮';
  log('action-log', label + (endpoint === 'chat' ? ' · 发起对话' : ' · 网关直调'), 'INFO', round.id);
  await refreshTemplates();
  const acc = createSandboxStreamAccumulator({ trackSessionId });
  try {
    const response = await fetch(`./api/${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: session.signal,
    });
    if (!response.ok) {
      const err = await response.json().catch(() => null) as { message?: string } | null;
      throw new Error(err?.message || `HTTP ${response.status}`);
    }
    let streamError: string | undefined;
    await readSse(response, (event, data) => {
      if (event === 'error') { try { streamError = (JSON.parse(data) as { message?: string }).message || data; } catch { streamError = data; } return; }
      if (event === 'complete') return;
      acc.feedChunk(data);
    });
    if (streamError) throw new Error(streamError);
    const settled = acc.settle(round.id);
    round.blocks = settled.blocks; round.toolCalls = settled.toolCalls; round.finalText = settled.finalText; round.status = 'complete';
    if (trackSessionId && settled.sessionId !== undefined) chatSessionId = settled.sessionId;
    renderRounds(); updateChatControls();
    if (settled.finalText) ttsAutoPlay(round.id, settled.finalText);
    // 屏显决议：streaming 保持到决议提交，期间拒绝新派发与回看，避免晚到屏显串帧。
    const pick = pickRoundScreen(settled.toolCalls, settled.finalText, round.id, hasUiTemplates);
    if (!pick) {
      round.screenState = 'none';
      round.screenNote = currentScreen ? '仍显示此前画面' : '无已确认画面';
      markStaleScreen();
    } else {
      const draft = await latestDraftContext();
      const target = resolveScreenTarget(pick, { remoteTemplates, localDraft: draft });
      if (!target) {
        round.screenState = 'unmatched';
        round.screenNote = currentScreen ? '仍显示此前画面' : '无已确认画面';
        log('action-log', `warn 渲染指令未能上屏：未找到匹配模板（${pick.toolName}）`, 'WARN');
        markStaleScreen();
      } else {
        const content = resolvedToContent(target, pick.toolName);
        round.retryContent = content;
        renderingRound = true; updateChatControls();
        const rendered = await renderScreen(content, { roundId: round.id, statusText: '轮末屏显定稿' });
        renderingRound = false;
        if (!rendered) {
          round.screenState = 'failed';
          round.screenNote = '画面未确认';
        } else {
          round.snapshot = cloneScreen(content);
          round.screenState = 'rendered';
        }
      }
    }
    renderRounds();
  } catch (error) {
    if (stopped) return;
    // 传输失败保留已聚合轮次信息，明确失败阶段；不产生屏显决议。
    round.status = 'error'; round.errorText = (error as Error).message;
    round.screenState = 'none'; round.screenNote = '对话流失败，未产生屏显决议';
    log('action-log', `对话流失败：${round.errorText}`, 'ERROR', round.id);
    renderRounds();
  } finally {
    const failed = round.status === 'error' || round.screenState === 'failed' || round.toolCalls.some(call => call.isError);
    const summary = roundStateSummary(round);
    log('action-log', [label, summary.stream, summary.tool, summary.screen].join(' · '), failed ? 'ERROR' : 'INFO', round.id);
    streaming = false; renderingRound = false;
    updateChatControls(); renderRounds();
  }
}

/** 传输成功后只重试本地渲染（用已解析目标），不自动重发工具。 */
async function retryRoundRender(round: Round) {
  if (!round.retryContent || busy() || stopped || replayRoundId !== null) return;
  renderingRound = true; updateChatControls();
  const rendered = await renderScreen(round.retryContent, { roundId: round.id, rebuild: true, statusText: '重试本地渲染' });
  renderingRound = false;
  if (rendered) {
    round.snapshot = cloneScreen(round.retryContent);
    round.screenState = 'rendered';
    round.screenNote = undefined;
  } else {
    round.screenState = 'failed';
  }
  renderRounds(); updateChatControls();
}

function sanitizeSegment(raw: string): string {
  return /^[A-Za-z0-9._-]+$/.test(raw) ? raw : raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'page';
}

function resolvedToContent(target: ResolvedScreenTarget, toolName: string): ScreenContent {
  const ctx = { latitude: deviceState.lat, longitude: deviceState.lng };
  const provenance = target.provenance;
  if (target.protocol === 'native-render') {
    return { uri: (target.nativeRender[0]?.uri as string) ?? 'chat://baike/page', xml: null, dataSource: {}, nativeRender: target.nativeRender, provenance };
  }
  if (target.protocol === 'markdown') {
    return { uri: 'waft://lite/dsl/cli-sim/markdown', xml: UI_TOOL_DSL_MAP[UI_TOOL_NAMES.ALL_TEXT], dataSource: { title: '', subtitle: target.markdown, ...ctx }, provenance, deviceOverlay: true };
  }
  if (target.protocol === 'waft-dsl') {
    return { uri: `waft://lite/dsl/cli-sim/${sanitizeSegment(toolName)}`, xml: target.xml, dataSource: { ...target.dataSource, ...ctx }, provenance, deviceOverlay: true };
  }
  return { uri: target.uri, xml: target.xml, dataSource: { ...target.dataSource, ...ctx }, provenance, deviceOverlay: true };
}

function handleUiAction(event: UiActionEvent) {
  recordAction(event);
  if (!sandboxMode) { log('action-log', 'UI Action 已捕获，未派发到沙箱'); return; }
  if (replayRoundId !== null) { log('action-log', 'UI Action 已捕获，回看中未派发'); return; }
  if (!online) return;
  if (busy()) { log('action-log', `warn 流式进行中，忽略网关事件（${event.mode}）`, 'WARN'); return; }
  if (event.mode === 'agent') {
    const query = typeof event.query === 'string' ? event.query.trim() : '';
    if (!query) { log('action-log', 'warn agent 事件未带 query，已跳过', 'WARN'); return; }
    dispatchChat(query);
    return;
  }
  if (event.mode !== 'desktop') { log('action-log', `非 desktop/agent mode（${event.mode}），预览链路不处理`); return; }
  const params: Record<string, unknown> = { ...(typeof event.params === 'object' && event.params !== null ? event.params as Record<string, unknown> : {}) };
  delete params.userId; delete params.deviceId; delete params.uuid;
  const toolCode = (typeof event.toolCode === 'string' && event.toolCode) || (typeof params.toolCode === 'string' ? params.toolCode : '');
  delete params.toolCode;
  if (!toolCode) { log('action-log', 'warn desktop 事件未带 toolCode，已跳过上行', 'WARN'); return; }
  dispatchInvoke(toolCode, params);
}

/* ----------------------------- TTS 自动合成 / 重播缓存 ----------------------------- */
let ttsAudio: HTMLAudioElement | undefined;
let ttsActiveKey: string | null = null;
let ttsPlayingKey: string | null = null;
let ttsLoadingKey: string | null = null;
let ttsCurrent: { roundId: string; text: string } | undefined;
const ttsUrlCache = new Map<string, string>();
const ttsAutoDone = new Set<string>();

function updateTtsButton() {
  const btn = element<HTMLButtonElement>('tts-replay');
  btn.setAttribute('aria-label', ttsLoadingKey ? '合成中' : ttsPlayingKey ? '播放中' : '播放语音');
  btn.disabled = ttsLoadingKey !== null;
}

function ttsShow(roundId: string, text: string) {
  ttsCurrent = { roundId, text };
  element('tts-card').hidden = false;
  element('tts-text').textContent = text;
  updateTtsButton();
}

function ttsStopAudio() {
  if (ttsAudio) { ttsAudio.onended = null; ttsAudio.onerror = null; ttsAudio.pause(); ttsAudio = undefined; }
  ttsPlayingKey = null;
}

function ttsPlayUrl(roundId: string, url: string) {
  const audio = new Audio(url);
  ttsAudio = audio;
  const release = () => { if (ttsActiveKey === roundId) { ttsActiveKey = null; ttsAudio = undefined; ttsPlayingKey = null; updateTtsButton(); } };
  audio.onended = release;
  audio.onerror = release;
  ttsPlayingKey = roundId; updateTtsButton();
  void audio.play().catch(release);
}

async function ttsSynthThenPlay(roundId: string, text: string) {
  ttsLoadingKey = roundId; updateTtsButton();
  try {
    const response = await fetch('./api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: session.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { audioUrl } = await response.json() as { audioUrl: string };
    ttsUrlCache.set(roundId, audioUrl);
    if (ttsActiveKey !== roundId) return;
    ttsLoadingKey = null;
    ttsPlayUrl(roundId, audioUrl);
  } catch (error) {
    if (ttsActiveKey === roundId) { ttsActiveKey = null; ttsLoadingKey = null; updateTtsButton(); log('action-log', `语音合成失败：${(error as Error).message}`, 'ERROR'); }
  }
}

function ttsAutoPlay(roundId: string, text: string) {
  if (!text.trim() || ttsAutoDone.has(roundId)) return;
  ttsAutoDone.add(roundId);
  ttsShow(roundId, text);
  ttsStopAudio();
  ttsActiveKey = roundId;
  const cached = ttsUrlCache.get(roundId);
  if (cached) ttsPlayUrl(roundId, cached);
  else void ttsSynthThenPlay(roundId, text);
}

function ttsToggle() {
  if (!ttsCurrent) return;
  const { roundId, text } = ttsCurrent;
  if (ttsPlayingKey === roundId) return;
  if (ttsLoadingKey === roundId) { ttsActiveKey = null; ttsLoadingKey = null; updateTtsButton(); return; }
  ttsStopAudio();
  ttsActiveKey = roundId;
  const cached = ttsUrlCache.get(roundId);
  if (cached) ttsPlayUrl(roundId, cached);
  else if (text.trim()) void ttsSynthThenPlay(roundId, text);
}

/* ----------------------------- 相机宿主（camera 宿主契约） ----------------------------- */
const CAMERA_STILL_MAX_WIDTH = 480;
const CAMERA_ERR_CAP_OPEN = 1000;
const CAMERA_ERR_NO_FRAME = 1001;
const CAMERA_ERR_STILL_FAILED = 1002;
const CAMERA_ERR_RECORD_UNSUPPORTED = 1003;
const CAMERA_ERR_CAPTURE_MUTED = 1100;
const CAMERA_ERR_RECORD_MUTED = 1101;
let cameraOn = false;
let cameraStreaming = false;
let cameraStream: MediaStream | null = null;
let cameraOpening: Promise<MediaStream | null> | null = null;
let hiddenVideo: HTMLVideoElement | undefined;
const muteFlags = { capture: false, record: false, aitalk: false };

function reportCamera(report: CameraReport): boolean {
  const mod = engine?.module;
  if (!mod || engine?.fatal) { log('kernel-log', `内核未就绪，相机上报丢弃（${report.type}）`); return false; }
  let ident: string;
  let argTypes: Array<'number' | 'string'>;
  let args: Array<number | string>;
  switch (report.type) {
    case 'capOn': ident = 'wasm_camera_on_cap_on'; argTypes = []; args = []; break;
    case 'capOff': ident = 'wasm_camera_on_cap_off'; argTypes = []; args = []; break;
    case 'captureStart': ident = 'wasm_camera_on_capture_start'; argTypes = []; args = []; break;
    case 'recordStart': ident = 'wasm_camera_on_record_start'; argTypes = []; args = []; break;
    case 'thumbnail': ident = 'wasm_camera_on_thumbnail'; argTypes = ['string', 'string', 'number', 'number']; args = [report.path, report.id, report.width, report.height]; break;
    case 'captureDone': ident = 'wasm_camera_on_capture_done'; argTypes = ['string']; args = [report.path]; break;
    case 'recordStop': ident = 'wasm_camera_on_record_stop'; argTypes = ['string', 'number']; args = [report.path, report.durationMs]; break;
    case 'error': ident = 'wasm_camera_on_error'; argTypes = ['number']; args = [report.code]; break;
    case 'setReady': ident = 'wasm_camera_set_ready'; argTypes = ['number']; args = [report.ready ? 1 : 0]; break;
  }
  let accepted: unknown;
  try { accepted = mod.ccall(ident, 'number', argTypes, args); }
  catch (error) { log('kernel-log', `相机上报调用异常（${ident}）：${(error as Error).message}`); return false; }
  if (accepted === 0) { log('kernel-log', `内核拒绝相机上报（${ident}）`); return false; }
  log('kernel-log', `相机上报 ${report.type} 已入队${report.type === 'thumbnail' ? ` ${report.width}×${report.height}` : ''}`);
  return true;
}

function ensureHiddenVideo(): HTMLVideoElement {
  if (!hiddenVideo) {
    hiddenVideo = document.createElement('video');
    hiddenVideo.muted = true; hiddenVideo.playsInline = true; hiddenVideo.autoplay = true;
    hiddenVideo.style.display = 'none';
    document.body.appendChild(hiddenVideo);
  }
  return hiddenVideo;
}

function bindCameraStream(stream: MediaStream) {
  const sink = cameraOn ? element<HTMLVideoElement>('camera-preview') : ensureHiddenVideo();
  if (sink.srcObject !== stream) { sink.srcObject = stream; void sink.play().catch(() => undefined); }
}

async function ensureCameraStream(): Promise<MediaStream | null> {
  if (cameraStream) return cameraStream;
  if (cameraOpening) return cameraOpening;
  const opening = (async () => {
    if (!navigator.mediaDevices?.getUserMedia) { element('camera-notice').textContent = '当前环境不支持摄像头取景（需 localhost / HTTPS 安全上下文）'; return null; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      cameraStream = stream; cameraStreaming = true;
      bindCameraStream(stream);
      element('camera-notice').textContent = '';
      return stream;
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      element('camera-notice').textContent = name === 'NotAllowedError' ? '摄像头授权被拒绝，请在浏览器地址栏允许授权后重试'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? '未检测到可用摄像头设备'
        : `取景失败：${(error as Error).message}`;
      cameraStreaming = false;
      return null;
    }
  })();
  cameraOpening = opening;
  try { return await opening; } finally { cameraOpening = null; }
}

function closeCameraStream() {
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null; cameraStreaming = false;
  element<HTMLVideoElement>('camera-preview').srcObject = null;
  if (hiddenVideo) hiddenVideo.srcObject = null;
}

async function setCameraOn(on: boolean) {
  cameraOn = on;
  ui.update({ camera: on });
  element('camera-preview').hidden = !on;
  if (on) {
    const stream = await ensureCameraStream();
    // 授权弹窗停留期间开关可能已被关闭：gUM 返回后不得把活轨留给隐藏 video，也不得上报 capOn。
    if (!cameraOn || stopped) { closeCameraStream(); return; }
    if (!stream) { await setCameraOn(false); reportCamera({ type: 'error', code: CAMERA_ERR_CAP_OPEN }); return; }
    bindCameraStream(stream);
    reportCamera({ type: 'capOn' });
  } else {
    const wasStreaming = cameraStreaming;
    closeCameraStream();
    if (wasStreaming) reportCamera({ type: 'capOff' });
  }
}

async function captureStill(attachToChat: boolean) {
  if (muteFlags.capture) { reportCamera({ type: 'error', code: CAMERA_ERR_CAPTURE_MUTED }); return; }
  const heldBefore = cameraStream != null;
  const stream = await ensureCameraStream();
  const video = cameraOn ? element<HTMLVideoElement>('camera-preview') : hiddenVideo;
  // 冷启动（内核一次性拍摄且开关未开）时 gUM 刚返回，首帧元数据尚未落到 video：
  // 等 loadedmetadata 再取尺寸，超时兜底仍走 NO_FRAME 报错并停轨。
  if (stream && video && !video.videoWidth) {
    await new Promise<void>(resolve => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = window.setTimeout(done, 2000);
      video.addEventListener('loadedmetadata', done, { once: true });
    });
  }
  try {
    if (!stream || !video || !video.videoWidth) {
      reportCamera({ type: 'error', code: CAMERA_ERR_NO_FRAME });
      return;
    }
    if (attachToChat && online) {
      const shot = document.createElement('canvas');
      shot.width = video.videoWidth || 320; shot.height = video.videoHeight || 240;
      shot.getContext('2d')?.drawImage(video, 0, 0, shot.width, shot.height);
      shot.toBlob(blob => { if (blob) void addImageFile(new File([blob], `camera-${Date.now()}.png`, { type: 'image/png' })); }, 'image/png');
    }
    reportCamera({ type: 'captureStart' });
    // 缩略图 ≤480px 宽（LVGL 固定 5MB 堆硬约束），PNG 编码后写入内核 MEMFS 真实路径。
    const scale = Math.min(1, CAMERA_STILL_MAX_WIDTH / video.videoWidth);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const thumb = document.createElement('canvas');
    thumb.width = width; thumb.height = height;
    thumb.getContext('2d')?.drawImage(video, 0, 0, width, height);
    const blob = await new Promise<Blob | null>(resolve => thumb.toBlob(resolve, 'image/png'));
    if (!blob) { reportCamera({ type: 'error', code: CAMERA_ERR_STILL_FAILED }); return; }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const id = String(Date.now());
    const path = `/tmp/thumbnail/${id}_preview.png`;
    const fs = engine?.module.FS;
    let written = false;
    try { if (fs) { fs.mkdirTree('/tmp/thumbnail'); fs.writeFile(path, bytes); written = true; } }
    catch (error) { log('kernel-log', `MEMFS 写入失败（${path}）：${(error as Error).message}`); }
    if (!written) { reportCamera({ type: 'error', code: CAMERA_ERR_STILL_FAILED }); return; }
    reportCamera({ type: 'thumbnail', path, id, width, height });
    reportCamera({ type: 'captureDone', path });
  } finally {
    // 内核一次性拍摄且 cap 窗口未开：任何退出路径（含编码/写入抛错）都停轨，相机指示灯不得常亮。
    if (!heldBefore && !cameraOn) closeCameraStream();
  }
}

function handleCameraRequest(action: string, detail?: { target?: 'capture' | 'record' | 'aitalk'; mute?: boolean }) {
  log('kernel-log', `相机请求 ${safeText(action)}`);
  switch (action) {
    case 'camera_cap_on': void setCameraOn(true); break;
    case 'camera_cap_off': void setCameraOn(false); break;
    case 'camera_key_down': case 'start_capture': case 'screenshot': void captureStill(false); break;
    case 'start_record': case 'screenrecording_start':
      reportCamera({ type: 'error', code: muteFlags.record ? CAMERA_ERR_RECORD_MUTED : CAMERA_ERR_RECORD_UNSUPPORTED }); break;
    case 'stop_record': case 'screenrecording_stop': break;
    case 'capture_mute': case 'capture_unmute': case 'record_mute': case 'record_unmute': case 'aitalk_mute': case 'aitalk_unmute': {
      const target = detail?.target ?? (action.startsWith('capture_') ? 'capture' : action.startsWith('record_') ? 'record' : 'aitalk');
      muteFlags[target] = detail?.mute ?? action.endsWith('_mute');
      break;
    }
    default: break;
  }
}

/* ----------------------------- 语音 WAV 录音（16kHz/16bit/单声道） ----------------------------- */
const TARGET_SAMPLE_RATE = 16000;
const BUFFER_SIZE = 4096;
const MAX_RECORD_MS = 55000;
const MIN_RECORD_MS = 300;
let recording = false;
let recognizing = false;
let voiceMockMode = false;
let recStream: MediaStream | null = null;
let recContext: AudioContext | null = null;
let recProcessor: ScriptProcessorNode | null = null;
let recSource: MediaStreamAudioSourceNode | null = null;
let recChunks: Float32Array[] = [];
let recStartedAt = 0;
let recAutoStop: number | undefined;

function downsample(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (outputRate >= inputRate) return input;
  const ratio = inputRate / outputRate;
  const outputLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, input.length - 1);
    const weight = position - left;
    output[i] = input[left] * (1 - weight) + input[right] * weight;
  }
  return output;
}

function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeString = (offset: number, text: string) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  writeString(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); writeString(8, 'WAVE');
  writeString(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeString(36, 'data'); view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + CHUNK)));
  return window.btoa(binary);
}

function recorderTeardown() {
  if (recAutoStop !== undefined) { clearTimeout(recAutoStop); recAutoStop = undefined; }
  recProcessor?.disconnect(); recSource?.disconnect();
  recProcessor = null; recSource = null;
  if (recContext && recContext.state !== 'closed') void recContext.close().catch(() => undefined);
  recContext = null;
  recStream?.getTracks().forEach(track => track.stop());
  recStream = null;
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
    const error = new Error('当前浏览器不支持录音') as Error & { kind?: string }; error.kind = 'unsupported'; throw error;
  }
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch (error) {
    const name = (error as { name?: string })?.name;
    const denied = name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError';
    const err = new Error(denied ? '麦克风权限被拒绝' : '麦克风打开失败') as Error & { kind?: string };
    err.kind = denied ? 'denied' : 'failed'; throw err;
  }
  const context = new AudioContext();
  void context.resume().catch(() => undefined);
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(BUFFER_SIZE, 1, 1);
  recChunks = [];
  processor.onaudioprocess = event => { recChunks.push(new Float32Array(event.inputBuffer.getChannelData(0))); };
  source.connect(processor);
  const silentGain = context.createGain(); silentGain.gain.value = 0;
  processor.connect(silentGain); silentGain.connect(context.destination);
  recStream = stream; recContext = context; recSource = source; recProcessor = processor;
  recStartedAt = Date.now(); recording = true;
  element('voice-btn').setAttribute('aria-pressed', 'true');
  recAutoStop = window.setTimeout(() => { void settleVoice(); }, MAX_RECORD_MS);
}

async function stopRecording(): Promise<{ audioBase64: string; durationMs: number } | null> {
  if (!recContext) { recorderTeardown(); recording = false; element('voice-btn').setAttribute('aria-pressed', 'false'); return null; }
  const inputRate = recContext.sampleRate;
  const durationMs = Date.now() - recStartedAt;
  const chunks = recChunks; recChunks = [];
  recorderTeardown();
  recording = false; element('voice-btn').setAttribute('aria-pressed', 'false');
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (!total) return null;
  const merged = new Float32Array(total); let offset = 0;
  chunks.forEach(chunk => { merged.set(chunk, offset); offset += chunk.length; });
  return { audioBase64: toBase64(encodeWav(downsample(merged, inputRate, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE)), durationMs };
}

async function settleVoice() {
  if (recognizing) return;
  recognizing = true; updateChatControls();
  element('voice-btn').setAttribute('aria-busy', 'true');
  try {
    const record = await stopRecording();
    if (!record || record.durationMs < MIN_RECORD_MS) return;
    const response = await fetch('./api/asr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ audio: record.audioBase64 }), signal: session.signal });
    if (!response.ok) { const err = await response.json().catch(() => null) as { message?: string } | null; throw new Error(err?.message || `HTTP ${response.status}`); }
    const { text } = await response.json() as { text: string };
    if (text) { ui.write('chat-input',text); chatInput.focus(); updateChatControls(); }
    else log('action-log', '没有识别到语音内容，请重试');
  } catch (error) {
    log('action-log', `语音识别失败：${(error as Error).message}`, 'ERROR');
  } finally {
    recognizing = false; element('voice-btn').setAttribute('aria-busy', 'false'); updateChatControls();
  }
}

function toggleVoice() {
  if (voiceMockMode) {
    const row = element('voice-mock-row');
    row.hidden = !row.hidden;
    if (!row.hidden) element<HTMLInputElement>('voice-mock-input').focus();
    return;
  }
  if (recognizing) return;
  if (recording) { void settleVoice(); return; }
  void startRecording().catch((error: Error & { kind?: string }) => {
    if (error.kind === 'denied' || error.kind === 'unsupported') {
      voiceMockMode = true; element('voice-mock-row').hidden = false; element<HTMLInputElement>('voice-mock-input').focus();
    } else log('action-log', error.message || '麦克风打开失败');
  });
}

/* ----------------------------- 图片附件（待发 1 张，OSS 上传换签名 URL） ----------------------------- */
async function addImageFile(file: File) {
  if (!/^image\//i.test(file.type)) { element('camera-notice').textContent = '仅支持上传图片'; return; }
  if (file.size > 10 * 1024 * 1024) { element('camera-notice').textContent = '图片超过 10MiB 上限'; return; }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  pendingImage = { name: file.name.replace(/[\\/]/g, '_'), mimeType: file.type, previewUrl: dataUrl, dataBase64: dataUrl.split(',')[1] ?? '', status: online ? 'uploading' : 'done' };
  renderPending(); updateChatControls();
  if (online) await uploadPending();
}

async function uploadPending() {
  const image = pendingImage;
  if (!image) return;
  try {
    const body: Record<string, unknown> = { fileName: image.name, mimeType: image.mimeType, dataBase64: image.dataBase64 };
    if (chatSessionId !== undefined) body.sessionId = String(chatSessionId);
    const response = await fetch('./api/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: session.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json() as { captureImageUrl: string };
    if (pendingImage === image) { image.status = 'done'; image.captureImageUrl = result.captureImageUrl; renderPending(); updateChatControls(); }
  } catch (error) {
    if (pendingImage === image) { image.status = 'error'; renderPending(); updateChatControls(); log('action-log', `图片上传失败：${(error as Error).message}`, 'ERROR'); }
  }
}

function renderPending() {
  const host = element('pending-images');
  host.replaceChildren();
  if (!pendingImage) { host.hidden = true; return; }
  host.hidden = false;
  const item = pendingImage;
  const wrap = document.createElement('div');
  wrap.className = `pending-thumb ${item.status}`;
  const img = document.createElement('img'); img.src = item.previewUrl; img.alt = item.name;
  wrap.appendChild(img);
  const remove = document.createElement('button');
  remove.type = 'button'; remove.className = 'thumb-remove'; remove.textContent = '×';
  remove.setAttribute('aria-label', `移除 ${item.name}`);
  remove.addEventListener('click', () => { pendingImage = undefined; renderPending(); updateChatControls(); });
  wrap.appendChild(remove);
  if (item.status === 'error') {
    wrap.title = '上传失败，点击重试';
    img.addEventListener('click', () => { item.status = 'uploading'; renderPending(); updateChatControls(); void uploadPending(); });
  }
  host.appendChild(wrap);
}

/* ----------------------------- 轮次时间线与屏显快照回放 ----------------------------- */
const ROUND_SCREEN_LABEL: Record<RoundScreenState, string> = {
  pending: '屏显待定', rendered: '屏显已更新', none: '无新屏显', unmatched: '未匹配模板', failed: '渲染失败',
};

function roundStateSummary(round: Round): { stream: string; tool: string; screen: string } {
  const stream = round.status === 'streaming' ? '对话进行中' : round.status === 'error' ? '对话流失败' : '对话结束';
  const tool = round.status === 'streaming' ? '工具进行中'
    : round.toolCalls.length === 0 ? '无工具调用'
    : round.toolCalls.some(call => call.isError) ? '工具失败' : '工具成功';
  return { stream, tool, screen: ROUND_SCREEN_LABEL[round.screenState] };
}

function formatRoundTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function renderRounds() {
  if (!sandboxMode) return;
  ui.update({ historyClearDisabled: busy() || !rounds.length });
  const list = element('rounds-list');
  list.replaceChildren();
  element('rounds-empty').hidden = rounds.length > 0;
  rounds.forEach((round, index) => {
    const latest = index === rounds.length - 1;
    const article = document.createElement('details');
    article.className = 'round';
    article.dataset.roundId = round.id;
    if (latest || round.id === replayRoundId) article.open = true;
    if (round.id === replayRoundId) article.classList.add('active');
    const summary = document.createElement('summary');
    const chip = document.createElement('span');
    chip.className = 'round-chip';
    chip.textContent = `第 ${index + 1} 轮`;
    const states = document.createElement('span');
    states.className = 'round-states';
    const summaryText = roundStateSummary(round);
    for (const [text, state] of [
      [summaryText.stream, round.status === 'error' ? 'failed' : ''],
      [summaryText.tool, round.toolCalls.some(call => call.isError) ? 'failed' : round.toolCalls.length && round.status !== 'streaming' ? 'rendered' : ''],
      [summaryText.screen, round.screenState === 'pending' ? '' : round.screenState],
    ] as Array<[string, string]>) {
      const span = document.createElement('span');
      span.textContent = text;
      if (state) span.dataset.state = state;
      states.appendChild(span);
      states.appendChild(document.createTextNode(' · '));
    }
    states.lastChild?.remove();
    const time = document.createElement('span');
    time.className = 'round-time';
    time.textContent = formatRoundTime(round.startedAt);
    summary.append(chip, states, time);
    summary.addEventListener('click', () => selectRound(round.id));
    article.appendChild(summary);
    const body = document.createElement('div');
    body.className = 'round-body';
    const user = document.createElement('div'); user.className = 'round-user';
    if (round.image) { const img = document.createElement('img'); img.src = round.image.previewUrl; img.alt = round.image.name; user.appendChild(img); }
    user.appendChild(document.createTextNode(round.userText));
    body.appendChild(user);
    if (round.status === 'streaming') { const p = document.createElement('div'); p.className = 'round-progress'; p.textContent = '生成中…'; body.appendChild(p); }
    for (const block of round.blocks) {
      if (block.type === 'plugin_progress' && block.plugin) {
        const card = document.createElement('details');
        card.className = `tool-card${block.plugin.isError ? ' error' : ''}`;
        const cardSummary = document.createElement('summary');
        cardSummary.textContent = `${block.plugin.name}${block.plugin.done ? (block.plugin.isError ? ' · 失败' : ' · 完成') : ' · 进行中'}`;
        card.appendChild(cardSummary);
        for (const content of block.plugin.contents) { const pre = document.createElement('pre'); pre.textContent = safeText(content.content); card.appendChild(pre); }
        if (block.plugin.errorText) { const err = document.createElement('div'); err.className = 'round-error'; err.textContent = block.plugin.errorText; card.appendChild(err); }
        body.appendChild(card);
      } else if (block.type === 'say' && block.content) {
        const ai = document.createElement('div'); ai.className = 'round-ai';
        if (block.tts) { const tag = document.createElement('span'); tag.className = 'tts-tag'; tag.textContent = 'TTS'; ai.appendChild(tag); }
        ai.appendChild(document.createTextNode(block.content));
        body.appendChild(ai);
      }
    }
    if (round.status === 'error' && round.errorText) { const e = document.createElement('div'); e.className = 'round-error'; e.textContent = round.errorText; body.appendChild(e); }
    const screenLine = document.createElement('div');
    screenLine.className = 'round-screen';
    screenLine.dataset.state = round.screenState;
    const screenStrong = document.createElement('strong');
    screenStrong.textContent = ROUND_SCREEN_LABEL[round.screenState];
    screenLine.appendChild(screenStrong);
    if (round.screenNote) screenLine.appendChild(document.createTextNode(` · ${round.screenNote}`));
    body.appendChild(screenLine);
    const logs = document.createElement('button');
    logs.className = 'text-btn round-logs';
    logs.textContent = '查看本轮日志';
    logs.onclick = () => filterByRound(round.id);
    body.appendChild(logs);
    if (round.screenState === 'failed' && round.retryContent) {
      const retry = document.createElement('button');
      retry.type = 'button'; retry.className = 'round-retry'; retry.textContent = '重试本地渲染';
      retry.addEventListener('click', event => { event.stopPropagation(); void retryRoundRender(round); });
      body.appendChild(retry);
    }
    article.appendChild(body);
    list.appendChild(article);
  });
}

function selectRound(roundId: string) {
  if (busy()) { log('action-log', 'warn 轮次仍在落屏，暂不回看', 'WARN'); return; }
  const latest = rounds[rounds.length - 1];
  const round = rounds.find(item => item.id === roundId);
  if (!round?.snapshot || latest?.id === roundId) { resumeLive(); return; }
  applyRoundSnapshot(round);
}

function applyRoundSnapshot(round: Round) {
  if (!round.snapshot) return;
  replayRoundId = round.id;
  const badge = element('replay-badge');
  badge.textContent = `回放 · 第 ${roundIndex(round.id) + 1} 轮`;
  badge.hidden = false;
  setScreenChip(`回放 · 第 ${roundIndex(round.id) + 1} 轮`, 'replay');
  updateProvenanceLines(round.snapshot);
  ui.update({replay:true});
  updateChatControls();
  renderRounds();
  void renderScreen(cloneScreen(round.snapshot), { replay: true, statusText: '回放历史快照' });
}

function resumeLive() {
  if (replayRoundId === null) return;
  replayRoundId = null;
  element('replay-badge').hidden = true;
  ui.update({replay:false});
  setScreenChip(lastLiveChip.text, lastLiveChip.state);
  if (currentScreen) updateProvenanceLines(currentScreen);
  updateChatControls();
  renderRounds();
  if (currentScreen) void renderScreen(cloneScreen(currentScreen), { statusText: '恢复实时渲染' });
}

function clearHistory() {
  if (busy()) return;
  if (replayRoundId) resumeLive();
  filterByRound('');
  rounds = []; replayRoundId = null; chatSessionId = undefined;
  element('replay-badge').hidden = true;
  ui.update({replay:false});
  updateChatControls();
  renderRounds();
}

/* ----------------------------- 设备设置 / 机型切换 / Home Toast ----------------------------- */
function formatCoord(value: number): string { return String(Math.round(value * 1e5) / 1e5); }

function applyDeviceSettings() {
  const latRaw = element<HTMLInputElement>('device-lat').value.trim();
  const lngRaw = element<HTMLInputElement>('device-lng').value.trim();
  const lat = Number(latRaw); const lng = Number(lngRaw);
  const notice = element('device-notice');
  ui.update({
    latInvalid: !latRaw || !Number.isFinite(lat) || Math.abs(lat) > 90,
    lngInvalid: !lngRaw || !Number.isFinite(lng) || Math.abs(lng) > 180,
  });
  if (!latRaw || !lngRaw || !Number.isFinite(lat) || !Number.isFinite(lng)) { notice.textContent = '纬度/经度必须是数字'; return; }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) { notice.textContent = '纬度范围 -90 ~ 90，经度范围 -180 ~ 180'; return; }
  notice.textContent = '';
  deviceState = { lat, lng };
  updateDeviceApply();
  if (!currentScreen || currentScreen.nativeRender || currentScreen.xml === null) { notice.textContent = '当前画面无数据绑定，坐标将在下次渲染生效'; return; }
  void rebindCurrent({ ...currentScreen.dataSource, latitude: lat, longitude: lng });
}

function geolocationPermissionState(): Promise<PermissionState | 'unknown'> {
  return navigator.permissions.query({ name: 'geolocation' })
    .then(status => status.state)
    .catch(() => 'unknown' as const);
}

function updateDeviceApply() {
  const lat = element<HTMLInputElement>('device-lat').value.trim();
  const lng = element<HTMLInputElement>('device-lng').value.trim();
  ui.update({latInvalid:false, lngInvalid:false, geoDirty: !lat || !lng || Number(lat) !== deviceState.lat || Number(lng) !== deviceState.lng});
}

function locateDevice() {
  const notice = element('device-notice');
  if (!navigator.geolocation) { notice.textContent = '当前浏览器不支持地理定位'; return; }
  ui.update({ locating: true });
  void geolocationPermissionState().then(state => {
    if (state === 'denied') {
      ui.update({ locating: false });
      notice.textContent = '定位权限被拒绝：请在浏览器地址栏左侧或网站设置中允许本站定位后重试';
      return;
    }
    notice.textContent = '定位中…';
    navigator.geolocation.getCurrentPosition(
      position => {
        ui.write('device-lat', formatCoord(position.coords.latitude));
        ui.write('device-lng', formatCoord(position.coords.longitude));
        notice.textContent = '';
        ui.update({ locating: false });
        updateDeviceApply();
      },
      error => {
        ui.update({ locating: false });
        if (error.code === error.PERMISSION_DENIED) {
          notice.textContent = '定位权限被拒绝，请在浏览器设置中允许定位后重试';
          return;
        }
        if (error.code === error.POSITION_UNAVAILABLE) { notice.textContent = '当前位置信息不可用'; return; }
        // 超时计数包含授权弹窗等待：未授权与系统定位不可用的处置不同，按最新授权态区分指引。
        void geolocationPermissionState().then(latest => {
          notice.textContent = latest === 'granted'
            ? '定位超时：系统定位服务不可用或受限（macOS 检查系统设置→隐私与安全性→定位服务），可手动输入经纬度后点「应用」'
            : '定位超时：未获得定位授权（授权弹窗可能被忽略或拦截），请在地址栏左侧允许定位后重试，或手动输入经纬度后点「应用」';
        });
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 },
    );
  });
}

function setDeviceModel(model: 'S1' | 'G1') {
  deviceModel = model;
  const g1Row = element('g1-key-row');
  const debugRow = element('debug-key-row');
  const left = document.querySelector<HTMLButtonElement>('button[data-key="20"]')!;
  const right = document.querySelector<HTMLButtonElement>('button[data-key="19"]')!;

  if (model === 'G1') { g1Row.append(left, right); g1Row.hidden = false; }
  else { debugRow.prepend(left, right); g1Row.hidden = true; }
}

let homeToastTimer: number | undefined;
function showHomeToast() {
  const toast = element('home-toast');
  toast.hidden = false;
  if (homeToastTimer !== undefined) clearTimeout(homeToastTimer);
  homeToastTimer = window.setTimeout(() => { toast.hidden = true; homeToastTimer = undefined; }, 3000);
}

/* ----------------------------- DOM 绑定与启动 ----------------------------- */
function sendChatFromInput() {
  const text = chatInput.value.trim();
  if (!text) return;
  const image = pendingImage?.status === 'done' ? pendingImage : undefined;
  if (dispatchChat(text, image)) {
    ui.write('chat-input','');
    if (image) { pendingImage = undefined; renderPending(); }
    updateChatControls();
  }
}

function closePage() {
  if (stopped) return;
  stopped = true;
  ui.update({ stopped: true });
  void setCameraOn(false);
  session.abort();
  clearTimeout(stateTimeout);
  cancelAnimationFrame(frameRequest);
  closeCameraStream();
  recorderTeardown();
  ttsStopAudio();
  engine?.stop();
  engine = undefined;
}

function connectControls() {
  connectLogs();
  updateDeviceApply();
  for (const id of ['device-lat', 'device-lng']) element(id).addEventListener('edited',updateDeviceApply);
  onChoice('copy-scene', () => {
    const draft = editor.value;
    ui.update({ copyScene: (name: string) => {
      if (!name) return '请输入场景名称。';
      if (scenarios.has(name)) return '名称已使用，请更换名称。';
      if (scenarios.size >= 20) return '最多保留 20 个场景。';
      putScene(name, draft);
      activateScene(name);
      return '';
    } });
  });
  for (const button of keys) button.addEventListener('click', () => sendKey(Number(button.dataset.key)));
  element('original').addEventListener('click', () => {
    const original = screen.classList.toggle('original');
    ui.update({ original });
  });
  inspect.addEventListener('click', () => {
    const inspecting = screen.classList.toggle('inspect');
    inspect.setAttribute('aria-pressed', String(inspecting));
    if (!inspecting) {
      inspectInfo.textContent = '';
      engine?.module.ccall('wasm_inspect_clear', 'number', [], []);
    }
  });
  screen.addEventListener('click', event => {
    screen.focus({ preventScroll: true });
    if (bridge.stage !== 'ready' || !engine || inspect.getAttribute('aria-pressed') !== 'true') return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(canvas.width - 1, Math.round((event.clientX - rect.left) * canvas.width / rect.width)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.round((event.clientY - rect.top) * canvas.height / rect.height)));
    engine.module.ccall('wasm_inspect_click', 'number', ['number', 'number'], [x, y]);
  });
  editor.addEventListener('edited', () => {
    scenarios.set(selected, editor.value);
    clearEditorError();
    updateSceneStatus();
  });
  element('restore-data').onclick = () => {
    const original = initialScenes.get(selected);
    if (original === undefined) return;
    scenarios.set(selected, original);
    activateScene(selected);
  };
  element('format-json').onclick = () => {
    try {
      const formatted = JSON.stringify(parseScenario(editor.value), null, 2);
      if (appliedText === editor.value) appliedText = formatted;
      ui.write('data-source', formatted);
      scenarios.set(selected, formatted);
      clearEditorError();
      updateSceneStatus();
    } catch (error) { editorError((error as Error).message); }
  };
  onChoice('scenarios', name => { activateScene(name); void applyScenario(true); });
  element('apply').addEventListener('click', () => { void applyScenario(bridge.stage !== 'ready', 'apply'); });
  element('reset').addEventListener('click', () => { void applyScenario(true, 'reset'); });
  element('reload').addEventListener('click', () => { void reloadFromDisk(); });
  stopButton.addEventListener('click', async () => {
    try {
      ui.update({ stopping: true });
      const response = await fetch('./api/stop', { method: 'POST', signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error('stop');
      closePage();
      setStage('stopped', sandboxMode ? '联调已停止' : '预览已停止');
    } catch {
      ui.update({ stopping: false });
      (sandboxMode ? element('draft-notice') : sourceNotice).textContent = '未确认停止；请检查本地服务是否仍在运行。';
    }
  });
  onChoice('device-model', value => setDeviceModel(value as 'S1' | 'G1'));
  element('history-clear').addEventListener('click', clearHistory);
  element('resume-live').addEventListener('click', resumeLive);
  element('device-apply').addEventListener('click', applyDeviceSettings);
  element('device-locate').addEventListener('click', locateDevice);
  element('chat-send').addEventListener('click', sendChatFromInput);
  chatInput.addEventListener('edited', updateChatControls);
  chatInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendChatFromInput(); }
  });
  element('voice-btn').addEventListener('click', toggleVoice);
  element('voice-mock-send').addEventListener('click', () => {
    const input = element<HTMLInputElement>('voice-mock-input');
    const text = input.value.trim();
    if (!text) return;
    ui.write('voice-mock-input',''); element('voice-mock-row').hidden = true;
    dispatchChat(text);
  });
  element('image-upload-btn').addEventListener('click', () => element<HTMLInputElement>('image-file').click());
  element<HTMLInputElement>('image-file').addEventListener('change', event => {
    const target = event.target as HTMLInputElement;
    if (target.files?.length) void addImageFile(target.files[0]);
    target.value = '';
  });
  element('camera-toggle').addEventListener('click', () => { void setCameraOn(!cameraOn); });
  element('camera-capture').addEventListener('click', () => { void captureStill(true); });
  element('tts-replay').addEventListener('click', ttsToggle);
  element('home-toast-close').addEventListener('click', () => {
    element('home-toast').hidden = true;
    if (homeToastTimer !== undefined) { clearTimeout(homeToastTimer); homeToastTimer = undefined; }
  });
}

async function boot() {
  // 源摄取序列唯一入口：loadSource(true) 覆盖 empty 分支、磁盘场景激活与首次渲染。
  try { await loadSource(true); }
  catch { fail('source'); return; }
  if (!sandboxMode) {
    // 本地模板预览：不请求云端登录态/模板/对话；磁盘热更沿用编辑保护。
    if (!source) await renderHomeFallback();
    if (!captureMode) void pollState();
    return;
  }
  // 沙箱联调：混调保留草稿初始预览；纯云端走云端首帧（首页 Mock / 登录提示 / 内核桌面）。
  await loadCloudSession(!source);
  if (!captureMode) void pollState();
}

installShortcuts();
connectControls();
window.addEventListener('pagehide', event => { if (!event.persisted) closePage(); });
if (!captureMode) frameRequest = requestAnimationFrame(updateViewfinder);
void boot();
