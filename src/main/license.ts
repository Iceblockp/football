import { app, safeStorage } from 'electron';
import { execFile } from 'node:child_process';
import { createHash, createHmac, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { LicenseReason, LicenseStatus } from '../shared/models';

const execFileAsync = promisify(execFile);

const LICENSE_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAzKP6cTW+ltv6Y/quStatB/XIVhVTDKLP3dK0TTbVfqE=',
  '-----END PUBLIC KEY-----',
].join('\n');

const CLOCK_ROLLBACK_TOLERANCE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface StoredLicenseState {
  licenseKey?: string;
  maxSeenMs: number;
}

interface LicensePayload {
  v: number;
  deviceId: string;
  exp: string;
  iat: string;
  note?: string;
}

let cachedDeviceId: string | null = null;

const licenseStatePath = () => join(app.getPath('userData'), 'license-state.bin');

const myanmarToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Yangon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

function fallbackHardwareSeed(): string {
  const macs = Object.values(networkInterfaces())
    .flat()
    .filter((item): item is NonNullable<typeof item> => Boolean(item && !item.internal && item.mac && item.mac !== '00:00:00:00:00:00'))
    .map(item => item.mac)
    .sort()
    .join(',');
  const cpuModel = cpus()[0]?.model ?? '';
  return `${process.platform}:${hostname()}:${cpuModel}:${macs}`;
}

async function readRawHardwareId(): Promise<string> {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 5_000 });
      const match = stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (match?.[1]) return `darwin:${match[1].trim()}`;
    } catch { /* fall through */ }
  }
  if (process.platform === 'win32') {
    try {
      const systemRoot = process.env.SystemRoot || 'C:\\Windows';
      const regExe = join(systemRoot, 'System32', 'reg.exe');
      const { stdout } = await execFileAsync(regExe, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        timeout: 5_000,
        windowsHide: true,
      });
      const match = stdout.match(/MachineGuid\s+REG_\w+\s+([^\s\r\n]+)/i);
      if (match?.[1]) return `win32:${match[1].trim()}`;
    } catch { /* fall through */ }
  }
  return fallbackHardwareSeed();
}

