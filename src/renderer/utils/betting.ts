import type {
  ApiFixture,
  Band,
  Bet,
  Bookmaker,
  BookmakerSettings,
  CommonVoiceKey,
  CustomRuleAlias,
  Market,
  Match,
  Outcome,
  Rule,
  Settlement,
  Store,
  Team,
  TransferPackage,
  TransferTeam,
} from '../../shared/models';
import { parseMyanmarOdds } from '../../shared/odds';
import {
  channelName,
  escapeHtml,
  getChannelSettings,
  marketLabel,
  money,
  viewResult,
} from '../../shared/reportUtils';
import type { ViewMode } from '../../shared/models';
import type { ViewResult } from '../../shared/reportUtils';

export const uid = () => crypto.randomUUID();
export const localDate = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Yangon',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
export const today = () => localDate();
export const nextDate = (date: string) => {
  const value = new Date(`${date}T12:00:00+06:30`);
  value.setUTCDate(value.getUTCDate() + 1);
  return localDate(value);
};
export const kickoffIso = (date: string, time: string, nextDay: boolean) =>
  `${nextDay ? nextDate(date) : date}T${time}:00+06:30`;
export const kickoffLocalDate = (iso?: string) => (iso ? localDate(new Date(iso)) : '');
export const myanmarClock = (date = new Date()) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Yangon',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
export const inTimeWindow = (value: string, start: string, end: string) =>
  start <= end ? value >= start && value <= end : value >= start || value <= end;
export const countdownLabel = (seconds: number) =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
export const finalApiStatuses = new Set(['FT', 'AET', 'PEN']);
export const commonVoiceOptions: { key: CommonVoiceKey; label: string }[] = [
  { key: 'body', label: 'Body' },
  { key: 'over', label: 'Over (Up)' },
  { key: 'down', label: 'Down' },
  ...'0123456789'.split('').map(key => ({ key: key as CommonVoiceKey, label: key })),
  { key: 'k', label: 'K · 000' },
  { key: 'w', label: 'W · 0000' },
  { key: 'l', label: 'L · 00000' },
  { key: 'm', label: 'M · 000000' },
];
export const percent = (n: number) => Math.max(0, Math.min(100, Number.isFinite(n) ? n : 0));
export const sortBets = (items: Bet[]) =>
  [...items].sort(
    (a, b) =>
      (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER) ||
      (a.placedAt ?? '').localeCompare(b.placedAt ?? '') ||
      a.id.localeCompare(b.id),
  );
export const sortSettlements = (items: Settlement[], mode: 'latest' | 'ledger') =>
  mode === 'latest'
    ? [...items].sort(
        (a, b) => (b.bet.placedAt ?? '').localeCompare(a.bet.placedAt ?? '') || b.bet.id.localeCompare(a.bet.id),
      )
    : items;

export type ReportTotals = {
  betAmount: number;
  grossWin: number;
  grossLoss: number;
  winCom: number;
  loseCom: number;
  netWin: number;
  netLoss: number;
  columnTotal: number;
  commission: number;
  commissionEffect: number;
  total: number;
  commissionRate: number;
  commissionLabel: string;
};
export type BulkMatchRow = { nextDay: boolean; time: string; teams: [string, string]; bd?: string; ou?: string };
export type BulkPreview = { rows: BulkMatchRow[]; missingCodes: Record<string, string> };
export type ImportTeamPlan = { source: TransferTeam; existing?: Team; code: string };
export type TransferPreview = {
  packageData: TransferPackage;
  teamPlans: ImportTeamPlan[];
  newMatches: number;
  duplicateMatches: number;
  newBets: number;
  duplicateBets: number;
};

export const normalizeApiName = (value: string) =>
  value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
export const normalizeTeamName = (value: string) =>
  value.normalize('NFKC').toLowerCase().replace(/\s+/g, '').trim();

