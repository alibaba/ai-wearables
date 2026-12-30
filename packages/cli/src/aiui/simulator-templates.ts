/**
 * 浏览器侧模拟器纯逻辑：沙箱 SSE 帧聚合、内置 UiTool DSL、屏显定稿选源与本地草稿优先混合匹配。
 *
 * 纯数据与逻辑，零 node:* 依赖——编译产物同时运行于 Chromium 原生 ESM（<script type="module">）
 * 与 node:test。移植自 glasses-open-platform/src/pages/aistudio/simulator-templates.ts，
 * SSE 帧语义对齐 skill-editor.service.ts consumeSandboxSse 与 useSandboxDebugSession 帧处理器
 * （sandbox/chat 与 sandbox/direct/invoke 出参同构，共用同一套累积，差别只在 trackSessionId）。
 * @date 2026-12-17
 */

/* ----------------------------- 纯数据类型（wire 契约） ----------------------------- */

/** 内核原生 Render payload，保留云端分页、消息身份及扩展字段。 */
interface NativeRenderPayload extends Record<string, unknown> {
  uri: string;
  pageType: string;
  data: Record<string, unknown>;
}

/**
 * 模拟器模板（协议与前端 GlassesSimulator/types.ts WaftTemplate 同构）：
 * - waft-dsl：内置 UI 工具 DSL（dsl 字段承载 XML）
 * - markdown：markdown 文本（markdown 字段承载）
 * - waft-template：真机 Render 指令（uri 页面身份 + bundle XML 地址 + data 数据源）
 * - template-ref：工具入参只给模板名（templateName + dataSource），宿主按名反查补齐页面身份
 * - native-render：内核原生页（完整 Render payload 经 GMA 注入，不查找用户模板）
 */
interface WaftTemplate {
  protocol: 'waft-dsl' | 'markdown' | 'waft-template' | 'template-ref' | 'native-render';
  nativeRender?: NativeRenderPayload[];
  dsl?: string;
  markdown?: string;
  templateName?: string;
  uri?: string;
  bundle?: string;
  pageType?: string;
  data?: Record<string, unknown>;
}

/**
 * 归一化后的单条 SSE 消息（对齐前端 skill-editor.types.ts TestMessage）：
 * 只有 plugin/result 帧带 name；plugin/call 的工具名在 pluginCall.name；
 * 无配对 call 帧的孤立结果靠 name 命名卡片。
 */
interface TestMessage {
  id: string;
  role: 'user' | 'ai';
  content: string;
  latency?: number;
  mimeType?: 'text/plain' | 'plugin/call' | 'plugin/result';
  pluginCall?: { name: string; arguments: string };
  pluginCallId?: string;
  name?: string;
}

/** SSE 原始帧（sandbox/chat 与 sandbox/direct/invoke 同构 wire 形态） */
interface SseMessage {
  role?: 'user' | 'assistant' | 'plugin';
  msg_id?: string;
  mime_type?: 'text/plain' | 'plugin/call' | 'plugin/result';
  content?: string;
  status?: string;
  name?: string;
  plugin_call?: { name?: string; arguments?: string };
  meta_data?: { tool_invocation_id?: string; plugin_call_id?: string };
}

interface SseChunkData {
  chatSessionId?: number;
  rawResponse?: string | { data?: { messages?: SseMessage[] } };
}

/** 兼容直接指令数组、deviceCommands 以及 response/output.response 包装。 */
interface DeviceCommand {
  commandDomain?: string;
  commandName?: string;
  payload?: Record<string, any>;
  gwCommand?: DeviceCommand;
}

/** Render 指令解析结果：原生百科页、markdown 或 DSL 模板。 */
type RenderCommand =
  | { kind: 'native'; payloads: NativeRenderPayload[] }
  | { kind: 'markdown'; markdown: string }
  | { kind: 'dsl'; uri: string; bundle?: string; pageType?: string; data: Record<string, unknown> };

/** 一次工具调用的累积记录（chat 与 direct/invoke 共用同一形状） */
export interface ToolCallRecord {
  /** 配对键（meta_data.tool_invocation_id || plugin_call_id） */
  callId: string;
  name: string;
  argsText?: string;
  resultText?: string;
  /** 结果帧判定为失败（is_error / output.success=false / code 非 200） */
  isError?: boolean;
  /** 失败文案（取 result 的 message，兜底 maPattern） */
  errorText?: string;
}

/** 定稿选源结果 */
export interface ScreenTemplatePick {
  tpl: WaftTemplate;
  toolName: string;
  /** 定稿出处：result 定稿 / args 入参兜底；百科回复兜底为合成 pick，不带 from。 */
  from?: 'result' | 'args';
  /**
   * 具名引用兜底：定稿 tpl 为 waft-template（真机 Render 指令）时，附同轮 call 入参的
   * templateName 引用。Render 指令按 uri 反查模板可能不中（云端 uri 与列表 uri 不同源），
   * 按名反查是稳定路径。
   */
  fallback?: WaftTemplate;
}

/** 数据来源标签：在决定数据值的分支同时构造，不按 URI/对象非空反推。 */
export type ScreenDataOrigin =
  | 'sandbox-render' | 'sandbox-reference' | 'cloud-mock' | 'local-preview' | 'empty'
  | 'tool-content' | 'tool-args' | 'reply-fallback';

/** 模板来源标签：本地草稿携带名称与磁盘修订，云端模板携带真实名称。 */
export type ScreenTemplateOrigin =
  | { kind: 'local-draft'; name: string | null; revision?: number }
  | { kind: 'cloud-template'; name: string }
  | { kind: 'markdown' }
  | { kind: 'builtin-dsl'; toolName: string }
  | { kind: 'native' };

