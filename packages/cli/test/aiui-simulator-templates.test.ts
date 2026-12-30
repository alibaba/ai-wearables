/**
 * 浏览器侧模拟器纯逻辑单元测试：沙箱 SSE 帧聚合、工具配对与失败判定、
 * 屏显定稿选源、TTS 文案合并与本地草稿优先混合匹配。
 * @date 2026-12-17
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  UI_TOOL_NAMES,
  UI_TOOL_DSL_MAP,
  createSandboxStreamAccumulator,
  dslPageNameOf,
  matchTemplateByRenderUri,
  pickRoundScreen,
  pickTalkText,
  recordToolCall,
  recordToolResult,
  resolveScreenTarget,
  type RemoteTemplateItem,
  type ScreenTemplatePick,
  type ToolCallRecord,
} from '../src/aiui/simulator-templates.js';

/* ----------------------------- 沙箱 SSE wire 夹具 ----------------------------- */

interface WireMessage {
  role: 'user' | 'assistant' | 'plugin';
  msg_id: string;
  mime_type: 'text/plain' | 'plugin/call' | 'plugin/result';
  content: string;
  status?: string;
  name?: string;
  plugin_call?: { name: string; arguments: string };
  meta_data?: { tool_invocation_id?: string; plugin_call_id?: string };
}

/** 一个 SSE data 帧：rawResponse 为 JSON 字符串（与 sandbox/chat 现网形态一致） */
function chunkOf(messages: WireMessage[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...extra, rawResponse: JSON.stringify({ data: { messages } }) });
}

function textMsg(msgId: string, content: string, status = 'processing'): WireMessage {
  return { role: 'assistant', msg_id: msgId, mime_type: 'text/plain', content, status };
}

function callMsg(invocationId: string, name: string, args: string, pluginCallId?: string): WireMessage {
  return {
    role: 'plugin',
    msg_id: `call-${invocationId}`,
    mime_type: 'plugin/call',
    content: '',
    plugin_call: { name, arguments: args },
    meta_data: { tool_invocation_id: invocationId, ...(pluginCallId ? { plugin_call_id: pluginCallId } : {}) },
  };
}

function resultMsg(invocationId: string | null, name: string, content: string): WireMessage {
  return {
    role: 'plugin',
    msg_id: `result-${invocationId ?? name}`,
    mime_type: 'plugin/result',
    content,
    name,
    meta_data: invocationId ? { tool_invocation_id: invocationId } : {},
  };
}

/** 成功 Render 结果：gwCommand 实体 + 外层 $ref 占位（现网实证形态） */
function renderResultText(uri: string, dataSource: Record<string, unknown>): string {
  return JSON.stringify({
    output: {
      code: '200',
      success: true,
      response: {
        deviceCommands: [{
          commandDomain: 'AliGenie.Screen',
          commandName: 'Render',
          gwCommand: {
            commandDomain: 'AliGenie.Screen',
            commandName: 'Render',
            payload: { uri, pageType: 'glass.app.page', data: { dataSource } },
          },
          payload: { uri, data: { $ref: '$.output.response.deviceCommands[0].gwCommand.payload.data' } },
        }],
      },
    },
  });
}

/** 失败结果：is_error + output.code 500，但 response 里仍带 Render 指令（不得上屏） */
const FAILED_RENDER_RESULT = JSON.stringify({
  output: {
    code: '500',
    success: false,
    message: '未找到对应模板未来7日天气',
    response: {
      deviceCommands: [{
        commandDomain: 'AliGenie.Screen',
        commandName: 'Render',
        gwCommand: {
          commandDomain: 'AliGenie.Screen',
          commandName: 'Render',
          payload: {
            uri: 'waft://lite/dsl/app/weather',
            pageType: 'glass.app.weather',
            data: { dataSource: { title: '天气' } },
          },
        },
      }],
    },
  },
  is_error: true,
});

function speakResultText(text: string): string {
  return JSON.stringify({
    deviceCommands: [{
      commandDomain: 'AliGenie.Speaker',
      commandName: 'Speak',
      gwCommand: { commandDomain: 'AliGenie.Speaker', commandName: 'Speak', payload: { text } },
      payload: { text },
    }],
  });
}

function matalkResultText(tts: string): string {
  return JSON.stringify({
    deviceCommands: [{
      commandName: 'MATalk',
      gwCommand: { payload: { tts, interactionInfo: { traceId: 'trace-1', mcpName: 'demo' } } },
    }],
  });
}

/* ----------------------------- 1. SSE 帧累积 ----------------------------- */