export const findSameMatchInChannel = (
  destMatches: Match[],
  homeName: string,
  awayName: string,
  apiFixtureId?: number,
): Match | undefined => {
  if (apiFixtureId) {
    const byFixture = destMatches.find(m => m.apiFixtureId === apiFixtureId);
    if (byFixture) return byFixture;
  }
  const h = normalizeTeamName(homeName);
  const a = normalizeTeamName(awayName);
  if (!h || !a) return undefined;
  return destMatches.find(m => {
    if (apiFixtureId && m.apiFixtureId && m.apiFixtureId !== apiFixtureId) return false;
    const mh = normalizeTeamName(m.home);
    const ma = normalizeTeamName(m.away);
    return (mh === h && ma === a) || (mh === a && ma === h);
  });
};

export const uniqueImportCode = (requested: string, used: Set<string>) => {
  const base = /^[a-z0-9]+$/.test(requested.trim().toLowerCase()) ? requested.trim().toLowerCase() : 'team';
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) candidate = `${base}${suffix++}`;
  used.add(candidate);
  return candidate;
};

export const suggestApiShortCode = (apiName: string, used: Set<string>) => {
  const words = apiName
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let raw = 'tm';
  if (words.length >= 2) {
    raw = words
      .map(w => w[0])
      .join('')
      .slice(0, 4);
    if (raw.length < 2) raw = `${words[0].slice(0, 2)}${words[1]?.[0] ?? ''}`;
  } else if (words.length === 1) {
    raw = words[0].slice(0, 3);
  }
  return uniqueImportCode(raw || 'tm', used);
};

export const ruleFromCode = (market: Market, code: string, customAliases?: Record<string, CustomRuleAlias>): Rule => {
  const parsed = parseMyanmarOdds(code, customAliases);
  if (!parsed) throw new Error(`Invalid ${market === 'body' ? 'BD' : 'O/U'} rule: ${code}`);
  return {
    id: uid(),
    market,
    code,
    ...parsed,
    ...(market === 'body' ? { bodyBaseSide: 'home' as const } : {}),
    status: 'active',
    effectiveAt: new Date().toISOString(),
    provisional: false,
  };
};

export const findUnconfirmedCustomRule = (rules: Rule[], customAliases?: Record<string, CustomRuleAlias>) =>
  rules.find(rule => rule.status !== 'closed' && !parseMyanmarOdds(rule.code, customAliases) && !rule.customConfirmed);

export const adjustmentRate = (result: ViewResult) =>
  result.gross === 0 ? 0 : Math.round((Math.abs(result.adjustment) / Math.abs(result.gross)) * 100);

export type QuickAction = 'b' | 'u' | 'd';
export type QuickRequest = { team: Team; action: QuickAction; amount: number };

export const parseQuickEntry = (input: string, teams: Team[]): QuickRequest | string => {
  const compact = input.trim().toLowerCase().replace(/[\s,]/g, '');
  if (!compact) return 'Quick code ထည့်ပါ။ ဥပမာ chb50000';
  const team = [...teams]
    .sort((a, b) => b.code.length - a.code.length)
    .find(item => compact.startsWith(item.code.toLowerCase()));
  if (!team) return 'Team code မတွေ့ပါ။ Teams မှာ short code အရင်ထည့်ပါ။';
  const rest = compact.slice(team.code.length);
  const match = rest.match(/^([bud])(\d+(?:[kmwl])?)$/);
  if (!match) return 'Format မမှန်ပါ။ ဥပမာ chb50000, chu50k, mud5w';
  const unit = match[2].slice(-1);
  const numeric = Number(
    unit === 'k' || unit === 'm' || unit === 'w' || unit === 'l' ? match[2].slice(0, -1) : match[2],
  );
  const multiplier =
    unit === 'k' ? 1_000 : unit === 'w' ? 10_000 : unit === 'l' ? 100_000 : unit === 'm' ? 1_000_000 : 1;
  return numeric > 0 ? { team, action: match[1] as QuickAction, amount: numeric * multiplier } : 'လောင်းငွေသည် 0 ထက်ကြီးရမည်။';
};

export type QuickRuleChangeItem = {
  market: Market;
  code: string;
  parsed: NonNullable<ReturnType<typeof parseMyanmarOdds>>;
};
export type QuickRuleUnknownItem = { market: Market; code: string };
export type QuickRuleRequest = { team: Team; changes: QuickRuleChangeItem[]; unknownItems: QuickRuleUnknownItem[] };

