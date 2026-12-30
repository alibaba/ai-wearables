// @date 2026-12-29
import type { WorkbenchBootstrap, WorkbenchDraftInfo } from '../src/aiui/workbench-types.ts';
import { workspaceStyles } from './styles.ts';

const deviceControls: ReadonlyArray<readonly [string, string, string, string]> = [
  ['10', '单击', 'Enter', 'Enter 确认'],
  ['27', '双击', 'Esc', 'Esc 返回'],
  ['17', '向前滑动', '↑', '↑ 上一项'],
  ['18', '向后滑动', '↓', '↓ 下一项'],
];

function OutlineIcon({ path }: { path: string }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round"><path d={path}/></svg>;
}

function FoldArrow() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>;
}

function GestureIcon({ button }: { button: string }) {
  const tap = button === '10' || button === '27';
  const width = tap ? 10 : 20;
  return <svg aria-hidden="true" width={width} height="20" viewBox={`0 0 ${width} 20`} fill="none"
    stroke="#222" strokeLinecap="round" strokeLinejoin="round">
    {tap ? <>
      <circle cx="5" cy="3" r="2" fill="#25e2a9" stroke="none"/>
      {button === '27' && <circle cx="5" cy="3" r="2.8" stroke="#25e2a9" strokeWidth=".6"/>}
      <path fill="white" d="M2 17Q.5 13 1.6 9L4 3Q5 1 6 3L5 8Q7 8 7 10Q10 10 9 13L7 18Q5 20 2 17Z"/>
      <path d="M5 8L4 11M7 10L6.5 12"/>
    </> : <>
      <path d="M9 15L4 12Q2 10 4 10L8 11L4 6Q3 4 5 4L9 7Q10 5 12 6Q15 5 17 10Q18 14 14 16Q12 17 9 15Z"/>
      <path d="M9 7L11 9M12 6L13.5 8"/>
      <path stroke="#25e2a9" strokeWidth=".8" d={button === '17' ? 'M12 3.5H17m-1-1 1 1-1 1' : 'M12 3.5H17M13 2.5l-1 1 1 1'}/>
    </>}
  </svg>;
}

function Viewport() {
  return <>
    <div className="optics"><div className="screen-scroll">
      <div className="viewport" id="viewfinder" tabIndex={0} aria-label="眼镜屏，支持设备按键快捷键">
        <canvas id="waft-canvas" width={640} height={480} aria-label="Waft-Lite 实时画布"/>
        <div className="viewport-loading" id="viewfinder-loading" aria-hidden="true">
          <span className="spinner"/><span id="viewfinder-loading-text">正在加载 Waft-Lite 内核...</span>
        </div>
        <div id="viewport-error" className="viewport-error" hidden><span id="viewport-error-text">本轮渲染失败，画面未确认；请重试本地渲染或检查模板。</span></div>
        <div id="replay-badge" className="replay-badge" hidden/>
        <div id="home-toast" className="home-toast" role="status" aria-live="polite" hidden>
          <button id="home-toast-close" type="button" aria-label="关闭提示">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="8" fill="#ff575d"/><path d="M5.2 5.2 L10.8 10.8 M10.8 5.2 L5.2 10.8" stroke="#fff" strokeWidth="1.6" strokeLinecap="round"/>
            </svg>
          </button>
          <span>已返回到首页</span>
        </div>
      </div>
    </div></div>
    <p hidden className="inspect-report" id="inspect-info" aria-live="polite"/>
    <div id="tts-card" className="tts-card" hidden aria-live="polite">
      <span className="tts-mark">TTS</span>
      <button id="tts-replay" type="button" aria-label="播放语音">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8.2 1.6 L4.3 4.5 H0.9 V10.5 H4.3 L8.2 13.4 Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
          <path d="M10.9 5.7 Q12.5 8 10.9 10.3 M13.5 3.4 Q16.8 8 13.5 12.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/>
        </svg>
      </button>
      <div id="tts-text" className="tts-text"/>
    </div>
  </>;
}

function DeviceKeys() {
  return <div className="controls">
    <h2 id="gestures-heading">眼镜输入模拟</h2>
    <div className="key-grid" id="gesture-row">
      {deviceControls.map(([button, label, shortcut, title]) => <button key={button} data-key={button} type="button" title={title} disabled>
        <span className="key-face" aria-hidden="false"><GestureIcon button={button}/><span>{label}</span></span><kbd aria-hidden="true">{shortcut}</kbd>
      </button>)}
    </div>
    <div className="key-grid g1-row" id="g1-key-row" hidden/>
    <details className="details" id="debug-keys" hidden><summary>扩展调试按键</summary><div className="toolbar" id="debug-key-row">
      <button type="button" data-key="20" disabled>LEFT</button><button type="button" data-key="19" disabled>RIGHT</button><button type="button" data-key="2" disabled>HOME</button>
      <button type="button" data-key="100" disabled>MEDIA_DOUBLE_CLICK</button><button type="button" data-key="200" disabled>VOICE_BACK</button>
    </div></details>
  </div>;
}

