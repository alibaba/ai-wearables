/**
 * @date 2026-12-01
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { InvalidArgumentError } from 'commander';
import type { RenderedAiui } from './renderer.js';

export interface PreviewRevision {
  label: string;
  createdAt: string;
  xmlSha256: string;
  dataSha256: string;
  image: string;
  engine: RenderedAiui['engine'];
  warnings: string[];
}

export interface PreviewArchive { schemaVersion: 1; revisions: PreviewRevision[]; }

const REPORT_BYTE_LIMIT = 32 * 1024 * 1024;
const IMAGE_BYTE_LIMIT = 4 * 1024 * 1024;
const ARCHIVE_MARKER = '<script id="aiui-preview-data" type="application/json">';
const PNG_PREFIX = 'data:image/png;base64,';
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

function invalid(reason: string): never {
  throw new InvalidArgumentError(`AIUI 预览报告无效：${reason}`);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${field} 必须为对象`);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, nonEmpty = false): string {
  if (typeof value !== 'string' || (nonEmpty && !value.trim())) invalid(`${field} 必须为${nonEmpty ? '非空' : ''}字符串`);
  return value;
}

function hash(value: unknown, field: string): string {
  const digest = text(value, field);
  if (!/^[a-f0-9]{64}$/.test(digest)) invalid(`${field} 必须为 64 位小写 SHA256`);
  return digest;
}

function generatedTime(value: unknown): string {
  const timestamp = text(value, 'createdAt');
  const parts = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(timestamp);
  if (!parts || !Number.isFinite(Date.parse(timestamp))) invalid('createdAt 必须为有效的 ISO 生成时间');
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > monthDays[month - 1]) invalid('createdAt 日期不存在');
  return timestamp;
}

function pngImage(value: unknown): string {
  const image = text(value, 'image');
  if (!image.startsWith(PNG_PREFIX)) invalid('image 必须为 PNG data URL');
  const encoded = image.slice(PNG_PREFIX.length);
  if (encoded.length > Math.ceil(IMAGE_BYTE_LIMIT / 3) * 4) invalid('每张 PNG 不得超过 4 MiB');
  if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) invalid('PNG base64 格式无效');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  if (encoded.length / 4 * 3 - padding > IMAGE_BYTE_LIMIT) invalid('每张 PNG 不得超过 4 MiB');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) invalid('PNG base64 必须使用 canonical 编码');
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)
    || bytes.readUInt32BE(8) !== 13 || !bytes.subarray(12, 16).equals(Buffer.from('IHDR'))
    || bytes.readUInt32BE(16) !== 640 || bytes.readUInt32BE(20) !== 290) {
    invalid('PNG 必须包含完整签名、13 字节 IHDR 和 640×290 尺寸');
  }
  return image;
}

// 两个入口共用同一边界；只重建允许保存的字段，不携带旧 HTML、XML 或数据正文。
function validateArchive(value: unknown): PreviewArchive {
  const archive = record(value, 'archive');
  if (archive.schemaVersion !== 1) invalid('仅支持 schemaVersion=1');
  if (!Array.isArray(archive.revisions) || archive.revisions.length < 1 || archive.revisions.length > 100) {
    invalid('历史必须包含 1..100 轮，不能裁剪');
  }
  const revisions = Array.from(archive.revisions, (value: unknown): PreviewRevision => {
    const revision = record(value, 'revision');
    const engine = record(revision.engine, 'engine');
    if (!Array.isArray(revision.warnings)) invalid('warnings 必须为字符串数组');
    const warnings = Array.from(revision.warnings, warning => text(warning, 'warning'));
    return {
      label: text(revision.label, 'label'),
      createdAt: generatedTime(revision.createdAt),
      xmlSha256: hash(revision.xmlSha256, 'xmlSha256'),
      dataSha256: hash(revision.dataSha256, 'dataSha256'),
      image: pngImage(revision.image),
      engine: {
        version: text(engine.version, 'engine.version', true),
        wasmSha256: hash(engine.wasmSha256, 'engine.wasmSha256'),
        browserVersion: text(engine.browserVersion, 'engine.browserVersion', true),
      },
      warnings,
    };
  });
  return { schemaVersion: 1, revisions };
}

function checkHistoryFile(stat: fs.Stats): void {
  if (!stat.isFile()) invalid('历史路径必须是可读的普通文件');
  if (stat.size > REPORT_BYTE_LIMIT) invalid('历史文件不得超过 32 MiB');
}

/** 只读取唯一固定 JSON marker，不执行或复制导入 HTML 中的脚本。 */
export function readPreviewArchive(file: string): PreviewArchive {
  try {
    checkHistoryFile(fs.statSync(file));
    const descriptor = fs.openSync(file, 'r');
    let bytes: Buffer;
    try {
      const stat = fs.fstatSync(descriptor);
      checkHistoryFile(stat);
      // 按 stat 大小加一个探测字节读取，防止检查后增长导致无界 readFile。
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = fs.readSync(descriptor, buffer, length, buffer.length - length, null);
        if (count === 0) break;
        length += count;
      }
      if (length > stat.size) invalid('历史文件在读取期间增长，请重试');
      bytes = buffer.subarray(0, length);
    } finally {
      fs.closeSync(descriptor);
    }
    const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const start = html.indexOf(ARCHIVE_MARKER);
    if (start === -1 || html.indexOf(ARCHIVE_MARKER, start + ARCHIVE_MARKER.length) !== -1) invalid('必须包含唯一固定 JSON marker');
    const contentStart = start + ARCHIVE_MARKER.length;
    const end = html.indexOf('</script>', contentStart);
    if (end === -1) invalid('JSON marker 未闭合');
    let parsed: unknown;
    try { parsed = JSON.parse(html.slice(contentStart, end)); }
    catch { invalid('JSON marker 格式无效'); }
    return validateArchive(parsed);
  } catch (error) {
    if (error instanceof InvalidArgumentError) throw error;
    const reason = error instanceof Error ? error.message : '读取失败';
    throw new InvalidArgumentError(`无法读取 AIUI 历史报告：${reason}`);
  }
}