test('text/plain 同 msg_id 增量追加，complete 帧按 msg_id 只处理一次', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: true });
  acc.feedChunk(chunkOf([textMsg('m1', '你好')]));
  acc.feedChunk(chunkOf([textMsg('m1', '，世界', 'complete')]));
  // 同一 complete 帧重放（断线重连快照）不得重复追加
  acc.feedChunk(chunkOf([textMsg('m1', '，世界', 'complete')]));
  const settled = acc.settle('round-1');
  assert.equal(settled.finalText, '你好，世界');
  const sayBlocks = settled.blocks.filter(block => block.type === 'say');
  assert.equal(sayBlocks.length, 1);
  assert.equal(sayBlocks[0].content, '你好，世界');
  assert.equal(sayBlocks[0].status, 'complete');
  assert.deepEqual(sayBlocks[0].tts, { text: '你好，世界' });
});

test('全量回放帧（>1 个不同 complete text/plain msg_id）整帧丢弃', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: true });
  acc.feedChunk(chunkOf([textMsg('m1', '增量')]));
  acc.feedChunk(chunkOf([
    textMsg('a', '全文A', 'complete'),
    textMsg('b', '全文B', 'complete'),
    resultMsg('inv-replay', 'ui_page_render', renderResultText('waft://lite/dsl/app/page', {})),
  ]));
  const settled = acc.settle('round-2');
  assert.equal(settled.finalText, '增量');
  assert.equal(settled.blocks.length, 1);
  assert.equal(settled.toolCalls.length, 0);
});

test('trackSessionId=true 记录 chatSessionId；false（direct/invoke）绝不记录', () => {
  const chat = createSandboxStreamAccumulator({ trackSessionId: true });
  chat.feedChunk(JSON.stringify({ chatSessionId: 987654 }));
  chat.feedChunk(chunkOf([textMsg('m1', '对话正文')]));
  assert.equal(chat.settle('round-chat').sessionId, 987654);

  const invoke = createSandboxStreamAccumulator({ trackSessionId: false });
  invoke.feedChunk(JSON.stringify({ chatSessionId: 987654 }));
  invoke.feedChunk(chunkOf([textMsg('m1', '直调正文')]));
  const settled = invoke.settle('round-gw');
  assert.equal(settled.sessionId, undefined);
  assert.equal(Object.hasOwn(settled, 'sessionId'), false);
  assert.equal(settled.finalText, '直调正文');
});

test('非 JSON 帧与空内容纯文本帧静默忽略，不污染累积', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: true });
  acc.feedChunk('not-json');
  acc.feedChunk(chunkOf([textMsg('m0', '')]));
  acc.feedChunk(chunkOf([textMsg('m1', '正文')]));
  const settled = acc.settle('round-3');
  assert.equal(settled.finalText, '正文');
  assert.equal(settled.blocks.length, 1);
});

/* ----------------------------- 2. 工具配对与失败判定 ----------------------------- */

test('plugin/call → plugin/result 按 tool_invocation_id 配对（优先于 plugin_call_id）', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: true });
  const args = JSON.stringify({ templateName: 'v60-pour-over', dataSource: { title: '云端' } });
  acc.feedChunk(chunkOf([callMsg('inv-1', 'MW2nlC.ui_page_render', args, 'pc-dup')]));
  const midSettle = acc.settle('round-pair');
  assert.equal(midSettle.blocks.length, 1);
  assert.equal(midSettle.blocks[0].type, 'plugin_progress');
  assert.equal(midSettle.blocks[0].status, 'processing');
  assert.equal(midSettle.blocks[0].plugin?.done, false);
  assert.deepEqual(midSettle.blocks[0].plugin?.contents, [{ type: 'arguments', content: args }]);

  const resultText = renderResultText('waft://lite/dsl/app/v60-pour-over', { title: '云端' });
  acc.feedChunk(chunkOf([resultMsg('inv-1', 'MW2nlC.ui_page_render', resultText)]));
  // 并行调用：plugin_call_id 重复但 tool_invocation_id 不同 → 各自独立配对
  acc.feedChunk(chunkOf([callMsg('inv-2', 'MW2nlC.ui_page_render', '{}', 'pc-dup')]));
  acc.feedChunk(chunkOf([resultMsg('inv-2', 'MW2nlC.ui_page_render', renderResultText('waft://lite/dsl/app/other', {}))]));
  const settled = acc.settle('round-pair');
  assert.equal(settled.toolCalls.length, 2);
  assert.deepEqual(settled.toolCalls.map(record => record.callId), ['inv-1', 'inv-2']);
  assert.equal(settled.toolCalls[0].resultText, resultText);
  assert.ok(!settled.toolCalls[0].isError);
  const firstBlock = settled.blocks.find(block => block.key === 'tool-inv-1');
  assert.equal(firstBlock?.status, 'complete');
  assert.equal(firstBlock?.plugin?.done, true);
  assert.deepEqual(firstBlock?.plugin?.contents, [
    { type: 'arguments', content: args },
    { type: 'result', content: resultText },
  ]);
});

