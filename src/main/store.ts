import { app } from "electron";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  BookmakerSettings,
  Channel,
  CommonVoiceKey,
  Store,
  Team,
} from "../shared/models";

const defaultViberSettings = (): BookmakerSettings => ({
  mode: "direct",
  playerWinDeduction: 3,
  playerLossRebate: 2,
  winTaxRate: 0,
  turnoverCommissionRate: 0,
});

const defaultMessengerSettings = (): BookmakerSettings => ({
  mode: "summary",
  playerWinDeduction: 0,
  playerLossRebate: 0,
  winTaxRate: 5,
  turnoverCommissionRate: 2,
});

const defaultAutomation = () => ({
  enabled: false,
  pollMinutes: 10,
  windowStart: "00:00",
  windowEnd: "06:00",
  autoExportPdf: true,
  exportedReports: [] as string[],
});

const defaultViberDelivery = () => ({
  groupName: "",
  autoSend: false,
  targetChannels: undefined as string[] | undefined,
  sentReports: [] as string[],
  pendingReports: [] as string[],
  lastStatus: "idle" as const,
  lastMessage: "",
});

const defaultVoiceConfirmation = () => ({
  enabled: true,
  rate: 1.35,
  commonClips: [] as CommonVoiceKey[],
});

const defaultChannels = (): Channel[] => [
  { id: "viber", name: "Viber ဒိုင်", enabled: true },
  { id: "messenger", name: "Messenger ဒိုင်", enabled: true },
  { id: "channel-3", name: "Channel 3", enabled: true },
  { id: "channel-4", name: "Channel 4", enabled: true },
];

const defaultBookmakerSettings = (): Record<string, BookmakerSettings> => ({
  viber: defaultViberSettings(),
  messenger: defaultMessengerSettings(),
  "channel-3": defaultMessengerSettings(),
  "channel-4": defaultMessengerSettings(),
});

const emptyStore = (): Store => ({
  teams: [],
  matches: [],
  bets: [],
  settings: {
    view: "dai",
    theme: "light",
    voiceConfirmation: defaultVoiceConfirmation(),
    channels: defaultChannels(),
    bookmakerSettings: defaultBookmakerSettings(),
    automation: defaultAutomation(),
    viberDelivery: defaultViberDelivery(),
  },
});

const commonVoiceKeys = new Set<CommonVoiceKey>([
  "body",
  "over",
  "down",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "k",
  "w",
  "l",
  "m",
]);

export const dataPath = () => join(app.getPath("userData"), "football-pos.json");
export const teamVoiceFolder = () => join(app.getPath("userData"), "team-voice");
export const commonVoiceFolder = () => join(app.getPath("userData"), "common-voice");

export function teamVoicePath(teamId: string) {
  if (!/^[a-zA-Z0-9-]+$/.test(teamId)) throw new Error("Invalid team id");
  return join(teamVoiceFolder(), `${teamId}.webm`);
}

export function commonVoicePath(key: CommonVoiceKey) {
  if (!commonVoiceKeys.has(key)) throw new Error("Invalid common voice key");
  return join(commonVoiceFolder(), `${key}.webm`);
}