export const parseQuickRuleChange = (
  input: string,
  teams: Team[],
  customAliases?: Record<string, CustomRuleAlias>,
): QuickRuleRequest | string => {
  const raw = input.trim();
  if (!raw) return 'Quick rule code ထည့်ပါ။ ဥပမာ chb1+80, cho2-60';
  const rawLower = raw.toLowerCase();
  const team = [...teams]
    .sort((a, b) => b.code.length - a.code.length)
    .find(item => rawLower.startsWith(item.code.toLowerCase()));
  if (!team) return 'Team code မတွေ့ပါ။ Teams မှာ short code အရင်ထည့်ပါ။';
  const rest = raw
    .slice(team.code.length)
    .replace(/\s*([+-])\s*/g, '$1')
    .replace(/[,/]+/g, ' ')
    .trim();
  if (!rest) return 'Rule ထည့်ပါ။ ဥပမာ chb1+80 (BD), cho2-60 (O/U), ch b1+80 o2-60';

  const parts = rest.split(/\s+/).filter(Boolean);
  let pairs: { prefix: string; code: string }[] = [];
  if (parts.length > 1 || parts.every(p => /^(ou|[bou]).+$/i.test(p))) {
    const spaceMatched = parts.map(p => p.match(/^(ou|[bou])\s*(.+)$/i));
    if (spaceMatched.every(Boolean)) {
      pairs = spaceMatched.map(m => ({ prefix: m![1], code: m![2].trim() }));
    }
  }
  if (pairs.length === 0) {
    const tokenRegex = /(ou|[bou])\s*([^\sbou]+)/gi;
    const tokens = [...rest.matchAll(tokenRegex)];
    const consumed = rest.replace(tokenRegex, '').trim();
    if (!tokens.length || consumed) return 'Format မမှန်ပါ။ ဥပမာ chb1+80, cho2-60, chu2.5, ch b1+80 o2-60';
    pairs = tokens.map(m => ({ prefix: m[1], code: m[2].trim() }));
  }

  const changes: QuickRuleChangeItem[] = [];
  const unknownItems: QuickRuleUnknownItem[] = [];
  const seenMarkets = new Set<Market>();
  for (const item of pairs) {
    const market: Market = item.prefix.toLowerCase() === 'b' ? 'body' : 'total';
    if (seenMarkets.has(market)) return `${market === 'body' ? 'BD' : 'O/U'} ကို တစ်ကြိမ်သာ ထည့်ပါ။`;
    seenMarkets.add(market);
    const code = item.code.toUpperCase();
    const parsed = parseMyanmarOdds(code, customAliases);
    if (parsed) changes.push({ market, code, parsed });
    else unknownItems.push({ market, code });
  }
  return { team, changes, unknownItems };
};

export const action = (outcome: Outcome, rate: number): Band => ({
  outcome,
  rate: outcome === 'refund' ? 0 : Number(rate) || 0,
});
export const bodyBaseSide = (rule: Rule) => rule.bodyBaseSide ?? 'home';
export const isOppositeSelection = (bet: Bet, rule: Rule) =>
  rule.market === 'body' ? bet.selection !== bodyBaseSide(rule) : bet.selection === 'down';
export const oppositeRuleCode = (code: string) =>
  code.replace(/([+-])(\s*\d+)\s*$/, (_match, sign: string, amount: string) => `${sign === '+' ? '-' : '+'}${amount}`);
export const displayRuleCode = (settlement: Settlement) =>
  isOppositeSelection(settlement.bet, settlement.rule)
    ? oppositeRuleCode(settlement.rule.code)
    : settlement.rule.code;
export const ruleBaseLabel = (match: Match, rule: Rule) =>
  rule.market === 'body' ? (bodyBaseSide(rule) === 'home' ? match.home : match.away) : 'Up';
export const sourceRuleLabel = (settlement: Settlement) =>
  `${marketLabel(settlement.rule)} ${settlement.rule.code} · ${ruleBaseLabel(settlement.match, settlement.rule)} အခြေခံ`;
