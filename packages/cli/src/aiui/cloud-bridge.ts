/**
 * AIUI 本地模拟器云端宿主桥接：模板查询、沙箱 SSE、TTS 同源令牌音频、ASR 与 OSS STS V1 直传
 * @date 2026-12-17
 */
import { createHmac, randomBytes } from 'node:crypto';

import { InvalidArgumentError } from 'commander';

import { resolveCurrentTicket } from '../auth/credentials.js';
import { buildConfig, CLI_NAME } from '../build-config.js';
import { PortalClient, PortalError, type PortalApi, type SseEvent } from '../client.js';
import { streamSandboxChat, streamSandboxDirect } from '../debug/sandbox.js';

const AUTH_HINT = `请执行 ${CLI_NAME} auth login 完成登录后重试`;
const TTS_TIMEOUT_MS = 35_000;
const TTS_TOKEN_LIMIT = 64;
const TTS_AUDIO_MAX_BYTES = 16 * 1024 * 1024;
const ASR_BASE64_MAX_LENGTH = 8 * 1024 * 1024;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** TemplateFlag.HOMEPAGE（bit0），与前端 uiTemplate.ts 的「设为首页」标记位一致。 */
const TEMPLATE_FLAG_HOMEPAGE = 1;

export interface CloudTemplateSummary {
  templateId: number;
  name: string;
  uri: string;
  pageType: string;
  flags: number | null;
  isHomepage: boolean;
  templateXml: string | null;
  dataSourceMock: Record<string, unknown>;
}

export interface CloudSessionStatus {
  slug: string | null;
  orgId?: number;
  authenticated: boolean;
  nickname?: string;
  env: string;
  origin: string;
  authHint?: string;
}

interface ChatStreamInput {
  slug?: string;
  query: string;
  orgId?: number;
  sessionId?: number;
  requestContext?: Record<string, string>;
}

interface DirectInvokeInput {
  toolCode?: string;
  params?: Record<string, unknown>;
  deviceId?: string;
  slug?: string | null;
}

export interface AiuiCloudBridge {
  readonly slug: string | null;
  readonly orgId?: number;
  getSession(): Promise<CloudSessionStatus>;
  getSkillName(slugOverride?: string): Promise<string | null>;
  listTemplates(slugOverride?: string): Promise<{ templates: CloudTemplateSummary[]; defaultTemplateId: number | null }>;
  streamChat(input: ChatStreamInput, signal?: AbortSignal): AsyncIterable<SseEvent>;
  streamDirectInvoke(input: DirectInvokeInput, signal?: AbortSignal): AsyncIterable<SseEvent>;
  synthesizeTts(text: string, ttsVoiceTemplateId?: number, signal?: AbortSignal): Promise<{ token: string }>;
  fetchTtsAudio(token: string, signal?: AbortSignal): Promise<{ mime: string; body: Buffer }>;
  recognizeAsr(audioBase64: string, signal?: AbortSignal): Promise<{ text: string; taskId: string }>;
  uploadImage(
    input: { fileName: string; mimeType: string; bytes: Buffer; sessionId?: string },
    signal?: AbortSignal,
  ): Promise<{ objectKey: string; captureImageUrl: string }>;
}

/** 从 STS / OSS endpoint 提取区域（对齐前端 oss.ts endpointToRegion）。 */
export function endpointToOssRegion(endpoint: string): string {
  const host = endpoint.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const match = host.match(/^([a-z0-9.-]+)\.aliyuncs\.com/);
  if (!match) return host;
  const prefix = match[1];
  if (prefix.startsWith('oss-')) return prefix;
  const area = prefix.includes('.') ? prefix.split('.').pop() : prefix;
  return area ? `oss-${area}` : host;
}

/** UiTemplateDetailDTO[] → 摘要（id/meta 回退与空值口径对齐前端 toUiTemplateSummary）。 */
export function normalizeTemplateSummaries(raw: unknown): CloudTemplateSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(item => {
    const dto: Record<string, unknown> = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const meta: Record<string, unknown> = dto.meta && typeof dto.meta === 'object' ? dto.meta as Record<string, unknown> : {};
    const templateId = typeof dto.id === 'number' ? dto.id : typeof meta.templateId === 'number' ? meta.templateId : 0;
    const flags = typeof dto.flags === 'number' ? dto.flags : null;
    const dataSourceMock = dto.dataSourceMock && typeof dto.dataSourceMock === 'object' && !Array.isArray(dto.dataSourceMock)
      ? dto.dataSourceMock as Record<string, unknown>
      : {};
    return {
      templateId,
      name: typeof dto.name === 'string' ? dto.name : '',
      uri: typeof dto.uri === 'string' ? dto.uri : typeof meta.uri === 'string' ? meta.uri : '',
      pageType: typeof dto.pageType === 'string' ? dto.pageType : typeof meta.pageType === 'string' ? meta.pageType : 'waft',
      flags,
      isHomepage: flags !== null && (flags & TEMPLATE_FLAG_HOMEPAGE) !== 0,
      templateXml: typeof dto.templateXml === 'string' && dto.templateXml ? dto.templateXml : null,
      dataSourceMock,
    };
  });
}