export async function getDeviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  const raw = await readRawHardwareId();
  const hex = createHash('sha256').update(`football-bet-pos-v1:${raw}`).digest('hex').slice(0, 12).toUpperCase();
  cachedDeviceId = `DEV-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
  return cachedDeviceId;
}

function fallbackSeal(text: string, deviceId: string): string {
  const sig = createHmac('sha256', `fbpos-state:${deviceId}`).update(text).digest('hex');
  return JSON.stringify({ fallback: true, data: Buffer.from(text, 'utf8').toString('base64'), sig });
}

function fallbackUnseal(raw: string, deviceId: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { fallback?: boolean; data?: string; sig?: string };
    if (!parsed.fallback || typeof parsed.data !== 'string' || typeof parsed.sig !== 'string') return null;
    const text = Buffer.from(parsed.data, 'base64').toString('utf8');
    const expected = createHmac('sha256', `fbpos-state:${deviceId}`).update(text).digest('hex');
    return parsed.sig === expected ? text : null;
  } catch {
    return null;
  }
}

async function readLicenseState(deviceId: string): Promise<StoredLicenseState> {
  const path = licenseStatePath();
  const nowMs = Date.now();
  if (!existsSync(path)) return { maxSeenMs: nowMs };
  try {
    const raw = await readFile(path);
    const asText = raw.toString('utf8');
    let jsonText: string | null = null;
    if (asText.startsWith('{')) {
      jsonText = fallbackUnseal(asText, deviceId);
    } else if (safeStorage.isEncryptionAvailable()) {
      jsonText = safeStorage.decryptString(raw);
    }
    if (!jsonText) return { maxSeenMs: nowMs };
    const parsed = JSON.parse(jsonText) as Partial<StoredLicenseState>;
    return {
      licenseKey: typeof parsed.licenseKey === 'string' ? parsed.licenseKey : undefined,
      maxSeenMs: typeof parsed.maxSeenMs === 'number' && Number.isFinite(parsed.maxSeenMs) ? parsed.maxSeenMs : nowMs,
    };
  } catch {
    return { maxSeenMs: nowMs };
  }
}

async function writeLicenseState(state: StoredLicenseState, deviceId: string): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true });
  const jsonText = JSON.stringify(state);
  if (safeStorage.isEncryptionAvailable()) {
    await writeFile(licenseStatePath(), safeStorage.encryptString(jsonText));
  } else {
    await writeFile(licenseStatePath(), fallbackSeal(jsonText, deviceId), 'utf8');
  }
}

const reasonMessages: Record<LicenseReason, string> = {
  active: 'License မှန်ကန်ပြီး အသုံးပြုနိုင်ပါသည်။',
  missing: 'Software အသုံးပြုရန် License Key ထည့်သွင်းပါ။',
  invalid: 'License Key မှားယွင်းနေပါသည်။',
  wrong_device: 'ဤ License Key သည် အခြားစက် (Device) အတွက် ဖြစ်နေပါသည်။',
  expired: 'License သက်တမ်းကုန်ဆုံးသွားပါပြီ။ Renewal Key အသစ်ထည့်သွင်းပါ။',
  clock_tampered: 'စက်နာရီ ရက်/အချိန် နောက်ပြန်ဖြစ်နေပါသည်။ မှန်ကန်သောအချိန် ပြန်ညှိပါ။',
};

function evaluateToken(rawKey: string, deviceId: string, todayStr: string, clockTampered: boolean): LicenseStatus {
  if (clockTampered) {
    return { valid: false, reason: 'clock_tampered', deviceId, message: reasonMessages.clock_tampered };
  }
  const compact = rawKey.trim().replace(/\s+/g, '');
  if (!compact) {
    return { valid: false, reason: 'missing', deviceId, message: reasonMessages.missing };
  }
  const stripped = compact.replace(/^fbpos-/i, '');
  const parts = stripped.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'invalid', deviceId, message: reasonMessages.invalid };
  }
  const [payloadB64, sigB64] = parts;
  let payload: LicensePayload;
  try {
    const signature = Buffer.from(sigB64, 'base64url');
    const verified = verify(null, Buffer.from(payloadB64, 'utf8'), LICENSE_PUBLIC_KEY_PEM, signature);
    if (!verified) {
      return { valid: false, reason: 'invalid', deviceId, message: reasonMessages.invalid };
    }
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as LicensePayload;
  } catch {
    return { valid: false, reason: 'invalid', deviceId, message: reasonMessages.invalid };
  }

  if (
    payload.v !== 1
    || typeof payload.deviceId !== 'string'
    || typeof payload.exp !== 'string'
    || typeof payload.iat !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(payload.exp)
    || !/^\d{4}-\d{2}-\d{2}$/.test(payload.iat)
  ) {
    return { valid: false, reason: 'invalid', deviceId, message: reasonMessages.invalid };
  }

  if (payload.deviceId.trim().toUpperCase() !== deviceId.toUpperCase()) {
    return { valid: false, reason: 'wrong_device', deviceId, message: reasonMessages.wrong_device };
  }

  const todayUtc = Date.parse(`${todayStr}T00:00:00Z`);
  const expUtc = Date.parse(`${payload.exp}T00:00:00Z`);
  const iatUtc = Date.parse(`${payload.iat}T00:00:00Z`);
  if (Number.isNaN(todayUtc) || Number.isNaN(expUtc) || Number.isNaN(iatUtc)) {
    return { valid: false, reason: 'invalid', deviceId, message: reasonMessages.invalid };
  }

  if (todayUtc < iatUtc - DAY_MS) {
    return {
      valid: false,
      reason: 'clock_tampered',
      deviceId,
      exp: payload.exp,
      iat: payload.iat,
      note: payload.note,
      message: reasonMessages.clock_tampered,
    };
  }

  const daysLeft = Math.floor((expUtc - todayUtc) / DAY_MS);
  if (daysLeft < 0) {
    return {
      valid: false,
      reason: 'expired',
      deviceId,
      exp: payload.exp,
      iat: payload.iat,
      note: payload.note,
      daysLeft,
      message: `${reasonMessages.expired} (${payload.exp})`,
    };
  }

  return {
    valid: true,
    reason: 'active',
    deviceId,
    exp: payload.exp,
    iat: payload.iat,
    note: payload.note,
    daysLeft,
    message: reasonMessages.active,
  };
}

export async function getLicenseStatus(): Promise<LicenseStatus> {
  const deviceId = await getDeviceId();
  const state = await readLicenseState(deviceId);
  const nowMs = Date.now();
  const clockTampered = nowMs < state.maxSeenMs - CLOCK_ROLLBACK_TOLERANCE_MS;

  if (!clockTampered && (!existsSync(licenseStatePath()) || nowMs > state.maxSeenMs + 60_000)) {
    await writeLicenseState({ ...state, maxSeenMs: Math.max(state.maxSeenMs, nowMs) }, deviceId);
  }

  if (!state.licenseKey) {
    return {
      valid: false,
      reason: clockTampered ? 'clock_tampered' : 'missing',
      deviceId,
      message: clockTampered ? reasonMessages.clock_tampered : reasonMessages.missing,
    };
  }

  return evaluateToken(state.licenseKey, deviceId, myanmarToday(), clockTampered);
}

export async function activateLicense(rawKey: string): Promise<LicenseStatus> {
  const deviceId = await getDeviceId();
  const state = await readLicenseState(deviceId);
  const nowMs = Date.now();
  const clockTampered = nowMs < state.maxSeenMs - CLOCK_ROLLBACK_TOLERANCE_MS;

  const status = evaluateToken(rawKey, deviceId, myanmarToday(), clockTampered);
  if (!status.valid) return status;

  const cleanedKey = rawKey.trim().replace(/\s+/g, '');
  await writeLicenseState({ licenseKey: cleanedKey, maxSeenMs: Math.max(state.maxSeenMs, nowMs) }, deviceId);
  return status;
}

export async function getActiveLicenseKey(): Promise<string> {
  const deviceId = await getDeviceId();
  const state = await readLicenseState(deviceId);
  return state.licenseKey ?? '';
}

export async function assertLicensed(): Promise<void> {
  const status = await getLicenseStatus();
  if (!status.valid) {
    throw new Error(status.message || 'License verification required.');
  }
}