function Camera() {
  return <>
    <div className="camera-row" id="camera-region">
      <span className="cam-label"><OutlineIcon path="M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0"/><span>摄像头</span></span>
      <span data-ui="camera-toggle"/>
      <div className="camera-tools"><video id="camera-preview" playsInline muted autoPlay hidden/><span data-ui="camera-capture"/></div>
    </div>
    <p id="camera-notice" className="issue" role="status"/>
  </>;
}

function PreviewData({ hidden = false }: { hidden?: boolean }) {
  return <section data-region="preview-data" id="preview-data-region" aria-labelledby="preview-data-heading" hidden={hidden}>
    <details className="env-block" open>
      <summary><h2 id="preview-data-heading">预览数据</h2><FoldArrow/></summary>
      <div className="scene-picker"><span data-ui="scenarios"/><span data-ui="copy-scene"/></div>
      <div className="json-editor"><span data-ui="format-json"/><span data-ui="data-source"/></div>
      <p className="issue" id="editor-notice" role="alert"/>
      <p className="issue" id="source-notice" role="status"/>
      <div id="disk-update" hidden><span data-ui="reload"/></div>
    </details>
    <div className="actions"><span data-ui="restore-data"/><span data-ui="reset"/><span data-ui="apply"/></div>
    <span id="scene-status" role="status"/>
  </section>;
}

function Provenance({ hidden = false }: { hidden?: boolean }) {
  return <div className="provenance" id="provenance-region" hidden={hidden}>
    <div className="prov-row"><span className="prov-label">画面</span><span id="screen-state" className="screen-state" role="status">初始预览</span><span data-ui="resume-live"/></div>
    <div className="prov-row"><span className="prov-label">模板</span><span id="prov-template" className="prov-value mono">–</span></div>
    <div className="prov-row"><span className="prov-label">数据</span><span id="prov-data" className="prov-value">–</span></div>
  </div>;
}

function DeviceEnvironment() {
  return <div className="device-controls">
    <details className="env-block" id="device-settings" open>
      <summary><span>设备设置</span><FoldArrow/></summary>
      <div className="field-row toolbar"><span data-ui="device-lat"/><span data-ui="device-lng"/></div>
      <p id="device-notice" className="issue" role="status"/>
    </details>
    <div className="env-tools"><span data-ui="device-locate"/><span data-ui="device-apply"/></div>
  </div>;
}

function Screen({ sandbox = false, draft }: { sandbox?: boolean; draft: WorkbenchDraftInfo | null }) {
  const fileName = draft?.fileName ?? '';
  const label = draft?.name ? `${draft.name} / ${fileName}` : fileName;
  return <section className="panel" data-region="screen" id="screen-region" aria-labelledby="screen-heading">
    <div className="panel-title"><h2 id="screen-heading">眼镜输出模拟</h2><span className="grow"/>
      {(!sandbox || fileName) && <span data-ui="file-info" data-name={draft?.name || fileName || '本地模板'}
        data-label={sandbox ? '已接入本地草稿' : '当前模板'} data-filename={label} data-data={draft?.dataFile || '未指定数据文件'}/>}
      {!sandbox && <span id="revision" hidden/>}
      <span data-ui="original"/><button id="inspect" hidden aria-pressed="false" disabled>检查元素</button>
    </div>
    <p id="status" className="status" role="status" data-stage="starting">准备模拟器</p>
    {sandbox && <Provenance/>}
    <Viewport/>
    <DeviceKeys/>
    {sandbox ? <><Chat/><div className="env-group"><h2>环境与数据</h2><DeviceEnvironment/></div></> : <Camera/>}
  </section>;
}

function PageTitle({ sandbox = false }: { sandbox?: boolean }) {
  return <div className="page-title">
    <OutlineIcon path="M3 4h18v13H3z M12 17v4 M8 21h8 M10 8l5 2.5-5 2.5z"/>
    <h1>预览与调试</h1><span data-ui="device-model"/>
    {sandbox ? <span className="tag">沙箱联调</span> : <span className="tag" title="不调用沙箱工具">本地草稿</span>}
  </div>;
}

