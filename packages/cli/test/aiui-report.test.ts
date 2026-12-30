/**
 * @date 2026-12-01
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { InvalidArgumentError } from 'commander';

interface PreviewRevision {
  label: string;
  createdAt: string;
  xmlSha256: string;
  dataSha256: string;
  image: string;
  engine: { version: string; wasmSha256: string; browserVersion: string };
  warnings: string[];
}
interface PreviewArchive { schemaVersion: 1; revisions: PreviewRevision[]; }
interface PreviewReportApi {
  readPreviewArchive(file: string): PreviewArchive;
  buildPreviewReport(archive: PreviewArchive): string;
}

const reportModuleUrl = new URL('../src/aiui/report.js', import.meta.url).href;
const REPORT_BYTE_LIMIT = 32 * 1024 * 1024;
const IMAGE_BYTE_LIMIT = 4 * 1024 * 1024;

async function reportApi(): Promise<PreviewReportApi> {
  try {
    const api = await import(reportModuleUrl) as PreviewReportApi;
    assert.equal(typeof api.readPreviewArchive, 'function');
    assert.equal(typeof api.buildPreviewReport, 'function');
    return api;
  } catch (error) {
    if (error instanceof Error && Reflect.get(error, 'code') === 'ERR_MODULE_NOT_FOUND') {
      assert.fail('离线报告模块尚未实现');
    }
    throw error;
  }
}

function pngBytes(width = 640, height = 290, green = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const offset = row * (width * 4 + 1) + 1 + column * 4;
      pixels[offset + 1] = green;
      pixels[offset + 3] = 255;
    }
  }
  const chunk = (name: string, body: Buffer): Buffer => {
    const content = Buffer.concat([Buffer.from(name), body]);
    let checksum = 0xffffffff;
    for (const byte of content) {
      checksum ^= byte;
      for (let bit = 0; bit < 8; bit += 1) checksum = (checksum >>> 1) ^ ((checksum & 1) ? 0xedb88320 : 0);
    }
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE((checksum ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, content, crc]);
  };
  const compressed = deflateSync(pixels);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', compressed), chunk('IEND', Buffer.alloc(0))]);
}

const defaultPng = pngBytes();
const defaultImage = `data:image/png;base64,${defaultPng.toString('base64')}`;

function revision(label = '初稿'): PreviewRevision {
  return {
    label,
    createdAt: '2026-12-01T00:00:00.000Z',
    xmlSha256: 'a'.repeat(64),
    dataSha256: 'b'.repeat(64),
    image: defaultImage,
    engine: { version: '0.2.11', wasmSha256: 'c'.repeat(64), browserVersion: '158.0.8127.88' },
    warnings: [],
  };
}

function temporaryReport(context: TestContext, html: string): string {
  const parent = fileURLToPath(new URL('.', import.meta.url));
  const directory = fs.mkdtempSync(path.join(parent, 'aiui-report-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'report.html');
  fs.writeFileSync(file, html);
  return file;
}

function archiveHtml(archive: unknown): string {
  const encoded = JSON.stringify(archive).replace(/</g, '\\u003c');
  return `<script id="aiui-preview-data" type="application/json">${encoded}</script>`;
}

function encodedArchive(html: string): string {
  const markers = [...html.matchAll(/<script id="aiui-preview-data" type="application\/json">([\s\S]*?)<\/script>/g)];
  assert.equal(markers.length, 1);
  return markers[0][1];
}

test('单轮及多轮报告原样保留历史顺序、图片和来源摘要，且不修改输入或旧文件', async context => {
  const api = await reportApi();
  const first: PreviewArchive = { schemaVersion: 1, revisions: [revision()] };
  const file = temporaryReport(context, api.buildPreviewReport(first));
  const oldBytes = fs.readFileSync(file);
  const restored = api.readPreviewArchive(file);
  assert.deepEqual(restored, first);
  const second = revision('调整间距');
  second.image = `data:image/png;base64,${pngBytes(640, 290, 255).toString('base64')}`;
  const history: PreviewArchive = { schemaVersion: 1, revisions: [...restored.revisions, second] };
  const before = JSON.stringify(history);
  const html = api.buildPreviewReport(history);
  assert.deepEqual(JSON.parse(encodedArchive(html)), history);
  assert.equal(JSON.stringify(history), before);
  assert.deepEqual(fs.readFileSync(file), oldBytes);
  assert.ok(html.includes(first.revisions[0].image));
  assert.ok(html.includes(second.image));
  const unknownContent = { ...revision(), xml: '<view private="business" />', dataSource: { ticket: 'never-keep-ticket' }, engine: { ...revision().engine, sdkUrl: 'https://never-copy.invalid' } };
  const untrusted = { schemaVersion: 1, revisions: [unknownContent], originalHtml: '<script>neverCopy()</script>' };
  const imported = api.readPreviewArchive(temporaryReport(context, archiveHtml(untrusted)));
  assert.deepEqual(imported, first);
  const rebuilt = api.buildPreviewReport(untrusted as PreviewArchive);
  assert.deepEqual(JSON.parse(encodedArchive(rebuilt)), first);
  for (const privateText of ['private="business"', 'never-keep-ticket', 'never-copy.invalid', 'neverCopy']) assert.equal(rebuilt.includes(privateText), false);
});

test('中文引号、闭合script和恶意标签只进入转义JSON，不进入可执行HTML', async () => {
  const api = await reportApi();
  const entry = revision('中文 "</script><img src=x onerror="globalThis.aiuiInjected=true">&\u2028\u2029');
  entry.warnings = ['警告 </script><script>alert(1)</script>'];
  const archive: PreviewArchive = { schemaVersion: 1, revisions: [entry] };
  const html = api.buildPreviewReport(archive);
  const encoded = encodedArchive(html);
  assert.equal(/[<>&\u2028\u2029]/.test(encoded), false);
  assert.deepEqual(JSON.parse(encoded), archive);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
});

test('报告脚本受固定SHA256 CSP约束且没有外部脚本、字体或连接', async () => {
  const api = await reportApi();
  const html = api.buildPreviewReport({ schemaVersion: 1, revisions: [revision()] });
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].filter(match => !match[1].includes('application/json'));
  assert.equal(scripts.length, 1);
  const digest = createHash('sha256').update(scripts[0][2]).digest('base64');
  assert.ok(html.includes(`script-src 'sha256-${digest}'`));
  for (const directive of ["default-src 'none'", 'img-src data:', "base-uri 'none'", "form-action 'none'"]) assert.ok(html.includes(directive));
  assert.equal(/<script[^>]*\bsrc\s*=|<link\b|@import|url\(\s*["']?https?:/i.test(html), false);
});

test('外来HTML、缺marker和重复marker均拒绝，不执行导入的旧脚本', async context => {
  const api = await reportApi();
  const archive: PreviewArchive = { schemaVersion: 1, revisions: [revision()] };
  const marker = archiveHtml(archive);
  for (const html of ['<script>globalThis.aiuiArchiveExecuted=true</script>', '<html>foreign</html>', marker + marker]) {
    const file = temporaryReport(context, html);
    assert.throws(() => api.readPreviewArchive(file), InvalidArgumentError);
  }
  const file = temporaryReport(context, `<script>globalThis.aiuiArchiveExecuted=true</script>${marker}`);
  assert.deepEqual(api.readPreviewArchive(file), archive);
  assert.equal(Reflect.get(globalThis, 'aiuiArchiveExecuted'), undefined);
  assert.throws(() => api.readPreviewArchive(`${file}.missing`), InvalidArgumentError);
  assert.throws(() => api.readPreviewArchive(path.dirname(file)), InvalidArgumentError);
  const unreadable = temporaryReport(context, marker);
  fs.chmodSync(unreadable, 0o000);
  try { assert.throws(() => api.readPreviewArchive(unreadable), InvalidArgumentError); }
  finally { fs.chmodSync(unreadable, 0o600); }
  assert.throws(() => api.readPreviewArchive(temporaryReport(context, marker.replace('</script>', ''))), InvalidArgumentError);
  assert.throws(() => api.readPreviewArchive(temporaryReport(context, '<script id="aiui-preview-data" type="application/json">{broken}</script>')), InvalidArgumentError);
});

test('非法历史 JSON 诊断不回显输入内容', async context => {
  const api = await reportApi();
  const privateContent = 'SECRET_42';
  const file = temporaryReport(context, `<script id="aiui-preview-data" type="application/json">${privateContent}</script>`);
  assert.throws(() => api.readPreviewArchive(file), (error: unknown) => {
    assert.ok(error instanceof InvalidArgumentError);
    assert.equal(error.message.includes(privateContent), false);
    return true;
  });
});

test('历史schema、轮次字段、hash、时间、内核与警告均验证', async context => {
  const api = await reportApi();
  const invalid = [
    { schemaVersion: 2, revisions: [revision()] },
    { schemaVersion: 1, revisions: [] },
    { schemaVersion: 1, revisions: [{ ...revision(), label: 42 }] },
    { schemaVersion: 1, revisions: [{ ...revision(), createdAt: 'not-a-date' }] },
    { schemaVersion: 1, revisions: [{ ...revision(), xmlSha256: 'invalid' }] },
    { schemaVersion: 1, revisions: [{ ...revision(), dataSha256: 'invalid' }] },
    { schemaVersion: 1, revisions: [{ ...revision(), engine: { ...revision().engine, wasmSha256: 'c'.repeat(12) } }] },
    { schemaVersion: 1, revisions: [{ ...revision(), engine: { ...revision().engine, browserVersion: null } }] },
    { schemaVersion: 1, revisions: [{ ...revision(), warnings: [42] }] },
    { schemaVersion: 1, revisions: [{ ...revision(), createdAt: '2026-02-30T00:00:00.000Z' }] },
    { schemaVersion: 1, revisions: [{ ...revision(), xmlSha256: 'A'.repeat(64) }] },
    { schemaVersion: 1, revisions: [{ ...revision(), engine: { ...revision().engine, version: '  ' } }] },
    { schemaVersion: 1, revisions: [{ ...revision(), engine: { ...revision().engine, browserVersion: '' } }] },
    null,
    { schemaVersion: 1, revisions: [null] },
  ];
  for (const archive of invalid) {
    const file = temporaryReport(context, archiveHtml(archive));
    assert.throws(() => api.readPreviewArchive(file), InvalidArgumentError);
  }
  const sparseArchive: PreviewArchive = { schemaVersion: 1, revisions: new Array<PreviewRevision>(1) };
  assert.throws(() => api.buildPreviewReport(sparseArchive), InvalidArgumentError);
  const sparseWarnings = revision();
  sparseWarnings.warnings = new Array<string>(1);
  assert.throws(() => api.buildPreviewReport({ schemaVersion: 1, revisions: [sparseWarnings] }), InvalidArgumentError);
});

test('历史图片只接受canonical PNG data URL及640×290 IHDR', async context => {
  const api = await reportApi();
  const invalidHeader = Buffer.from(defaultPng);
  invalidHeader.writeUInt32BE(12, 8);
  const forgedChunk = Buffer.from(defaultPng);
  Buffer.from([0xc9, 0xc8, 0xc4, 0xd2]).copy(forgedChunk, 12);
  const truncatedHeader = defaultPng.subarray(0, 29);
  const paddedPng = Buffer.concat([defaultPng, Buffer.alloc(4 - defaultPng.length % 3)]);
  const paddedImage = `data:image/png;base64,${paddedPng.toString('base64')}`;
  assert.ok(paddedImage.endsWith('=='), '非canonical夹具必须先含有实际padding');
  const invalidImages = [
    `data:image/png;base64,${forgedChunk.toString('base64')}`,
    `data:image/png;base64,${invalidHeader.toString('base64')}`,
    `data:image/png;base64,${truncatedHeader.toString('base64')}`,
    paddedImage.replace(/=+$/, ''),
    defaultImage.replace('base64,', 'base64,\n'),
    'https://image.invalid/preview.png',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'data:image/png;base64,not-base64!',
    `data:image/png;base64,${Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')}`,
    `data:image/png;base64,${pngBytes(640, 291).toString('base64')}`,
    defaultImage + 'garbage',
  ];
  for (const image of invalidImages) {
    const file = temporaryReport(context, archiveHtml({ schemaVersion: 1, revisions: [{ ...revision(), image }] }));
    assert.throws(() => api.readPreviewArchive(file), InvalidArgumentError);
  }
});

test('每张PNG超过4 MiB被拒绝，不能用base64扩大解码内存', async context => {
  const api = await reportApi();
  const oversized = Buffer.concat([defaultPng, Buffer.alloc(IMAGE_BYTE_LIMIT + 1 - defaultPng.length)]);
  const image = `data:image/png;base64,${oversized.toString('base64')}`;
  const file = temporaryReport(context, archiveHtml({ schemaVersion: 1, revisions: [{ ...revision(), image }] }));
  assert.throws(() => api.readPreviewArchive(file), InvalidArgumentError);
});

test('历史最多100轮，超限不裁剪；新报告也执行同一上限', async context => {
  const api = await reportApi();
  const entries = Array.from({ length: 100 }, (_, index) => revision(`第 ${index + 1} 轮`));
  const archive: PreviewArchive = { schemaVersion: 1, revisions: entries };
  const file = temporaryReport(context, api.buildPreviewReport(archive));
  assert.equal(api.readPreviewArchive(file).revisions.length, 100);
  const exceeded: PreviewArchive = { schemaVersion: 1, revisions: [...entries, revision('第 101 轮')] };
  assert.throws(() => api.buildPreviewReport(exceeded), InvalidArgumentError);
  const oversized = temporaryReport(context, archiveHtml(exceeded));
  assert.throws(() => api.readPreviewArchive(oversized), InvalidArgumentError);
});

test('历史文件与新HTML均限制32 MiB UTF-8字节，不读取超限历史', async context => {
  const api = await reportApi();
  const file = temporaryReport(context, '');
  fs.truncateSync(file, REPORT_BYTE_LIMIT + 1);
  assert.throws(() => api.readPreviewArchive(file), InvalidArgumentError);
  const large = revision('中'.repeat(Math.floor(REPORT_BYTE_LIMIT / 3) + 1));
  assert.throws(() => api.buildPreviewReport({ schemaVersion: 1, revisions: [large] }), InvalidArgumentError);
});