export const baseSideLabel = (rule: Rule) =>
  rule.market === 'body' ? (bodyBaseSide(rule) === 'home' ? 'ဘယ်အသင်း' : 'ညာအသင်း') : 'Up';
export const baseRuleReference = (settlement: Settlement) =>
  `${baseSideLabel(settlement.rule)} · ${marketLabel(settlement.rule)} ${settlement.rule.code}`;
export const usedRuleLabel = (settlement: Settlement) => `${marketLabel(settlement.rule)} ${displayRuleCode(settlement)}`;
export const exportRuleLabel = (settlement: Settlement) =>
  `${usedRuleLabel(settlement)}${settlement.rule.market === 'body' && bodyBaseSide(settlement.rule) === 'away' ? ' ↔' : ''}`;

export const defaultRule = (market: Market, provisional: boolean | number = false): Rule => {
  const code = market === 'body' ? '1+80' : '2-60';
  const parsed = parseMyanmarOdds(code);
  return {
    id: uid(),
    code,
    market,
    line: parsed ? parsed.line : market === 'body' ? 1 : 2,
    below: parsed ? parsed.below : action('loss', 100),
    equal: parsed ? parsed.equal : action(market === 'body' ? 'win' : 'loss', market === 'body' ? 80 : 60),
    above: parsed ? parsed.above : action('win', 100),
    ...(market === 'body' ? { bodyBaseSide: 'home' as const } : {}),
    status: 'active',
    effectiveAt: new Date().toISOString(),
    provisional: provisional === true,
  };
};

export const labels: Record<Outcome, string> = { win: 'အမြတ်', loss: 'အရှုံး', refund: 'ပြန်အမ်း' };

export function settle(bet: Bet, match: Match, rule: Rule): Settlement {
  if (match.postponed) return { bet, match, rule, band: action('refund', 0), signed: 0, label: 'P:P / ပြန်အမ်း' };
  if (match.homeScore === null || match.awayScore === null)
    return { bet, match, rule, band: action('refund', 0), signed: 0, label: 'Pending' };
  const value =
    rule.market === 'body'
      ? bodyBaseSide(rule) === 'home'
        ? match.homeScore - match.awayScore
        : match.awayScore - match.homeScore
      : match.homeScore + match.awayScore;
  const baseBand = value < rule.line ? rule.below : value === rule.line ? rule.equal : rule.above;
  const oppositeSide = isOppositeSelection(bet, rule);
  const band =
    oppositeSide && baseBand.outcome !== 'refund'
      ? action(baseBand.outcome === 'win' ? 'loss' : 'win', baseBand.rate)
      : baseBand;
  const signed =
    band.outcome === 'win'
      ? (bet.amount * band.rate) / 100
      : band.outcome === 'loss'
        ? (-bet.amount * band.rate) / 100
        : 0;
  const label = band.outcome === 'refund' ? 'ပြန်အမ်း' : `${band.rate}% ${labels[band.outcome]}`;
  return { bet, match, rule, band, signed, label };
}

export function selectionLabel(settlement: Settlement): string {
  const { bet, match, rule } = settlement;
  if (rule.market === 'body') return bet.selection === 'home' ? match.home : match.away;
  return bet.selection === 'up' ? 'Up' : 'Down';
}

export const computeReportTotals = (
  items: Settlement[],
  settings: BookmakerSettings,
  view: ViewMode,
): ReportTotals => {
  const results = items.map(settlement => viewResult(settlement, settings, view));
  const betAmount = items.reduce((n, x) => n + x.bet.amount, 0);
  const grossWin = results.filter(result => result.gross > 0).reduce((n, result) => n + result.gross, 0);
  const grossLoss = results.filter(result => result.gross < 0).reduce((n, result) => n + result.gross, 0);
  const winCom = results.filter(result => result.gross > 0).reduce((n, result) => n + result.adjustment, 0);
  const loseCom = results.filter(result => result.gross < 0).reduce((n, result) => n + result.adjustment, 0);
  const netWin = grossWin + winCom;
  const netLoss = grossLoss + loseCom;
  const columnTotal = netWin + netLoss;
  const turnover = items.reduce((n, settlement) => n + Math.abs(settlement.signed), 0);
  const commissionRate = settings.mode === 'summary' ? settings.turnoverCommissionRate : 0;
  const commission = (turnover * commissionRate) / 100;
  const commissionEffect = view === 'player' ? commission : -commission;
  const total = columnTotal + commissionEffect;
  return {
    betAmount,
    grossWin,
    grossLoss,
    winCom,
    loseCom,
    netWin,
    netLoss,
    columnTotal,
    commission,
    commissionEffect,
    total,
    commissionRate,
    commissionLabel: 'Turnover Com',
  };
};

