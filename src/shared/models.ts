export type Market = 'body' | 'total';
export type Selection = 'home' | 'away' | 'up' | 'down';
export type BodyBaseSide = 'home' | 'away';
export type Outcome = 'win' | 'loss' | 'refund';
export type ViewMode = 'dai' | 'player';
/** Stable channel id. Legacy values `viber` and `messenger` remain valid ids. */
export type Bookmaker = string;
export type AppearanceTheme = 'light' | 'dark';
export type CommonVoiceKey = 'body' | 'over' | 'down' | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'k' | 'w' | 'l' | 'm';

export interface BookmakerSettings {
  mode: 'direct' | 'summary';
  /** Direct mode: percentage removed from a player's winning amount. */
  playerWinDeduction: number;
  /** Direct mode: percentage returned against a player's losing amount. */
  playerLossRebate: number;
  /** Summary mode: percentage removed from gross player wins. */
  winTaxRate: number;
  /** Summary mode: percentage of gross win + absolute gross loss credited to the player. */
  turnoverCommissionRate: number;
}

export interface Channel {
  id: Bookmaker;
  name: string;
  enabled: boolean;
}

export interface Team {
  id: string;
  bookmaker: Bookmaker;
  /** Stable id from another device, used only for duplicate-safe imports. */
  sourceId?: string;
  name: string;
  code: string;
  /** English name spoken by the local voice confirmation. */
  voiceName?: string;
  /** Whether a locally recorded team-name clip exists for this team id. */
  hasVoiceClip?: boolean;
  /** API-Football identity learned from a confirmed fixture link. */
  apiTeamId?: number;
  apiName?: string;
}

export interface Band { outcome: Outcome; rate: number }
export interface Rule {
  id: string; code: string; market: Market; line: number;
  /** Stable id from another device, used only for duplicate-safe imports. */
  sourceId?: string;
  below: Band; equal: Band; above: Band;
  /** Team whose goal difference the Body rule code is quoted from. Old rules default to home. */
  bodyBaseSide?: BodyBaseSide;
  status?: 'active' | 'closed'; effectiveAt?: string; closedAt?: string;
  /** Default placeholder rule while the bookmaker's actual odds are unavailable. */
  provisional?: boolean;
  /** True when user explicitly confirmed custom bands for an unrecognized rule code. */
  customConfirmed?: boolean;
}
export interface Match {
  id: string; date: string; bookmaker: Bookmaker; time: string; home: string; away: string;
  /** Stable id from another device, used only for duplicate-safe imports. */
  sourceId?: string;
  homeScore: number | null; awayScore: number | null; postponed: boolean; rules: Rule[];
  /** Real kickoff instant. `date` remains the business/report date. */
  kickoffAt?: string;
  apiFixtureId?: number;
  apiHome?: string;
  apiAway?: string;
  /** True when API away maps to the local left/home team. */
  apiSidesReversed?: boolean;
  apiStatus?: string;
  apiLeague?: string;
  resultSource?: 'manual' | 'api-football';
  resultCheckedAt?: string;
}
export interface Bet {
  id: string; date: string; bookmaker: Bookmaker; matchId: string; ruleId: string; selection: Selection;
  /** Stable id from another device, used only for duplicate-safe imports. */
  sourceId?: string;
  note: string; amount: number;
  /** Display order inside one day's ledger. This is independent of the immutable bet ID. */
  sortOrder?: number;
  /** Immutable rule used at acceptance time, so later odds changes cannot rewrite history. */
  ruleSnapshot?: Rule; placedAt?: string; lateEntry?: boolean; lateReason?: string;
}
export interface CustomRuleAlias {
  line: number;
  below: Band;
  equal: Band;
  above: Band;
}
export interface AiBetHint {
  heard: string;
  target: string;
}
export type AiReportType = 'rows' | 'summary' | 'exposure';
export type AiReportGroupBy = 'none' | 'channel' | 'match' | 'note' | 'market';
export type AiReportDateScope = 'active_day' | 'all_dates' | 'date_range';
export type AiReportColumnKey =
  | 'no'
  | 'date'
  | 'group'
  | 'note'
  | 'match'
  | 'betSide'
  | 'rule'
  | 'result'
  | 'stake'
  | 'win'
  | 'lose'
  | 'com'
  | 'net'
  | 'diff'
  | 'status'
  | 'count';
