import { app, safeStorage } from 'electron';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AiConfigSource,
  AiConfigView,
  AiGenerateRequest,
  AiGenerateResponse,
} from '../shared/models';

interface StoredAiConfig {
  source: AiConfigSource;
  customKeySealed?: string;
  customKeyPlain?: string;
  customProxyUrl?: string;
  serverKeySealed?: string;
  serverKeyPlain?: string;
  serverProxyUrl?: string;
  serverUpdatedAt?: string | null;
}

interface DiscoveredModel {
  id: string;
  version: 'v1beta' | 'v1';
}

const FALLBACK_MODELS = [
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
  'gemini-3-flash-preview',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
  'gemini-2.5-pro',
  'gemini-1.5-pro',
];

const GEMINI_DEFAULT_URL = 'https://generativelanguage.googleapis.com';
const REQUEST_TIMEOUT_MS = 60_000;
const PING_TIMEOUT_MS = 10_000;

let cachedDiscovery: { cacheKey: string; model: DiscoveredModel } | null = null;

const aiConfigPath = () => join(app.getPath('userData'), 'ai-config.json');

function sealSecret(plain: string): { sealed?: string; plain?: string } {
  const clean = plain.trim();
  if (!clean) return {};
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { sealed: safeStorage.encryptString(clean).toString('base64') };
    }
  } catch {
    /* fallback below */
  }
  return { plain: clean };
}

function unsealSecret(sealed?: string, plain?: string): string {
  if (sealed) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(sealed, 'base64')).trim();
      }
    } catch {
      /* ignore decrypt error */
    }
  }
  return typeof plain === 'string' ? plain.trim() : '';
}

function maskKey(key: string): string {
  const clean = key.trim();
  if (!clean) return '';
  if (clean.length <= 10) return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

function normalizeProxy(raw?: string): string {
  const clean = (raw ?? '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('Gemini Proxy URL မမှန်ကန်ပါ (ဥပမာ https://your-proxy.workers.dev)။');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Gemini Proxy URL သည် https:// သို့မဟုတ် http:// ဖြစ်ရပါမည်။');
  }
  return clean;
}

async function readStoredAiConfig(): Promise<StoredAiConfig> {
  const filePath = aiConfigPath();
  if (!existsSync(filePath)) return { source: 'server' };
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredAiConfig>;
    return {
      source: parsed.source === 'custom' ? 'custom' : 'server',
      customKeySealed: typeof parsed.customKeySealed === 'string' ? parsed.customKeySealed : undefined,
      customKeyPlain: typeof parsed.customKeyPlain === 'string' ? parsed.customKeyPlain : undefined,
      customProxyUrl: typeof parsed.customProxyUrl === 'string' ? parsed.customProxyUrl : '',
      serverKeySealed: typeof parsed.serverKeySealed === 'string' ? parsed.serverKeySealed : undefined,
      serverKeyPlain: typeof parsed.serverKeyPlain === 'string' ? parsed.serverKeyPlain : undefined,
      serverProxyUrl: typeof parsed.serverProxyUrl === 'string' ? parsed.serverProxyUrl : '',
      serverUpdatedAt: typeof parsed.serverUpdatedAt === 'string' ? parsed.serverUpdatedAt : null,
    };
  } catch {
    return { source: 'server' };
  }
}

async function writeStoredAiConfig(next: StoredAiConfig): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(aiConfigPath(), JSON.stringify(next, null, 2), 'utf8');
}

function toConfigView(stored: StoredAiConfig): AiConfigView {
  const serverKey = unsealSecret(stored.serverKeySealed, stored.serverKeyPlain);
  const customKey = unsealSecret(stored.customKeySealed, stored.customKeyPlain);
  const serverProxyUrl = (stored.serverProxyUrl ?? '').trim();
  const customProxyUrl = (stored.customProxyUrl ?? '').trim();
  const activeKey = stored.source === 'custom' ? customKey : serverKey;
  const activeProxy = stored.source === 'custom' ? customProxyUrl : serverProxyUrl;
  return {
    source: stored.source,
    hasKey: Boolean(activeKey),
    maskedKey: maskKey(activeKey),
    proxyUrl: activeProxy,
    hasServerKey: Boolean(serverKey),
    serverProxyUrl,
    serverUpdatedAt: stored.serverUpdatedAt ?? null,
    hasCustomKey: Boolean(customKey),
    customProxyUrl,
    configured: Boolean(activeKey),
  };
}