export const emptyTotals = (): ReportTotals => ({
  betAmount: 0,
  grossWin: 0,
  grossLoss: 0,
  winCom: 0,
  loseCom: 0,
  netWin: 0,
  netLoss: 0,
  columnTotal: 0,
  commission: 0,
  commissionEffect: 0,
  total: 0,
  commissionRate: 0,
  commissionLabel: 'Turnover Com',
});

export const mergeReportTotals = (list: ReportTotals[]): ReportTotals => {
  const acc = emptyTotals();
  for (const t of list) {
    acc.betAmount += t.betAmount;
    acc.grossWin += t.grossWin;
    acc.grossLoss += t.grossLoss;
    acc.winCom += t.winCom;
    acc.loseCom += t.loseCom;
    acc.netWin += t.netWin;
    acc.netLoss += t.netLoss;
    acc.columnTotal += t.columnTotal;
    acc.commission += t.commission;
    acc.commissionEffect += t.commissionEffect;
    acc.total += t.total;
  }
  return acc;
};

export const buildMatchKeyResolver = (allMatches: Match[]) => {
  const apiByNameKey = new Map<string, string>();
  for (const m of allMatches) {
    if (m.apiFixtureId) {
      const nameKey = `${m.date}:${normalizeTeamName(m.home)}__${normalizeTeamName(m.away)}`;
      if (!apiByNameKey.has(nameKey)) apiByNameKey.set(nameKey, `api:${m.apiFixtureId}`);
    }
  }
  return (m: Match): string => {
    if (m.apiFixtureId) return `api:${m.apiFixtureId}`;
    const nameKey = `${m.date}:${normalizeTeamName(m.home)}__${normalizeTeamName(m.away)}`;
    return apiByNameKey.get(nameKey) ?? `name:${nameKey}`;
  };
};

export const channelFileName = (store: Store, id: Bookmaker) => {
  const readable = channelName(store, id)
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '')
    .replace(/^-+|-+$/g, '');
  return readable || id;
};