export interface ScreenProvenance { template: ScreenTemplateOrigin; data: ScreenDataOrigin }

/** 历史区展示块（沙箱链路消费的 ChatBlock 子集：say 正文 + plugin_progress 工具卡片） */
export interface ChatDisplayBlock {
  key: string;
  type: 'say' | 'plugin_progress';
  content: string;
  status: 'processing' | 'complete';
  /** plugin_progress 块配对结果（contents 保持原始文本：arguments / result） */
  plugin?: {
    name: string;
    contents: Array<{ type: 'arguments' | 'result'; content: string }>;
    done: boolean;
    isError?: boolean;
    errorText?: string;
  };
  /** say 块 TTS 播报文案（轮末合并挂到首个 say 块） */
  tts?: { text: string };
}

/** 云端模板摘要中屏显解析所需的最小形状（与 CloudTemplateSummary / UiTemplateSummary 结构兼容） */
export interface RemoteTemplateItem {
  name: string;
  uri: string;
  templateXml?: string | null;
  dataSourceMock?: Record<string, unknown> | null;
}

/** 屏显定稿解析结果：宿主可直接喂渲染引擎（native-render 走 GMA，其余 xml/markdown + 数据源）；provenance 供已上屏来源展示 */
export type ResolvedScreenTarget =
  | { protocol: 'native-render'; nativeRender: NativeRenderPayload[]; provenance: ScreenProvenance }
  | { protocol: 'markdown'; markdown: string; provenance: ScreenProvenance }
  | { protocol: 'waft-dsl'; xml: string; dataSource: Record<string, unknown>; provenance: ScreenProvenance }
  | { protocol: 'waft-template'; uri: string; xml: string; dataSource: Record<string, unknown>; provenance: ScreenProvenance };

/* ----------------------------- 内置 UiTool DSL（verbatim 移植） ----------------------------- */

/** 三种内置 UI 工具名（与服务端约定一致） */
export const UI_TOOL_NAMES = {
  PIC_AND_TEXT: 'UiTool.pic_and_text',
  LIST: 'UiTool.list',
  ALL_TEXT: 'UiTool.all_text',
} as const;

/** 图文：左图 + 右侧标题/副标题/正文 */
const DSL_PIC_AND_TEXT = `<view width="100%" height="100%" bg-color="#000000" flex-flow="row" flex-cross="center"
      pad-left="30" pad-right="30" column-gap="24">

  <!-- 左侧图片区 (200×200, 垂直居中) -->
  <image src="{{image}}" width="200" height="200"/>

  <!-- 右侧文字区 (宽356, 左对齐纵向排列) -->
  <view flex-flow="column" flex-cross="start" row-gap="8"
        width="356" height="fit-content">

    <!-- 标题：单行加粗 -->
    <label text="{{title}}" color="#00FF00" font-size="28" font-weight="bold"
           width="356" height="34" long-mode="dot"/>

    <!-- 来源/副标题：单行辅助信息 -->
    <label text="{{subtitle}}" color="#00A300" font-size="16"
           width="fit-content" height="22" opa="163"/>

    <!-- 正文：多行自动换行 -->
    <label text="{{content}}" color="#00FF00" font-size="18"
           long-mode="wrap" width="356" opa="194" margin-top="4"/>

  </view>

</view>`;

/** 列表：顶部标题 + recycle-view 列表项 */
const DSL_LIST = `<view width="100%" height="100%" bg-color="#000000" flex-flow="column">

  <!-- 顶部标题栏 (height=46) -->
  <view width="100%" height="46" flex-flow="row" flex-cross="center"
        pad-left="28" pad-right="28">
    <label text="{{title}}" color="#00FF00" font-size="24" font-weight="bold"
           width="fit-content" height="30"/>
  </view>

  <!-- 列表区 (height=244, item-height=70, 可见约 3.5 项) -->
  <recycle-view
    adapter-data="items"
    adapter-item="item"
    adapter-index="index"
    type-field="type"
    item-height="70"
    width="100%" height="244"
    show-scrollbar="false">

    <!-- 通用列表项：左图标 + 右文字（标题/副标题） -->
    <item-template item-height="70">
      <view width="100%" height="70" flex-flow="row" flex-cross="center"
            pad-left="28" pad-right="28" column-gap="16">

        <!-- 左侧图标 / 头像 -->
        <image src="{{item.icon}}" width="48" height="48"/>

        <!-- 右侧文字区：标题 + 副标题 -->
        <view flex-flow="column" flex-cross="start" row-gap="4"
              width="fit-content" height="fit-content">
          <label text="{{item.title}}" color="#00FF00" font-size="22"
                 font-weight="bold" width="fit-content" height="28"/>
          <label text="{{item.subtitle}}" color="#00A300" font-size="16"
                 width="fit-content" height="22" opa="194"/>
        </view>

      </view>
    </item-template>

  </recycle-view>

</view>`;

/** 纯文本：大标题 + 副标题居中 */
const DSL_ALL_TEXT = `<view width="100%" height="100%" bg-color="#000000"
      flex-flow="column" flex-main="center">

  <view width="100%" flex-flow="column" flex-cross="center" row-gap="12">

    <!-- 主标题：大字加粗居中，可多行 -->
    <label text="{{title}}" color="#00FF00" font-size="36" font-weight="bold"
           long-mode="wrap" width="560" text-align="center"/>

    <!-- 副标题：小字辅助色，可多行 -->
    <label text="{{subtitle}}" color="#00A300" font-size="18"
           long-mode="wrap" width="520" text-align="center" opa="194"/>

  </view>

</view>`;