export interface AiReportColumnSpec {
  key: AiReportColumnKey;
  label: string;
}
export interface AiReportSpec {
  title: string;
  subtitle?: string;
  reportType: AiReportType;
  dateScope: AiReportDateScope;
  dateFrom?: string;
  dateTo?: string;
  view: ViewMode;
  multiplier: number;
  groupBy: AiReportGroupBy;
  showSubtotals: boolean;
  showGrandTotal: boolean;
  columns: AiReportColumnSpec[];
  filters: {
    channelNames?: string[];
    matchQuery?: string;
    market?: 'all' | 'body' | 'total';
    minAmount?: number;
    maxAmount?: number;
    noteQuery?: string;
    resultFilter?: 'all' | 'settled' | 'pending' | 'win_only' | 'lose_only';
  };
  sortBy: 'latest' | 'amount_desc' | 'amount_asc' | 'net_desc' | 'net_asc' | 'group';
}
export interface SavedAiReportPreset {
  id: string;
  name: string;
  prompt: string;
  spec: AiReportSpec;
  createdAt: string;
}
export interface Store {
  teams: Team[];
  matches: Match[];
  bets: Bet[];
  settings: {
    view: ViewMode;
    theme: AppearanceTheme;
    customRuleAliases?: Record<string, CustomRuleAlias>;
    analyticsMultiplier?: string;
    aiBetHints?: AiBetHint[];
    aiReportPresets?: SavedAiReportPreset[];
    voiceConfirmation: {
      enabled: boolean;
      rate: number;
      commonClips: CommonVoiceKey[];
    };
    channels: Channel[];
    bookmakerSettings: Record<Bookmaker, BookmakerSettings>;
    automation: {
      enabled: boolean;
      pollMinutes: number;
      windowStart: string;
      windowEnd: string;
      autoExportPdf: boolean;
      exportedReports: string[];
    };
    viberDelivery: {
      groupName: string;
      autoSend: boolean;
      targetChannels?: string[];
      sentReports: string[];
      pendingReports: string[];
      lastStatus: 'idle' | 'sent' | 'failed';
      lastMessage: string;
      lastSentAt?: string;
    };
  };
}
export interface Settlement {
  bet: Bet; match: Match; rule: Rule; band: Band; signed: number; label: string;
}
export interface ApiFixture {
  id: number;
  kickoffAt: string;
  home: string;
  away: string;
  homeId: number;
  awayId: number;
  league: string;
  status: string;
  elapsed: number | null;
  homeScore: number | null;
  awayScore: number | null;
  fullTimeHome: number | null;
  fullTimeAway: number | null;
}
export interface TransferTeam extends Omit<Team, 'bookmaker' | 'hasVoiceClip' | 'sourceId'> {}
export interface TransferRule extends Omit<Rule, 'sourceId'> {}
export interface TransferMatch extends Omit<Match, 'bookmaker' | 'date' | 'rules' | 'sourceId'> { rules: TransferRule[] }
export interface TransferBet extends Omit<Bet, 'bookmaker' | 'date' | 'sourceId'> {}
export interface TransferPackageCore {
  format: 'football-bet-pos-transfer';
  version: 1;
  packageId: string;
  exportedAt: string;
  sourceDate: string;
  data: { teams: TransferTeam[]; matches: TransferMatch[]; bets: TransferBet[] };
}
export interface TransferPackage extends TransferPackageCore { checksum: string }
export interface PdfExportOptions {
  landscape?: boolean;
  pageSize?: 'A4' | 'A5';
}
export type LicenseReason = 'active' | 'missing' | 'invalid' | 'wrong_device' | 'expired' | 'clock_tampered';
export type FixtureApiSource = 'server' | 'custom';
export interface FixtureApiConfig {
  source: FixtureApiSource;
  serverUrl: string;
  effectiveServerUrl: string;
  hasCustomKey: boolean;
  configured: boolean;
}
export interface LicenseStatus {
  valid: boolean;
  reason: LicenseReason;
  deviceId: string;
  exp?: string;
  iat?: string;
  note?: string;
  daysLeft?: number;
  message?: string;
}
export type AiConfigSource = 'server' | 'custom';
export interface AiConfigView {
  source: AiConfigSource;
  hasKey: boolean;
  maskedKey: string;
  proxyUrl: string;
  hasServerKey: boolean;
  serverProxyUrl: string;
  serverUpdatedAt: string | null;
  hasCustomKey: boolean;
  customProxyUrl: string;
  configured: boolean;
}
export interface AiMediaPart {
  mimeType: string;
  data: string;
}
export interface AiGenerateRequest {
  systemInstruction?: string;
  prompt: string;
  media?: AiMediaPart[];
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
}
export interface AiGenerateResponse {
  text: string;
  modelUsed: string;
}
export interface DesktopApi {
  license: {
    status: () => Promise<LicenseStatus>;
    activate: (key: string) => Promise<LicenseStatus>;
  };
  data: { load: () => Promise<Store>; save: (store: Store) => Promise<void>; backup: (store: Store) => Promise<string>; exportCsv: (rows: string[][]) => Promise<boolean>; exportPdf: (title: string, html: string, options?: PdfExportOptions) => Promise<boolean>; exportPdfAuto: (title: string, html: string) => Promise<string> };
  transfer: { export: (payload: TransferPackageCore) => Promise<boolean>; import: () => Promise<TransferPackage | null> };
  apiFootball: {
    hasKey: () => Promise<boolean>;
    saveKey: (key: string) => Promise<boolean>;
    getConfig: () => Promise<FixtureApiConfig>;
    saveConfig: (config: { source: FixtureApiSource; serverUrl?: string }) => Promise<FixtureApiConfig>;
    test: () => Promise<{ ok: boolean; message: string }>;
    fixturesByDate: (date: string) => Promise<ApiFixture[]>;
  };
  ai: {
    getConfig: () => Promise<AiConfigView>;
    syncServerConfig: () => Promise<AiConfigView>;
    saveConfig: (input: { source: AiConfigSource; customApiKey?: string; customProxyUrl?: string; clearCustomKey?: boolean }) => Promise<AiConfigView>;
    test: () => Promise<{ ok: boolean; model?: string; message: string }>;
    generate: (request: AiGenerateRequest) => Promise<AiGenerateResponse>;
  };
  viber: {
    selectGroup: (groupName: string) => Promise<{ ok: boolean; message: string }>;
    sendFile: (groupName: string, filePath: string) => Promise<{ ok: boolean; message: string }>;
  };
  teamVoice: {
    save: (teamId: string, audio: Uint8Array) => Promise<boolean>;
    load: (teamId: string) => Promise<Uint8Array | null>;
    copy: (sourceTeamId: string, targetTeamId: string) => Promise<boolean>;
    remove: (teamId: string) => Promise<boolean>;
  };
  commonVoice: {
    save: (key: CommonVoiceKey, audio: Uint8Array) => Promise<boolean>;
    load: (key: CommonVoiceKey) => Promise<Uint8Array | null>;
    remove: (key: CommonVoiceKey) => Promise<boolean>;
  };
}