export function automatedReport(store: Store, date: string, bookmaker: Bookmaker) {
  const settings = getChannelSettings(store, bookmaker);
  const view = store.settings.view;
  const settlements = sortBets(store.bets.filter(bet => bet.date === date && bet.bookmaker === bookmaker))
    .map(bet => {
      const match = store.matches.find(item => item.id === bet.matchId);
      const rule = bet.ruleSnapshot ?? match?.rules.find(item => item.id === bet.ruleId);
      return match && rule ? settle(bet, match, rule) : null;
    })
    .filter(Boolean) as Settlement[];
  const results = settlements.map(item => viewResult(item, settings, view));
  const { betAmount, grossWin, grossLoss, winCom, loseCom, columnTotal, commissionEffect, total, commissionRate } =
    computeReportTotals(settlements, settings, view);
  const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '-' : ''}${money(value)}`;
  const header = ['No.', 'Match', 'Rule', 'ရွေးချယ်မှု', 'လောင်းငွေ', 'Result', '% (+)', '% (-)', 'WIN', 'LOSE', 'Com', 'Final', 'Status'];
  const details = settlements.map((item, index) => {
    const result = results[index];
    return [
      String(index + 1),
      `${item.match.home} vs ${item.match.away}`,
      exportRuleLabel(item),
      selectionLabel(item),
      money(item.bet.amount),
      item.match.postponed ? 'P:P' : item.match.homeScore === null ? '' : `${item.match.homeScore}:${item.match.awayScore}`,
      result.gross > 0 ? String(item.band.rate) : '',
      result.gross < 0 ? String(item.band.rate) : '',
      result.gross > 0 ? money(result.gross) : '',
      result.gross < 0 ? `-${money(result.gross)}` : '',
      result.adjustment ? `${signed(result.adjustment)} (${adjustmentRate(result)}%)` : '',
      result.final ? signed(result.final) : '',
      item.band.outcome === 'refund' ? 'Refund' : result.finalLabel,
    ];
  });
  const summary: [string, string][] = [
    ['WIN gross', signed(grossWin)],
    ['WIN Com', signed(winCom)],
    ['WIN final', signed(grossWin + winCom)],
    ['LOSE gross', signed(grossLoss)],
    ['LOSE Com', signed(loseCom)],
    ['LOSE final', signed(grossLoss + loseCom)],
    ...(commissionRate ? [[`Turnover Com (${commissionRate}%)`, signed(commissionEffect)] as [string, string]] : []),
    ['TOTAL', signed(total)],
  ];
  const footer = [
    'TOTAL',
    '',
    '',
    '',
    money(betAmount),
    '',
    '',
    '',
    money(grossWin),
    `-${money(grossLoss)}`,
    `WIN ${signed(winCom)} | LOSE ${signed(loseCom)}`,
    signed(columnTotal),
    'Final column total',
  ];
  const rows = [header, ...details, footer];
  const title = `${channelName(store, bookmaker)} · ${view === 'dai' ? 'Dai View' : 'Player View'}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;padding:22px;color:#13261a}h1{font-size:20px}h2{font-size:14px;margin:18px 0 6px}table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #8da393;padding:5px;text-align:left}th{background:#d6e7b0}.summary{width:320px}.summary td:last-child{text-align:right}.positive{color:#137645;font-weight:bold}.negative{color:#b23b36;font-weight:bold}</style></head><body><h1>Football Bet POS — ${escapeHtml(title)} (${date})</h1><table><thead><tr>${header.map(value => `<th>${escapeHtml(value)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(row => `<tr>${row.map(value => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`).join('')}</tbody></table><h2>Summary</h2><table class="summary"><tbody>${summary.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`).join('')}</tbody></table></body></html>`;
  return { title: `football-settlement-${channelFileName(store, bookmaker)}-${date}`, html, count: settlements.length };
}

export const cleanShortCode = (raw: string) => raw.trim().toLowerCase().replace(/\s+/g, '');
export const isValidShortCode = (code: string) => /^[a-z0-9]+$/.test(code);

export function buildNewTeam(
  channelTeams: Team[],
  bookmaker: Bookmaker,
  input: { name: string; code: string; voiceName?: string },
): { ok: true; team: Team } | { ok: false; error: string } {
  const name = input.name.trim();
  const code = input.code.trim().toLowerCase().replace(/\s+/g, '');
  const voiceName = input.voiceName?.trim() || undefined;
  if (!name || !code) return { ok: false, error: 'Team name နှင့် short code ထည့်ပါ။' };
  if (!/^[a-z0-9]+$/.test(code)) return { ok: false, error: 'Short code ကို English letter နှင့် number များသာ သုံးပါ။' };
  if (channelTeams.some(team => normalizeTeamName(team.name) === normalizeTeamName(name))) {
    return { ok: false, error: `“${name}” သည် Team list ထဲတွင် ရှိပြီးသားဖြစ်သည်။` };
  }
  if (channelTeams.some(team => team.code.toLowerCase() === code)) {
    return { ok: false, error: `“${code}” short code ကို အသုံးပြုပြီးသားဖြစ်သည်။` };
  }
  return { ok: true, team: { id: uid(), bookmaker, name, code, voiceName } };
}