/** 工具名 → dsl 字符串（全名，如 UiTool.all_text） */
export const UI_TOOL_DSL_MAP: Record<string, string> = {
  [UI_TOOL_NAMES.PIC_AND_TEXT]: DSL_PIC_AND_TEXT,
  [UI_TOOL_NAMES.LIST]: DSL_LIST,
  [UI_TOOL_NAMES.ALL_TEXT]: DSL_ALL_TEXT,
};

/** 短工具名 → dsl 字符串（plugin/call 消息里的 name 会去掉 "UiTool." 前缀） */
const UI_TOOL_SHORT_DSL_MAP: Record<string, string> = {
  pic_and_text: DSL_PIC_AND_TEXT,
  list: DSL_LIST,
  all_text: DSL_ALL_TEXT,
};

/** 取工具短名：去掉 "UiTool." 之类的前缀，只保留最后一段 */
function shortToolName(toolName: string): string {
  const idx = toolName.lastIndexOf('.');
  return idx >= 0 ? toolName.slice(idx + 1) : toolName;
}

/** 按工具名（全名或短名）取对应的 DSL 模板 */
function getUiToolDsl(toolName: string): string | undefined {
  return UI_TOOL_DSL_MAP[toolName] || UI_TOOL_SHORT_DSL_MAP[shortToolName(toolName)];
}

/** 判断工具名是否是内置可渲染的 UI 工具（兼容全名 UiTool.all_text 与短名 all_text） */
function isUiTool(toolName: string | undefined | null): boolean {
  if (!toolName) return false;
  return !!getUiToolDsl(toolName);
}

/** waft-dsl 模板 uri 前缀（真机 Render 指令下发，指向已注册模板的页面身份） */
const WAFT_DSL_URI_PREFIX = 'waft://lite/dsl/';

/**
 * 取 DSL 页面 uri 的页面名段（`waft://lite/dsl/<app_id>/<page_name>` 的 page_name）。
 * 非本契约 uri（无前缀 / 段数不足）返回 null。
 */
export function dslPageNameOf(uri: string | null | undefined): string | null {
  if (!uri || !uri.startsWith(WAFT_DSL_URI_PREFIX)) return null;
  const segments = uri.slice(WAFT_DSL_URI_PREFIX.length).split('/').filter(Boolean);
  return segments.length >= 2 ? segments[segments.length - 1] : null;
}

/**
 * 真机 Render 指令 uri → 云端模板摘要（宿主反查模板 XML 的入口）。
 *
 * 先按 uri 全等匹配；不中时按「页面名段」匹配——云端 Render 指令与 listTemplates 的 uri
 * 由服务端两处生成，app_id 段口径可能不同源，而末段 page_name 才是页面身份本体，
 * 同名即同页（列表按技能隔离，不存在跨技能撞段）。
 */
export function matchTemplateByRenderUri(
  templates: RemoteTemplateItem[],
  renderUri: string | null | undefined,
): RemoteTemplateItem | null {
  if (!renderUri) return null;
  const exact = templates.find((item) => item.uri === renderUri);
  if (exact) return exact;
  const pageName = dslPageNameOf(renderUri);
  if (!pageName) return null;
  return templates.find((item) => dslPageNameOf(item.uri) === pageName) ?? null;
}

/* ----------------------------- 工具结果解析 ----------------------------- */

/** 工具结果的 output 可能是二次编码 JSON 字符串（现网 ui_page_render 实证），统一解码为对象。 */
function decodeOutput(value: unknown): Record<string, any> | undefined {
  let raw = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch { return undefined; }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, any> : undefined;
}

/** 兼容直接指令数组、deviceCommands 以及 response/output.response 包装。 */
function extractDeviceCommands(resultStr: string): DeviceCommand[] | null {
  try {
    const result = JSON.parse(resultStr);
    const output = decodeOutput(result?.output);
    const commands = Array.isArray(result) ? result
      : result?.deviceCommands || result?.response?.deviceCommands || output?.response?.deviceCommands;
    return Array.isArray(commands)
      ? commands.filter((cmd: unknown) => cmd && typeof cmd === 'object')
      : null;
  } catch {
    return null;
  }
}

/**
 * 从工具调用结果中提取屏显 Render 指令。匹配 deviceCommand.payload.uri：
 * - chat://baike/page           → 内核原生百科页（完整 payload，经 GMA 注入）
 * - waft://lite/markdown         → markdown 文本（取 dataSource.markdown）
 * - waft://lite/dsl/<slug>/<page> → 模板渲染指令（uri 身份 + data.bundle XML 地址 +
 *   data.dataSource 数据 + payload.pageType）
 * gwCommand.payload 为实体、外层 payload.data 常是 $ref 引用，故 gwCommand 优先，$ref 占位跳过。
 */