test('is_error / output.code 500 判失败：卡片标错且 deviceCommands 不进 pickRoundScreen', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: true });
  acc.feedChunk(chunkOf([callMsg('inv-e', 'ui_page_render', '{}')]));
  acc.feedChunk(chunkOf([resultMsg('inv-e', 'ui_page_render', FAILED_RENDER_RESULT)]));
  const settled = acc.settle('round-err');
  assert.equal(settled.toolCalls.length, 1);
  assert.equal(settled.toolCalls[0].isError, true);
  assert.equal(settled.toolCalls[0].errorText, '未找到对应模板未来7日天气');
  const block = settled.blocks.find(item => item.key === 'tool-inv-e');
  assert.equal(block?.plugin?.done, true);
  assert.equal(block?.plugin?.isError, true);
  assert.equal(block?.plugin?.errorText, '未找到对应模板未来7日天气');
  // 失败结果里的 Render 指令不得定稿上屏
  assert.equal(pickRoundScreen(settled.toolCalls, '', 'round-err', true), null);

  // 对照：同形成功结果可以定稿
  const ok = createSandboxStreamAccumulator({ trackSessionId: true });
  ok.feedChunk(chunkOf([callMsg('inv-ok', 'ui_page_render', '{}')]));
  ok.feedChunk(chunkOf([resultMsg('inv-ok', 'ui_page_render', renderResultText('waft://lite/dsl/app/weather', { title: '天气' }))]));
  const picked = pickRoundScreen(ok.settle('round-ok').toolCalls, '', 'round-ok', true);
  assert.equal(picked?.tpl.protocol, 'waft-template');
  assert.equal(picked?.tpl.uri, 'waft://lite/dsl/app/weather');
});

test('孤立 plugin/result 补建失败卡片；无 callId 的孤立结果各自独立留痕', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: false });
  acc.feedChunk(chunkOf([resultMsg('inv-orphan', 'ghost_tool', FAILED_RENDER_RESULT)]));
  const settled = acc.settle('round-orphan');
  assert.equal(settled.toolCalls.length, 1);
  assert.equal(settled.toolCalls[0].name, 'ghost_tool');
  assert.equal(settled.toolCalls[0].isError, true);
  assert.equal(settled.blocks.length, 1);
  assert.equal(settled.blocks[0].type, 'plugin_progress');
  assert.equal(settled.blocks[0].content, 'ghost_tool');
  assert.equal(settled.blocks[0].plugin?.done, true);
  assert.equal(settled.blocks[0].plugin?.isError, true);
  assert.deepEqual(settled.blocks[0].plugin?.contents, [{ type: 'result', content: FAILED_RENDER_RESULT }]);

  const noId = createSandboxStreamAccumulator({ trackSessionId: false });
  noId.feedChunk(chunkOf([resultMsg(null, 't1', FAILED_RENDER_RESULT)]));
  noId.feedChunk(chunkOf([resultMsg(null, 't2', '纯文本成功输出')]));
  const noIdSettled = noId.settle('round-noid');
  assert.equal(noIdSettled.toolCalls.length, 2);
  assert.equal(noIdSettled.blocks.length, 2);
  assert.equal(noIdSettled.toolCalls[0].isError, true);
  assert.ok(!noIdSettled.toolCalls[1].isError);
});

test('recordToolCall/recordToolResult 直接调用：callId 兜底与孤立结果命名', () => {
  const records: ToolCallRecord[] = [];
  const call = recordToolCall(records, {
    id: 'c1', role: 'ai', content: '', mimeType: 'plugin/call',
    pluginCall: { name: 'UiTool.list', arguments: '{"title":"列表"}' },
  });
  assert.ok(call.callId.startsWith('tc-'));
  assert.equal(call.name, 'UiTool.list');
  const paired = recordToolResult(records, {
    id: 'r1', role: 'ai', content: 'ok', mimeType: 'plugin/result', pluginCallId: call.callId, name: 'result_name',
  });
  assert.equal(paired, call);
  assert.equal(paired.name, 'UiTool.list');
  assert.equal(paired.resultText, 'ok');
  assert.ok(!paired.isError);
  const orphan = recordToolResult(records, {
    id: 'r2', role: 'ai', content: FAILED_RENDER_RESULT, mimeType: 'plugin/result', name: '孤立工具',
  });
  assert.equal(records.length, 2);
  assert.equal(orphan.name, '孤立工具');
  assert.equal(orphan.isError, true);
});

/* ----------------------------- 3. 定稿选源与 TTS 文案 ----------------------------- */