/**
 * 装配 sandbox/direct/invoke 载荷：剥离身份字段、注入 skillSlug 与 ____production____。
 * slug 显式 null 表示回退绑定值；两者皆无则拒绝（与 streamChat 同款回退口径）。
 */
export function buildDirectInvokePayload(
  input: DirectInvokeInput,
  fallbackSlug: string | null,
): { toolCode: string; params: Record<string, unknown>; deviceId?: string; slug: string } {
  if (typeof input.toolCode !== 'string' || !input.toolCode.trim()) {
    throw new InvalidArgumentError('toolCode 不能为空');
  }
  const slug = input.slug ?? fallbackSlug;
  if (!slug || !slug.trim()) {
    throw new InvalidArgumentError('slug 不能为空');
  }
  if (input.params !== undefined && (typeof input.params !== 'object' || input.params === null || Array.isArray(input.params))) {
    throw new InvalidArgumentError('params 必须是 JSON 对象');
  }
  const params: Record<string, unknown> = { ...(input.params ?? {}) };
  delete params.userId;
  delete params.deviceId;
  delete params.uuid;
  delete params.toolCode;
  params.skillSlug = slug;
  params.____production____ = false;
  return {
    toolCode: input.toolCode,
    params,
    ...(input.deviceId === undefined ? {} : { deviceId: input.deviceId }),
    slug,
  };
}

/** 文件名清理（对齐前端 oss.ts toSafeObjectName）：去首尾空格、空格转下划线、连续点号折叠。 */
function toSafeObjectName(rawName: string): string {
  return rawName.trim().replace(/\s+/g, '_').replace(/\.{2,}/g, '.');
}

function requireStsString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) {
    throw new PortalError('INVALID_RESPONSE', `STS 凭证缺少 ${label}`);
  }
  return value;
}