export async function getAiConfigView(): Promise<AiConfigView> {
  return toConfigView(await readStoredAiConfig());
}

export async function saveAiConfigInput(input: {
  source: AiConfigSource;
  customApiKey?: string;
  customProxyUrl?: string;
  clearCustomKey?: boolean;
}): Promise<AiConfigView> {
  const existing = await readStoredAiConfig();
  const nextSource: AiConfigSource = input.source === 'custom' ? 'custom' : 'server';
  const nextProxy = input.customProxyUrl !== undefined
    ? normalizeProxy(input.customProxyUrl)
    : existing.customProxyUrl;

  let customKeySealed = existing.customKeySealed;
  let customKeyPlain = existing.customKeyPlain;
  if (input.clearCustomKey) {
    customKeySealed = undefined;
    customKeyPlain = undefined;
  } else if (typeof input.customApiKey === 'string' && input.customApiKey.trim()) {
    const sealed = sealSecret(input.customApiKey);
    customKeySealed = sealed.sealed;
    customKeyPlain = sealed.plain;
  }

  cachedDiscovery = null;
  const next: StoredAiConfig = {
    ...existing,
    source: nextSource,
    customKeySealed,
    customKeyPlain,
    customProxyUrl: nextProxy,
  };
  await writeStoredAiConfig(next);
  return toConfigView(next);
}

export async function syncAiConfigFromServer(serverUrl: string, licenseKey: string): Promise<AiConfigView> {
  const cleanServer = serverUrl.trim().replace(/\/+$/, '');
  if (!cleanServer) {
    throw new Error('Shared Server URL မထည့်ရသေးပါ (Settings → Automation တွင် ထည့်ပါ)။');
  }
  if (!licenseKey.trim()) {
    throw new Error('Active License Key မရှိသေးပါ။');
  }

  const res = await fetch(`${cleanServer}/api/ai/config`, {
    headers: { Authorization: `Bearer ${licenseKey}` },
  });
  const body = (await res.json().catch(() => ({}))) as {
    configured?: boolean;
    geminiApiKey?: string;
    geminiProxyUrl?: string;
    updatedAt?: string | null;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(body.error || `Admin AI Config HTTP ${res.status}`);
  }

  const existing = await readStoredAiConfig();
  const keyText = typeof body.geminiApiKey === 'string' ? body.geminiApiKey.trim() : '';
  const sealed = sealSecret(keyText);
  const nextProxy = typeof body.geminiProxyUrl === 'string' ? body.geminiProxyUrl.trim().replace(/\/+$/, '') : '';
  cachedDiscovery = null;

  const next: StoredAiConfig = {
    ...existing,
    serverKeySealed: sealed.sealed,
    serverKeyPlain: sealed.plain,
    serverProxyUrl: nextProxy,
    serverUpdatedAt: body.updatedAt ?? new Date().toISOString(),
  };
  await writeStoredAiConfig(next);
  return toConfigView(next);
}

async function resolveCredentials(serverUrl: string, licenseKey: string): Promise<{ apiKey: string; proxyUrl: string }> {
  let stored = await readStoredAiConfig();
  if (stored.source === 'custom') {
    const apiKey = unsealSecret(stored.customKeySealed, stored.customKeyPlain);
    if (!apiKey) {
      throw new Error('Custom Gemini API Key မထည့်ရသေးပါ (Settings → Automation → Gemini AI တွင် ထည့်ပါ)။');
    }
    return { apiKey, proxyUrl: (stored.customProxyUrl ?? '').trim() };
  }

  let apiKey = unsealSecret(stored.serverKeySealed, stored.serverKeyPlain);
  if (!apiKey && serverUrl.trim() && licenseKey.trim()) {
    await syncAiConfigFromServer(serverUrl, licenseKey);
    stored = await readStoredAiConfig();
    apiKey = unsealSecret(stored.serverKeySealed, stored.serverKeyPlain);
  }
  if (!apiKey) {
    throw new Error('Admin Server တွင် Gemini API Key မထည့်ရသေးပါ (သို့မဟုတ် Own Key ပြောင်းသုံးပါ)။');
  }
  return { apiKey, proxyUrl: (stored.serverProxyUrl ?? '').trim() };
}