test('pickRoundScreen 取最后一个成功 result 的 Render，优先于 call 入参', () => {
  const records: ToolCallRecord[] = [
    {
      callId: 'a', name: 'ui_page_render',
      argsText: JSON.stringify({ templateName: 'page-a', dataSource: { title: 'A入参' } }),
      resultText: renderResultText('waft://lite/dsl/app/page-a', { title: 'A结果' }),
    },
    {
      callId: 'b', name: 'ui_page_render',
      argsText: JSON.stringify({ templateName: 'page-b', dataSource: { title: 'B入参' } }),
      resultText: renderResultText('waft://lite/dsl/app/page-b', { title: 'B结果' }),
    },
  ];
  const picked = pickRoundScreen(records, '', 'round-pick', true);
  assert.equal(picked?.tpl.protocol, 'waft-template');
  assert.equal(picked?.tpl.uri, 'waft://lite/dsl/app/page-b');
  assert.deepEqual(picked?.tpl.data, { title: 'B结果' });
  assert.equal(picked?.toolName, 'ui_page_render');
  assert.equal(picked?.fallback?.protocol, 'template-ref');
  assert.equal(picked?.fallback?.templateName, 'page-b');

  // 无 result 时回落最后一个带屏显入参的 call（template-ref）
  const argsOnly: ToolCallRecord[] = [{
    callId: 'c', name: 'ui_page_render',
    argsText: JSON.stringify({ templateName: 'page-c', dataSource: { title: 'C' } }),
  }];
  const argsPick = pickRoundScreen(argsOnly, '', 'round-args', true);
  assert.equal(argsPick?.tpl.protocol, 'template-ref');
  assert.equal(argsPick?.tpl.templateName, 'page-c');

  // 失败结果 + 带屏显入参：deviceCommands 被排除，但入参兜底仍保留（前端口径）
  const failedWithArgs: ToolCallRecord[] = [{
    callId: 'd', name: 'ui_page_render',
    argsText: JSON.stringify({ templateName: 'page-d' }),
    resultText: FAILED_RENDER_RESULT,
    isError: true,
    errorText: '未找到对应模板未来7日天气',
  }];
  const failedPick = pickRoundScreen(failedWithArgs, '', 'round-failed', true);
  assert.equal(failedPick?.tpl.protocol, 'template-ref');
  assert.equal(failedPick?.tpl.templateName, 'page-d');
});

test('$ref 外层 payload 跳过，取 gwCommand 实体；原生百科页走 native-render', () => {
  const records: ToolCallRecord[] = [{
    callId: 'ref', name: 'ui_page_render',
    resultText: renderResultText('waft://lite/dsl/app/page-x', { title: '实体数据' }),
  }];
  const picked = pickRoundScreen(records, '', 'round-ref', true);
  assert.equal(picked?.tpl.protocol, 'waft-template');
  assert.deepEqual(picked?.tpl.data, { title: '实体数据' });

  const baikePayload = {
    uri: 'chat://baike/page',
    pageType: 'chat.baike.page',
    data: { index: 1, messageId: 'm-1', hasNext: false, text: '百科正文' },
  };
  const baikeRecords: ToolCallRecord[] = [{
    callId: 'baike', name: 'baike_tool',
    resultText: JSON.stringify({
      deviceCommands: [{
        commandDomain: 'AliGenie.Screen',
        commandName: 'Render',
        gwCommand: { commandDomain: 'AliGenie.Screen', commandName: 'Render', payload: baikePayload },
        payload: baikePayload,
      }],
    }),
  }];
  const baikePick = pickRoundScreen(baikeRecords, '', 'round-baike', true);
  assert.equal(baikePick?.tpl.protocol, 'native-render');
  assert.deepEqual(baikePick?.tpl.nativeRender, [baikePayload]);
});

test('无自建 UI 且本轮无屏显工具时，以完整 TTS 文案兜底 chat://baike/page', () => {
  assert.deepEqual(pickRoundScreen([], '百科全文', 'round-9', false), {
    toolName: '默认百科页',
    tpl: {
      protocol: 'native-render',
      nativeRender: [{
        pageType: 'chat.baike.page',
        uri: 'chat://baike/page',
        data: { index: 1, messageId: 'round-9', hasNext: false, text: '百科全文' },
      }],
    },
  });
  assert.equal(pickRoundScreen([], '百科全文', 'round-9', true), null);
  assert.equal(pickRoundScreen([], '   ', 'round-9', false), null);
  // 有成功屏显工具时优先于百科兜底
  const records: ToolCallRecord[] = [{
    callId: 'u', name: 'UiTool.all_text', argsText: JSON.stringify({ title: '标题', subtitle: '副标题' }),
  }];
  const picked = pickRoundScreen(records, '百科全文', 'round-9', false);
  assert.equal(picked?.tpl.protocol, 'waft-dsl');
});

