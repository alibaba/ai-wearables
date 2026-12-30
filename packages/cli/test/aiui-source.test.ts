/**
 * @date 2026-12-01
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { InvalidArgumentError } from 'commander';

import { readAiuiSource, watchAiuiSource } from '../src/aiui/source.js';

function createSourceFiles(context: TestContext): { xmlPath: string; dataPath: string; directory: string } {
  const testDirectory = fileURLToPath(new URL('.', import.meta.url));
  const directory = fs.mkdtempSync(path.join(testDirectory, 'aiui-source-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const xmlPath = path.join(directory, 'template.xml');
  const dataPath = path.join(directory, 'data.json');
  fs.writeFileSync(xmlPath, '<view/>');
  return { xmlPath, dataPath, directory };
}

test('保留中文与无 namespace 的 a:for XML，按原文和数据对象生成内容标识', context => {
  const { xmlPath, dataPath } = createSourceFiles(context);
  const xml = ' \n<view><text a:for="{{items}}">{{item.标题}}</text><text>中文</text></view>\n';
  fs.writeFileSync(xmlPath, xml);
  fs.writeFileSync(dataPath, '{\n  "items": [{"标题": "眼镜"}],\n  "enabled": true\n}\n');

  assert.deepEqual(readAiuiSource(xmlPath, dataPath), {
    xml,
    dataSource: { items: [{ 标题: '眼镜' }], enabled: true },
    uri: 'waft://lite/dsl/cli-preview/db24839840290c40',
    xmlSha256: 'db24839840290c400acf77b9ffba6a5c83b2c8ee0bfd98dccda600419df1590f',
    dataSha256: '35f97a90f0c2826d7fea8a19b2eff4c3c1881212c46aea10b1cd6de80bdd8caf',
  });
});

test('省略数据文件和显式空对象均使用空数据，不猜测字段', context => {
  const { xmlPath, dataPath } = createSourceFiles(context);
  fs.writeFileSync(dataPath, '{}');

  for (const inputPath of [undefined, dataPath]) {
    const source = readAiuiSource(xmlPath, inputPath);
    assert.deepEqual(source.dataSource, {});
    assert.equal(source.dataSha256, '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
  }
});

test('跳过 BOM、前导声明与多条注释识别 view，仍保留全部原文', context => {
  const { xmlPath } = createSourceFiles(context);
  const xml = '\uFEFF \n<!-- <view>不是根</view> -->\n<?xml version="1.0" encoding="UTF-8"?>\n<!-- 第二条 -->\n<view />\n';
  fs.writeFileSync(xmlPath, xml);

  const source = readAiuiSource(xmlPath);
  assert.equal(source.xml, xml);
  assert.equal(source.xmlSha256, '7bb3956dcc2aeb1816f45046a021a52f5ff1793489fa2e6e9a97a695314e0986');
  assert.equal(source.uri, 'waft://lite/dsl/cli-preview/7bb3956dcc2aeb18');
});

test('跳过前导 XML 声明、stylesheet/custom PI 与注释识别 view，仍保留原文', context => {
  const { xmlPath } = createSourceFiles(context);
  const xml = '<?xml version="1.0"?>\n<?xml-stylesheet type="text/xsl" href="style.xsl"?>\n<!-- <text/>不是根 -->\n<?custom preview="offline"?>\n<!-- 第二条 -->\n<view/>\n';
  fs.writeFileSync(xmlPath, xml);

  const source = readAiuiSource(xmlPath);
  assert.equal(source.xml, xml);
});

test('合法 view 前缀含 NUL 与损坏尾部时拒绝，不能静默删除 NUL 后返回', context => {
  const { xmlPath } = createSourceFiles(context);
  fs.writeFileSync(xmlPath, '<view/>\0<broken-tail');

  assert.throws(() => readAiuiSource(xmlPath), InvalidArgumentError);
});

test('空 XML、纯空白或只有声明注释均作为参数错误拒绝', context => {
  const { xmlPath } = createSourceFiles(context);
  for (const xml of ['', ' \t\r\n', '\uFEFF', '<?xml version="1.0"?>\n<!-- empty -->']) {
    fs.writeFileSync(xmlPath, xml);
    assert.throws(() => readAiuiSource(xmlPath), InvalidArgumentError);
  }
});

test('根必须是完整的 view 标签，不能误认注释、嵌套 view 或相似名称', context => {
  const { xmlPath } = createSourceFiles(context);
  const invalidRoots = [
    '<text><view/></text>',
    '<viewer/>',
    '<view-extra/>',
    '<view:child/>',
    '<a:view/>',
    '<View/>',
    '<!-- <view/> -->\n<?xml version="1.0"?>\n<text/>',
    '<!-- unclosed <view/>',
    '<?xml version="1.0" <view/>',
    '<?xml-stylesheet type="text/xsl" href="style.xsl"?>\n<?custom?>\n<text><view/></text>',
    '<?xml-stylesheet type="text/xsl" href="style.xsl" <view/>',
    '<?custom preview="offline" <view/>',
  ];
  for (const xml of invalidRoots) {
    fs.writeFileSync(xmlPath, xml);
    assert.throws(() => readAiuiSource(xmlPath), InvalidArgumentError);
  }
});

test('XML 与数据文件缺失、目录或无读取权限均作为参数错误拒绝', context => {
  const { xmlPath, dataPath, directory } = createSourceFiles(context);
  fs.writeFileSync(dataPath, '{}');
  const missingXmlPath = path.join(directory, 'missing.xml');
  const missingDataPath = path.join(directory, 'missing.json');

  assert.throws(() => readAiuiSource(missingXmlPath), InvalidArgumentError);
  assert.throws(() => readAiuiSource(xmlPath, missingDataPath), InvalidArgumentError);
  assert.throws(() => readAiuiSource(directory), InvalidArgumentError);
  assert.throws(() => readAiuiSource(xmlPath, directory), InvalidArgumentError);

  try {
    fs.chmodSync(xmlPath, 0o000);
    assert.throws(() => readAiuiSource(xmlPath), InvalidArgumentError);
    fs.chmodSync(xmlPath, 0o600);
    fs.chmodSync(dataPath, 0o000);
    assert.throws(() => readAiuiSource(xmlPath, dataPath), InvalidArgumentError);
  } finally {
    fs.chmodSync(xmlPath, 0o600);
    fs.chmodSync(dataPath, 0o600);
  }
});

test('数据文件不是合法 JSON 时作为参数错误拒绝', context => {
  const { xmlPath, dataPath } = createSourceFiles(context);
  for (const data of ['', '{broken', '{"title":}']) {
    fs.writeFileSync(dataPath, data);
    assert.throws(() => readAiuiSource(xmlPath, dataPath), InvalidArgumentError);
  }
});

test('数据必须是 JSON 对象，数组、null 与标量均拒绝', context => {
  const { xmlPath, dataPath } = createSourceFiles(context);
  for (const data of ['[]', '[{"title":"眼镜"}]', 'null', '"title"', '42', 'true']) {
    fs.writeFileSync(dataPath, data);
    assert.throws(() => readAiuiSource(xmlPath, dataPath), InvalidArgumentError);
  }
});

test('XML 按 UTF-8 字节限制为 1 MiB，恰好上限允许，多一字节拒绝', context => {
  const { xmlPath } = createSourceFiles(context);
  const xml = `<view>${'中'.repeat(349521)}</view>`;
  fs.writeFileSync(xmlPath, xml);
  assert.equal(readAiuiSource(xmlPath).xml, xml);

  fs.writeFileSync(xmlPath, `${xml}\n`);
  assert.throws(() => readAiuiSource(xmlPath), InvalidArgumentError);
});

test('数据文件按 UTF-8 字节限制为 1 MiB，恰好上限允许，多一字节拒绝', context => {
  const { xmlPath, dataPath } = createSourceFiles(context);
  const title = '中'.repeat(349521);
  const data = `{"标题":"${title}"}`;
  fs.writeFileSync(dataPath, data);
  assert.deepEqual(readAiuiSource(xmlPath, dataPath).dataSource, { 标题: title });

  fs.writeFileSync(dataPath, `${data}\n`);
  assert.throws(() => readAiuiSource(xmlPath, dataPath), InvalidArgumentError);
});

test('watchAiuiSource 刷新遇到 InvalidArgumentError 时在 sourceError 中保留具体原因', async context => {
  const { xmlPath, dataPath } = createSourceFiles(context);
  fs.writeFileSync(dataPath, '{"title":"ok"}');
  const watched = watchAiuiSource({ xmlPath, dataPath });
  context.after(() => watched.close());

  fs.writeFileSync(dataPath, '{broken');
  const deadline = Date.now() + 4500;
  while (!watched.sourceError && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.match(watched.sourceError ?? '', /输入文件不是合法 JSON/);

  fs.writeFileSync(dataPath, '{"title":"fixed"}');
  fs.writeFileSync(xmlPath, '<page/>');
  const deadline2 = Date.now() + 4500;
  while ((!watched.sourceError || !watched.sourceError.includes('view')) && Date.now() < deadline2) {
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.match(watched.sourceError ?? '', /XML 根标签必须是 view/);
});
