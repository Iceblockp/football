import { app, safeStorage } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ApiFixture,
  FixtureApiConfig,
  FixtureApiSource,
} from "../shared/models";
import { getActiveLicenseKey } from "./license";

const apiKeyPath = () => join(app.getPath("userData"), "api-football-key.bin");
const fixtureConfigPath = () =>
  join(app.getPath("userData"), "fixture-api-config.json");
const FALLBACK_FIXTURE_SERVER_URL = "https://football-admin-jade.vercel.app";

function readDotEnvServerUrl(filePath: string): string {
  if (!existsSync(filePath)) return "";
  try {
    for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (!trimmed.startsWith("FBPOS_SERVER_URL=")) continue;
      const val = trimmed.slice("FBPOS_SERVER_URL=".length).trim().replace(/^["']|["']$/g, "");
      if (val) return val.replace(/\/+$/, "");
    }
  } catch {
    /* ignore unreadable env */
  }
  return "";
}

function getDefaultServerUrl(): string {
  const fromEnv = (process.env.FBPOS_SERVER_URL || "").trim().replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  const fromDevDotEnv =
    readDotEnvServerUrl(join(app.getAppPath(), ".env.local")) ||
    readDotEnvServerUrl(join(app.getAppPath(), ".env"));
  if (fromDevDotEnv) return fromDevDotEnv;
  try {
    const bakedPath = join(__dirname, "..", "server-config.json");
    if (existsSync(bakedPath)) {
      const parsed = JSON.parse(readFileSync(bakedPath, "utf8")) as { serverUrl?: string };
      const baked = (parsed.serverUrl || "").trim().replace(/\/+$/, "");
      if (baked) return baked;
    }
  } catch {
    /* ignore missing baked config */
  }
  return FALLBACK_FIXTURE_SERVER_URL.trim().replace(/\/+$/, "");
}

export async function saveApiKey(key: string) {
  const clean = key.trim();
  if (!clean || !safeStorage.isEncryptionAvailable()) return false;
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(apiKeyPath(), safeStorage.encryptString(clean));
  return true;
}

async function loadApiKey() {
  if (!existsSync(apiKeyPath()) || !safeStorage.isEncryptionAvailable()) return "";
  try {
    return safeStorage.decryptString(await readFile(apiKeyPath()));
  } catch {
    return "";
  }
}

function normalizeServerUrl(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, "");
  if (!clean) return "";
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error("Server URL မမှန်ကန်ပါ (ဥပမာ https://your-admin.vercel.app)။");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Server URL သည် http:// သို့မဟုတ် https:// ဖြစ်ရပါမည်။");
  }
  return clean;
}

export async function getFixtureConfig(): Promise<FixtureApiConfig> {
  const hasCustomKey = existsSync(apiKeyPath());
  let savedSource: FixtureApiSource | null = null;
  let savedUrl = "";
  if (existsSync(fixtureConfigPath())) {
    try {
      const parsed = JSON.parse(await readFile(fixtureConfigPath(), "utf8")) as {
        source?: string;
        serverUrl?: string;
      };
      if (parsed.source === "server" || parsed.source === "custom")
        savedSource = parsed.source;
      if (typeof parsed.serverUrl === "string")
        savedUrl = parsed.serverUrl.trim().replace(/\/+$/, "");
    } catch {
      /* ignore malformed config */
    }
  }
  const defaultUrl = getDefaultServerUrl();
  const source: FixtureApiSource =
    savedSource ?? (hasCustomKey && !defaultUrl ? "custom" : "server");
  const effectiveServerUrl = savedUrl || defaultUrl;
  const configured =
    source === "server" ? Boolean(effectiveServerUrl) : hasCustomKey;
  return {
    source,
    serverUrl: savedUrl,
    effectiveServerUrl,
    hasCustomKey,
    configured,
  };
}