function SandboxHeader({ hidden = false, slug, draft }: { hidden?: boolean; slug?: string | null; draft?: WorkbenchDraftInfo | null }) {
  return <section className="console-head" id="sandbox-header" hidden={hidden}>
    {!hidden && <PageTitle sandbox/>}
    <div className="target-row">
      <span id="sandbox-env" className="env-badge">环境待确认</span>
      <span id="sandbox-target" className="mono">{slug}</span><span id="sandbox-name" className="skill-name"/>
      <span id="sandbox-connection" className="conn" data-state="pending" role="status">连接中…</span><span className="grow"/>
      {!hidden && <span data-ui="stop"/>}
    </div>
    <div className="draft-row">
      <span id="draft-link" hidden={!draft}>已接入本地草稿：<span id="draft-name" className="mono">{draft?.name ?? draft?.fileName}</span>
        {!hidden && <> · <small id="revision" className="revision mono"/></>}
      </span><span id="draft-notice" className="issue" role="status"/><span className="grow"/>
    </div>
    {!hidden && <span id="sandbox-guide" hidden/>}
    <p id="cloud-hint" className="cloud-hint" role="status" hidden/>
    <p id="template-list-notice" className="issue" role="status" hidden/>
  </section>;
}

function Chat({ hidden = false }: { hidden?: boolean }) {
  return <section className="send-wrap" data-region="send" id="chat-region" aria-labelledby="send-heading" hidden={hidden}>
    <p className="send-title" id="send-heading">发送新一轮调试</p>
    <div className="chat-card">
      <div id="pending-images" className="pending-images" hidden/><span data-ui="chat-input"/>
      <div id="voice-mock-row" className="voice-mock-row" hidden><span data-ui="voice-mock-input"/><span data-ui="voice-mock-send"/></div>
      <div className="input-actions">
        <span data-ui="image-upload-btn"/><input id="image-file" type="file" accept="image/*" hidden/>
        <span className="grow"/><span data-ui="voice-btn"/><span data-ui="chat-send"/>
      </div>
    </div>
    {!hidden && <Camera/>}
    <p className="send-risk">发送或部分按键可能执行 Skill 的业务工具</p>
  </section>;
}

function Rounds({ hidden = false }: { hidden?: boolean }) {
  return <section className="panel" data-region="rounds" id="rounds-region" aria-labelledby="rounds-heading" hidden={hidden}>
    <div className="panel-title"><h2 id="rounds-heading">调试轮次</h2><span className="grow"/><span data-ui="history-clear"/></div>
    <div id="rounds-list" className="rounds-list" aria-label="沙箱轮次时间线"/>
    <p id="rounds-empty" className="rounds-empty"><b>开始第一轮调试</b><br/>在对话框输入内容并发送，在这里查看工具调用和屏显结果。</p>
  </section>;
}

function Logs() {
  return <section className="panel" data-region="logs" id="logs-region" aria-labelledby="logs-heading">
    <div className="log-bar">
      <button id="logs-heading" aria-expanded="true" aria-controls="log-body">本次调试日志</button>
      <span id="errors" role="status"/><span className="grow"/><span data-ui="log-expand"/>
    </div>
    <div className="resize-handle" id="log-grip" role="separator" aria-orientation="horizontal" tabIndex={0} aria-label="调整日志高度" title="拖动调整高度，双击恢复默认"/>
    <div id="log-body">
      <div className="log-tools"><span data-ui="log-search"/><span data-ui="log-level"/><span data-ui="log-source"/><span data-ui="log-clear"/></div>
      <button type="button" id="log-round" hidden/>
      <div id="log-feed" title="按本机接收时间倒序排列" tabIndex={0} aria-label="日志记录">
        <ul id="action-log"/><ul id="image-log"/><ul id="kernel-log"/><p id="log-empty">暂无日志</p>
      </div>
      <button id="log-new" hidden>查看新日志</button>
    </div>
  </section>;
}

export function WorkbenchPage({ mode, slug, draft, cliName }: WorkbenchBootstrap) {
  const sandbox = mode === 'sandbox-debug';
  const divider = <div className="resize-handle" id="column-grip" role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label="调整左右栏宽度" title="拖动调整宽度，双击恢复默认"/>;
  return <>
    <style>{workspaceStyles}</style>
    <main>
      {sandbox ? <>
        <SandboxHeader slug={slug} draft={draft}/>
        <div className="card console-layout"><Screen sandbox draft={draft}/>{divider}<Rounds/></div>
        <PreviewData hidden/>
      </> : <>
        <header className="page-head"><PageTitle/>
          <div className="toolbar"><span id="sandbox-guide" data-ui="guide-label" data-cli={cliName}/><span data-ui="stop"/></div>
        </header>
        <div className="card template-layout">
          <div className="sim-column"><Screen draft={draft}/><div className="panel device-slot"><DeviceEnvironment/></div></div>
          {divider}<div className="panel env-group"><PreviewData/></div>
        </div>
        <SandboxHeader hidden/><Chat hidden/><Rounds hidden/><Provenance hidden/>
      </>}
      <Logs/>
    </main>
  </>;
}