export async function loadStore(): Promise<Store> {
  if (!existsSync(dataPath())) return emptyStore();
  try {
    const raw = JSON.parse(await readFile(dataPath(), "utf8")) as Partial<Store>;
    const legacySettings = raw.settings as
      | (Partial<Store["settings"]> & {
          daiLossRate?: number;
          daiWinRate?: number;
          commission?: number;
          winDeduction?: number;
        })
      | undefined;
    const savedBookmakers = legacySettings?.bookmakerSettings;
    const viber = savedBookmakers?.viber
      ? { ...defaultViberSettings(), ...savedBookmakers.viber }
      : {
          ...defaultViberSettings(),
          playerWinDeduction: legacySettings?.daiLossRate ?? 3,
          playerLossRebate: legacySettings?.daiWinRate ?? 2,
        };
    const messenger = {
      ...defaultMessengerSettings(),
      ...savedBookmakers?.messenger,
    };
    const savedChannels = Array.isArray(legacySettings?.channels)
      ? legacySettings.channels
      : [];
    const savedChannelMap = new Map(
      savedChannels
        .filter((channel) => channel && typeof channel.id === "string")
        .map((channel) => [channel.id, channel]),
    );
    const channels = [
      ...defaultChannels().map((channel) => ({
        ...channel,
        ...savedChannelMap.get(channel.id),
      })),
      ...savedChannels.filter(
        (channel) => !defaultChannels().some((item) => item.id === channel.id),
      ),
    ];
    const bookmakerSettings: Record<string, BookmakerSettings> = {
      ...defaultBookmakerSettings(),
      ...savedBookmakers,
      viber,
      messenger,
      "channel-3": { ...messenger, ...savedBookmakers?.["channel-3"] },
      "channel-4": { ...messenger, ...savedBookmakers?.["channel-4"] },
    };
    channels.forEach((channel) => {
      bookmakerSettings[channel.id] = {
        ...defaultMessengerSettings(),
        ...bookmakerSettings[channel.id],
      };
    });
    const rawTeams = Array.isArray(raw.teams) ? raw.teams : [];
    const legacyTeams = rawTeams.some((team) => !team.bookmaker);
    const teams: Team[] = legacyTeams
      ? (rawTeams.flatMap((team) =>
          team.bookmaker
            ? [team as Team]
            : channels.map((channel, index) => ({
                ...team,
                id:
                  index === 0
                    ? team.id
                    : `${team.id}-${channel.id}`.replace(/[^a-zA-Z0-9-]+/g, "-"),
                bookmaker: channel.id,
              })),
        ) as Team[])
      : (rawTeams as Team[]);
    if (legacyTeams) {
      for (const team of rawTeams.filter(
        (team) => !team.bookmaker && team.hasVoiceClip,
      )) {
        for (const clone of teams.filter(
          (item) => item.name === team.name && item.id !== team.id,
        )) {
          try {
            await mkdir(teamVoiceFolder(), { recursive: true });
            await copyFile(teamVoicePath(team.id), teamVoicePath(clone.id));
          } catch {
            /* missing legacy clip */
          }
        }
      }
    }
    const migrated: Store = {
      ...emptyStore(),
      ...raw,
      teams,
      matches: Array.isArray(raw.matches)
        ? raw.matches.map((match) => ({
            ...match,
            bookmaker: match.bookmaker ?? "viber",
          }))
        : [],
      bets: Array.isArray(raw.bets)
        ? raw.bets.map((bet) => ({
            ...bet,
            bookmaker: bet.bookmaker ?? "viber",
          }))
        : [],
      settings: {
        ...legacySettings,
        view: legacySettings?.view ?? "dai",
        theme: legacySettings?.theme === "dark" ? "dark" : "light",
        voiceConfirmation: {
          ...defaultVoiceConfirmation(),
          ...legacySettings?.voiceConfirmation,
        },
        channels,
        bookmakerSettings,
        automation: { ...defaultAutomation(), ...legacySettings?.automation },
        viberDelivery: {
          ...defaultViberDelivery(),
          ...legacySettings?.viberDelivery,
        },
      },
    };
    if (legacyTeams) {
      try {
        await writeFile(dataPath(), JSON.stringify(migrated, null, 2), "utf8");
      } catch {
        /* keep the migrated in-memory store even if persistence must wait for the next save */
      }
    }
    return migrated;
  } catch {
    return emptyStore();
  }
}

let storeSaveQueue: Promise<void> = Promise.resolve();

export async function saveStore(store: Store) {
  const payload = JSON.stringify(store);
  const task = storeSaveQueue.then(async () => {
    await mkdir(app.getPath("userData"), { recursive: true });
    await writeFile(dataPath(), payload, "utf8");
  });
  storeSaveQueue = task.catch(() => undefined);
  return task;
}