function extractRenderFromResult(resultStr: string): RenderCommand | null {
  const commands = extractDeviceCommands(resultStr);
  if (!commands) return null;
  const nativePayloads: NativeRenderPayload[] = [];
  try {
    for (const cmd of commands) {
      const payloads = [cmd?.gwCommand?.payload, cmd?.payload];
      for (const payload of payloads) {
        const uri = payload?.uri;
        if (typeof uri !== 'string') continue;
        const data = payload?.data;
        // $ref 未解析引用（{ $ref: "$.response..." }）→ 跳过，取 gwCommand 的实体 data
        if (data && typeof data.$ref === 'string') continue;
        if (
          (cmd.gwCommand?.commandDomain ?? cmd.commandDomain) === 'AliGenie.Screen' &&
          (cmd.gwCommand?.commandName ?? cmd.commandName) === 'Render' &&
          uri === 'chat://baike/page' && payload?.pageType === 'chat.baike.page' &&
          data && typeof data === 'object' && !Array.isArray(data)
        ) {
          nativePayloads.push(payload as NativeRenderPayload);
          break; // gwCommand 与外层 payload 是同一指令，不能重复注入分片
        }
        const dataSource = data?.dataSource;
        if (uri === 'waft://lite/markdown') {
          const md = dataSource?.markdown;
          if (typeof md === 'string') return { kind: 'markdown', markdown: md };
        } else if (uri.startsWith(WAFT_DSL_URI_PREFIX)) {
          return {
            kind: 'dsl',
            uri,
            bundle: typeof data?.bundle === 'string' ? data.bundle : undefined,
            pageType: typeof payload?.pageType === 'string' ? payload.pageType : undefined,
            data: dataSource && typeof dataSource === 'object' ? dataSource : {},
          };
        }
      }
    }
  } catch {
    // ignore
  }
  return nativePayloads.length ? { kind: 'native', payloads: nativePayloads } : null;
}

/**
 * 从工具调用参数中提取 markdown 内容。
 * 支持 { markdown: "..." } 或 { dataSource: { markdown: "..." } } 两种格式。
 */
function extractMarkdownFromArgs(argsStr: string): string | null {
  try {
    const parsed = JSON.parse(argsStr);
    if (typeof parsed?.markdown === 'string') return parsed.markdown;
    if (typeof parsed?.dataSource?.markdown === 'string') return parsed.dataSource.markdown;
  } catch {
    // ignore
  }
  return null;
}

/**
 * 从工具调用参数中提取具名模板引用（ui_page_render 形态）：
 * { templateName: "未来7日天气", dataSource: {...} }。
 * dataSource 为空对象时返回 undefined，让宿主回落到模板自带的 dataSourceMock。
 */
function extractTemplateRefFromArgs(
  argsStr: string,
): { templateName: string; data?: Record<string, unknown> } | null {
  try {
    const parsed = JSON.parse(argsStr);
    const name = parsed?.templateName;
    if (typeof name !== 'string' || !name.trim()) return null;
    const dataSource = parsed?.dataSource;
    const hasData = dataSource && typeof dataSource === 'object' &&
      !Array.isArray(dataSource) && Object.keys(dataSource).length > 0;
    return { templateName: name.trim(), data: hasData ? dataSource : undefined };
  } catch {
    return null;
  }
}

function extractSpeakText(commands: DeviceCommand[]): string | null {
  const spoken: string[] = [];
  for (const cmd of commands) {
    const command = cmd.gwCommand ?? cmd;
    if (
      (command.commandDomain ?? cmd.commandDomain) === 'AliGenie.Speaker' &&
      (command.commandName ?? cmd.commandName) === 'Speak'
    ) {
      const text = command.payload?.text ?? cmd.payload?.text;
      if (typeof text === 'string' && text.trim()) spoken.push(text);
    }
  }
  return spoken.length ? spoken.join('') : null;
}

/**
 * 从工具结果提取 Speak 分片或 MACE MATalk 播报文案（无则 null）。
 * gwCommand.payload 为实体、外层 payload 常是 $ref 引用，故 gwCommand 优先（与 Render 同口径）。
 */
function extractTalkFromResult(resultStr: string | undefined | null): string | null {
  if (!resultStr) return null;
  if (parseToolResultError(resultStr)) return null;
  const commands = extractDeviceCommands(resultStr);
  if (!commands) return null;
  const spoken = extractSpeakText(commands);
  if (spoken) return spoken;
  for (const cmd of commands) {
    const typed = cmd as {
      commandName?: string;
      gwCommand?: { payload?: { tts?: unknown } };
      payload?: { tts?: unknown };
    };
    if (typed?.commandName !== 'MATalk') continue;
    const tts = typed.gwCommand?.payload?.tts ?? typed.payload?.tts;
    if (typeof tts === 'string' && tts.trim()) return tts;
  }
  return null;
}

/**
 * 工具结果失败判定 → 失败文案（成功返回 null）。
 *
 * sandbox 的 plugin/result 帧没有 meta_data.pluginResult，成败只写在 content JSON 里：
 * `is_error` 在顶层，`code` / `success` / `message` 在 `output` 下（部分工具与 mock 直接
 * 平铺在顶层），两处都认。实证失败样本：
 * `{"output":{"code":"500","success":false,"message":"未找到对应模板未来7日天气",
 *   "response":{"deviceCommands":[]}},"is_error":true}`
 */
function parseToolResultError(resultText: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(resultText);
  } catch {
    // 非 JSON 结果（纯文本工具输出）不判失败
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const root = parsed as Record<string, unknown>;
  const body = decodeOutput(root.output) ?? root;
  const { code } = body;
  const failed = root.is_error === true || body.is_error === true || body.success === false ||
    (typeof code === 'string' && code !== '' && code !== '200') ||
    (typeof code === 'number' && code !== 0 && code !== 200);
  if (!failed) return null;
  const message = body.message || body.maPattern || root.message;
  return typeof message === 'string' && message.trim() ? message.trim() : '工具执行失败';
}