function mapGeminiError(status: number, detail: string): Error {
  const lower = detail.toLowerCase();
  if (lower.includes('location is not supported')) {
    return new Error(
      'Google Gemini API က မြန်မာ IP ကို ပိတ်ထားပါသည် (User location is not supported)။ Proxy Server URL ထည့်သုံးပါ သို့မဟုတ် VPN ဖွင့်ပါ။',
    );
  }
  if (lower.includes('api key not valid') || lower.includes('api_key_invalid')) {
    return new Error(`Gemini API Key မမှန်ကန်ပါ: ${detail}`);
  }
  if (status === 429 || lower.includes('quota') || lower.includes('rate limit')) {
    return new Error(`Gemini API Quota / Rate limit ပြည့်သွားပါသည်: ${detail}`);
  }
  return new Error(detail || `Gemini HTTP ${status}`);
}

async function fetchGeminiWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error('Gemini API တုံ့ပြန်ချိန် ကျော်လွန်သွားပါသည် (Timeout)။ ထပ်မံကြိုးစားပါ။');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function discoverModels(apiKey: string, proxyUrl: string): Promise<DiscoveredModel[]> {
  const baseUrl = proxyUrl || GEMINI_DEFAULT_URL;
  const cacheKey = `${baseUrl}::${apiKey.slice(-6)}`;
  if (cachedDiscovery?.cacheKey === cacheKey) return [cachedDiscovery.model];

  const found: DiscoveredModel[] = [];
  for (const version of ['v1beta', 'v1'] as const) {
    try {
      const res = await fetchGeminiWithTimeout(
        `${baseUrl}/${version}/models?key=${encodeURIComponent(apiKey)}`,
        { method: 'GET' },
        PING_TIMEOUT_MS,
      );
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        const msg = errJson?.error?.message || `HTTP ${res.status}`;
        if (msg.toLowerCase().includes('location is not supported') || msg.toLowerCase().includes('api key not valid')) {
          throw mapGeminiError(res.status, msg);
        }
        continue;
      }
      const data = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[]; supportedMethods?: string[] }>;
      };
      const ids = (data.models ?? [])
        .filter(m => {
          const id = (m.name ?? '').toLowerCase();
          const methods = m.supportedGenerationMethods ?? m.supportedMethods ?? [];
          return id.includes('gemini') && !id.includes('-tts') && !id.includes('-image') && (methods.length === 0 || methods.includes('generateContent'));
        })
        .map(m => (m.name ?? '').replace(/^models\//, ''));
      for (const id of FALLBACK_MODELS) {
        if (ids.includes(id)) found.push({ id, version });
      }
      for (const id of ids) {
        if (id.includes('flash') && !found.some(f => f.id === id && f.version === version)) {
          found.push({ id, version });
        }
      }
      if (found.length > 0) break;
    } catch (err) {
      if (err instanceof Error && (err.message.includes('မြန်မာ IP') || err.message.includes('မမှန်ကန်'))) {
        throw err;
      }
    }
  }
  return found;
}