export async function saveFixtureConfig(input: {
  source: FixtureApiSource;
  serverUrl?: string;
}): Promise<FixtureApiConfig> {
  const current = await getFixtureConfig();
  const nextSource: FixtureApiSource =
    input.source === "custom" ? "custom" : "server";
  const nextUrl =
    input.serverUrl !== undefined
      ? normalizeServerUrl(input.serverUrl)
      : current.serverUrl;
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(
    fixtureConfigPath(),
    JSON.stringify({ source: nextSource, serverUrl: nextUrl }, null, 2),
    "utf8",
  );
  return getFixtureConfig();
}

export async function fetchServerFixtures(date: string): Promise<ApiFixture[]> {
  const config = await getFixtureConfig();
  if (!config.effectiveServerUrl) {
    throw new Error("Settings → Automation တွင် Shared Server URL အရင်ထည့်ပါ။");
  }
  const licenseKey = await getActiveLicenseKey();
  if (!licenseKey) throw new Error("License Key မတွေ့ပါ။");
  const response = await fetch(
    `${config.effectiveServerUrl}/api/fixtures?date=${encodeURIComponent(date)}`,
    {
      headers: { Authorization: `Bearer ${licenseKey}` },
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    fixtures?: ApiFixture[];
    error?: string;
  };
  if (!response.ok) {
    throw new Error(body.error || `Shared Fixture Server HTTP ${response.status}`);
  }
  return Array.isArray(body.fixtures) ? body.fixtures : [];
}

export async function testServerFeed(): Promise<{ ok: boolean; message: string }> {
  const config = await getFixtureConfig();
  if (!config.effectiveServerUrl) {
    return {
      ok: false,
      message: "Shared Server URL မထည့်ရသေးပါ (Settings → Automation တွင် ထည့်ပါ)။",
    };
  }
  const licenseKey = await getActiveLicenseKey();
  if (!licenseKey)
    return { ok: false, message: "Active License Key မရှိသေးပါ။" };
  const response = await fetch(
    `${config.effectiveServerUrl}/api/fixtures?test=1`,
    {
      headers: { Authorization: `Bearer ${licenseKey}` },
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    keyCount?: number;
    error?: string;
  };
  if (!response.ok || !body.ok) {
    return {
      ok: false,
      message: body.error || `Server HTTP ${response.status}`,
    };
  }
  return {
    ok: true,
    message: `Shared Server Feed ချိတ်ဆက်မှု အောင်မြင်သည် (API Keys: ${body.keyCount ?? 1})။`,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeFixture(raw: any): ApiFixture {
  return {
    id: Number(raw.fixture?.id),
    kickoffAt: String(raw.fixture?.date ?? ""),
    home: String(raw.teams?.home?.name ?? ""),
    away: String(raw.teams?.away?.name ?? ""),
    homeId: Number(raw.teams?.home?.id ?? 0),
    awayId: Number(raw.teams?.away?.id ?? 0),
    league: String(raw.league?.name ?? ""),
    status: String(raw.fixture?.status?.short ?? ""),
    elapsed: raw.fixture?.status?.elapsed ?? null,
    homeScore: raw.goals?.home ?? null,
    awayScore: raw.goals?.away ?? null,
    fullTimeHome: raw.score?.fulltime?.home ?? null,
    fullTimeAway: raw.score?.fulltime?.away ?? null,
  };
}

export async function apiFootball(path: string): Promise<ApiFixture[]> {
  const key = await loadApiKey();
  if (!key)
    throw new Error("API-Football key မရှိသေးပါ (Settings တွင် ထည့်ပါ)။");
  const response = await fetch(`https://v3.football.api-sports.io${path}`, {
    headers: { "x-apisports-key": key },
  });
  if (!response.ok) throw new Error(`API HTTP ${response.status}`);
  const body = (await response.json()) as {
    errors?: Record<string, string> | string[];
    response?: unknown[];
  };
  const errors =
    body.errors &&
    (Array.isArray(body.errors) ? body.errors : Object.values(body.errors));
  if (errors?.length) throw new Error(errors.join(", "));
  return (Array.isArray(body.response) ? body.response : []).map(
    normalizeFixture,
  );
}