test('内置 UiTool DSL：全名与短名都命中，入参即 mockData', () => {
  assert.equal(UI_TOOL_NAMES.PIC_AND_TEXT, 'UiTool.pic_and_text');
  assert.equal(UI_TOOL_NAMES.LIST, 'UiTool.list');
  assert.equal(UI_TOOL_NAMES.ALL_TEXT, 'UiTool.all_text');
  assert.ok(UI_TOOL_DSL_MAP['UiTool.pic_and_text'].includes('<image src="{{image}}" width="200" height="200"/>'));
  assert.ok(UI_TOOL_DSL_MAP['UiTool.list'].includes('adapter-data="items"'));
  assert.ok(UI_TOOL_DSL_MAP['UiTool.all_text'].includes('font-size="36"'));

  const args = { image: 'https://img.example/a.png', title: '标题', subtitle: '副标题', content: '正文' };
  const records: ToolCallRecord[] = [{ callId: 'u1', name: 'UiTool.pic_and_text', argsText: JSON.stringify(args) }];
  const picked = pickRoundScreen(records, '', 'round-dsl', true);
  assert.equal(picked?.tpl.protocol, 'waft-dsl');
  assert.equal(picked?.tpl.dsl, UI_TOOL_DSL_MAP['UiTool.pic_and_text']);
  assert.deepEqual(picked?.tpl.data, args);

  const shortRecords: ToolCallRecord[] = [{ callId: 'u2', name: 'all_text', argsText: JSON.stringify({ title: 'T' }) }];
  assert.equal(pickRoundScreen(shortRecords, '', 'round-dsl', true)?.tpl.dsl, UI_TOOL_DSL_MAP['UiTool.all_text']);
});

test('pickTalkText：Speak 分片顺序合并，MATalk 兜底，失败记录跳过', () => {
  const speakRecords: ToolCallRecord[] = [
    { callId: 's1', name: 'AliGenie.Speaker#Speak', resultText: speakResultText('第一段') },
    { callId: 's2', name: 'AliGenie.Speaker#Speak', resultText: speakResultText('第二段') },
  ];
  assert.equal(pickTalkText(speakRecords), '第一段第二段');
  assert.equal(pickTalkText([{ callId: 'm1', name: 'MACE#MATalk', resultText: matalkResultText('页面渲染成功') }]), '页面渲染成功');
  assert.equal(pickTalkText([
    { callId: 'e1', name: 'x', isError: true, errorText: '失败', resultText: speakResultText('不该播报') },
    { callId: 'e2', name: 'x', resultText: FAILED_RENDER_RESULT },
    { callId: 'm2', name: 'MACE#MATalk', resultText: matalkResultText('兜底播报') },
  ]), '兜底播报');
  assert.equal(pickTalkText([]), null);
});

test('settle 无 assistant 正文时回落 Speak/MATalk 文案并补 say 块', () => {
  const acc = createSandboxStreamAccumulator({ trackSessionId: false });
  acc.feedChunk(chunkOf([callMsg('sp1', 'AliGenie.Speaker#Speak', '{}')]));
  acc.feedChunk(chunkOf([resultMsg('sp1', 'AliGenie.Speaker#Speak', speakResultText('第一段'))]));
  acc.feedChunk(chunkOf([callMsg('sp2', 'AliGenie.Speaker#Speak', '{}')]));
  acc.feedChunk(chunkOf([resultMsg('sp2', 'AliGenie.Speaker#Speak', speakResultText('第二段'))]));
  const settled = acc.settle('round-tts');
  assert.equal(settled.finalText, '第一段第二段');
  const say = settled.blocks.find(block => block.type === 'say');
  assert.equal(say?.key, 'say-round-tts');
  assert.equal(say?.content, '第一段第二段');
  assert.deepEqual(say?.tts, { text: '第一段第二段' });
});

/* ----------------------------- 4. 混合匹配 resolveScreenTarget ----------------------------- */

const V60_REMOTE: RemoteTemplateItem = {
  name: 'v60-pour-over',
  uri: 'waft://lite/dsl/cloud-app/v60-pour-over',
  templateXml: '<remote-v60/>',
  dataSourceMock: { title: '云端mock' },
};
const SUMMARY_REMOTE: RemoteTemplateItem = {
  name: 'summary-page',
  uri: 'waft://lite/dsl/cloud-app/summary-page',
  templateXml: '<remote-summary/>',
  dataSourceMock: { summary: 'mock' },
};
const LOCAL_DRAFT = {
  name: 'v60-pour-over',
  uri: 'waft://lite/dsl/local/v60-pour-over',
  xml: '<local-v60/>',
  dataSource: { title: '本地草稿' },
};

function waftPick(uri: string, data?: Record<string, unknown>, fallbackName?: string): ScreenTemplatePick {
  return {
    toolName: 'ui_page_render',
    from: 'result',
    tpl: { protocol: 'waft-template', uri, data },
    ...(fallbackName ? { fallback: { protocol: 'template-ref', templateName: fallbackName } } : {}),
  };
}

test('本地草稿同名优先：local XML + 云端 dataSource（Render uri 页面名段匹配）', () => {
  const resolved = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over', { title: '云端手冲' }),
    { remoteTemplates: [V60_REMOTE], localDraft: LOCAL_DRAFT },
  );
  assert.deepEqual(resolved, {
    protocol: 'waft-template',
    uri: LOCAL_DRAFT.uri,
    xml: '<local-v60/>',
    dataSource: { title: '云端手冲' },
    provenance: { template: { kind: 'local-draft', name: 'v60-pour-over' }, data: 'sandbox-render' },
  });
});