// 独立闭包仅依赖报告固定节点与 JSON；摘要直接计算这个原样内嵌的字符串。
const COMPARISON_SCRIPT = String.raw`(() => {
  'use strict';
  const archive = JSON.parse(document.getElementById('aiui-preview-data').textContent);
  const latest = archive.revisions.length - 1;
  const single = latest === 0;
  const leftSelect = document.getElementById('left-select');
  const rightSelect = document.getElementById('right-select');
  const history = document.getElementById('history');
  const panels = ['left', 'right'];
  const historyButtons = [];
  function put(id, value) {
    document.getElementById(id).textContent = value;
  }
  function showRevision(side) {
    const select = side === 'left' ? leftSelect : rightSelect;
    const index = Number(select.value);
    const revision = archive.revisions[index];
    const image = document.getElementById(side + '-image');
    image.src = revision.image;
    image.alt = '第 ' + (index + 1) + ' 轮：' + revision.label;
    put(side + '-number', '第 ' + (index + 1) + ' 轮');
    put(side + '-label', revision.label);
    put(side + '-time', revision.createdAt);
    put(side + '-xml-hash', revision.xmlSha256);
    put(side + '-data-hash', revision.dataSha256);
    put(side + '-engine', 'Waft-Lite ' + revision.engine.version + ' · Chrome ' + revision.engine.browserVersion);
    put(side + '-wasm-hash', revision.engine.wasmSha256);
    const warnings = document.getElementById(side + '-warnings');
    warnings.replaceChildren();
    const messages = revision.warnings.length ? revision.warnings : ['本轮无额外渲染提示。'];
    messages.forEach(message => {
      const item = document.createElement('li');
      item.textContent = message;
      warnings.append(item);
    });
    historyButtons.forEach((button, revisionIndex) => {
      const selected = revisionIndex === Number(single ? leftSelect.value : rightSelect.value);
      button.setAttribute('aria-pressed', String(selected));
    });
  }
  archive.revisions.forEach((revision, index) => {
    panels.forEach(side => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = '第 ' + (index + 1) + ' 轮 · ' + revision.label;
      (side === 'left' ? leftSelect : rightSelect).append(option);
    });
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.revision = String(index);
    button.setAttribute('aria-label', '查看第 ' + (index + 1) + ' 轮：' + revision.label);
    const image = document.createElement('img');
    image.src = revision.image;
    image.alt = '';
    image.width = 640;
    image.height = 290;
    const caption = document.createElement('span');
    caption.textContent = '第 ' + (index + 1) + ' 轮 · ' + revision.label;
    button.append(image, caption);
    button.addEventListener('click', () => {
      const select = single ? leftSelect : rightSelect;
      select.value = String(index);
      showRevision(single ? 'left' : 'right');
    });
    historyButtons.push(button);
    item.append(button);
    history.append(item);
  });
  leftSelect.value = String(Math.max(0, latest - 1));
  rightSelect.value = String(latest);
  panels.forEach(side => {
    const select = side === 'left' ? leftSelect : rightSelect;
    select.addEventListener('change', () => showRevision(side));
    const size = document.getElementById(side + '-size');
    size.addEventListener('click', () => {
      const original = size.getAttribute('aria-pressed') !== 'true';
      size.setAttribute('aria-pressed', String(original));
      size.textContent = original ? '适应容器' : '原尺寸 640 × 290';
      document.getElementById(side + '-screen').classList.toggle('original-size', original);
    });
    showRevision(side);
  });
  if (single) {
    document.getElementById('right-panel').hidden = true;
    document.getElementById('compare-grid').classList.add('single');
    put('left-select-label', '当前轮次');
    put('history-help', '本报告只有一轮，完整画面如下。');
  }
  put('revision-count', String(archive.revisions.length) + ' 轮历史');
})();`;