/**
 * 工具调用**结果** → 模拟器模板（真机 Render 指令链路）。
 * 只认 result 里真实下发的屏显指令；工具失败（is_error / deviceCommands 为空）时返回 null，
 * 由调用方决定是否保留已按入参渲染的画面。
 */
function buildTemplateFromResult(resultStr: string | undefined | null): WaftTemplate | null {
  if (!resultStr) return null;
  if (parseToolResultError(resultStr)) return null;
  const render = extractRenderFromResult(resultStr);
  if (!render) return null;
  if (render.kind === 'native') return { protocol: 'native-render', nativeRender: render.payloads };
  if (render.kind === 'markdown') return { protocol: 'markdown', markdown: render.markdown };
  return {
    protocol: 'waft-template',
    uri: render.uri,
    bundle: render.bundle,
    pageType: render.pageType,
    data: render.data,
  };
}

/**
 * 工具调用**入参** → 模拟器模板（不依赖 result，call 帧到达即可上屏）。
 *
 * 优先级：具名模板引用（templateName + dataSource）> args 的 markdown 字段 > 内置 UI 工具 DSL。
 * 具名引用只带模板名，页面身份（uri / bundle / pageType）由宿主按名反查已加载模板补齐。
 */
function buildTemplateFromArgs(
  toolName: string | undefined | null,
  argsStr: string | undefined | null,
): WaftTemplate | null {
  if (!argsStr) return null;

  const ref = extractTemplateRefFromArgs(argsStr);
  if (ref) return { protocol: 'template-ref', templateName: ref.templateName, data: ref.data };

  const md = extractMarkdownFromArgs(argsStr);
  if (md) return { protocol: 'markdown', markdown: md };

  if (!toolName || !isUiTool(toolName)) return null;
  const dsl = getUiToolDsl(toolName);
  if (!dsl) return null;
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(argsStr);
    if (parsed && typeof parsed === 'object') data = parsed;
  } catch {
    // 入参未结束（流式中）或格式错误时，先用空 data 渲染，避免崩溃
  }
  return { protocol: 'waft-dsl', dsl, data };
}

/* ----------------------------- SSE 帧 → 工具调用记录 ----------------------------- */

/**
 * `plugin/call` 帧 → 追加一条记录并返回。调用方据 `record.callId` 建 UI 块 key，保证与后续
 * result 帧的配对键同源。callId 缺失时用时间戳兜底。
 */
export function recordToolCall(records: ToolCallRecord[], msg: TestMessage): ToolCallRecord {
  const record: ToolCallRecord = {
    callId: msg.pluginCallId || `tc-${Date.now()}`,
    name: msg.pluginCall?.name || '工具调用',
    argsText: msg.pluginCall?.arguments || '',
  };
  records.push(record);
  return record;
}

/**
 * `plugin/result` 帧 → 按 callId 配对补结果并判成败，返回被写入的记录。
 *
 * 无 callId 或配不上时**新建一条**（孤立结果也要留痕，否则失败彻底静默：既无卡片也无提示、
 * 画面不变却查不出原因）。无 callId 的记录不参与后续配对，避免多条孤立结果并到同一条上。
 * 工具名取 result 帧自带的 `name`——plugin/call 的名字在 `pluginCall.name`，两者不同源。
 */
export function recordToolResult(records: ToolCallRecord[], msg: TestMessage): ToolCallRecord {
  const callId = msg.pluginCallId || '';
  const errorText = parseToolResultError(msg.content) ?? undefined;
  const existing = callId ? records.find((item) => item.callId === callId) : undefined;
  if (existing) {
    existing.resultText = msg.content;
    existing.isError = !!errorText;
    existing.errorText = errorText;
    return existing;
  }
  const record: ToolCallRecord = {
    callId,
    name: msg.name || '工具调用',
    resultText: msg.content,
    isError: !!errorText,
    errorText,
  };
  records.push(record);
  return record;
}

/* ----------------------------- 定稿选源 ----------------------------- */

/**
 * 具名引用兜底定位：取定稿记录及之前的最后一个 templateName 引用（同轮可能多次渲染，
 * 取最近一次意图）；一个都没有时返回 null。
 */
function findNamedRefFallback(records: ToolCallRecord[], pickedIndex: number): WaftTemplate | null {
  let ref: WaftTemplate | null = null;
  for (let index = 0; index <= pickedIndex && index < records.length; index += 1) {
    const { argsText } = records[index];
    if (!argsText) continue;
    const found = extractTemplateRefFromArgs(argsText);
    if (found) ref = { protocol: 'template-ref', templateName: found.templateName, data: found.data };
  }
  return ref;
}

/**
 * 流末一次性定稿的屏显选源：**最后一个成功 result 的 Render 指令**（真机语义）
 * > **最后一个带屏显入参的 call**（上游 500 时仍能看到页面想画的屏）。
 *
 * 流式期间不逐帧上屏：一轮可能有数次 ui_page_render（模型重试 / 页面切换），逐次上屏会把
 * 同一页面反复重渲染。`buildTemplateFromResult` 对失败结果（is_error / deviceCommands 为空）
 * 返回 null，故失败工具的 deviceCommands 不会进入定稿。
 *
 * Render 指令命中（waft-template）时同时挂出同轮 call 的具名引用作兜底：uri 反查不中时
 * 宿主按名反查模板，跳转保证有稳定退路。
 */