export function createAiuiCloudBridge(
  options: { slug?: string | null; orgId?: number; getPortal?: () => PortalApi | null; fetchFn?: typeof fetch } = {},
): AiuiCloudBridge {
  const slug = options.slug ?? null;
  const orgId = options.orgId;
  const fetchFn = options.fetchFn ?? fetch;

  // 整个工作台会话缓存同一个 PortalClient，保住 CSRF ctoken Cookie；票据变化时重建。
  let cachedTicket: string | null = null;
  let cachedPortal: PortalApi | null = null;
  const getPortal = options.getPortal ?? ((): PortalApi | null => {
    const ticket = resolveCurrentTicket(buildConfig.env);
    if (!ticket) return null;
    if (!cachedPortal || cachedTicket !== ticket) {
      cachedPortal = new PortalClient(buildConfig.origin, ticket);
      cachedTicket = ticket;
    }
    return cachedPortal;
  });

  // SSRF 守卫：只登记服务端合成返回的 https?:// 地址，绝不含调用方自带 URL。
  const ttsTokens = new Map<string, string>();

  const requirePortal = (): PortalApi => {
    const portal = getPortal();
    if (!portal) throw new PortalError('AUTH_REQUIRED', AUTH_HINT);
    return portal;
  };

  return {
    slug,
    ...(orgId === undefined ? {} : { orgId }),

    async getSession(): Promise<CloudSessionStatus> {
      const base: CloudSessionStatus = {
        slug,
        ...(orgId === undefined ? {} : { orgId }),
        authenticated: false,
        env: buildConfig.env,
        origin: buildConfig.origin,
      };
      try {
        const portal = getPortal();
        if (!portal) return { ...base, authHint: AUTH_HINT };
        const identity = await portal.identity();
        if (!identity.isLogin) return { ...base, authHint: AUTH_HINT };
        return {
          ...base,
          authenticated: true,
          ...(identity.nickname === undefined ? {} : { nickname: identity.nickname }),
        };
      } catch (err) {
        if (err instanceof PortalError && err.code === 'AUTH_REQUIRED') {
          return { ...base, authHint: AUTH_HINT };
        }
        throw err;
      }
    },

    async getSkillName(slugOverride?: string) {
      const targetSlug = slugOverride || slug;
      if (!targetSlug) throw new InvalidArgumentError('slug 不能为空');
      const data = await requirePortal().query('skillFacade', 'getSkillBySlug', { slug: targetSlug }) as Record<string, unknown> | null;
      return typeof data?.name === 'string' && data.name ? data.name : null;
    },

    async listTemplates(slugOverride?: string) {
      const targetSlug = slugOverride || slug;
      if (!targetSlug) throw new InvalidArgumentError('slug 不能为空');
      const raw = await requirePortal().query('uiTemplateFacade', 'listTemplates', { skillSlug: targetSlug });
      const templates = normalizeTemplateSummaries(raw);
      const preferred = templates.find(item => item.isHomepage) ?? templates[0];
      return { templates, defaultTemplateId: preferred ? preferred.templateId : null };
    },

    streamChat(input: ChatStreamInput, signal?: AbortSignal): AsyncIterable<SseEvent> {
      const portal = requirePortal();
      const targetSlug = input.slug || slug;
      if (!targetSlug) throw new InvalidArgumentError('slug 不能为空');
      return streamSandboxChat(portal, {
        slug: targetSlug,
        query: input.query,
        orgId: input.orgId ?? orgId,
        sessionId: input.sessionId,
        requestContext: input.requestContext,
      }, { signal });
    },

    streamDirectInvoke(input: DirectInvokeInput, signal?: AbortSignal): AsyncIterable<SseEvent> {
      const portal = requirePortal();
      return streamSandboxDirect(portal, buildDirectInvokePayload(input, slug), { signal });
    },

    async synthesizeTts(text: string, ttsVoiceTemplateId?: number, signal?: AbortSignal) {
      // 下游对换行文本可能合成超时：仅规整朗读入参（对齐前端 tts.ts）。
      const normalized = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
      if (!normalized) throw new InvalidArgumentError('语音合成文本不可为空');
      const input: Record<string, unknown> = { text: normalized };
      if (ttsVoiceTemplateId !== undefined) input.ttsVoiceTemplateId = ttsVoiceTemplateId;
      const data = await requirePortal().request<{ audioUrl?: unknown }>(
        'POST', 'tts/synthesis', input, { timeoutMs: TTS_TIMEOUT_MS, signal },
      );
      const audioUrl = typeof data?.audioUrl === 'string' ? data.audioUrl.trim() : '';
      if (!/^https?:\/\//i.test(audioUrl)) {
        throw new PortalError('INVALID_RESPONSE', '语音合成未返回合法的 http(s) 音频地址');
      }
      const token = randomBytes(16).toString('hex');
      if (ttsTokens.size >= TTS_TOKEN_LIMIT) {
        const oldest = ttsTokens.keys().next().value;
        if (oldest !== undefined) ttsTokens.delete(oldest);
      }
      ttsTokens.set(token, audioUrl);
      return { token };
    },

    async fetchTtsAudio(token: string, signal?: AbortSignal) {
      const url = ttsTokens.get(token);
      if (!url) throw new PortalError('NOT_FOUND', 'TTS 音频令牌不存在或已被淘汰');
      let response: Response;
      try {
        response = await fetchFn(url, { signal });
      } catch (err) {
        if (err instanceof PortalError) throw err;
        throw new PortalError('NETWORK_ERROR', signal?.aborted ? 'TTS 音频下载已取消' : 'TTS 音频下载失败');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new PortalError('HTTP_ERROR', `TTS 音频下载失败（HTTP ${response.status}）`);
      }
      if (Number(response.headers.get('content-length')) > TTS_AUDIO_MAX_BYTES) {
        await response.body?.cancel().catch(() => {});
        throw new PortalError('INVALID_RESPONSE', 'TTS 音频超过 16MiB 上限');
      }
      const reader = response.body?.getReader();
      if (!reader) throw new PortalError('INVALID_RESPONSE', 'TTS 音频响应缺少正文');
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const bytes = Buffer.from(value);
          size += bytes.length;
          if (size > TTS_AUDIO_MAX_BYTES) {
            throw new PortalError('INVALID_RESPONSE', 'TTS 音频超过 16MiB 上限');
          }
          chunks.push(bytes);
        }
      } catch (err) {
        await reader.cancel().catch(() => {});
        if (err instanceof PortalError) throw err;
        throw new PortalError('NETWORK_ERROR', signal?.aborted ? 'TTS 音频下载已取消' : 'TTS 音频读取失败');
      }
      const mime = (response.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim() || 'audio/mpeg';
      return { mime, body: Buffer.concat(chunks, size) };
    },

    async recognizeAsr(audioBase64: string, signal?: AbortSignal) {
      if (typeof audioBase64 !== 'string' || !audioBase64.trim()) {
        throw new InvalidArgumentError('识别音频不能为空');
      }
      if (audioBase64.length > ASR_BASE64_MAX_LENGTH) {
        throw new InvalidArgumentError('识别音频超过 8MiB 上限');
      }
      const data = await requirePortal().request<{ text?: unknown; taskId?: unknown }>(
        'POST', 'asr/recognize', { audio: audioBase64, format: 'wav', sampleRate: 16000 }, { signal },
      );
      if (!data || typeof data.text !== 'string' || typeof data.taskId !== 'string') {
        throw new PortalError('INVALID_RESPONSE', '语音识别返回结构异常');
      }
      return { text: data.text, taskId: data.taskId };
    },

    async uploadImage(
      input: { fileName: string; mimeType: string; bytes: Buffer; sessionId?: string },
      signal?: AbortSignal,
    ) {
      if (typeof input.fileName !== 'string' || !input.fileName.trim()) {
        throw new InvalidArgumentError('fileName 不能为空');
      }
      if (typeof input.mimeType !== 'string' || !/^image\//i.test(input.mimeType)) {
        throw new InvalidArgumentError('仅支持上传图片');
      }
      if (!Buffer.isBuffer(input.bytes) || input.bytes.length === 0) {
        throw new InvalidArgumentError('图片字节不能为空');
      }
      if (input.bytes.length > IMAGE_MAX_BYTES) {
        throw new InvalidArgumentError('图片超过 10MiB 上限');
      }
      const portal = requirePortal();
      const stsFields: Record<string, unknown> = { stsScene: 'AI_CODING' };
      if (input.sessionId) stsFields.bizPath = input.sessionId;
      // query() 不带 signal，这里用同构 wire（{ payload: [fields] }）的 request 以支持取消。
      const sts = await portal.request<Record<string, unknown>>(
        'POST', 'hsf/ossFileFacade/getStsToken', { payload: [stsFields] }, { signal },
      );
      const accessKeyId = requireStsString(sts?.accessKeyId, 'accessKeyId');
      const accessKeySecret = requireStsString(sts?.accessKeySecret, 'accessKeySecret');
      const securityToken = requireStsString(sts?.securityToken, 'securityToken');
      const bucketName = requireStsString(sts?.bucketName, 'bucketName');
      const endpoint = requireStsString(sts?.endpoint, 'endpoint');
      const filePath = requireStsString(sts?.filePath, 'filePath');

      const objectKey = `${filePath}/${toSafeObjectName(input.fileName)}`;
      const region = endpointToOssRegion(endpoint);
      const encodedKey = objectKey.split('/').map(encodeURIComponent).join('/');
      const url = `https://${bucketName}.${region}.aliyuncs.com/${encodedKey}`;
      // OSS V1 签名：PUT\nContent-MD5(空)\nContent-Type\nDate\nCanonicalizedOSSHeaders + CanonicalizedResource
      const date = new Date().toUTCString();
      const stringToSign = `PUT\n\n${input.mimeType}\n${date}\nx-oss-security-token:${securityToken}\n/${bucketName}/${objectKey}`;
      const signature = createHmac('sha1', accessKeySecret).update(stringToSign, 'utf8').digest('base64');
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: 'PUT',
          headers: {
            Date: date,
            'Content-Type': input.mimeType,
            Authorization: `OSS ${accessKeyId}:${signature}`,
            'x-oss-security-token': securityToken,
          },
          body: new Uint8Array(input.bytes),
          signal,
        });
      } catch (err) {
        if (err instanceof PortalError) throw err;
        throw new PortalError('NETWORK_ERROR', signal?.aborted ? 'OSS 上传已取消' : 'OSS 上传失败');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new PortalError('HTTP_ERROR', `OSS 上传失败（HTTP ${response.status}）`);
      }
      await response.body?.cancel().catch(() => {});
      const signed = await portal.request<unknown>(
        'POST', 'hsf/ossFileFacade/getOssUrl', { payload: [{ ossKey: objectKey }] }, { signal },
      );
      if (typeof signed !== 'string' || !signed) {
        throw new PortalError('INVALID_RESPONSE', 'OSS 签名 URL 返回结构异常');
      }
      return { objectKey, captureImageUrl: signed };
    },
  };
}