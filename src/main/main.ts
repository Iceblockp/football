import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  powerSaveBlocker,
} from "electron";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type {
  AiConfigSource,
  AiGenerateRequest,
  CommonVoiceKey,
  FixtureApiSource,
  PdfExportOptions,
  Store,
  TransferPackage,
  TransferPackageCore,
} from "../shared/models";
import {
  apiFootball,
  fetchServerFixtures,
  getFixtureConfig,
  saveApiKey,
  saveFixtureConfig,
  testServerFeed,
} from "./fixtureApi";
import {
  generateWithGemini,
  getAiConfigView,
  saveAiConfigInput,
  syncAiConfigFromServer,
  testGeminiConnection,
} from "./gemini";
import {
  activateLicense,
  assertLicensed,
  getActiveLicenseKey,
  getLicenseStatus,
} from "./license";
import {
  commonVoiceFolder,
  commonVoicePath,
  loadStore,
  saveStore,
  teamVoiceFolder,
  teamVoicePath,
} from "./store";
import { selectViberGroup, sendFileToViber } from "./viber";

let mainWindow: BrowserWindow | null = null;
let automationPowerBlocker: number | null = null;

function trusted(event: Electron.IpcMainInvokeEvent) {
  const url = event.senderFrame?.url || "";
  if (
    (process.env.VITE_DEV_SERVER_URL &&
      url.startsWith(process.env.VITE_DEV_SERVER_URL)) ||
    (!process.env.VITE_DEV_SERVER_URL && url.startsWith("file:"))
  )
    return;
  throw new Error("Untrusted IPC sender");
}

function syncAutomationRuntime(enabled: boolean) {
  // Viber delivery drives the desktop UI, so the display must remain awake as
  // well as the Electron process. The OS restores its normal sleep policy when
  // this blocker is stopped or the app quits.
  if (enabled && automationPowerBlocker === null)
    automationPowerBlocker = powerSaveBlocker.start("prevent-display-sleep");
  if (!enabled && automationPowerBlocker !== null) {
    powerSaveBlocker.stop(automationPowerBlocker);
    automationPowerBlocker = null;
  }
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled });
}