test('云端指向其他模板（summary-page）时命中远端 XML，不被本地草稿劫持', () => {
  const resolved = resolveScreenTarget(
    waftPick('waft://lite/dsl/cloud-app/summary-page', { summary: '云端摘要' }),
    { remoteTemplates: [V60_REMOTE, SUMMARY_REMOTE], localDraft: LOCAL_DRAFT },
  );
  assert.deepEqual(resolved, {
    protocol: 'waft-template',
    uri: SUMMARY_REMOTE.uri,
    xml: '<remote-summary/>',
    dataSource: { summary: '云端摘要' },
    provenance: { template: { kind: 'cloud-template', name: 'summary-page' }, data: 'sandbox-render' },
  });
});

test('云端 data 为空：先回落匹配远端模板 dataSourceMock，再回落 localDraft.dataSource', () => {
  const withMock = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over', {}),
    { remoteTemplates: [V60_REMOTE], localDraft: LOCAL_DRAFT },
  );
  assert.deepEqual(withMock, {
    protocol: 'waft-template',
    uri: LOCAL_DRAFT.uri,
    xml: '<local-v60/>',
    dataSource: { title: '云端mock' },
    provenance: { template: { kind: 'local-draft', name: 'v60-pour-over' }, data: 'cloud-mock' },
  });
  const noRemote = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over'),
    { remoteTemplates: [], localDraft: LOCAL_DRAFT },
  );
  assert.deepEqual(noRemote, {
    protocol: 'waft-template',
    uri: LOCAL_DRAFT.uri,
    xml: '<local-v60/>',
    dataSource: { title: '本地草稿' },
    provenance: { template: { kind: 'local-draft', name: 'v60-pour-over' }, data: 'local-preview' },
  });
});

test('localDraft.name 未设置：remoteTemplates ≤1 本地优先，>1 走远端 uri 匹配', () => {
  const unnamedDraft = { ...LOCAL_DRAFT, name: null };
  const sole = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over', { title: '云端' }),
    { remoteTemplates: [V60_REMOTE], localDraft: unnamedDraft },
  );
  assert.equal(sole?.protocol, 'waft-template');
  assert.equal(sole && 'xml' in sole ? sole.xml : '', '<local-v60/>');

  const many = resolveScreenTarget(
    waftPick('waft://lite/dsl/cloud-app/summary-page', { summary: '云端' }),
    { remoteTemplates: [V60_REMOTE, SUMMARY_REMOTE], localDraft: unnamedDraft },
  );
  assert.equal(many?.protocol, 'waft-template');
  assert.equal(many && 'xml' in many ? many.xml : '', '<remote-summary/>');
});

test('template-ref 具名引用：本地草稿按名优先，否则远端按名兜底，全不中返回 null', () => {
  const refPick: ScreenTemplatePick = {
    toolName: 'ui_page_render',
    from: 'args',
    tpl: { protocol: 'template-ref', templateName: 'v60-pour-over', data: { title: '入参数据' } },
  };
  const local = resolveScreenTarget(refPick, { remoteTemplates: [V60_REMOTE], localDraft: LOCAL_DRAFT });
  assert.deepEqual(local, {
    protocol: 'waft-template',
    uri: LOCAL_DRAFT.uri,
    xml: '<local-v60/>',
    dataSource: { title: '入参数据' },
    provenance: { template: { kind: 'local-draft', name: 'v60-pour-over' }, data: 'sandbox-reference' },
  });
  const remote = resolveScreenTarget(refPick, { remoteTemplates: [V60_REMOTE, SUMMARY_REMOTE] });
  assert.deepEqual(remote, {
    protocol: 'waft-template',
    uri: V60_REMOTE.uri,
    xml: '<remote-v60/>',
    dataSource: { title: '入参数据' },
    provenance: { template: { kind: 'cloud-template', name: 'v60-pour-over' }, data: 'sandbox-reference' },
  });
  const remoteMock = resolveScreenTarget(
    { toolName: 'ui_page_render', from: 'args', tpl: { protocol: 'template-ref', templateName: 'v60-pour-over' } },
    { remoteTemplates: [V60_REMOTE] },
  );
  assert.deepEqual(remoteMock, {
    protocol: 'waft-template',
    uri: V60_REMOTE.uri,
    xml: '<remote-v60/>',
    dataSource: { title: '云端mock' },
    provenance: { template: { kind: 'cloud-template', name: 'v60-pour-over' }, data: 'cloud-mock' },
  });
  assert.equal(resolveScreenTarget(
    { toolName: 'ui_page_render', from: 'args', tpl: { protocol: 'template-ref', templateName: '不存在' } },
    { remoteTemplates: [V60_REMOTE] },
  ), null);
});