const REPORT_STYLE = `
:root {
  color-scheme: light;
  --paper: #f6f3ec;
  --ink: #242b26;
  --muted: #606b62;
  --line: #d6dcd2;
  --green: #286342;
  --screen: #000000;
  --space: clamp(16px, 2.4vw, 32px);
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.6 'Avenir Next', 'PingFang SC', sans-serif; }
main { max-width: 1480px; margin: auto; padding: var(--space); }
h1, h2, h3, p, figure { margin: 0; }
header { border-bottom: 1px solid var(--line); padding-bottom: var(--space); }
.archive-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12px; }
.eyebrow, .panel-number { color: var(--green); font-size: 12px; font-weight: 600; letter-spacing: .1em; }
h1 { font-family: 'Avenir Next', 'PingFang SC', serif; font-size: clamp(28px, 3.1vw, 40px); font-weight: 600; letter-spacing: -.035em; }
.intro, .help { color: var(--muted); }
.scope { margin-top: 14px; padding-left: 12px; border-left: 3px solid var(--green); font-size: 13px; }
.count { color: var(--green); white-space: nowrap; }
.section-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; margin: var(--space) 0 14px; }
h2 { font-size: 19px; font-weight: 600; }
.compare-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space); }
.panel { min-width: 0; border: 1px solid var(--line); border-radius: 6px; padding: clamp(12px, 1.6vw, 22px); }
.controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; margin-bottom: 16px; }
.select-field { flex: 1 1 160px; min-width: 0; }
label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 5px; }
select, button { font: inherit; color: var(--ink); min-height: 44px; border: 1px solid var(--line); border-radius: 4px; background: var(--paper); }
select { width: 100%; min-width: 0; padding: 8px; }
button { cursor: pointer; padding: 8px 12px; }
button:hover { border-color: var(--green); }
button[aria-pressed="true"] { color: var(--green); border-color: var(--green); background: #edf2e9; }
:focus-visible { outline: 3px solid var(--green); outline-offset: 3px; }
.screen { width: 100%; min-width: 0; overflow-x: auto; background: var(--screen); border-radius: 3px; }
.preview-image { display: block; width: 100%; max-width: 640px; height: auto; aspect-ratio: 640 / 290; margin-inline: auto; }
.original-size .preview-image { width: 640px; max-width: none; height: 290px; margin-inline: auto; }
.caption { margin-top: 16px; }
h3 { font-size: clamp(17px, 1.6vw, 20px); font-weight: 600; overflow-wrap: anywhere; }
time { display: block; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
.metadata { margin: 16px 0 0; padding-top: 12px; border-top: 1px solid var(--line); display: grid; grid-template-columns: 78px minmax(0, 1fr); gap: 6px 12px; font-size: 12px; }
dt { color: var(--muted); }
dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.digest { font-family: ui-monospace, Menlo, monospace; font-size: 11px; }
.warnings { margin: 12px 0 0; padding-left: 18px; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.history { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(190px, 100%), 1fr)); gap: 12px; list-style: none; margin: 0; padding: 0; }
.history li { min-width: 0; }
.history button { width: 100%; display: block; text-align: left; padding: 8px; }
.history img { display: block; width: 100%; height: auto; aspect-ratio: 640 / 290; background: var(--screen); }
.history span { display: block; margin-top: 8px; font-size: 12px; overflow-wrap: anywhere; }
footer { margin-top: var(--space); border-top: 1px solid var(--line); padding-top: 14px; color: var(--muted); font-size: 12px; }
@media (min-width: 800px) { .compare-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.compare-grid.single { grid-template-columns: minmax(0, 1fr); }
`;