function pickScreenTemplate(records: ToolCallRecord[]): ScreenTemplatePick | null {
  let picked: ScreenTemplatePick | null = null;
  let pickedIndex = -1;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.isError) continue;
    const tpl = buildTemplateFromResult(record.resultText);
    if (tpl) {
      if (tpl.protocol === 'native-render' && picked?.tpl.protocol === 'native-render') {
        tpl.nativeRender = [...(picked.tpl.nativeRender ?? []), ...(tpl.nativeRender ?? [])];
      }
      picked = { tpl, toolName: record.name, from: 'result' };
      pickedIndex = index;
    }
  }
  if (picked) {
    if (picked.tpl.protocol === 'waft-template') {
      const fallback = findNamedRefFallback(records, pickedIndex);
      if (fallback) picked = { ...picked, fallback };
    }
    return picked;
  }
  for (const record of records) {
    const tpl = buildTemplateFromArgs(record.name, record.argsText);
    if (tpl) picked = { tpl, toolName: record.name, from: 'args' };
  }
  return picked;
}

/** 无自建 UI 且本轮没有屏显工具时，以完整 TTS 文案打开内核百科页。 */
export function pickRoundScreen(
  records: ToolCallRecord[],
  finalText: string,
  roundId: string,
  hasUiTemplates: boolean,
): ScreenTemplatePick | null {
  const picked = pickScreenTemplate(records);
  if (picked || hasUiTemplates || !finalText.trim()) return picked;
  return {
    toolName: '默认百科页',
    tpl: {
      protocol: 'native-render',
      nativeRender: [{
        pageType: 'chat.baike.page',
        uri: 'chat://baike/page',
        data: { index: 1, messageId: roundId, hasNext: false, text: finalText },
      }],
    },
  };
}

/** Speak 分片按顺序合并；无 Speak 时沿用最后一个 MATalk 的定稿语义。 */
export function pickTalkText(records: ToolCallRecord[]): string | null {
  let talk: string | null = null;
  const spoken: string[] = [];
  for (const record of records) {
    if (record.isError || !record.resultText || parseToolResultError(record.resultText)) continue;
    const speech = extractSpeakText(extractDeviceCommands(record.resultText) ?? []);
    if (speech) spoken.push(speech);
    const tts = extractTalkFromResult(record.resultText);
    if (tts) talk = tts;
  }
  return spoken.length ? spoken.join('') : talk;
}

/* ----------------------------- 本地草稿优先混合匹配 ----------------------------- */

/** 非空数据源判定（空对象 / 数组 / null 都视为无数据） */
function hasDataSource(data: Record<string, unknown> | null | undefined): data is Record<string, unknown> {
  return !!data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length > 0;
}

/**
 * 屏显定稿 → 可渲染目标（混合模式解析核心）。
 *
 * 协议优先级：native-render（chat://baike/page 内核原生页）> waft-dsl（内置 UiTool.*）
 * > markdown > waft-template / template-ref（模板匹配）。
 *
 * 模板匹配走**本地草稿优先**：localDraft 存在且满足任一条件时本地胜出——
 * (a) localDraft.name 命中 dslPageNameOf(Render uri) 或定稿具名引用 templateName；
 * (b) remoteTemplates ≤ 1 且 localDraft.name 未设置（单模板技能即本地草稿）。
 * 本地胜出用 localDraft.xml + 云端 data；云端 data 为空时回落匹配远端模板的
 * dataSourceMock，再回落 localDraft.dataSource。否则按 matchTemplateByRenderUri
 * （uri 全等 → 页面名段）+ templateName 按名兜底匹配远端模板。全部不中返回 null。
 */
