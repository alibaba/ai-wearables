/**
 * 设备登记扫码页渲染契约测试：占位替换、转义、自包含与平台视觉约束
 * @date 2026-12-22
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderDeviceQrPage, type DeviceQrPageInput } from '../src/device/qr-page.js';

const BASE_INPUT: DeviceQrPageInput = {
  qrCodeId: 'qr-plain',
  qrCodeStatus: 'pending',
  developerId: 268980,
  developerType: 1,
  env: 'pre',
  qrSvg: '<svg id="probe-qr" xmlns="http://www.w3.org/2000/svg"></svg>',
  generatedAt: '2026-12-22T10:00:00.000Z',
};

test('渲染替换全部占位且转义会话标识', () => {
  const hostile = '<img src=x onerror=alert(1)>&"\'';
  const html = renderDeviceQrPage({ ...BASE_INPUT, qrCodeId: hostile });
  assert.equal(html.includes('__QIANWEN_DEVICE_CLI_'), false);
  assert.equal(html.includes(hostile), false);
  assert.equal(html.includes('&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;'), true);
});

test('二维码 SVG 原样注入', () => {
  const html = renderDeviceQrPage(BASE_INPUT);
  assert.equal(html.includes(BASE_INPUT.qrSvg), true);
});

test('环境标签仅预发展示，线上不放出', () => {
  const pre = renderDeviceQrPage({ ...BASE_INPUT, env: 'pre' });
  const prod = renderDeviceQrPage({ ...BASE_INPUT, env: 'prod' });
  assert.equal(pre.includes('<span class="tag tag-env-pre">预发</span>'), true);
  assert.equal(prod.includes('<span class="tag tag-env-pre">'), false);
  assert.equal(prod.includes('预发'), false);
  assert.equal(prod.includes('正式'), false);
  assert.equal(prod.includes('个人开发者'), true);
});

test('账号类型与未知扫码状态原样展示', () => {
  const personal = renderDeviceQrPage({ ...BASE_INPUT, developerType: 1 });
  const enterprise = renderDeviceQrPage({ ...BASE_INPUT, developerType: 2 });
  assert.equal(personal.includes('个人开发者'), true);
  assert.equal(enterprise.includes('企业开发者'), true);
  const future = renderDeviceQrPage({ ...BASE_INPUT, qrCodeStatus: 'future-state' });
  assert.equal(future.includes('future-state'), true);
  assert.equal(renderDeviceQrPage(BASE_INPUT).includes('待扫码'), true);
});

test('页面自包含无外部资源请求', () => {
  const html = renderDeviceQrPage(BASE_INPUT);
  assert.equal(/<(link|script)[^>]+(href|src)=/i.test(html), false);
  assert.equal(/url\(\s*['"]?https?:/i.test(html), false);
  assert.equal(html.includes('@import'), false);
  assert.equal(html.includes('pre-pages-fast'), false);
  assert.equal(html.includes('data-scan-url='), false);
  assert.equal(html.includes('id="copy"'), false);
});

test('标题字体子集离线内联', () => {
  const html = renderDeviceQrPage(BASE_INPUT);
  assert.equal(html.includes('@font-face'), true);
  assert.equal(html.includes('data:font/woff2;base64,'), true);
  assert.equal(html.includes('font-family:"DingTalk JinBuTi"'), true);
});

test('平台视觉约束：黑强调色与 reduced-motion', () => {
  const html = renderDeviceQrPage(BASE_INPUT);
  assert.equal(html.includes('var(--dt-colorBgSolid)'), true);
  assert.equal(html.includes('prefers-reduced-motion'), true);
  assert.equal(html.includes('--dt-colorBgLayout: #f5f5f5'), true);
});