export async function ensureTeamsInChannel(allTeamsList: Team[], sourceTeams: Team[], destinationId: Bookmaker) {
  let nextTeams = [...allTeamsList];
  const destinationTeams = () => nextTeams.filter(team => team.bookmaker === destinationId);
  const usedCodes = new Set(destinationTeams().map(team => team.code.toLowerCase()));
  const nameMap = new Map<string, string>();
  let created = 0;
  let updated = 0;
  let copiedVoices = 0;
  for (const source of sourceTeams) {
    let target = destinationTeams().find(team =>
      (team.sourceId ?? team.id) === (source.sourceId ?? source.id)
      || Boolean(source.apiTeamId && team.apiTeamId === source.apiTeamId)
      || normalizeTeamName(team.name) === normalizeTeamName(source.name));
    if (!target) {
      const id = uid();
      const voiceCopied = source.hasVoiceClip ? await window.footballPos.teamVoice.copy(source.id, id) : false;
      target = {
        ...structuredClone(source),
        id,
        sourceId: source.sourceId ?? source.id,
        bookmaker: destinationId,
        code: uniqueImportCode(source.code, usedCodes),
        hasVoiceClip: voiceCopied,
      };
      nextTeams.push(target);
      created += 1;
      copiedVoices += voiceCopied ? 1 : 0;
      nameMap.set(normalizeTeamName(source.name), target.name);
      continue;
    }
    nameMap.set(normalizeTeamName(source.name), target.name);
    let changed = false;
    let nextTarget = target;
    if (!nextTarget.sourceId) { nextTarget = { ...nextTarget, sourceId: source.sourceId ?? source.id }; changed = true; }
    if (!nextTarget.apiTeamId && source.apiTeamId) { nextTarget = { ...nextTarget, apiTeamId: source.apiTeamId }; changed = true; }
    if (!nextTarget.apiName && source.apiName) { nextTarget = { ...nextTarget, apiName: source.apiName }; changed = true; }
    if (!nextTarget.voiceName && source.voiceName) { nextTarget = { ...nextTarget, voiceName: source.voiceName }; changed = true; }
    if (!nextTarget.hasVoiceClip && source.hasVoiceClip && await window.footballPos.teamVoice.copy(source.id, nextTarget.id)) {
      nextTarget = { ...nextTarget, hasVoiceClip: true };
      changed = true;
      copiedVoices += 1;
    }
    if (changed) {
      nextTeams = nextTeams.map(team => team.id === nextTarget.id ? nextTarget : team);
      updated += 1;
    }
  }
  return { nextTeams, created, updated, copiedVoices, nameMap };
}

export const mmTimeHHMM = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Yangon',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));

export const filterFixturesList = (
  items: ApiFixture[],
  searchText: string,
  league: string,
  upcomingOnly: boolean,
) => {
  const q = searchText.trim().toLowerCase();
  return items.filter(f => {
    if (league !== 'ALL' && f.league !== league) return false;
    if (upcomingOnly && finalApiStatuses.has(f.status)) return false;
    if (!q) return true;
    return `${f.home} ${f.away} ${f.league} ${f.status}`.toLowerCase().includes(q);
  });
};

export const matchWithFixture = (match: Match, fixture: ApiFixture, apiSidesReversed: boolean): Match => ({
  ...match,
  time: mmTimeHHMM(fixture.kickoffAt),
  kickoffAt: fixture.kickoffAt,
  apiFixtureId: fixture.id,
  apiHome: fixture.home,
  apiAway: fixture.away,
  apiSidesReversed,
  apiStatus: fixture.status,
  apiLeague: fixture.league,
  resultCheckedAt: new Date().toISOString(),
  homeScore: null,
  awayScore: null,
  resultSource: undefined,
});

export const learnApiTeamsForChannel = (teamList: Team[], match: Match, fixture: ApiFixture, reversed: boolean) => {
  const leftApi = reversed ? { id: fixture.awayId, name: fixture.away } : { id: fixture.homeId, name: fixture.home };
  const rightApi = reversed ? { id: fixture.homeId, name: fixture.home } : { id: fixture.awayId, name: fixture.away };
  return teamList.map(team => {
    if (team.bookmaker !== match.bookmaker) return team;
    if (team.name === match.home) return { ...team, apiTeamId: leftApi.id, apiName: leftApi.name };
    if (team.name === match.away) return { ...team, apiTeamId: rightApi.id, apiName: rightApi.name };
    return team;
  });
};