export function resolveScreenTarget(
  pick: ScreenTemplatePick,
  context: {
    remoteTemplates: RemoteTemplateItem[];
    localDraft?: { name?: string | null; uri: string; xml: string; dataSource: Record<string, unknown>; revision?: number } | null;
  },
): ResolvedScreenTarget | null {
  const { tpl } = pick;
  if (tpl.protocol === 'native-render') {
    if (!tpl.nativeRender?.length) return null;
    const data: ScreenDataOrigin = pick.from === undefined ? 'reply-fallback' : 'tool-content';
    return { protocol: 'native-render', nativeRender: tpl.nativeRender, provenance: { template: { kind: 'native' }, data } };
  }
  if (tpl.protocol === 'waft-dsl') {
    if (!tpl.dsl) return null;
    return {
      protocol: 'waft-dsl', xml: tpl.dsl, dataSource: tpl.data ?? {},
      provenance: { template: { kind: 'builtin-dsl', toolName: pick.toolName }, data: 'tool-args' },
    };
  }
  if (tpl.protocol === 'markdown') {
    if (!tpl.markdown) return null;
    const data: ScreenDataOrigin = pick.from === 'args' ? 'tool-args' : 'tool-content';
    return { protocol: 'markdown', markdown: tpl.markdown, provenance: { template: { kind: 'markdown' }, data } };
  }

  // waft-template / template-ref：本地草稿优先的模板匹配
  const { remoteTemplates, localDraft } = context;
  const renderUri = tpl.protocol === 'waft-template' ? tpl.uri : undefined;
  const templateName = ((tpl.protocol === 'template-ref' ? tpl.templateName : pick.fallback?.templateName) || '').trim();
  // 云端数据源优先级：Render 指令 data > 具名引用入参 data（与前端 renderToolTemplate 同口径）；
  // 来源标签与取值在同一分支构造：Render 实体数据 → sandbox-render，具名引用入参 → sandbox-reference。
  const renderData = tpl.protocol === 'waft-template' && hasDataSource(tpl.data) ? tpl.data : undefined;
  const referenceData = renderData ? undefined
    : tpl.protocol === 'template-ref' && hasDataSource(tpl.data) ? tpl.data
    : hasDataSource(pick.fallback?.data) ? pick.fallback?.data : undefined;
  const cloudData = renderData ?? referenceData;
  const cloudDataOrigin: ScreenDataOrigin = renderData ? 'sandbox-render' : 'sandbox-reference';
  const remoteMatch = matchTemplateByRenderUri(remoteTemplates, renderUri)
    ?? (templateName ? remoteTemplates.find((item) => (item.name || '').trim() === templateName) ?? null : null);

  const draftName = (localDraft?.name || '').trim();
  const draftWins = !!localDraft && (
    (draftName !== '' && (draftName === dslPageNameOf(renderUri) || draftName === templateName))
    || (draftName === '' && remoteTemplates.length <= 1)
  );
  if (draftWins && localDraft) {
    const remoteMock = remoteMatch && hasDataSource(remoteMatch.dataSourceMock) ? remoteMatch.dataSourceMock : undefined;
    const dataSource = cloudData ?? remoteMock ?? localDraft.dataSource;
    const data: ScreenDataOrigin = cloudData ? cloudDataOrigin
      : remoteMock ? 'cloud-mock'
      : hasDataSource(localDraft.dataSource) ? 'local-preview' : 'empty';
    const template: ScreenTemplateOrigin = {
      kind: 'local-draft', name: draftName || null,
      ...(localDraft.revision === undefined ? {} : { revision: localDraft.revision }),
    };
    return { protocol: 'waft-template', uri: localDraft.uri, xml: localDraft.xml, dataSource, provenance: { template, data } };
  }

  if (!remoteMatch || !remoteMatch.templateXml) return null;
  const data: ScreenDataOrigin = cloudData ? cloudDataOrigin
    : hasDataSource(remoteMatch.dataSourceMock) ? 'cloud-mock' : 'empty';
  return {
    protocol: 'waft-template',
    uri: remoteMatch.uri,
    xml: remoteMatch.templateXml,
    dataSource: cloudData ?? remoteMatch.dataSourceMock ?? {},
    provenance: { template: { kind: 'cloud-template', name: remoteMatch.name }, data },
  };
}

/* ----------------------------- 沙箱 SSE 帧聚合 ----------------------------- */

/**
 * 一轮沙箱流的帧聚合器（sandbox/chat 与 sandbox/direct/invoke 共用）：
 * feedChunk 逐帧喂入 SSE `data:` 载荷 JSON，settle 轮末一次性定稿。
 */
export interface SandboxStreamAccumulator {
  /**
   * 消费一个 SSE data 帧 JSON：
   * - chatSessionId 仅在 trackSessionId === true 时记录（direct/invoke 不回写聊天 sessionId）；
   * - 一帧里出现多条不同 msg_id 的 complete text/plain 视为全量回放，整帧丢弃；
   * - text/plain 同 msg_id 追加（增量语义），complete 帧按 msg_id 只处理一次；
   * - plugin/call 建进展卡片（contents=arguments，done=false），plugin/result 按
   *   meta_data.tool_invocation_id || plugin_call_id 配对补结果并判成败；
   *   无配对 call 的孤立结果补建已完成卡片（失败不静默）。
   */
  feedChunk(rawJsonText: string): void;
  /** 轮末定稿：合并 say 正文为 finalText（无正文回落 pickTalkText），挂 TTS 到首个 say 块 */
  settle(roundId: string): {
    sessionId?: number;
    finalText: string;
    blocks: ChatDisplayBlock[];
    toolCalls: ToolCallRecord[];
  };
}

/**
 * 创建一轮沙箱流的帧聚合器。trackSessionId 区分两条入口：chat 传 true（首轮从帧取
 * chatSessionId 续传多轮）；direct/invoke 传 false——它带回的会话号不能写回，
 * 否则下一轮 chat 会把直调的会话号续传上去，污染多轮对话。
 */