async function renderPdf(
  target: string,
  html: string,
  options?: PdfExportOptions,
) {
  const report = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true },
  });
  try {
    await report.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    );
    const pdf = await report.webContents.printToPDF({
      printBackground: true,
      pageSize: options?.pageSize ?? "A4",
      landscape: options?.landscape ?? true,
    });
    await writeFile(target, pdf);
  } finally {
    report.destroy();
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: "#f5f7f3",
    webPreferences: {
      preload: join(__dirname, "../preload/preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: Boolean(process.env.VITE_DEV_SERVER_URL),
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  if (process.env.VITE_DEV_SERVER_URL)
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(join(__dirname, "../../renderer/index.html"));
}

function csvCell(v: string) {
  return `"${v.replaceAll('"', '""')}"`;
}

const transferCore = (value: TransferPackageCore): TransferPackageCore => ({
  format: value.format,
  version: value.version,
  packageId: value.packageId,
  exportedAt: value.exportedAt,
  sourceDate: value.sourceDate,
  data: value.data,
});

const transferChecksum = (value: TransferPackageCore) =>
  createHash("sha256")
    .update(JSON.stringify(transferCore(value)))
    .digest("hex");

app.whenReady().then(() => {
  ipcMain.handle("license:status", async (e) => {
    trusted(e);
    return getLicenseStatus();
  });
  ipcMain.handle("license:activate", async (e, key: string) => {
    trusted(e);
    return activateLicense(key);
  });
  ipcMain.handle("data:load", async (e) => {
    trusted(e);
    await assertLicensed();
    const store = await loadStore();
    syncAutomationRuntime(store.settings.automation.enabled);
    return store;
  });
  ipcMain.handle("data:save", async (e, store: Store) => {
    trusted(e);
    await assertLicensed();
    syncAutomationRuntime(store.settings.automation.enabled);
    await saveStore(store);
  });
  ipcMain.handle("data:backup", async (e, store: Store) => {
    trusted(e);
    await assertLicensed();
    const folder = join(app.getPath("documents"), "Football Bet POS Backups");
    await mkdir(folder, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = join(folder, `football-pos-before-import-${stamp}.json`);
    await writeFile(target, JSON.stringify(store, null, 2), "utf8");
    return target;
  });
  ipcMain.handle("transfer:export", async (e, payload: TransferPackageCore) => {
    trusted(e);
    await assertLicensed();
    if (payload.format !== "football-bet-pos-transfer" || payload.version !== 1)
      throw new Error("Transfer format မမှန်ပါ။");
    const packageData: TransferPackage = {
      ...transferCore(payload),
      checksum: transferChecksum(payload),
    };
    const time = new Date()
      .toLocaleTimeString("en-GB", {
        timeZone: "Asia/Yangon",
        hour: "2-digit",
        minute: "2-digit",
      })
      .replace(":", "");
    const target = await dialog.showSaveDialog({
      title: "Export POS Transfer File",
      defaultPath: `football-transfer-${payload.sourceDate}-${time}.fbpos`,
      filters: [{ name: "Football POS Transfer", extensions: ["fbpos"] }],
    });
    if (target.canceled || !target.filePath) return false;
    await writeFile(target.filePath, JSON.stringify(packageData, null, 2), "utf8");
    return true;
  });
  ipcMain.handle("transfer:import", async (e) => {
    trusted(e);
    await assertLicensed();
    const selected = await dialog.showOpenDialog({
      title: "Import POS Transfer File",
      properties: ["openFile"],
      filters: [{ name: "Football POS Transfer", extensions: ["fbpos"] }],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const target = selected.filePaths[0];
    if ((await stat(target)).size > 50 * 1024 * 1024)
      throw new Error("Transfer file သည် 50 MB ထက်ကျော်နေပါသည်။");
    const parsed = JSON.parse(await readFile(target, "utf8")) as TransferPackage;
    if (
      parsed.format !== "football-bet-pos-transfer" ||
      parsed.version !== 1 ||
      !parsed.data ||
      !Array.isArray(parsed.data.teams) ||
      !Array.isArray(parsed.data.matches) ||
      !Array.isArray(parsed.data.bets)
    )
      throw new Error("Football POS transfer file မမှန်ပါ။");
    if (!parsed.packageId || parsed.checksum !== transferChecksum(parsed))
      throw new Error(
        "Transfer file checksum မကိုက်ညီပါ။ File ပျက်နေခြင်း သို့မဟုတ် ပြင်ထားခြင်းဖြစ်နိုင်ပါသည်။",
      );
    return parsed;
  });
  ipcMain.handle("team-voice:save", async (e, teamId: string, audio: Uint8Array) => {
    trusted(e);
    await assertLicensed();
    const bytes = Buffer.from(audio);
    if (!bytes.length) throw new Error("အသံဖိုင် အလွတ်ဖြစ်နေပါသည်။");
    if (bytes.length > 2 * 1024 * 1024)
      throw new Error("အသံဖိုင်သည် 2 MB ထက်ကျော်နေပါသည်။");
    await mkdir(teamVoiceFolder(), { recursive: true });
    await writeFile(teamVoicePath(teamId), bytes);
    return true;
  });
  ipcMain.handle("team-voice:load", async (e, teamId: string) => {
    trusted(e);
    await assertLicensed();
    try {
      return new Uint8Array(await readFile(teamVoicePath(teamId)));
    } catch {
      return null;
    }
  });
  ipcMain.handle(
    "team-voice:copy",
    async (e, sourceTeamId: string, targetTeamId: string) => {
      trusted(e);
      await assertLicensed();
      try {
        await mkdir(teamVoiceFolder(), { recursive: true });
        await copyFile(teamVoicePath(sourceTeamId), teamVoicePath(targetTeamId));
        return true;
      } catch {
        return false;
      }
    },
  );
  ipcMain.handle("team-voice:remove", async (e, teamId: string) => {
    trusted(e);
    await assertLicensed();
    await rm(teamVoicePath(teamId), { force: true });
    return true;
  });
  ipcMain.handle("common-voice:save", async (e, key: CommonVoiceKey, audio: Uint8Array) => {
    trusted(e);
    await assertLicensed();
    const bytes = Buffer.from(audio);
    if (!bytes.length) throw new Error("အသံဖိုင် အလွတ်ဖြစ်နေပါသည်။");
    if (bytes.length > 2 * 1024 * 1024)
      throw new Error("အသံဖိုင်သည် 2 MB ထက်ကျော်နေပါသည်။");
    await mkdir(commonVoiceFolder(), { recursive: true });
    await writeFile(commonVoicePath(key), bytes);
    return true;
  });
  ipcMain.handle("common-voice:load", async (e, key: CommonVoiceKey) => {
    trusted(e);
    await assertLicensed();
    try {
      return new Uint8Array(await readFile(commonVoicePath(key)));
    } catch {
      return null;
    }
  });
  ipcMain.handle("common-voice:remove", async (e, key: CommonVoiceKey) => {
    trusted(e);
    await assertLicensed();
    await rm(commonVoicePath(key), { force: true });
    return true;
  });
  ipcMain.handle("report:csv", async (e, rows: string[][]) => {
    trusted(e);
    await assertLicensed();
    const target = await dialog.showSaveDialog({
      title: "Export CSV",
      defaultPath: "football-settlement.csv",
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (target.canceled || !target.filePath) return false;
    await writeFile(
      target.filePath,
      "\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\n"),
      "utf8",
    );
    return true;
  });
  ipcMain.handle(
    "report:pdf",
    async (e, title: string, html: string, options?: PdfExportOptions) => {
      trusted(e);
      await assertLicensed();
      const target = await dialog.showSaveDialog({
        title: "Export PDF",
        defaultPath: `${title}.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (target.canceled || !target.filePath) return false;
      await renderPdf(target.filePath, html, options);
      return true;
    },
  );
  ipcMain.handle("report:pdf:auto", async (e, title: string, html: string) => {
    trusted(e);
    await assertLicensed();
    const folder = join(app.getPath("documents"), "Football Bet POS Reports");
    await mkdir(folder, { recursive: true });
    const safeTitle =
      title.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") ||
      "football-settlement";
    const target = join(folder, `${safeTitle}.pdf`);
    await renderPdf(target, html);
    return target;
  });
  ipcMain.handle("api-football:has-key", async (e) => {
    trusted(e);
    await assertLicensed();
    return (await getFixtureConfig()).configured;
  });
  ipcMain.handle("api-football:get-config", async (e) => {
    trusted(e);
    await assertLicensed();
    return getFixtureConfig();
  });
  ipcMain.handle(
    "api-football:save-config",
    async (e, config: { source: FixtureApiSource; serverUrl?: string }) => {
      trusted(e);
      await assertLicensed();
      return saveFixtureConfig(config);
    },
  );
  ipcMain.handle("api-football:save-key", async (e, key: string) => {
    trusted(e);
    await assertLicensed();
    return saveApiKey(key);
  });
  ipcMain.handle("api-football:test", async (e) => {
    trusted(e);
    await assertLicensed();
    try {
      const config = await getFixtureConfig();
      if (config.source === "server") return await testServerFeed();
      await apiFootball("/status");
      return { ok: true, message: "API-Football ချိတ်ဆက်မှု အောင်မြင်သည်။" };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : "API ချိတ်ဆက်မှု မအောင်မြင်ပါ။",
      };
    }
  });
  ipcMain.handle("api-football:fixtures-date", async (e, date: string) => {
    trusted(e);
    await assertLicensed();
    const config = await getFixtureConfig();
    if (config.source === "server") return fetchServerFixtures(date);
    return apiFootball(
      `/fixtures?date=${encodeURIComponent(date)}&timezone=Asia%2FYangon`,
    );
  });
  ipcMain.handle("ai:get-config", async (e) => {
    trusted(e);
    await assertLicensed();
    return getAiConfigView();
  });
  ipcMain.handle("ai:sync-server-config", async (e) => {
    trusted(e);
    await assertLicensed();
    const fixtureCfg = await getFixtureConfig();
    const licenseKey = await getActiveLicenseKey();
    return syncAiConfigFromServer(fixtureCfg.effectiveServerUrl, licenseKey);
  });
  ipcMain.handle(
    "ai:save-config",
    async (
      e,
      input: {
        source: AiConfigSource;
        customApiKey?: string;
        customProxyUrl?: string;
        clearCustomKey?: boolean;
      },
    ) => {
      trusted(e);
      await assertLicensed();
      return saveAiConfigInput(input);
    },
  );
  ipcMain.handle("ai:test", async (e) => {
    trusted(e);
    await assertLicensed();
    const fixtureCfg = await getFixtureConfig();
    const licenseKey = await getActiveLicenseKey();
    return testGeminiConnection(fixtureCfg.effectiveServerUrl, licenseKey);
  });
  ipcMain.handle("ai:generate", async (e, request: AiGenerateRequest) => {
    trusted(e);
    await assertLicensed();
    const fixtureCfg = await getFixtureConfig();
    const licenseKey = await getActiveLicenseKey();
    return generateWithGemini(request, fixtureCfg.effectiveServerUrl, licenseKey);
  });
  ipcMain.handle("viber:select-group", async (e, groupName: string) => {
    trusted(e);
    await assertLicensed();
    try {
      await selectViberGroup(groupName);
      return {
        ok: true,
        message: `Viber group “${groupName.trim()}” ကို ရှာပြီးရွေးထားပါပြီ။`,
      };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error
            ? error.message
            : "Viber group ကို မရွေးနိုင်ပါ။",
      };
    }
  });
  ipcMain.handle(
    "viber:send-file",
    async (e, groupName: string, filePath: string) => {
      trusted(e);
      await assertLicensed();
      try {
        await sendFileToViber(groupName, filePath);
        return { ok: true, message: "PDF ကို Viber group သို့ ပို့ပြီးပါပြီ။" };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Viber သို့ PDF မပို့နိုင်ပါ။",
        };
      }
    },
  );
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