function comparisonPanel(side: 'left' | 'right'): string {
  return `<article class="panel" id="${side}-panel" aria-labelledby="${side}-label">
  <div class="controls">
    <div class="select-field"><label id="${side}-select-label" for="${side}-select">${side === 'left' ? '左侧轮次' : '右侧轮次'}</label><select id="${side}-select"></select></div>
    <button type="button" id="${side}-size" aria-pressed="false" aria-controls="${side}-screen">原尺寸 640 × 290</button>
  </div>
  <figure>
    <div class="screen" id="${side}-screen" tabindex="0" role="region" aria-label="${side === 'left' ? '左侧' : '右侧'}设备画面，原尺寸时可横向滚动"><img class="preview-image" id="${side}-image" width="640" height="290" alt=""></div>
    <figcaption class="caption"><p class="panel-number" id="${side}-number"></p><h3 id="${side}-label"></h3><time id="${side}-time"></time></figcaption>
  </figure>
  <dl class="metadata">
    <dt>XML SHA256</dt><dd class="digest" id="${side}-xml-hash"></dd>
    <dt>数据 SHA256</dt><dd class="digest" id="${side}-data-hash"></dd>
    <dt>渲染引擎</dt><dd id="${side}-engine"></dd>
    <dt>WASM SHA256</dt><dd class="digest" id="${side}-wasm-hash"></dd>
  </dl>
  <ul class="warnings" id="${side}-warnings" aria-label="本轮渲染提示"></ul>
</article>`;
}

/** 从验证后的白名单档案生成自包含字符串，不运行 DOM、浏览器或 WASM。 */
export function buildPreviewReport(archive: PreviewArchive): string {
  const validated = validateArchive(archive);
  const encodedRevisions: string[] = [];
  let encodedBytes = 0;
  for (const revision of validated.revisions) {
    const encoded = JSON.stringify(revision)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    encodedBytes += Buffer.byteLength(encoded, 'utf8') + 1;
    // 先逐轮拒绝超限，避免 100 张合法 PNG 拼成超过 V8 字符串上限的大 JSON。
    if (encodedBytes > REPORT_BYTE_LIMIT) invalid('输出 HTML 不得超过 32 MiB，不能裁剪历史');
    encodedRevisions.push(encoded);
  }
  const encodedArchive = `{"schemaVersion":1,"revisions":[${encodedRevisions.join(',')}]}`;
  const digest = createHash('sha256').update(COMPARISON_SCRIPT).digest('base64');
  const policy = `default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${digest}'; base-uri 'none'; form-action 'none'`;
  const leftPanel = comparisonPanel('left');
  const rightPanel = comparisonPanel('right');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AIUI 预览档案</title>
<style>${REPORT_STYLE}</style>
</head>
<body>
<main>
  <header>
    <p class="eyebrow">AIUI / 离线预览档案</p>
    <div class="archive-heading"><h1>把每一轮画面留在一起。</h1><span class="count" id="revision-count"></span></div>
    <p class="intro">选择任意两轮，查看布局与数据绑定的变化。图片随报告保存，离线即可查看。</p>
    <p class="scope" id="preview-scope">静态 Open / greenOnly 单色预览 · 未进行真机验证。仅展示布局、样式与数据绑定，不执行交互或工具调用。</p>
  </header>
  <section aria-labelledby="comparison-heading">
    <div class="section-heading"><h2 id="comparison-heading">画面对照</h2><p class="help">设备画面 640 × 290 · 原尺寸可局部横向滚动</p></div>
    <div class="compare-grid" id="compare-grid">${leftPanel}${rightPanel}</div>
  </section>
  <section aria-labelledby="history-heading">
    <div class="section-heading"><h2 id="history-heading">历史画面</h2><p class="help" id="history-help">点击缩略图更换右侧轮次，左侧由上方选择。</p></div>
    <ol class="history" id="history"></ol>
  </section>
  <footer>本地档案只保存画面、时间、来源摘要与渲染提示，不保存模板 XML 或完整业务数据。可移动此 HTML 后继续离线查看。</footer>
  <noscript>请启用 JavaScript 以选择历史画面；此报告只运行内嵌的固定比较脚本。</noscript>
</main>
${ARCHIVE_MARKER}${encodedArchive}</script>
<script>${COMPARISON_SCRIPT}</script>
</body>
</html>`;
  if (Buffer.byteLength(html, 'utf8') > REPORT_BYTE_LIMIT) invalid('输出 HTML 不得超过 32 MiB，不能裁剪历史');
  return html;
}