test('Render uri 反查不中时按 fallback templateName 兜底（含本地草稿按名命中）', () => {
  const pick = waftPick('waft://lite/dsl/unknown-app/unknown-page', { title: '云端' }, 'v60-pour-over');
  const local = resolveScreenTarget(pick, { remoteTemplates: [V60_REMOTE, SUMMARY_REMOTE], localDraft: LOCAL_DRAFT });
  assert.deepEqual(local, {
    protocol: 'waft-template',
    uri: LOCAL_DRAFT.uri,
    xml: '<local-v60/>',
    dataSource: { title: '云端' },
    provenance: { template: { kind: 'local-draft', name: 'v60-pour-over' }, data: 'sandbox-render' },
  });
  const remote = resolveScreenTarget(pick, { remoteTemplates: [V60_REMOTE, SUMMARY_REMOTE] });
  assert.deepEqual(remote, {
    protocol: 'waft-template',
    uri: V60_REMOTE.uri,
    xml: '<remote-v60/>',
    dataSource: { title: '云端' },
    provenance: { template: { kind: 'cloud-template', name: 'v60-pour-over' }, data: 'sandbox-render' },
  });
  assert.equal(resolveScreenTarget(waftPick('waft://lite/dsl/unknown-app/unknown-page'), { remoteTemplates: [V60_REMOTE] }), null);
});

test('native-render / waft-dsl / markdown 分支按协议直出', () => {
  const payload = {
    uri: 'chat://baike/page',
    pageType: 'chat.baike.page',
    data: { index: 1, messageId: 'r', hasNext: false, text: '百科' },
  };
  assert.deepEqual(resolveScreenTarget(
    { toolName: '默认百科页', tpl: { protocol: 'native-render', nativeRender: [payload] } },
    { remoteTemplates: [] },
  ), { protocol: 'native-render', nativeRender: [payload], provenance: { template: { kind: 'native' }, data: 'reply-fallback' } });

  const dsl = UI_TOOL_DSL_MAP[UI_TOOL_NAMES.ALL_TEXT];
  assert.deepEqual(resolveScreenTarget(
    { toolName: 'UiTool.all_text', from: 'args', tpl: { protocol: 'waft-dsl', dsl, data: { title: 'T', subtitle: 'S' } } },
    { remoteTemplates: [], localDraft: LOCAL_DRAFT },
  ), { protocol: 'waft-dsl', xml: dsl, dataSource: { title: 'T', subtitle: 'S' }, provenance: { template: { kind: 'builtin-dsl', toolName: 'UiTool.all_text' }, data: 'tool-args' } });

  assert.deepEqual(resolveScreenTarget(
    { toolName: 'md_tool', from: 'result', tpl: { protocol: 'markdown', markdown: '# 标题' } },
    { remoteTemplates: [] },
  ), { protocol: 'markdown', markdown: '# 标题', provenance: { template: { kind: 'markdown' }, data: 'tool-content' } });
});

test('provenance：本地草稿携带修订号，Render 与具名引用数据来源可辨', () => {
  const draft = { ...LOCAL_DRAFT, revision: 5 };
  const render = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over', { title: '回包' }),
    { remoteTemplates: [V60_REMOTE], localDraft: draft },
  );
  assert.deepEqual(render && 'provenance' in render ? render.provenance : undefined, {
    template: { kind: 'local-draft', name: 'v60-pour-over', revision: 5 }, data: 'sandbox-render',
  });
  const reference = resolveScreenTarget(
    { toolName: 'ui_page_render', from: 'args', tpl: { protocol: 'template-ref', templateName: 'v60-pour-over', data: { title: '入参' } } },
    { remoteTemplates: [V60_REMOTE], localDraft: draft },
  );
  assert.deepEqual(reference && 'provenance' in reference ? reference.provenance : undefined, {
    template: { kind: 'local-draft', name: 'v60-pour-over', revision: 5 }, data: 'sandbox-reference',
  });
});

test('provenance：空数据回退标 empty，未命名草稿与内容来源分支不误标', () => {
  const emptyDraft = { ...LOCAL_DRAFT, dataSource: {} };
  const empty = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over'),
    { remoteTemplates: [], localDraft: emptyDraft },
  );
  assert.deepEqual(empty && 'provenance' in empty ? empty.provenance : undefined, {
    template: { kind: 'local-draft', name: 'v60-pour-over' }, data: 'empty',
  });
  const unnamed = resolveScreenTarget(
    waftPick('waft://lite/dsl/other-app/v60-pour-over', { title: 'X' }),
    { remoteTemplates: [V60_REMOTE], localDraft: { ...LOCAL_DRAFT, name: null } },
  );
  assert.deepEqual(unnamed && 'provenance' in unnamed ? unnamed.provenance : undefined, {
    template: { kind: 'local-draft', name: null }, data: 'sandbox-render',
  });
  const markdownArgs = resolveScreenTarget(
    { toolName: 'md_tool', from: 'args', tpl: { protocol: 'markdown', markdown: '# 入参' } },
    { remoteTemplates: [] },
  );
  assert.deepEqual(markdownArgs && 'provenance' in markdownArgs ? markdownArgs.provenance : undefined, {
    template: { kind: 'markdown' }, data: 'tool-args',
  });
  const nativeTool = resolveScreenTarget(
    { toolName: 'baike_tool', from: 'result', tpl: { protocol: 'native-render', nativeRender: [{ uri: 'chat://baike/page', pageType: 'chat.baike.page', data: { text: '正文' } }] } },
    { remoteTemplates: [] },
  );
  assert.deepEqual(nativeTool && 'provenance' in nativeTool ? nativeTool.provenance : undefined, {
    template: { kind: 'native' }, data: 'tool-content',
  });
});