export function createSandboxStreamAccumulator(options: { trackSessionId: boolean }): SandboxStreamAccumulator {
  const { trackSessionId } = options;
  let sessionId: number | undefined;
  const blocks: ChatDisplayBlock[] = [];
  const toolCalls: ToolCallRecord[] = [];
  /** 已 complete 的 text/plain msg_id 去重（防重连快照重复气泡） */
  const seenMsgIds = new Set<string>();

  /** 归一化消息 → 展示块与工具记录（对齐 useSandboxDebugSession.onMessage） */
  function applyMessage(msg: TestMessage): void {
    if (msg.mimeType === 'plugin/call') {
      const record = recordToolCall(toolCalls, msg);
      blocks.push({
        key: `tool-${record.callId}`,
        type: 'plugin_progress',
        content: record.name,
        status: 'processing',
        plugin: {
          name: record.name,
          contents: [{ type: 'arguments', content: record.argsText ?? '' }],
          done: false,
        },
      });
      return;
    }
    if (msg.mimeType === 'plugin/result') {
      const record = recordToolResult(toolCalls, msg);
      // UI 文案取 result 帧自带的 name（配对上时 record.name 是 call 帧的名字，不能命名孤立卡片）
      const toolName = msg.name || '工具调用';
      const key = `tool-${record.callId}`;
      const idx = blocks.findIndex((block) => block.key === key);
      const existing = idx >= 0 ? blocks[idx] : undefined;
      if (existing?.plugin) {
        blocks[idx] = {
          ...existing,
          status: 'complete',
          plugin: {
            ...existing.plugin,
            contents: [...existing.plugin.contents, { type: 'result', content: msg.content }],
            done: true,
            isError: !!record.errorText,
            errorText: record.errorText,
          },
        };
      } else {
        // 无配对 call 帧的孤立结果：补一张已完成卡片，失败不静默
        const orphanKey = record.callId ? key : `tool-orphan-${Date.now()}-${blocks.length}`;
        blocks.push({
          key: orphanKey,
          type: 'plugin_progress',
          content: toolName,
          status: 'complete',
          plugin: {
            name: toolName,
            contents: [{ type: 'result', content: msg.content }],
            done: true,
            isError: !!record.errorText,
            errorText: record.errorText,
          },
        });
      }
      return;
    }
    // text/plain：同 msg_id 追加（增量语义）
    const sayKey = `say-${msg.id}`;
    const idx = blocks.findIndex((block) => block.key === sayKey);
    if (idx >= 0) {
      blocks[idx] = { ...blocks[idx], content: blocks[idx].content + msg.content };
    } else {
      blocks.push({ key: sayKey, type: 'say', content: msg.content, status: 'processing' });
    }
  }

  function feedChunk(rawJsonText: string): void {
    let chunk: SseChunkData;
    try {
      chunk = JSON.parse(rawJsonText) as SseChunkData;
    } catch {
      return; // 忽略非 JSON 数据
    }
    if (!chunk || typeof chunk !== 'object') return;
    if (trackSessionId && typeof chunk.chatSessionId === 'number' && chunk.chatSessionId) {
      sessionId = chunk.chatSessionId;
    }
    if (!chunk.rawResponse) return;
    let rawRes: { data?: { messages?: SseMessage[] } } | null;
    try {
      rawRes = typeof chunk.rawResponse === 'string' ? JSON.parse(chunk.rawResponse) : chunk.rawResponse;
    } catch {
      return;
    }
    const messages = rawRes?.data?.messages;
    if (!Array.isArray(messages)) return;
    // 全量回放判定：包含多条不同 msg_id 的 complete 文本消息 → 整帧丢弃，防快照双份追加
    const completeTextMsgIds = new Set(
      messages
        .filter((msg) => msg?.status === 'complete' && msg?.mime_type === 'text/plain' && msg?.msg_id)
        .map((msg) => msg.msg_id as string),
    );
    if (completeTextMsgIds.size > 1) return;

    for (const sseMsg of messages) {
      if (!sseMsg || (sseMsg.role !== 'plugin' && sseMsg.role !== 'assistant')) continue;
      // 跳过空内容的纯文本消息
      if (!sseMsg.content && sseMsg.mime_type !== 'plugin/call' && sseMsg.mime_type !== 'plugin/result') continue;
      // 已完成的文本消息只处理一次，防止重复气泡
      if (sseMsg.status === 'complete' && sseMsg.mime_type === 'text/plain' && sseMsg.msg_id) {
        if (seenMsgIds.has(sseMsg.msg_id)) continue;
        seenMsgIds.add(sseMsg.msg_id);
      }
      const msgId = sseMsg.msg_id || `sse-${Date.now()}`;
      // 并行调用时 plugin_call_id 会重复，优先用 tool_invocation_id 作为唯一配对键
      const pluginCallId = sseMsg.meta_data?.tool_invocation_id || sseMsg.meta_data?.plugin_call_id;
      if (sseMsg.mime_type === 'plugin/call') {
        applyMessage({
          id: msgId,
          role: 'ai',
          content: sseMsg.content || '',
          mimeType: 'plugin/call',
          pluginCall: sseMsg.plugin_call
            ? { name: sseMsg.plugin_call.name || '', arguments: sseMsg.plugin_call.arguments || '' }
            : undefined,
          pluginCallId,
        });
      } else if (sseMsg.mime_type === 'plugin/result') {
        applyMessage({
          id: msgId,
          role: 'ai',
          content: sseMsg.content || '',
          mimeType: 'plugin/result',
          name: sseMsg.name,
          pluginCallId,
        });
      } else {
        applyMessage({ id: msgId, role: 'ai', content: sseMsg.content || '', mimeType: 'text/plain' });
      }
    }
  }

  function settle(roundId: string): {
    sessionId?: number;
    finalText: string;
    blocks: ChatDisplayBlock[];
    toolCalls: ToolCallRecord[];
  } {
    // 合并各 say 正文为本轮 TTS 播报文案；仅下发 Speak/MATalk 的工具轮也进入同一展示通道
    const finalText = blocks
      .filter((block) => block.type === 'say')
      .map((block) => block.content)
      .join('\n')
      .trim() || pickTalkText(toolCalls) || '';
    if (finalText && !blocks.some((block) => block.type === 'say')) {
      blocks.push({ key: `say-${roundId}`, type: 'say', content: finalText, status: 'complete' });
    }
    const firstSayIdx = blocks.findIndex((block) => block.type === 'say');
    if (firstSayIdx >= 0 && finalText) {
      blocks[firstSayIdx] = { ...blocks[firstSayIdx], status: 'complete', tts: { text: finalText } };
    }
    const settled: {
      sessionId?: number;
      finalText: string;
      blocks: ChatDisplayBlock[];
      toolCalls: ToolCallRecord[];
    } = { finalText, blocks: [...blocks], toolCalls: [...toolCalls] };
    if (trackSessionId && sessionId !== undefined) settled.sessionId = sessionId;
    return settled;
  }

  return { feedChunk, settle };
}