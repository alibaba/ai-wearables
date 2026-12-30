/**
 * 平台全屏工作台。屏幕内容的尺寸和 Waft 坐标由独立视窗维护。
 * @date 2026-12-29
 */
export const workspaceStyles = `
:root{--mono:var(--dt-fontFamilyCode,Menlo,monospace)}
body{margin:0;background:var(--workbench-bg);color:var(--ink)}
body[data-workbench]{color-scheme:light;--panel:#fff;--control:#fff;--success:#1a7f37;
--danger-soft:rgba(255,87,93,.08);--control-radius:8px}
main{margin:auto}
h1,h2,p,ul{margin:0}
h1{letter-spacing:-.02em}
small{color:var(--muted)}
.mono{font-family:var(--mono)}
.grow{flex:1 1 auto;min-width:0}
.issue{color:var(--warn);overflow-wrap:anywhere;font-size:12px}
.issue:not(:empty){margin-top:4px}
.page-head{justify-content:space-between}
.page-title{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.tag{border-radius:4px;padding:3px 8px;background:var(--dt-colorBorderSecondary);color:var(--dt-colorTextSecondary);font-size:12px}
.toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.panel-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
button:not([class*="ant-"]){font:inherit;cursor:pointer;color:inherit;background:white;border:1px solid var(--line);border-radius:8px;padding:4px 10px}
button:disabled:not([class*="ant-"]){opacity:.5;cursor:default}
.status{border-radius:999px;padding:4px 10px;background:#fff7e6;color:#d48806;font-size:13px;font-weight:650}
.status[data-stage=ready]{background:rgba(0,17,255,.06);color:var(--accent)}
.status:is([data-stage=error],[data-stage=stopped]){background:rgba(255,87,93,.08);color:var(--danger)}
.revision{font:11px var(--mono)}
.details{border-top:1px solid var(--line-soft);padding:8px 0}
.details:first-of-type{margin-top:8px;border-top:none}
summary{cursor:pointer;font-size:13px;font-weight:650}
.details[open]>summary{margin-bottom:6px}
.details ul{list-style:none;padding:0;max-height:130px;overflow:auto}
.details li{padding:4px 0;border-top:1px solid var(--line-soft);white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.4 var(--mono)}
.optics{min-width:0}
.screen-scroll{overflow-x:auto;padding:1px;margin-inline:-1px}
.viewport{margin:auto;max-width:640px;width:100%;aspect-ratio:640/290;position:relative;overflow:hidden;background:#000;border-radius:12px}
.viewport.original{width:640px;max-width:none}
.viewport:focus-visible{outline-offset:-3px}
#waft-canvas{position:absolute;inset:0 0 auto 0;display:block;width:100%!important;height:auto!important;transform:translateY(-29.583333%)}
.viewport-loading{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:rgba(0,0,0,.84);color:#d6e2df;font:12px/1.4 var(--mono);pointer-events:none}
.viewport-loading[hidden]{display:none}
.spinner{width:24px;height:24px;border:2px solid rgba(0,17,255,.22);border-top-color:var(--accent);border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.viewport-error{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(20,0,0,.82);color:#ffb3b3;font:12px/1.4 var(--mono);text-align:center;overflow-wrap:anywhere;z-index:2}
.viewport-error[hidden]{display:none}
.inspect canvas{cursor:crosshair}
.inspect-report{min-height:1.4em;margin-top:5px;color:var(--accent);overflow-wrap:anywhere;font:12px/1.4 var(--mono)}
.replay-badge{position:absolute;top:8px;left:8px;padding:2px 8px;border-radius:6px;background:rgba(0,17,255,.85);color:#fff;font-size:12px;line-height:18px;pointer-events:none;z-index:3}
.replay-badge[hidden]{display:none}
.home-toast{position:absolute;top:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:8px;background:#222;color:#fff;font-size:14px;line-height:22px;z-index:4}
.home-toast[hidden]{display:none}
.home-toast button{min-height:0;padding:0;border:none;background:transparent;border-radius:50%}
.tts-card{display:flex;align-items:flex-start;gap:8px;margin-top:10px;padding:10px 12px;border:1px solid var(--line);border-radius:var(--control-radius);background:var(--panel)}
.tts-card[hidden]{display:none}
.tts-mark{font-weight:650;color:var(--accent);font-size:13px}
.tts-card button{min-height:0;padding:2px;border:none;background:transparent;color:var(--accent)}
.tts-text{flex:1;min-width:0;max-height:66px;overflow:auto;color:var(--ink);font-size:13px;line-height:22px;overflow-wrap:anywhere}
.key-grid{margin:6px 0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.key-grid button{display:flex;flex-direction:row;align-items:center;justify-content:center;gap:6px;padding:8px 10px;min-height:40px;font-size:14px;font-weight:650;background:var(--control)}
.key-face{display:flex;align-items:center;gap:6px;white-space:nowrap}
.key-grid button svg{flex:none;width:18px;height:18px}
.key-grid kbd{display:none}
.camera-row{display:flex;align-items:center;margin-top:10px;flex-wrap:wrap;border-radius:8px}
#camera-preview{object-fit:cover;border-radius:8px;background:#000}
.console-head{background:var(--panel)}
.target-row{display:flex;align-items:center;flex-wrap:wrap}
.env-badge{border-radius:4px;padding:3px 10px;background:#fff7e6;border:1px solid #ffe58f;color:var(--warn);font-size:13px;font-weight:650}
.conn{display:inline-flex;align-items:center;gap:6px;border-radius:4px;padding:3px 10px;background:#f6ffed;border:1px solid #b7eb8f;color:var(--success);font-size:13px}
.conn::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.conn[data-state=offline]{background:#fff7e6;border-color:#ffe58f;color:var(--warn)}
.conn[data-state=error]{background:#fff1f0;border-color:#ffccc7;color:var(--danger)}
.draft-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--muted)}
#draft-link{color:var(--accent)}
.cloud-hint{margin-top:10px;padding:8px 10px;border-radius:var(--control-radius);background:var(--control-fill);color:var(--ink);font-size:13px;line-height:1.5}
.provenance{margin-bottom:10px}
.prov-row{display:flex;flex-wrap:wrap}
.prov-label{color:var(--muted);flex:none}
.prov-value{overflow-wrap:anywhere}
.prov-value[data-origin=sandbox-render],.prov-value[data-origin=sandbox-reference]{color:var(--success)}
.screen-state{border-radius:4px;padding:2px 8px;background:var(--accent-soft);color:var(--accent);font-size:12px}
.screen-state[data-state=failed]{background:var(--danger-soft);color:var(--danger)}
.screen-state[data-state=stale]{background:#fff7e6;color:var(--warn)}
.rounds-list{display:flex;flex-direction:column;gap:10px;padding-right:2px}
.rounds-empty{color:var(--muted)}
.round{border:1px solid var(--line)}
.round>summary{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.round-chip{border-radius:4px;padding:2px 8px;background:var(--accent-soft);color:var(--accent);font:650 12px/1.5 var(--mono)}
.round-time{margin-left:auto;color:var(--muted);font:12px/1.5 var(--mono);white-space:nowrap}
.skill-name{color:var(--ink);font-size:14px;overflow-wrap:anywhere}
#sandbox-name:empty{display:none}
.round-states{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.round-states [data-state=rendered]{color:var(--success)}
.round-states [data-state=failed]{color:var(--danger)}
.round-states [data-state=unmatched],.round-states [data-state=none]{color:var(--warn)}
.round-body{display:flex;flex-direction:column;gap:8px;margin-top:8px}
.round-user{align-self:flex-end;max-width:85%;background:var(--control-fill);border-radius:6px;padding:8px 12px;font-size:14px;line-height:22px;overflow-wrap:anywhere}
.round-user img{display:block;width:48px;height:48px;object-fit:cover;border-radius:6px;margin-bottom:6px}
.round-ai{background:var(--control-fill);border:1px solid var(--line);border-radius:6px;padding:8px 12px;font-size:14px;line-height:22px;overflow-wrap:anywhere}
.round-ai .tts-tag{color:var(--accent);font-weight:650;margin-right:6px}
.round-progress{color:var(--muted);font-size:13px}
.round-error{color:var(--danger);font-size:13px;overflow-wrap:anywhere}
.round-screen{font-size:13px;overflow-wrap:anywhere}
.round-screen strong{font-weight:650}
.round-screen[data-state=rendered] strong{color:var(--success)}
.round-screen[data-state=failed] strong{color:var(--danger)}
.round-screen[data-state=unmatched] strong,.round-screen[data-state=none] strong{color:var(--warn)}
.round-retry{min-height:28px;padding:2px 10px;font-size:12px}
.tool-card{border:1px solid var(--line);border-radius:6px;padding:4px 8px;font-size:12px;background:var(--panel)}
.tool-card summary{font-size:12px}
.tool-card.error summary{color:var(--danger)}
.tool-card pre{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.4 var(--mono);max-height:120px;overflow:auto}
.chat-card{border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.pending-images{display:flex;gap:8px;margin-bottom:8px}
.pending-thumb{position:relative;width:48px;height:48px;border-radius:8px;overflow:hidden;border:1px solid var(--line)}
.pending-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.pending-thumb .thumb-remove{position:absolute;top:1px;right:1px;min-height:0;width:16px;height:16px;padding:0;border:none;border-radius:50%;background:#222;color:#fff;font-size:10px;line-height:16px}
.pending-thumb.uploading::after{content:"";position:absolute;inset:0;background:rgba(255,255,255,.6)}
.pending-thumb.error{border-color:var(--danger)}
.input-actions{display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap}
.voice-mock-row{display:flex;gap:8px;margin-top:8px}
.voice-mock-row input{flex:1;min-width:0}

[hidden]{display:none!important}
:root {
  --dt-fontSize:14px; --dt-fontHeightSM:20px; --dt-fontWeightMedium:500;
  --dt-fontFamilyCode:SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;
  --dt-colorText:rgba(0,0,0,.88); --dt-colorTextSecondary:rgba(0,0,0,.65);
  --dt-colorFillSecondary:rgba(0,0,0,.05); --dt-colorFillTertiary:rgba(0,0,0,.04);
  --dt-colorBorderSecondary:rgba(0,0,0,.08); --dt-colorSplit:rgba(5,5,5,.06);
  --dt-colorPrimary:#0011ff; --dt-colorBgLayout:#f5f5f5; --dt-colorBgSolid:#000;
  --dt-colorError:#ff4d4f; --dt-colorSuccess:#52c41a; --dt-borderRadius:6px;
  --dt-motionDurationFeedback:.15s; --dt-motionDurationFast:.1s;
}
*,*::before,*::after{box-sizing:border-box}
body{font:14px/22px "PingFang SC",-apple-system,system-ui,"Segoe UI","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Arial,sans-serif;-webkit-font-smoothing:antialiased}
button,input,textarea{font:inherit}
button{cursor:pointer}
::-webkit-scrollbar{width:8px;height:8px}
::-webkit-scrollbar-thumb{background:rgba(0,0,0,.15);background-clip:padding-box;border:2px solid transparent;border-radius:8px}
[data-ui="device-locate"]{display:flex}
#chat-input{vertical-align:baseline;padding:0;line-height:24px;resize:none}
.log-tools .ant-select,.log-tools .ant-input-affix-wrapper{width:100%}
body[data-workbench]{--workbench-bg:var(--dt-colorBgLayout);--ink:var(--dt-colorText);--accent:var(--dt-colorBgSolid);--accent-soft:var(--dt-colorFillTertiary);--line:var(--dt-colorBorderSecondary);--line-soft:var(--dt-colorSplit,#eee);--control-fill:var(--dt-colorFillTertiary);--muted:var(--dt-colorTextSecondary);--danger:var(--dt-colorError);--warn:#965800;padding:8px}
main{display:flex;flex-direction:column;height:calc(100dvh - 16px);min-height:320px;max-width:none;background:white;padding:0;border-radius:16px;box-shadow:0 2px 14px #0000000c,0 0 0 1px #00000006;overflow:hidden}
h1,.console-head h1{font-size:16px;line-height:24px;font-weight:600}
h2{font-size:14px;line-height:20px;font-weight:550;color:#555}
.page-head,.console-head{flex:none;padding:10px 18px;min-height:52px;border:0;border-bottom:1px solid var(--line-soft);margin:0;border-radius:0;box-shadow:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.page-title{gap:10px}
.page-title>svg{width:18px;height:18px}
#device-model.ant-btn{height:28px;padding:5px 8px;border:0;border-radius:var(--dt-borderRadius);font-size:var(--dt-fontSize);font-weight:var(--dt-fontWeightMedium);gap:4px;line-height:var(--dt-fontHeightSM)}
#device-model.ant-btn.ant-dropdown-open{background:transparent;color:var(--ink);box-shadow:none}
.device-menu .ant-dropdown-menu{width:220px}
.device-menu .device-option{display:flex;align-items:center;justify-content:space-between}
.device-menu .device-option svg{color:var(--dt-colorPrimary)}
.target-row{flex:1 1 420px;min-width:0;margin:0;overflow-wrap:anywhere}
.draft-row{width:100%;margin:0;overflow-wrap:anywhere}
.card{position:relative;display:grid;min-height:0;flex:1;overflow:auto;align-content:start;scrollbar-gutter:stable both-edges}
.panel{min-width:0;background:white;padding:16px}
#screen-region{width:100%;max-width:672px;justify-self:center}
#screen-region{padding-bottom:0}
#screen-region>.panel-title{flex-wrap:nowrap;margin:0 0 10px;min-height:28px}
#screen-heading,#original{flex:none}
[data-ui]{min-width:0}
[data-ui="file-info"]{max-width:55%}
#file-info{max-width:100%}
.truncate{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.key-grid button:enabled:hover{background:var(--dt-colorFillTertiary)}
.key-grid button:enabled:active{background:var(--dt-colorFillSecondary)}
summary{list-style:none}
summary::-webkit-details-marker{display:none}
.env-block summary,#logs-heading{display:flex;align-items:center;gap:6px}
#logs-heading:after{content:"";width:6px;height:6px;flex:none;border:solid currentColor;border-width:0 1.4px 1.4px 0;transform:rotate(45deg);margin:0 4px 3px;transition:transform .18s}
#logs-heading[aria-expanded=true]:after{transform:rotate(225deg);margin-top:6px}
.files{background:white;border:1px solid var(--line);box-shadow:0 6px 26px #0002;border-radius:12px;z-index:8;padding:14px;overflow-wrap:anywhere;max-height:55dvh;overflow:auto;width:min(300px,60vw);display:grid;gap:4px;font-size:13px}
.files b{font-size:12px;color:#696969}
.files b:not(:first-child){margin-top:10px}
.text-btn{border:0;font-size:13px;padding:4px 7px;min-height:28px}
#status{margin-bottom:8px;border-radius:6px;font-weight:400;overflow-wrap:anywhere}
#status[data-stage=ready]{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);padding:0}
.controls{border-top:1px solid var(--line-soft);padding-top:14px;margin-top:16px}
.key-grid{margin:12px 0 0}
.key-grid button{height:36px;min-height:36px;padding:0 4px;font-weight:400;border-color:#ececec}
.key-grid button svg{width:auto;height:20px;max-width:24px}
.key-face{gap:6px}
.camera-row{background:transparent;padding:0;min-height:32px;gap:8px}
.camera-tools{display:flex;flex-basis:100%;min-width:0;align-items:center;gap:12px}
.camera-tools:has(video[hidden]){display:none}
.cam-label{display:inline-flex;align-items:center;gap:4px;color:#555;font-size:13px;line-height:20px}
.cam-label svg{display:block;flex:none}
#camera-preview{width:min(240px,calc(100% - 84px));height:auto;aspect-ratio:16/9;animation:reveal .18s ease-out}
.env-group>h2{margin:0 0 12px;color:var(--dt-colorTextSecondary);font-weight:600}
.console-layout .env-group{margin:24px 0 16px;border-top:1px solid var(--line-soft);padding-top:24px}
#preview-data-region h2,.env-group>h2{font-size:16px;font-weight:600;line-height:24px;color:var(--ink)}
#preview-data-region h2{margin:0}
.scene-picker{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;margin:12px 0}
.scene-picker [data-ui=scenarios]{min-width:0}
.env-block{position:relative;min-width:0;interpolate-size:allow-keywords}
.env-block summary{width:fit-content;gap:4px;min-height:32px;font-size:16px;font-weight:600;cursor:pointer;background:transparent}
.env-block summary:focus-visible{outline:2px solid var(--dt-colorPrimary);outline-offset:2px}
.env-block summary svg{transition:transform .24s cubic-bezier(.2,0,0,1)}
.env-block[open] summary svg{transform:rotate(180deg)}
.device-controls,#preview-data-region{position:relative;container-type:inline-size}
.device-controls .env-tools,#scene-status{position:absolute;top:0;right:0;height:32px;display:flex;align-items:center;gap:8px}
#device-settings:not([open])+.env-tools{display:none}
@container (max-width:340px){
 .env-tools .ant-btn{font-size:12px;padding-inline:6px;gap:4px}
 .device-controls .env-tools{gap:4px}
}
@container (max-width:270px){
 #device-settings[open] summary{margin-bottom:36px}
 .device-controls .env-tools{top:36px}
}
/* Preserve the focus ring while clipping the fold animation. */
.env-block::details-content{height:0;overflow:clip;overflow-clip-margin:6px;opacity:0;transition:height .24s cubic-bezier(.3,0,.8,.15),opacity .16s linear,content-visibility .24s allow-discrete}
.env-block[open]::details-content{height:auto;opacity:1;transition:height .3s cubic-bezier(.2,0,0,1),opacity .2s cubic-bezier(.2,0,0,1) .04s,content-visibility .3s allow-discrete}
@media(prefers-reduced-motion:reduce){.env-block summary,.env-block summary svg,.env-block::details-content{transition:none!important}}
.env-tools .ant-btn-text,.actions .ant-btn-text,#format-json{font-weight:400;font-size:12px;color:var(--muted)}
.device-slot{width:100%;max-width:672px;justify-self:center}
.device-slot:before{content:"";display:block;background:var(--line-soft);height:1px;margin-bottom:12px}
.field-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:8px;padding-top:8px}
.field-row [data-ui]{min-width:0}
.field-row .ant-input-prefix{font-size:12px;font-weight:400;color:var(--dt-colorTextSecondary);margin-inline-end:7px}
#rounds-region{border-top:1px solid var(--line-soft);margin-top:14px;display:flex;flex-direction:column}
label.field{font-size:13px;gap:6px;font-weight:500}
#rounds-heading{font-size:16px;color:var(--ink);font-weight:600}
#scene-status{font-size:12px;color:var(--warn);gap:6px}
#scene-status:before{content:"";width:6px;height:6px;background:currentColor;border-radius:50%}
#scene-status[data-kind=ok]{color:var(--muted)}
#scene-status[data-kind=ok]:before{background:var(--dt-colorSuccess)}
#scene-status[data-kind=error]{color:var(--danger)}
.json-editor{position:relative}
[data-ui="format-json"]{position:absolute;z-index:1;top:4px;right:6px}
.json-editor #data-source{display:block;field-sizing:content;height:auto;min-height:110px;max-height:450px;resize:none;padding-top:32px;font:14px/22px "Roboto Mono",Menlo,monospace}
#scene-notice{color:var(--danger);margin-top:8px;font-size:12px}
[data-ui="voice-mock-input"]{flex:1;min-width:0}
#editor-notice:not(:empty){margin-top:6px;scroll-margin-bottom:12px}
#disk-update{padding-bottom:8px}
[data-ui="chat-input"]{display:block}
#rounds-empty b{display:block;font-size:16px;color:var(--ink);margin-bottom:-10px}
.provenance{display:flex;flex-wrap:wrap;gap:4px 12px}
.prov-row{min-width:0;align-items:center;gap:4px}
.prov-value{max-width:100%}
.draft-row:not(:has(#draft-link:not([hidden]),#draft-notice:not(:empty))){display:none}
#draft-notice:empty{display:none}
.console-head .target-row{gap:8px}
#sandbox-name,#sandbox-target{overflow-wrap:anywhere;max-width:100%}
.console-head .draft-row{padding:0;border:0}
#camera-region [data-ui="camera-toggle"]{display:flex}
#camera-region [data-ui="camera-capture"]:has([hidden]){display:none}
@media(min-width:960px){
 .template-layout>.env-group{padding:16px}
 .console-layout #screen-region{padding-top:10px}
 .console-layout .chat-card{padding:8px 10px;margin-top:8px}
 .console-layout .controls{margin-top:8px;padding-top:8px}
 .console-layout .key-grid{margin-top:6px}
 .console-layout .panel-title{margin-bottom:4px}
 .console-layout #screen-region{max-width:min(672px,calc((100dvh - 405px) * 2.207 + 32px));min-width:min(100%,500px)}
}
@media(max-width:959px){
 .console-head .draft-row{font-size:12px}
 .console-head .target-row{flex-basis:100%}
 .console-head{gap:4px}
}
@media(max-width:519px){
 .page-head .toolbar{gap:0}
 .page-head .page-title{gap:0}
 .page-head .page-title .tag{display:none}
 .page-head{gap:0}
}
@media(max-width:410px){.page-head .toolbar{width:100%;justify-content:space-between}.page-head .page-title .tag{display:inline-block}}
#editor-notice{color:var(--danger)}
.actions{position:absolute;right:0;top:0;display:flex;align-items:center;justify-content:flex-end;gap:8px;height:32px}
.actions .ant-btn{font-weight:400}
#preview-data-region details:not([open])+.actions{display:none}
#preview-data-region details[open]~#scene-status{left:96px;right:auto}
@container (max-width:500px){
 .actions .ant-btn{font-size:12px;padding-inline:8px;gap:4px}
 .actions{gap:4px}
}
@container (max-width:428px){
 #preview-data-region details[open]~#scene-status{position:static;height:20px;margin-top:8px}
}
@container (max-width:350px){
 #preview-data-region details[open] summary{margin-bottom:44px}
 #preview-data-region .actions{top:40px}
 #preview-data-region details[open]~#scene-status{position:absolute;left:auto;right:0;height:32px;margin:0}
}
@media(min-width:960px) and (max-height:879px){
 .template-layout .controls{margin-top:8px;padding-top:8px}
 .template-layout .key-grid{margin-top:6px}
 .template-layout .device-slot{padding-top:8px}
 .template-layout #screen-region{padding-top:10px}
 .template-layout #screen-region>.panel-title{margin-bottom:4px}
 .device-slot:before{margin-bottom:8px}
}
#copy-scene{display:flex;align-items:center;justify-content:center}
#reload{align-self:flex-start;margin-top:6px}
#rounds-region .panel-title{justify-content:space-between}
.round-logs,#log-round{align-self:flex-start;font-size:12px;min-height:24px;padding:2px 8px}
.round{border-radius:12px;padding:12px;cursor:default}
.round>summary,.tool-card summary{cursor:pointer}
.round>summary{flex-wrap:wrap}
.round .round-chip{white-space:nowrap}
.round.active{border-color:#999}
.rounds-list{overflow:visible;max-height:none}
.rounds-empty{margin:auto;padding:22px;text-align:center;max-width:320px}
.round-user,.round-ai{border:0;border-radius:12px;overflow-wrap:anywhere}
.round-user{background:#edf1ff}
.chat-card{padding:12px;box-shadow:0 3px 10px #00000009;position:relative;z-index:1}
.chat-card:focus-within{border-color:#bababa}
.send-title{display:none}
.send-wrap{margin:0}
.chat-card{margin-top:12px}
.send-risk{font-size:12px;color:var(--muted);margin:6px 0}

.console-layout #camera-region{margin-top:-12px;padding-top:20px;border-radius:0 0 12px 12px}

.provenance{font-size:12px;overflow-wrap:anywhere}
@keyframes reveal{from{opacity:0;transform:translateY(-3px)}}
details[open]:not(.env-block)>:not(summary){animation:reveal .16s ease-out}
@media(min-width:520px){.key-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
@media(min-width:960px){
 .card{grid-template-columns:minmax(0,1fr) var(--right-width,40%)}
 #column-grip{grid-column:2;grid-row:1;inset:0 auto 0 -4px;width:8px;cursor:col-resize}
 .card{grid-template-rows:minmax(0,1fr);align-content:stretch;overflow:hidden;scrollbar-gutter:auto}
 .sim-column,.console-layout #screen-region,.template-layout>.env-group,#rounds-region{min-height:0;overflow:auto;scrollbar-gutter:stable both-edges}
 .sim-column>*{margin-inline:auto}
 .console-layout #screen-region{height:100%}
 .template-layout>.env-group,#rounds-region{grid-column:2;grid-row:1/-1;border:0;border-left:1px solid var(--line-soft);padding:20px;margin:0}
 #screen-region{align-self:start}
}
@media(max-width:959px){
 .card{grid-template-columns:minmax(0,1fr);grid-auto-rows:max-content}
 #column-grip{display:none}
 .sim-column{display:contents}
 .device-slot{order:1;max-width:664px;padding-top:0}
 .panel{padding:12px}
 #screen-region,.template-layout>.env-group,#rounds-region{max-width:664px;justify-self:center;width:100%}
 .template-layout>.env-group,#rounds-region{margin-top:10px;border-top:1px solid var(--line-soft)}
 .controls{padding-top:10px;margin-top:10px}
 .key-grid{margin-top:8px}
 .page-head,.console-head{padding:8px 12px}
 .console-head{max-height:28dvh;overflow:auto}
}
@media(max-width:519px){
 body[data-workbench]{padding:0}
 main{height:100dvh;border-radius:0}
 .page-title{gap:6px}
 .page-title>svg{display:none}
 .page-title .tag{font-size:11px;padding:2px 5px}
 #gesture-row button{font-size:13px}
}
@media(max-width:375px){.page-title .tag{font-size:10px}.page-title{gap:4px}.page-head{padding:6px;gap:3px}.page-title h1{font-size:14px}.stop{font-size:12px;padding:3px 6px}.files{right:-46px}}
/* 日志停靠在工作台底部；内容按接收顺序混排，保留各来源独立容量。 */
#logs-region{position:relative;flex:none;border-top:1px solid var(--line);padding:0;font-size:13px;z-index:9}
.log-bar,.log-tools,.log-tools label{display:flex;align-items:center;gap:8px}
.log-bar{height:48px;padding:0 12px;background:#fafafa}
#logs-heading{border:0;background:transparent;padding:0 4px;min-height:28px;font-size:14px;font-weight:600;flex:none}
#errors{color:var(--danger);white-space:nowrap}
.guide-trigger{display:flex;align-items:center;gap:6px;min-height:32px;font-size:var(--dt-fontSize);font-weight:400;color:var(--dt-colorTextSecondary);cursor:help}
.guide-trigger:hover,.guide-trigger:focus-visible{color:var(--dt-colorText)}
.guide-body{max-height:min(65dvh,calc(100dvh - 136px));overflow:auto;overflow-wrap:anywhere;user-select:text;line-height:1.65;padding:4px}
.guide-body strong{font-size:14px}
.guide-body p{margin:8px 0 0}
.guide-body code{font:12px/1.6 var(--mono);color:inherit;background:#ffffff18;border-radius:4px;padding:1px 4px}
.guide-body code.guide-command{display:block;padding:5px 8px;white-space:pre-wrap}
#log-body{display:flex;flex-direction:column;padding:0 14px 6px}
.resize-handle{position:absolute;z-index:5;touch-action:none;outline:none;--resize-green:#12b76a}
.resize-handle:after{content:"";position:absolute;opacity:0;border-radius:1px;pointer-events:none;transition:opacity var(--dt-motionDurationFeedback,.15s)}
#column-grip:after{inset:0 3px;background:linear-gradient(180deg,transparent,var(--resize-green) 49.5%,transparent)}
#log-grip{top:-5px;left:0;right:0;height:8px;cursor:row-resize}
#log-grip:after{inset:3px 0;background:linear-gradient(90deg,transparent,var(--resize-green) 49.5%,transparent)}
.resize-handle:is(:hover,:focus-visible):after{opacity:1;transition-delay:var(--dt-motionDurationFast,.1s)}
.resize-handle.dragging:after{opacity:1;transition-delay:0s}
body:has(.resize-handle.dragging){user-select:none}
@media(forced-colors:active){.resize-handle:focus-visible{outline:2px solid Highlight}}
.log-tools{position:absolute;right:62px;top:8px}
.log-tools [data-ui]{display:block}
.log-tools [data-ui="log-search"]{width:180px}
.log-tools [data-ui="log-level"]{width:136px}
.log-tools [data-ui="log-source"]{width:164px}
.log-tools [data-ui="log-clear"]{flex:none}
#log-feed li{line-height:20px}
@media(max-width:680px){
 .log-tools{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr) auto}
 .log-tools [data-ui="log-search"]{grid-column:1/-1}
 .log-tools [data-ui^="log-"]{width:100%}
 #log-body{min-height:205px}
}
.console-layout~#logs-region .log-tools{right:64px}
#log-feed{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;scrollbar-gutter:stable}
#log-feed ul{display:contents}
#log-feed li{display:grid;grid-template-columns:90px 56px 90px minmax(0,1fr);gap:6px;align-items:start;padding:5px 2px;border:0;font:12px/19px var(--mono);flex:none}
#log-feed li:hover{background:#fafafa}
#log-feed li span:first-child{color:#777}
#log-feed li span:nth-child(2){justify-self:start;border-radius:5px;padding:0 5px;background:#eee;color:#555;font-size:11px}
#log-feed [data-level=INFO] span:nth-child(2){color:#334ebd;background:#edf1ff}
#log-feed [data-level=WARN] span:nth-child(2){color:#905200;background:#fff3dd}
#log-feed [data-level=ERROR] span:nth-child(2){color:#ba2b2b;background:#ffeded}
#log-new{position:absolute;right:22px;bottom:10px;box-shadow:0 2px 10px #0001}
#log-empty{margin:auto;color:var(--muted)}
#logs-region.full{position:fixed;inset:8px;display:flex;flex-direction:column;border-radius:12px;box-shadow:0 0 0 10px #0002}
.full #log-body{flex:1;min-height:0}

@media(max-width:959px){
 .log-tools{position:static;flex-wrap:wrap;padding:4px 0;gap:4px}
 #log-body{padding-inline:6px}
 .log-bar{padding:0 6px;gap:4px}
}
@media(max-width:680px){
 #log-feed li{grid-template-columns:88px 56px 1fr;gap:2px}
 #log-feed li span:last-child{grid-column:1/-1}
}

@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}}
`;