function buildTrialList(discovered: DiscoveredModel[]): DiscoveredModel[] {
  const seen = new Set<string>();
  const list: DiscoveredModel[] = [];
  const push = (item: DiscoveredModel) => {
    const key = `${item.version}:${item.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      list.push(item);
    }
  };
  for (const d of discovered) push(d);
  for (const id of FALLBACK_MODELS) push({ id, version: 'v1beta' });
  for (const id of FALLBACK_MODELS) push({ id, version: 'v1' });
  return list;
}

function isModelUnavailableError(status: number, detail: string): boolean {
  return (
    status === 404 ||
    status === 503 ||
    /not found|no longer available|not available to new users|deprecated|not supported for this model|not supported for api version|experiencing high demand/i.test(detail)
  );
}

export async function testGeminiConnection(
  serverUrl: string,
  licenseKey: string,
): Promise<{ ok: boolean; model?: string; message: string }> {
  try {
    const { apiKey, proxyUrl } = await resolveCredentials(serverUrl, licenseKey);
    const baseUrl = proxyUrl || GEMINI_DEFAULT_URL;
    const cacheKey = `${baseUrl}::${apiKey.slice(-6)}`;
    const discovered = await discoverModels(apiKey, proxyUrl);
    const trials = buildTrialList(discovered);

    let firstFailure = '';
    for (const trial of trials) {
      let res: Response;
      try {
        res = await fetchGeminiWithTimeout(
          `${baseUrl}/${trial.version}/models/${encodeURIComponent(trial.id)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
              generationConfig: { maxOutputTokens: 16 },
            }),
          },
          PING_TIMEOUT_MS,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Timeout';
        if (!firstFailure) firstFailure = `${trial.id}: ${msg}`;
        if (msg.includes('Timeout')) continue;
        throw err;
      }
      if (res.ok) {
        cachedDiscovery = { cacheKey, model: trial };
        return {
          ok: true,
          model: trial.id,
          message: `Gemini ချိတ်ဆက်မှု အောင်မြင်သည် (${trial.id} · ${proxyUrl ? 'Proxy' : 'Direct'})။`,
        };
      }
      const errJson = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      const detail = errJson?.error?.message || `HTTP ${res.status}`;
      const mapped = mapGeminiError(res.status, detail);
      if (!isModelUnavailableError(res.status, detail)) {
        return { ok: false, message: mapped.message };
      }
      if (!firstFailure) firstFailure = `${trial.id}: ${detail}`;
    }
    return { ok: false, message: firstFailure || 'Gemini model ချိတ်ဆက်၍ မရပါ။' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Gemini test မအောင်မြင်ပါ။' };
  }
}

export async function generateWithGemini(
  req: AiGenerateRequest,
  serverUrl: string,
  licenseKey: string,
): Promise<AiGenerateResponse> {
  const { apiKey, proxyUrl } = await resolveCredentials(serverUrl, licenseKey);
  const baseUrl = proxyUrl || GEMINI_DEFAULT_URL;
  const cacheKey = `${baseUrl}::${apiKey.slice(-6)}`;
  const discovered = await discoverModels(apiKey, proxyUrl);
  const trials = buildTrialList(discovered);

  const userParts: Array<Record<string, unknown>> = [];
  if (Array.isArray(req.media)) {
    for (const m of req.media) {
      if (m.data && m.mimeType) {
        userParts.push({ inlineData: { mimeType: m.mimeType, data: m.data } });
      }
    }
  }
  userParts.push({ text: req.prompt });

  const generationConfig: Record<string, unknown> = {
    temperature: req.temperature ?? 0.1,
    maxOutputTokens: req.maxOutputTokens ?? 4096,
  };
  if (req.responseSchema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = req.responseSchema;
  }

  let lastError: Error | null = null;
  for (const trial of trials) {
    const payload: Record<string, unknown> = {
      contents: [{ role: 'user', parts: userParts }],
      generationConfig,
    };
    if (req.systemInstruction?.trim() && trial.version === 'v1beta') {
      payload.systemInstruction = { parts: [{ text: req.systemInstruction.trim() }] };
    } else if (req.systemInstruction?.trim() && trial.version === 'v1') {
      payload.contents = [
        { role: 'user', parts: [{ text: `${req.systemInstruction.trim()}\n\n` }, ...userParts] },
      ];
    }

    const res = await fetchGeminiWithTimeout(
      `${baseUrl}/${trial.version}/models/${encodeURIComponent(trial.id)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );

    if (res.ok) {
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        }>;
      };
      const parts = json.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .filter(p => !p.thought && typeof p.text === 'string')
        .map(p => p.text)
        .join('')
        .trim();
      if (!text) {
        throw new Error('Gemini မှ အဖြေမပြန်ပါ (Empty response)။');
      }
      cachedDiscovery = { cacheKey, model: trial };
      return { text, modelUsed: trial.id };
    }

    const errJson = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    const detail = errJson?.error?.message || `HTTP ${res.status}`;
    const mapped = mapGeminiError(res.status, detail);
    if (isModelUnavailableError(res.status, detail)) {
      if (!lastError) lastError = mapped;
      continue;
    }
    throw mapped;
  }

  throw lastError ?? new Error('Gemini API ခေါ်ဆို၍ မရပါ။');
}