test('pickScreenTemplate 标注定稿来源：result 定稿与 args 兜底可辨', () => {
  const resultRecords: ToolCallRecord[] = [{
    callId: 'p1', name: 'ui_page_render',
    resultText: renderResultText('waft://lite/dsl/app/page-a', { title: '结果' }),
  }];
  assert.equal(pickRoundScreen(resultRecords, '', 'round-from', true)?.from, 'result');
  const argsRecords: ToolCallRecord[] = [{
    callId: 'p2', name: 'ui_page_render',
    argsText: JSON.stringify({ templateName: 'page-a', dataSource: { title: '入参' } }),
  }];
  assert.equal(pickRoundScreen(argsRecords, '', 'round-from', true)?.from, 'args');
  assert.equal(pickRoundScreen([], '百科全文', 'round-from', false)?.from, undefined);
});

test('dslPageNameOf 与 matchTemplateByRenderUri：uri 全等优先，页面名段兜底', () => {
  assert.equal(dslPageNameOf('waft://lite/dsl/app/page'), 'page');
  assert.equal(dslPageNameOf('waft://lite/dsl/only-one-segment'), null);
  assert.equal(dslPageNameOf('chat://baike/page'), null);
  assert.equal(dslPageNameOf(undefined), null);

  const templates = [V60_REMOTE, SUMMARY_REMOTE];
  assert.equal(matchTemplateByRenderUri(templates, V60_REMOTE.uri), V60_REMOTE);
  // app_id 段不同源但页面名段相同 → 同名即同页
  assert.equal(matchTemplateByRenderUri(templates, 'waft://lite/dsl/other-app/summary-page'), SUMMARY_REMOTE);
  assert.equal(matchTemplateByRenderUri(templates, 'waft://lite/dsl/app/no-such-page'), null);
  assert.equal(matchTemplateByRenderUri(templates, undefined), null);
});

/* ----------------------------- 5. output 二次编码 JSON 字符串 ----------------------------- */

/** 现网 ui_page_render 实证：output 是 JSON 字符串而非对象 */
function stringifiedOutput(resultText: string): string {
  const parsed = JSON.parse(resultText);
  return JSON.stringify({ ...parsed, output: JSON.stringify(parsed.output) });
}

test('output 为 JSON 字符串时 Render 仍定稿上屏', () => {
  const records: ToolCallRecord[] = [{
    callId: 'c1',
    name: 'MW2nlC.ui_page_render',
    argsText: '',
    resultText: stringifiedOutput(renderResultText(V60_REMOTE.uri, { currentIndex: 1 })),
  }];
  const picked = pickRoundScreen(records, '', 'round-str-output', true);
  assert.equal(picked?.tpl.protocol, 'waft-template');
  assert.deepEqual(resolveScreenTarget(picked!, { remoteTemplates: [V60_REMOTE] }), {
    protocol: 'waft-template',
    uri: V60_REMOTE.uri,
    xml: '<remote-v60/>',
    dataSource: { currentIndex: 1 },
    provenance: { template: { kind: 'cloud-template', name: 'v60-pour-over' }, data: 'sandbox-render' },
  });
});

test('output 字符串内的 code 500 判失败：卡片标错并给出文案', () => {
  const resultText = JSON.stringify({
    output: JSON.stringify({ code: '500', success: false, message: '未找到对应模板' }),
  });
  const record = recordToolResult([], {
    id: 'r1', role: 'ai', content: resultText, mimeType: 'plugin/result', name: 'ui_page_render',
  });
  assert.equal(record.isError, true);
  assert.equal(record.errorText, '未找到对应模板');
});

test('output 为 JSON 字符串时 MATalk 文案仍可提取', () => {
  const resultText = JSON.stringify({
    output: JSON.stringify({
      response: {
        deviceCommands: [{ commandName: 'MATalk', gwCommand: { payload: { tts: '第二式左右开弓似射雕' } } }],
      },
    }),
  });
  assert.equal(pickTalkText([{ callId: 'c1', name: 'x', argsText: '', resultText }]), '第二式左右开弓似射雕');
});