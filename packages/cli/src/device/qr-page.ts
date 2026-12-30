/**
 * 设备登记扫码页渲染：模板占位替换与 HTML 转义，不做文件写入
 * @date 2026-12-22
 */
import { readFileSync } from 'node:fs';

import type { PortalEnv } from '../auth/credentials.js';
import { TITLE_FONT_FACE } from './qr-title-font.js';

export interface DeviceQrPageInput {
  qrCodeId: string;
  qrCodeStatus: string;
  /** 上游 buildDeviceScanUrl 已校验存在；此处仅镜像 wire 类型的可选性 */
  developerId?: number | string;
  developerType: 1 | 2;
  env: PortalEnv;
  qrSvg: string;
  generatedAt: string;
}

const TEMPLATE = readFileSync(new URL('./qr-page.html', import.meta.url), 'utf8');

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char]);
}

const STATUS_LABELS: Record<string, string> = {
  pending: '待扫码',
  scanned: '已扫码',
  confirmed: '已确认',
};

export function renderDeviceQrPage(input: DeviceQrPageInput): string {
  const knownStatus = STATUS_LABELS[input.qrCodeStatus];
  const replacements: Record<string, string> = {
    __QIANWEN_DEVICE_CLI_TITLE_FONT_FACE__: TITLE_FONT_FACE,
    __QIANWEN_DEVICE_CLI_ENV_TAG__: input.env === 'pre' ? '<span class="tag tag-env-pre">预发</span>' : '',
    __QIANWEN_DEVICE_CLI_ACCOUNT_TEXT__: input.developerType === 1 ? '个人开发者' : '企业开发者',
    __QIANWEN_DEVICE_CLI_QR_SVG__: input.qrSvg,
    __QIANWEN_DEVICE_CLI_STATUS_CLASS__: knownStatus ? input.qrCodeStatus : 'unknown',
    __QIANWEN_DEVICE_CLI_STATUS_TEXT__: escapeHtml(knownStatus ?? input.qrCodeStatus),
    __QIANWEN_DEVICE_CLI_QR_CODE_ID__: escapeHtml(input.qrCodeId),
    __QIANWEN_DEVICE_CLI_DEVELOPER_ID__: escapeHtml(String(input.developerId ?? '')),
    __QIANWEN_DEVICE_CLI_GENERATED_AT__: escapeHtml(input.generatedAt),
  };
  let html = TEMPLATE;
  for (const [token, value] of Object.entries(replacements)) {
    html = html.split(token).join(value);
  }
  return html;
}
