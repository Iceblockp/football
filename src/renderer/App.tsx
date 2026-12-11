import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AiConfigSource, AiConfigView, ApiFixture, Band, Bet, BodyBaseSide, Bookmaker, BookmakerSettings, Channel, CommonVoiceKey, CustomRuleAlias, FixtureApiConfig, FixtureApiSource, LicenseStatus, Market, Match, Outcome, Rule, SavedAiReportPreset, Selection, Settlement, Store, Team, TransferPackage, TransferTeam, ViewMode } from '../shared/models';
import { BODY_ODDS_PRESETS, TOTAL_ODDS_PRESETS, formatBandSummary, parseMyanmarOdds } from '../shared/odds';
import { channelName, escapeHtml, fallbackSummarySettings, getChannelSettings, marketLabel, money, viewResult, type ViewResult } from '../shared/reportUtils';
import { AiAutoMapModal, AiBetImportModal, AiCustomReportModal, AiMatchImportModal, AiSettingsCard } from './ai/AiModals';
import type { AiExtractedBetDraft, AiExtractedMatchDraft } from './ai/geminiHelpers';

const uid = () => crypto.randomUUID();
const localDate = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yangon', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
const today = () => localDate();
const nextDate = (date: string) => { const value = new Date(`${date}T12:00:00+06:30`); value.setUTCDate(value.getUTCDate() + 1); return localDate(value); };
const kickoffIso = (date: string, time: string, nextDay: boolean) => `${nextDay ? nextDate(date) : date}T${time}:00+06:30`;
const kickoffLocalDate = (iso?: string) => iso ? localDate(new Date(iso)) : '';
const myanmarClock = (date = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Yangon', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
const inTimeWindow = (value: string, start: string, end: string) => start <= end ? value >= start && value <= end : value >= start || value <= end;
const countdownLabel = (seconds: number) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
const finalApiStatuses = new Set(['FT', 'AET', 'PEN']);
const commonVoiceOptions: { key: CommonVoiceKey; label: string }[] = [
  { key: 'body', label: 'Body' }, { key: 'over', label: 'Over (Up)' }, { key: 'down', label: 'Down' },
  ...'0123456789'.split('').map(key => ({ key: key as CommonVoiceKey, label: key })),
  { key: 'k', label: 'K · 000' }, { key: 'w', label: 'W · 0000' }, { key: 'l', label: 'L · 00000' }, { key: 'm', label: 'M · 000000' },
];
const percent = (n: number) => Math.max(0, Math.min(100, Number.isFinite(n) ? n : 0));
const sortBets = (items: Bet[]) => [...items].sort((a, b) =>
  (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER)
  || (a.placedAt ?? '').localeCompare(b.placedAt ?? '')
  || a.id.localeCompare(b.id)
);
const sortSettlements = (items: Settlement[], mode: 'latest' | 'ledger') => mode === 'latest'
  ? [...items].sort((a, b) => (b.bet.placedAt ?? '').localeCompare(a.bet.placedAt ?? '') || b.bet.id.localeCompare(a.bet.id))
  : items;
type BulkMatchRow = { nextDay: boolean; time: string; teams: [string, string]; bd?: string; ou?: string };
type BulkPreview = { rows: BulkMatchRow[]; missingCodes: Record<string, string> };
type ImportTeamPlan = { source: TransferTeam; existing?: Team; code: string };
type TransferPreview = { packageData: TransferPackage; teamPlans: ImportTeamPlan[]; newMatches: number; duplicateMatches: number; newBets: number; duplicateBets: number };
const normalizeApiName = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const normalizeTeamName = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '').trim();
const findSameMatchInChannel = (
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
const uniqueImportCode = (requested: string, used: Set<string>) => {
  const base = /^[a-z0-9]+$/.test(requested.trim().toLowerCase()) ? requested.trim().toLowerCase() : 'team';
  let candidate = base; let suffix = 2;
  while (used.has(candidate)) candidate = `${base}${suffix++}`;
  used.add(candidate); return candidate;
};
const suggestApiShortCode = (apiName: string, used: Set<string>) => {
  const words = apiName.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  let raw = 'tm';
  if (words.length >= 2) {
    raw = words.map(w => w[0]).join('').slice(0, 4);
    if (raw.length < 2) raw = `${words[0].slice(0, 2)}${words[1]?.[0] ?? ''}`;
  } else if (words.length === 1) {
    raw = words[0].slice(0, 3);
  }
  return uniqueImportCode(raw || 'tm', used);
};
const ruleFromCode = (market: Market, code: string, customAliases?: Record<string, CustomRuleAlias>): Rule => {
  const parsed = parseMyanmarOdds(code, customAliases);
  if (!parsed) throw new Error(`Invalid ${market === 'body' ? 'BD' : 'O/U'} rule: ${code}`);
  return { id: uid(), market, code, ...parsed, ...(market === 'body' ? { bodyBaseSide: 'home' as const } : {}), status: 'active', effectiveAt: new Date().toISOString(), provisional: false };
};
const findUnconfirmedCustomRule = (rules: Rule[], customAliases?: Record<string, CustomRuleAlias>) =>
  rules.find(rule => rule.status !== 'closed' && !parseMyanmarOdds(rule.code, customAliases) && !rule.customConfirmed);
// The commission column only needs the rate; whether it belongs to the player or
// the bookmaker is already communicated by the WIN / LOSE / Final columns.
const adjustmentRate = (result: ViewResult) => result.gross === 0 ? 0 : Math.round(Math.abs(result.adjustment / result.gross) * 100);
function SummaryPanel({ totals }: { totals: ReportTotals }) {
  const rows: [string, number][] = [
    ['WIN gross', totals.grossWin] as [string, number], ['WIN Com', totals.winCom] as [string, number], ['WIN final', totals.netWin] as [string, number],
    ['LOSE gross', totals.grossLoss] as [string, number], ['LOSE Com', totals.loseCom] as [string, number], ['LOSE final', totals.netLoss] as [string, number],
    ...(totals.commissionRate ? [[`${totals.commissionLabel} (${totals.commissionRate}%)`, totals.commissionEffect] as [string, number]] : []), ['TOTAL', totals.total] as [string, number],
  ];
  return <div className="summary-panel"><b>Summary</b><table><tbody>{rows.map(([label, value]) => <tr key={label}><td>{label}</td><td className={value > 0 ? 'win' : value < 0 ? 'loss' : ''}>{value > 0 ? '+' : value < 0 ? '-' : ''}{money(value)}</td></tr>)}</tbody></table></div>;
}
type QuickAction = 'b' | 'u' | 'd';
type QuickRequest = { team: Team; action: QuickAction; amount: number };
const parseQuickEntry = (input: string, teams: Team[]): QuickRequest | string => {
  const compact = input.trim().toLowerCase().replace(/[\s,]/g, '');
  if (!compact) return 'Quick code ထည့်ပါ။ ဥပမာ chb50000';
  const team = [...teams].sort((a, b) => b.code.length - a.code.length).find(item => compact.startsWith(item.code.toLowerCase()));
  if (!team) return 'Team code မတွေ့ပါ။ Teams မှာ short code အရင်ထည့်ပါ။';
  const rest = compact.slice(team.code.length);
  const match = rest.match(/^([bud])(\d+(?:[kmwl])?)$/);
  if (!match) return 'Format မမှန်ပါ။ ဥပမာ chb50000, chu50k, mud5w';
  const unit = match[2].slice(-1);
  const numeric = Number(unit === 'k' || unit === 'm' || unit === 'w' || unit === 'l' ? match[2].slice(0, -1) : match[2]);
  const multiplier = unit === 'k' ? 1_000 : unit === 'w' ? 10_000 : unit === 'l' ? 100_000 : unit === 'm' ? 1_000_000 : 1;
  return numeric > 0 ? { team, action: match[1] as QuickAction, amount: numeric * multiplier } : 'လောင်းငွေသည် 0 ထက်ကြီးရမည်။';
};
type QuickRuleChangeItem = { market: Market; code: string; parsed: NonNullable<ReturnType<typeof parseMyanmarOdds>> };
type QuickRuleUnknownItem = { market: Market; code: string };
type QuickRuleRequest = { team: Team; changes: QuickRuleChangeItem[]; unknownItems: QuickRuleUnknownItem[] };
const parseQuickRuleChange = (
  input: string,
  teams: Team[],
  customAliases?: Record<string, CustomRuleAlias>,
): QuickRuleRequest | string => {
  const raw = input.trim();
  if (!raw) return 'Quick rule code ထည့်ပါ။ ဥပမာ chb1+80, cho2-60';
  const rawLower = raw.toLowerCase();
  const team = [...teams].sort((a, b) => b.code.length - a.code.length).find(item => rawLower.startsWith(item.code.toLowerCase()));
  if (!team) return 'Team code မတွေ့ပါ။ Teams မှာ short code အရင်ထည့်ပါ။';
  const rest = raw.slice(team.code.length).replace(/\s*([+-])\s*/g, '$1').replace(/[,/]+/g, ' ').trim();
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
const action = (outcome: Outcome, rate: number): Band => ({ outcome, rate: outcome === 'refund' ? 0 : Number(rate) || 0 });
const bodyBaseSide = (rule: Rule) => rule.bodyBaseSide ?? 'home';
const isOppositeSelection = (bet: Bet, rule: Rule) => rule.market === 'body'
  ? bet.selection !== bodyBaseSide(rule)
  : bet.selection === 'down';
const oppositeRuleCode = (code: string) => code.replace(/([+-])(\s*\d+)\s*$/, (_match, sign: string, amount: string) => `${sign === '+' ? '-' : '+'}${amount}`);
const displayRuleCode = (settlement: Settlement) => isOppositeSelection(settlement.bet, settlement.rule)
  ? oppositeRuleCode(settlement.rule.code)
  : settlement.rule.code;
const ruleBaseLabel = (match: Match, rule: Rule) => rule.market === 'body'
  ? (bodyBaseSide(rule) === 'home' ? match.home : match.away)
  : 'Up';
const sourceRuleLabel = (settlement: Settlement) => `${marketLabel(settlement.rule)} ${settlement.rule.code} · ${ruleBaseLabel(settlement.match, settlement.rule)} အခြေခံ`;
const baseSideLabel = (rule: Rule) => rule.market === 'body' ? (bodyBaseSide(rule) === 'home' ? 'ဘယ်အသင်း' : 'ညာအသင်း') : 'Up';
const baseRuleReference = (settlement: Settlement) => `${baseSideLabel(settlement.rule)} · ${marketLabel(settlement.rule)} ${settlement.rule.code}`;
const usedRuleLabel = (settlement: Settlement) => `${marketLabel(settlement.rule)} ${displayRuleCode(settlement)}`;
const exportRuleLabel = (settlement: Settlement) => `${usedRuleLabel(settlement)}${settlement.rule.market === 'body' && bodyBaseSide(settlement.rule) === 'away' ? ' ↔' : ''}`;
const defaultRule = (market: Market, provisional: boolean | number = false): Rule => {
  const code = market === 'body' ? '1+80' : '2-60';
  const parsed = parseMyanmarOdds(code);
  return {
    id: uid(),
    code,
    market,
    line: parsed ? parsed.line : (market === 'body' ? 1 : 2),
    below: parsed ? parsed.below : action('loss', 100),
    equal: parsed ? parsed.equal : action(market === 'body' ? 'win' : 'loss', market === 'body' ? 80 : 60),
    above: parsed ? parsed.above : action('win', 100),
    ...(market === 'body' ? { bodyBaseSide: 'home' as const } : {}),
    status: 'active',
    effectiveAt: new Date().toISOString(),
    provisional: provisional === true,
  };
};
const labels: Record<Outcome, string> = { win: 'အမြတ်', loss: 'အရှုံး', refund: 'ပြန်အမ်း' };
function settle(bet: Bet, match: Match, rule: Rule): Settlement {
  if (match.postponed) return { bet, match, rule, band: action('refund', 0), signed: 0, label: 'P:P / ပြန်အမ်း' };
  if (match.homeScore === null || match.awayScore === null) return { bet, match, rule, band: action('refund', 0), signed: 0, label: 'Pending' };
  // Every market is quoted from one base perspective: the configured team for
  // Body and Up for O/U. The other side gets the exact inverse band.
  // for O/U. Away and Down are the same condition's exact inverse; their
  // score/total must not be compared to a reversed line.
  const value = rule.market === 'body'
    ? bodyBaseSide(rule) === 'home' ? match.homeScore - match.awayScore : match.awayScore - match.homeScore
    : match.homeScore + match.awayScore;
  const baseBand = value < rule.line ? rule.below : value === rule.line ? rule.equal : rule.above;
  const oppositeSide = isOppositeSelection(bet, rule);
  const band = oppositeSide && baseBand.outcome !== 'refund'
    ? action(baseBand.outcome === 'win' ? 'loss' : 'win', baseBand.rate)
    : baseBand;
  const signed = band.outcome === 'win' ? bet.amount * band.rate / 100 : band.outcome === 'loss' ? -bet.amount * band.rate / 100 : 0;
  const label = band.outcome === 'refund' ? 'ပြန်အမ်း' : `${band.rate}% ${labels[band.outcome]}`;
  return { bet, match, rule, band, signed, label };
}
function selectionLabel(settlement: Settlement): string {
  const { bet, match, rule } = settlement;
  if (rule.market === 'body') return bet.selection === 'home' ? match.home : match.away;
  return bet.selection === 'up' ? 'Up' : 'Down';
}
type ReportTotals = { betAmount: number; grossWin: number; grossLoss: number; winCom: number; loseCom: number; netWin: number; netLoss: number; columnTotal: number; commission: number; commissionEffect: number; total: number; commissionRate: number; commissionLabel: string };
const computeReportTotals = (items: Settlement[], settings: BookmakerSettings, view: ViewMode): ReportTotals => {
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
  const commission = turnover * commissionRate / 100;
  const commissionEffect = view === 'player' ? commission : -commission;
  const total = columnTotal + commissionEffect;
  return { betAmount, grossWin, grossLoss, winCom, loseCom, netWin, netLoss, columnTotal, commission, commissionEffect, total, commissionRate, commissionLabel: 'Turnover Com' };
};
const emptyTotals = (): ReportTotals => ({
  betAmount: 0, grossWin: 0, grossLoss: 0, winCom: 0, loseCom: 0,
  netWin: 0, netLoss: 0, columnTotal: 0, commission: 0, commissionEffect: 0,
  total: 0, commissionRate: 0, commissionLabel: 'Turnover Com',
});
const mergeReportTotals = (list: ReportTotals[]): ReportTotals => {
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
const buildMatchKeyResolver = (allMatches: Match[]) => {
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
const channelFileName = (store: Store, id: Bookmaker) => {
  const readable = channelName(store, id).trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}._-]+/gu, '').replace(/^-+|-+$/g, '');
  return readable || id;
};
function automatedReport(store: Store, date: string, bookmaker: Bookmaker) {
  const settings = getChannelSettings(store, bookmaker);
  const view = store.settings.view;
  const settlements = sortBets(store.bets.filter(bet => bet.date === date && bet.bookmaker === bookmaker)).map(bet => {
    const match = store.matches.find(item => item.id === bet.matchId);
    const rule = bet.ruleSnapshot ?? match?.rules.find(item => item.id === bet.ruleId);
    return match && rule ? settle(bet, match, rule) : null;
  }).filter(Boolean) as Settlement[];
  const results = settlements.map(item => viewResult(item, settings, view));
  const { betAmount, grossWin, grossLoss, winCom, loseCom, columnTotal, commissionEffect, total, commissionRate } = computeReportTotals(settlements, settings, view);
  const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '-' : ''}${money(value)}`;
  const header = ['No.', 'Match', 'Rule', 'ရွေးချယ်မှု', 'လောင်းငွေ', 'Result', '% (+)', '% (-)', 'WIN', 'LOSE', 'Com', 'Final', 'Status'];
  const details = settlements.map((item, index) => { const result = results[index]; return [String(index + 1), `${item.match.home} vs ${item.match.away}`, exportRuleLabel(item), selectionLabel(item), money(item.bet.amount), item.match.postponed ? 'P:P' : item.match.homeScore === null ? '' : `${item.match.homeScore}:${item.match.awayScore}`, result.gross > 0 ? String(item.band.rate) : '', result.gross < 0 ? String(item.band.rate) : '', result.gross > 0 ? money(result.gross) : '', result.gross < 0 ? `-${money(result.gross)}` : '', result.adjustment ? `${signed(result.adjustment)} (${adjustmentRate(result)}%)` : '', result.final ? signed(result.final) : '', item.band.outcome === 'refund' ? 'Refund' : result.finalLabel]; });
  const summary: [string, string][] = [['WIN gross', signed(grossWin)], ['WIN Com', signed(winCom)], ['WIN final', signed(grossWin + winCom)], ['LOSE gross', signed(grossLoss)], ['LOSE Com', signed(loseCom)], ['LOSE final', signed(grossLoss + loseCom)], ...(commissionRate ? [[`Turnover Com (${commissionRate}%)`, signed(commissionEffect)] as [string, string]] : []), ['TOTAL', signed(total)]];
  const footer = ['TOTAL', '', '', '', money(betAmount), '', '', '', money(grossWin), `-${money(grossLoss)}`, `WIN ${signed(winCom)} | LOSE ${signed(loseCom)}`, signed(columnTotal), 'Final column total'];
  const rows = [header, ...details, footer];
  const title = `${channelName(store, bookmaker)} · ${view === 'dai' ? 'Dai View' : 'Player View'}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;padding:22px;color:#13261a}h1{font-size:20px}h2{font-size:14px;margin:18px 0 6px}table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #8da393;padding:5px;text-align:left}th{background:#d6e7b0}.summary{width:320px}.summary td:last-child{text-align:right}.positive{color:#137645;font-weight:bold}.negative{color:#b23b36;font-weight:bold}</style></head><body><h1>Football Bet POS — ${escapeHtml(title)} (${date})</h1><table><thead><tr>${header.map(value => `<th>${escapeHtml(value)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(row => `<tr>${row.map(value => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`).join('')}</tbody></table><h2>Summary</h2><table class="summary"><tbody>${summary.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`).join('')}</tbody></table></body></html>`;
  return { title: `football-settlement-${channelFileName(store, bookmaker)}-${date}`, html, count: settlements.length };
}
function BandFields({ label, value, onChange }: { label: string; value: Band; onChange: (v: Band) => void }) {
  return <div className="band"><span>{label}</span><select value={value.outcome} onChange={e => onChange(action(e.target.value as Outcome, value.rate))}>{(['win', 'loss', 'refund'] as Outcome[]).map(x => <option value={x} key={x}>{labels[x]}</option>)}</select>{value.outcome !== 'refund' && <input aria-label={`${label} rate`} type="number" min="0" max="100" value={value.rate} onChange={e => onChange(action(value.outcome, Number(e.target.value)))} />}</div>;
}
function RuleEditor({
  rule,
  onChange,
  home = 'ဘယ်အသင်း',
  away = 'ညာအသင်း',
  customAliases,
  onSaveAlias,
}: {
  rule: Rule;
  onChange: (r: Rule) => void;
  home?: string;
  away?: string;
  customAliases?: Record<string, CustomRuleAlias>;
  onSaveAlias?: (code: string, alias: CustomRuleAlias) => Promise<void> | void;
}) {
  const [showCustom, setShowCustom] = useState(false);
  const presets = rule.market === 'body' ? BODY_ODDS_PRESETS : TOTAL_ODDS_PRESETS;
  const parsedFromCode = parseMyanmarOdds(rule.code, customAliases);
  const isUnknownCode = Boolean(rule.code.trim()) && !parsedFromCode;
  const needsCustomConfirm = isUnknownCode && !rule.customConfirmed;

  const handleMarketChange = (market: Market) => {
    onChange({ ...defaultRule(market), id: rule.id, provisional: rule.provisional });
  };

  const handlePresetSelect = (code: string) => {
    if (!code) return;
    const parsed = parseMyanmarOdds(code, customAliases);
    if (parsed) {
      onChange({
        ...rule,
        code,
        line: parsed.line,
        below: parsed.below,
        equal: parsed.equal,
        above: parsed.above,
        customConfirmed: false,
      });
    }
  };

  const handleCodeChange = (newCode: string) => {
    const parsed = parseMyanmarOdds(newCode, customAliases);
    if (parsed) {
      onChange({
        ...rule,
        code: newCode,
        line: parsed.line,
        below: parsed.below,
        equal: parsed.equal,
        above: parsed.above,
        customConfirmed: false,
      });
    } else {
      onChange({ ...rule, code: newCode, customConfirmed: false });
      setShowCustom(true);
    }
  };

  return (
    <div className="rule-editor">
      <div className="rule-top">
        <label>
          Market
          <select value={rule.market} onChange={e => handleMarketChange(e.target.value as Market)}>
            <option value="body">Body</option>
            <option value="total">O/U</option>
          </select>
        </label>
        <label>
          Quick Preset
          <select value={presets.some(p => p.code === rule.code) ? rule.code : ''} onChange={e => handlePresetSelect(e.target.value)}>
            <option value="">-- Preset ရွေးပါ --</option>
            {presets.map(p => (
              <option value={p.code} key={p.code}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Rule Code
          <input
            value={rule.code}
            onChange={e => handleCodeChange(e.target.value)}
            placeholder="ဥပမာ 1+80, 2-60, =-50, 0.5"
          />
        </label>
        <label>
          Line
          <input
            type="number"
            step="0.25"
            value={rule.line}
            onChange={e => onChange({ ...rule, line: Number(e.target.value), customConfirmed: false })}
          />
        </label>
        {rule.market === 'body' && <label>
          BD အခြေခံအသင်း
          <select value={bodyBaseSide(rule)} onChange={e => onChange({ ...rule, bodyBaseSide: e.target.value as 'home' | 'away' })}>
            <option value="home">{home || 'ဘယ်အသင်း'} (ဘယ်)</option>
            <option value="away">{away || 'ညာအသင်း'} (ညာ)</option>
          </select>
        </label>}
      </div>

      {isUnknownCode && (
        <div className={`rule-unknown-alert ${rule.customConfirmed ? 'confirmed' : ''}`}>
          <div>
            <b>{rule.customConfirmed ? `✓ Custom Rule “${rule.code}” အတည်ပြုပြီး` : `⚠️ “${rule.code}” ကို Auto-Calculate မသိရှိပါ`}</b>
            <small>
              {rule.customConfirmed
                ? `Line ${rule.line} · အောက် ${formatBandSummary(rule.below)} · တိတိ ${formatBandSummary(rule.equal)} · အထက် ${formatBandSummary(rule.above)}`
                : 'မှားယွင်းတွက်ချက်မှု မဖြစ်စေရန် အောက်ပါ Line နှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို စစ်ဆေးပြီး အတည်ပြုပါ။'}
            </small>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {!rule.customConfirmed && (
              <button
                type="button"
                onClick={() => onChange({ ...rule, customConfirmed: true })}
              >
                ✓ ဤ Line/နှုန်းထား အတည်ပြုသည်
              </button>
            )}
            {onSaveAlias && rule.code.trim() && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  onChange({ ...rule, customConfirmed: true });
                  void onSaveAlias(rule.code.trim().toUpperCase(), {
                    line: Number(rule.line) || 0,
                    below: rule.below,
                    equal: rule.equal,
                    above: rule.above,
                  });
                }}
              >
                💾 “{rule.code.trim()}” မှတ်ထားမည်
              </button>
            )}
          </div>
        </div>
      )}

      <div className="rule-summary-badge">
        <label className="badge-pill">Status: <select value={rule.provisional ? 'temporary' : 'confirmed'} onChange={e => onChange({ ...rule, provisional: e.target.value === 'temporary' })}><option value="confirmed">အတည် rule</option><option value="temporary">ယာယီ default</option></select></label>
        <span className="badge-pill">Line: <b>{rule.line}</b></span>
        {rule.market === 'body' && <span className="badge-pill">အခြေခံ: <b>{bodyBaseSide(rule) === 'home' ? home || 'ဘယ်အသင်း' : away || 'ညာအသင်း'}</b></span>}
        <span className="badge-pill">အောက်: <b>{formatBandSummary(rule.below)}</b></span>
        <span className="badge-pill">တိတိ: <b>{formatBandSummary(rule.equal)}</b></span>
        <span className="badge-pill">အထက်: <b>{formatBandSummary(rule.above)}</b></span>
      </div>

      <button
        type="button"
        className="link rule-customize-btn"
        onClick={() => setShowCustom(prev => !prev)}
      >
        {(showCustom || needsCustomConfirm) ? '▲ အချိုးများကို ပြန်ဝှက်ရန်' : '⚙️ အချိုးများကို အသေးစိတ် စိတ်ကြိုက်ပြင်ရန် (Custom Bands)'}
      </button>

      {(showCustom || needsCustomConfirm) && (
        <div className="bands">
          <BandFields label="Line အောက်" value={rule.below} onChange={below => onChange({ ...rule, below, customConfirmed: false })} />
          <BandFields label="Line တိတိ" value={rule.equal} onChange={equal => onChange({ ...rule, equal, customConfirmed: false })} />
          <BandFields label="Line အထက်" value={rule.above} onChange={above => onChange({ ...rule, above, customConfirmed: false })} />
        </div>
      )}
    </div>
  );
}
function TeamSelect({ label, value, teams, onChange }: { label: string; value: string; teams: Team[]; onChange: (value: string) => void }) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  useEffect(() => setQuery(value), [value]);
  const matches = teams.filter(team => `${team.name} ${team.code}`.toLowerCase().includes(query.toLowerCase()));
  const choose = (team: Team) => { setQuery(team.name); onChange(team.name); setOpen(false); };
  return <label>{label}<div className="team-picker"><input value={query} placeholder="🔍 Team name / code ရှာရန်" onFocus={() => setOpen(true)} onChange={e => { setQuery(e.target.value); onChange(''); setOpen(true); }} onBlur={() => setTimeout(() => setOpen(false), 150)}/>{open && <div className="team-options">{matches.length ? matches.map(team => <button type="button" key={team.id} onMouseDown={e => e.preventDefault()} onClick={() => choose(team)}><b>{team.name}</b><code>{team.code}</code></button>) : <span>ကိုက်ညီသော Team မရှိပါ</span>}</div>}</div></label>;
}
export function App() {
  const [store, setStore] = useState<Store | null>(null); const [page, setPage] = useState<'matches' | 'ledger' | 'report' | 'analytics' | 'settings'>('matches'); const [notice, setNotice] = useState(''); const [activeDate, setActiveDate] = useState(today());
  const [analyticsDateMode, setAnalyticsDateMode] = useState<'day' | 'range' | 'all'>('day');
  const [analyticsFrom, setAnalyticsFrom] = useState(today());
  const [analyticsTo, setAnalyticsTo] = useState(today());
  const [analyticsChannelFilter, setAnalyticsChannelFilter] = useState<string[] | null>(null);
  const [analyticsMatchKey, setAnalyticsMatchKey] = useState<string>('all');
  const [analyticsMatchSearch, setAnalyticsMatchSearch] = useState('');
  const [analyticsDetailSearch, setAnalyticsDetailSearch] = useState('');
  const [analyticsView, setAnalyticsView] = useState<ViewMode | null>(null);
  const [analyticsDetailMatchKey, setAnalyticsDetailMatchKey] = useState<string | null>(null);
  const [analyticsCopied, setAnalyticsCopied] = useState(false);
  const [analyticsMultiplier, setAnalyticsMultiplier] = useState<string>('1');
  const [analyticsMatchView, setAnalyticsMatchView] = useState<'summary' | 'exposure'>('summary');
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseError, setLicenseError] = useState('');
  const [deviceIdCopied, setDeviceIdCopied] = useState(false);
  const [renewalKeyInput, setRenewalKeyInput] = useState('');
  const [renewalBusy, setRenewalBusy] = useState(false);
  const [renewalError, setRenewalError] = useState('');
  const [settingsTab, setSettingsTab] = useState<'general' | 'report' | 'matches' | 'voice' | 'automation'>('general');
  const [activeBookmaker, setActiveBookmaker] = useState<Bookmaker>('viber');
  const [transferDestination, setTransferDestination] = useState<Bookmaker>('messenger');
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelMode, setNewChannelMode] = useState<'direct' | 'summary'>('direct');
  const [matchForm, setMatchForm] = useState({ time: '19:00', nextDay: false, home: '', away: '', rules: [defaultRule('body'), defaultRule('total')] as Rule[] }); const [editingMatchId, setEditingMatchId] = useState<string | null>(null);
  const [betForm, setBetForm] = useState({ matchId: '', ruleId: '', selection: 'home' as Selection, note: '', amount: '', lateReceivedAt: '', lateReason: '' }); const [editBetDraft, setEditBetDraft] = useState<(typeof betForm & { betId: string }) | null>(null); const [editMatchSearch, setEditMatchSearch] = useState(''); const [insertAfterBetId, setInsertAfterBetId] = useState<string | null>(null); const [matchSearch, setMatchSearch] = useState(''); const [matchListSearch, setMatchListSearch] = useState(''); const [quickEntryMode, setQuickEntryMode] = useState<'bet' | 'manual'>('bet'); const [quickCandidates, setQuickCandidates] = useState<{ request: QuickRequest; matches: Match[] } | null>(null); const [quickRuleInput, setQuickRuleInput] = useState(''); const [quickRuleCandidates, setQuickRuleCandidates] = useState<{ request: QuickRuleRequest; matches: Match[] } | null>(null); const [teamForm, setTeamForm] = useState({ name: '', code: '', voiceName: '' }); const [teamSearch, setTeamSearch] = useState(''); const [editingTeamId, setEditingTeamId] = useState<string | null>(null); const [editingTeamCode, setEditingTeamCode] = useState(''); const [editingTeamVoiceName, setEditingTeamVoiceName] = useState(''); const [deletingAllTeams, setDeletingAllTeams] = useState(false); const [recordingTeamId, setRecordingTeamId] = useState<string | null>(null); const [recordingCommonKey, setRecordingCommonKey] = useState<CommonVoiceKey | null>(null); const [voiceClipBusyId, setVoiceClipBusyId] = useState<string | null>(null); const [commonVoiceBusyKey, setCommonVoiceBusyKey] = useState<CommonVoiceKey | null>(null); const [reportSortMode, setReportSortMode] = useState<'latest' | 'ledger'>('latest'); const [confirmation, setConfirmation] = useState<{ message: string; resolve: (confirmed: boolean) => void } | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState(''); const [apiKeyConfigured, setApiKeyConfigured] = useState(false); const [fixtureConfig, setFixtureConfig] = useState<FixtureApiConfig | null>(null); const [serverUrlInput, setServerUrlInput] = useState(''); const [apiMessage, setApiMessage] = useState(''); const [automationBusy, setAutomationBusy] = useState(false); const [nextAutomationCheckAt, setNextAutomationCheckAt] = useState<number | null>(null); const [viberSendBusy, setViberSendBusy] = useState(false);
  const [fixturePicker, setFixturePicker] = useState<{ match: Match; fixtures: ApiFixture[]; rangeMode: 'night_window' | 'active_day' | 'tomorrow' | 'custom'; searchDate: string; league: string; upcomingOnly: boolean } | null>(null); const [fixtureFilter, setFixtureFilter] = useState(''); const [fixturePickerLoading, setFixturePickerLoading] = useState(false); const [fixtureApplyAllChannels, setFixtureApplyAllChannels] = useState(true);
  const [apiImportModalOpen, setApiImportModalOpen] = useState(false); const [apiImportStep, setApiImportStep] = useState<'select' | 'rules'>('select'); const [apiImportLoading, setApiImportLoading] = useState(false); const [apiImportFixtures, setApiImportFixtures] = useState<ApiFixture[]>([]); const [apiImportPool, setApiImportPool] = useState<Record<number, ApiFixture>>({}); const [apiImportSearch, setApiImportSearch] = useState(''); const [apiImportLeague, setApiImportLeague] = useState('ALL'); const [apiImportRangeMode, setApiImportRangeMode] = useState<'night_window' | 'active_day' | 'tomorrow' | 'custom'>('night_window'); const [apiImportCustomDate, setApiImportCustomDate] = useState(''); const [apiImportUpcomingOnly, setApiImportUpcomingOnly] = useState(false); const [apiImportSelectedIds, setApiImportSelectedIds] = useState<number[]>([]); const [apiImportSwappedIds, setApiImportSwappedIds] = useState<Record<number, boolean>>({}); const [apiImportDrafts, setApiImportDrafts] = useState<Record<number, { bdCode: string; ouCode: string; bodyBaseSide: BodyBaseSide; provisional: boolean }>>({}); const [apiImportTargets, setApiImportTargets] = useState<string[] | null>(null); const [apiImportBdCode, setApiImportBdCode] = useState('1+80'); const [apiImportOuCode, setApiImportOuCode] = useState('2-60'); const [apiImportProvisional, setApiImportProvisional] = useState(true); const [apiImportError, setApiImportError] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false); const [bulkModalOpen, setBulkModalOpen] = useState(false); const [bulkJson, setBulkJson] = useState(''); const [bulkPreview, setBulkPreview] = useState<BulkPreview | null>(null); const [bulkError, setBulkError] = useState(''); const [bulkTargetChannels, setBulkTargetChannels] = useState<string[] | null>(null); const [bulkApiQueue, setBulkApiQueue] = useState<string[]>([]); const [bulkApiBusy, setBulkApiBusy] = useState(false);
  const [quickTeamModalOpen, setQuickTeamModalOpen] = useState(false); const [matchFormModalOpen, setMatchFormModalOpen] = useState(false); const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfigView | null>(null);
  const [aiMatchModalOpen, setAiMatchModalOpen] = useState(false);
  const [aiBetModalOpen, setAiBetModalOpen] = useState(false);
  const [aiAutoMapModalOpen, setAiAutoMapModalOpen] = useState(false);
  const [aiReportModalOpen, setAiReportModalOpen] = useState(false);
  const [unknownRulePrompt, setUnknownRulePrompt] = useState<{
    match: Match;
    request: QuickRuleRequest;
    pendingUnknowns: QuickRuleUnknownItem[];
    savedAliases?: Record<string, CustomRuleAlias>;
    lineInput: string;
    below: Band;
    equal: Band;
    above: Band;
    saveAlias: boolean;
  } | null>(null);
  const [cloneModalOpen, setCloneModalOpen] = useState(false); const [cloneTargets, setCloneTargets] = useState<string[]>([]); const [cloneSyncTeams, setCloneSyncTeams] = useState(true); const [cloneBackfillApi, setCloneBackfillApi] = useState(true); const [cloneBusy, setCloneBusy] = useState(false);
  const [transferPreview, setTransferPreview] = useState<TransferPreview | null>(null); const [transferBusy, setTransferBusy] = useState(false); const [teamShareBusy, setTeamShareBusy] = useState(false);
  const fixtureDateCache = useRef(new Map<string, ApiFixture[]>());
  const checkApiResultsRef = useRef<(manual?: boolean) => Promise<void>>(async () => undefined);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingTimeoutRef = useRef<number | null>(null);
  const voiceRunRef = useRef(0);
  const voiceAudioContextRef = useRef<AudioContext | null>(null);
  const activeVoiceSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeVoiceAudioFinishRef = useRef<(() => void) | null>(null);
  const loadAuthorizedApp = async () => {
    const [loadedStore, cfg, aiCfg] = await Promise.all([
      window.footballPos.data.load(),
      window.footballPos.apiFootball.getConfig(),
      window.footballPos.ai.getConfig().catch(() => null),
    ]);
    setStore(loadedStore);
    if (loadedStore.settings.analyticsMultiplier) {
      setAnalyticsMultiplier(loadedStore.settings.analyticsMultiplier);
    }
    setFixtureConfig(cfg);
    setServerUrlInput(cfg.serverUrl || cfg.effectiveServerUrl);
    setApiKeyConfigured(cfg.configured);
    if (aiCfg) {
      setAiConfig(aiCfg);
      if (aiCfg.source === 'server' && cfg.effectiveServerUrl) {
        void window.footballPos.ai.syncServerConfig().then(setAiConfig).catch(() => undefined);
      }
    }
  };
  const refreshLicenseStatus = async (): Promise<LicenseStatus> => {
    const status = await window.footballPos.license.status();
    setLicenseStatus(status);
    return status;
  };
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const status = await window.footballPos.license.status();
        if (!active) return;
        setLicenseStatus(status);
        if (status.valid) {
          await loadAuthorizedApp();
        }
      } catch (err) {
        if (!active) return;
        setLicenseStatus({
          valid: false,
          reason: 'invalid',
          deviceId: 'UNKNOWN',
          message: err instanceof Error ? err.message : 'License စစ်ဆေးမှု မအောင်မြင်ပါ။'
        });
      }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = store?.settings.theme ?? 'light';
  }, [store?.settings.theme]);
  useEffect(() => () => {
    if (recordingTimeoutRef.current !== null) window.clearTimeout(recordingTimeoutRef.current);
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
    recordingStreamRef.current?.getTracks().forEach(track => track.stop());
    window.speechSynthesis?.cancel();
    try { activeVoiceSourceRef.current?.stop(); } catch { /* already stopped */ }
    activeVoiceAudioFinishRef.current?.();
    void voiceAudioContextRef.current?.close();
  }, []);
  const save = async (next: Store) => {
    setStore(next);
    try {
      await window.footballPos.data.save(next);
    } catch (err) {
      const status = await refreshLicenseStatus().catch(() => null);
      if (status && !status.valid) return;
      throw err;
    }
  };
  const copyDeviceId = async () => {
    const id = licenseStatus?.deviceId;
    if (!id) return;
    try {
      await navigator.clipboard.writeText(id);
      setDeviceIdCopied(true);
      window.setTimeout(() => setDeviceIdCopied(false), 2000);
    } catch {
      setLicenseError('Clipboard သို့ Copy ကူးမရပါ — Device ID ကို ကိုယ်တိုင် Select လုပ်ပြီး ကူးယူပါ။');
    }
  };
  const submitLicenseActivation = async (rawKey: string, mode: 'gate' | 'renewal') => {
    const trimmed = rawKey.trim();
    const setBusy = mode === 'gate' ? setLicenseBusy : setRenewalBusy;
    const setErr = mode === 'gate' ? setLicenseError : setRenewalError;
    if (!trimmed) {
      setErr('License Key ထည့်သွင်းပါ။');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const nextStatus = await window.footballPos.license.activate(trimmed);
      if (mode === 'gate') {
        setLicenseStatus(nextStatus);
      } else if (nextStatus.valid) {
        setLicenseStatus(nextStatus);
      }
      if (nextStatus.valid) {
        if (mode === 'gate') setLicenseKeyInput('');
        else setRenewalKeyInput('');
        if (!store) await loadAuthorizedApp();
        if (mode === 'renewal') flash(`License သက်တမ်းတိုးပြီးပါပြီ (သက်တမ်းကုန်ရက်: ${nextStatus.exp ?? '—'})`);
      } else {
        setErr(nextStatus.message || 'License Key မမှန်ကန်ပါ။');
      }
    } catch (err) {
      setErr(err instanceof Error ? err.message : 'License activate လုပ်ရာတွင် အမှားရှိနေသည်။');
    } finally {
      setBusy(false);
    }
  };
  const recheckLicenseStatus = async () => {
    setLicenseBusy(true);
    setLicenseError('');
    try {
      const nextStatus = await refreshLicenseStatus();
      if (nextStatus.valid && !store) await loadAuthorizedApp();
      else if (!nextStatus.valid && nextStatus.message) setLicenseError(nextStatus.message);
    } catch (err) {
      setLicenseError(err instanceof Error ? err.message : 'License ပြန်စစ်ရာတွင် အမှားရှိနေသည်။');
    } finally {
      setLicenseBusy(false);
    }
  };
  const allTeams = store?.teams ?? [];
  const matches = store?.matches ?? [];
  const bets = store?.bets ?? [];
  const channels = store?.settings.channels ?? [];
  const teams = useMemo(() => allTeams.filter(team => team.bookmaker === activeBookmaker), [allTeams, activeBookmaker]);
  const enabledChannels = useMemo(() => channels.filter(channel => channel.enabled), [channels]);
  const activeChannel = useMemo(() => channels.find(channel => channel.id === activeBookmaker), [channels, activeBookmaker]);
  const otherChannels = useMemo(() => enabledChannels.filter(channel => channel.id !== activeBookmaker), [enabledChannels, activeBookmaker]);
  const dayMatches = useMemo(() => matches.filter(x => x.date === activeDate && x.bookmaker === activeBookmaker), [matches, activeDate, activeBookmaker]);
  const dayBets = useMemo(() => bets.filter(x => x.date === activeDate && x.bookmaker === activeBookmaker), [bets, activeDate, activeBookmaker]);
  const withActiveTeams = (nextTeams: Team[]) => [...allTeams.filter(team => team.bookmaker !== activeBookmaker), ...nextTeams];
  const bulkDuplicateCodes = useMemo(() => {
    if (!bulkPreview) return new Set<string>();
    const counts = new Map<string, number>();
    teams.forEach(team => {
      const c = team.code.trim().toLowerCase().replace(/\s+/g, '');
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    });
    Object.values(bulkPreview.missingCodes).forEach(code => {
      const c = code.trim().toLowerCase().replace(/\s+/g, '');
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    });
    const dupes = new Set<string>();
    for (const [code, count] of counts.entries()) {
      if (count > 1) dupes.add(code);
    }
    return dupes;
  }, [bulkPreview, teams]);
  useEffect(() => {
    if (!store || enabledChannels.some(channel => channel.id === activeBookmaker)) return;
    const first = enabledChannels[0];
    if (first) setActiveBookmaker(first.id);
  }, [store, activeBookmaker, enabledChannels]);
  useEffect(() => {
    if (otherChannels.some(channel => channel.id === transferDestination)) return;
    setTransferDestination(otherChannels[0]?.id ?? '');
  }, [activeBookmaker, transferDestination, otherChannels]);
  useEffect(() => setTransferPreview(null), [activeBookmaker, activeDate]);
  const filteredTeams = useMemo(() => {
    const query = teamSearch.trim().toLowerCase();
    if (!query) return teams;
    return teams.filter(team => `${team.name} ${team.code} ${team.voiceName ?? ''} ${team.apiName ?? ''}`.toLowerCase().includes(query));
  }, [teams, teamSearch]);
  const visibleMatchCards = useMemo(() => {
    const query = matchListSearch.trim().toLowerCase();
    if (!query) return dayMatches;
    return dayMatches.filter(match => {
      const homeCode = teams.find(team => team.name === match.home)?.code ?? '';
      const awayCode = teams.find(team => team.name === match.away)?.code ?? '';
      return [
        match.time, match.home, homeCode, match.away, awayCode, match.apiHome ?? '', match.apiAway ?? '', match.apiLeague ?? '', match.apiStatus ?? '',
        ...match.rules.map(rule => `${rule.market === 'body' ? 'bd body' : 'ou over under'} ${rule.code}`),
      ].join(' ').toLowerCase().includes(query);
    });
  }, [dayMatches, matchListSearch, teams]);
  useEffect(() => { const match = dayMatches.find(item => item.id === betForm.matchId); const active = match?.rules.find(rule => rule.status !== 'closed'); if (match && active && !match.rules.some(rule => rule.id === betForm.ruleId)) setBetForm(current => ({ ...current, ruleId: active.id, selection: active.market === 'total' ? 'up' : bodyBaseSide(active) })); }, [betForm.matchId]);
  const renderBetFields = (
    draft: typeof betForm,
    updateDraft: (patch: Partial<typeof betForm>) => void,
    searchVal: string,
    setSearchVal: (value: string) => void,
    fallbackRule?: Rule,
  ) => {
    const query = searchVal.trim().toLowerCase();
    const filteredMatches = query
      ? dayMatches.filter(m => m.home.toLowerCase().includes(query) || m.away.toLowerCase().includes(query))
      : dayMatches;
    const targetMatch = dayMatches.find(x => x.id === draft.matchId) ?? matches.find(x => x.id === draft.matchId);
    const targetRule = targetMatch?.rules.find(x => x.id === draft.ruleId) ?? (fallbackRule?.id === draft.ruleId ? fallbackRule : undefined);
    return (
      <>
        <div>
          <label style={{ marginBottom: '6px' }}>
            Match ရွေးပါ
            <input
              type="text"
              placeholder="🔍 အသင်းနာမည်ဖြင့် ရှာရန်..."
              value={searchVal}
              onChange={e => setSearchVal(e.target.value)}
              style={{ marginBottom: '6px' }}
            />
          </label>
          <select
            value={draft.matchId}
            onChange={e => {
              const m = dayMatches.find(x => x.id === e.target.value) ?? matches.find(x => x.id === e.target.value);
              const activeRule = m?.rules.find(r => r.status !== 'closed') || m?.rules[0];
              updateDraft({
                matchId: e.target.value,
                ruleId: activeRule?.id || '',
                selection: activeRule?.market === 'total' ? 'up' : (activeRule ? bodyBaseSide(activeRule) : 'home'),
              });
            }}
          >
            <option value="">-- Match ရွေးပါ ({filteredMatches.length} ပွဲ) --</option>
            {draft.matchId && targetMatch && !filteredMatches.some(m => m.id === targetMatch.id) && (
              <option value={targetMatch.id}>{targetMatch.time} — {targetMatch.home} vs {targetMatch.away}</option>
            )}
            {filteredMatches.map(m => (
              <option value={m.id} key={m.id}>
                {m.time} — {m.home} vs {m.away}
              </option>
            ))}
          </select>
        </div>

        {targetMatch && (
          <>
            <div className="selected-match-card">
              <span className="match-time-badge">{targetMatch.time}</span>
              <span className="match-teams-display">
                <b>{targetMatch.home}</b> <em style={{ margin: '0 6px', color: '#68786c' }}>vs</em> <b>{targetMatch.away}</b>
              </span>
            </div>

            <label>
              အကြေး (Rule) ရွေးပါ
              <div className="rule-pills">
                {targetMatch.rules.map(r => (
                  <button
                    key={r.id}
                    type="button"
                    className={`rule-pill ${draft.ruleId === r.id ? 'selected' : ''} ${r.status === 'closed' ? 'closed' : ''}`}
                    onClick={() => updateDraft({
                      ruleId: r.id,
                      selection: r.market === 'total' ? 'up' : bodyBaseSide(r),
                    })}
                  >
                    <span>{r.market === 'body' ? '⚽ BD' : '🎯 O/U'} <b>{r.code}</b>{r.market === 'body' && <> · {ruleBaseLabel(targetMatch, r)} အခြေခံ</>}</span>
                    {r.status === 'closed' && <small style={{ marginLeft: '4px', color: '#b23b36' }}>[ပိတ်]</small>}
                  </button>
                ))}
              </div>
            </label>

            {targetRule && (
              <label>
                ရွေးချယ်မှု (Selection)
                <div className="selection-buttons">
                  {targetRule.market === 'body' ? (
                    <>
                      <button
                        type="button"
                        className={`select-btn ${draft.selection === 'home' ? 'selected' : ''}`}
                        onClick={() => updateDraft({ selection: 'home' })}
                      >
                        <span className="team-role">အိမ်ရှင် (ဘယ်)</span>
                        <span className="team-name">{targetMatch.home}</span>
                      </button>
                      <button
                        type="button"
                        className={`select-btn ${draft.selection === 'away' ? 'selected' : ''}`}
                        onClick={() => updateDraft({ selection: 'away' })}
                      >
                        <span className="team-role">အဝေးကွင်း (ညာ)</span>
                        <span className="team-name">{targetMatch.away}</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`select-btn ${draft.selection === 'up' ? 'selected' : ''}`}
                        onClick={() => updateDraft({ selection: 'up' })}
                      >
                        <span className="team-role">ဂိုးပေါင်း</span>
                        <span className="team-name">⬆️ Over (အထက်)</span>
                      </button>
                      <button
                        type="button"
                        className={`select-btn ${draft.selection === 'down' ? 'selected' : ''}`}
                        onClick={() => updateDraft({ selection: 'down' })}
                      >
                        <span className="team-role">ဂိုးပေါင်း</span>
                        <span className="team-name">⬇️ Under (အောက်)</span>
                      </button>
                    </>
                  )}
                </div>
              </label>
            )}

            {targetRule?.status === 'closed' && (
              <div className="late-entry-box">
                <div className="late-entry-title">⚠️ Late Entry သတိပေးချက်</div>
                <p style={{ margin: '3px 0 8px', fontSize: '11px', color: '#773531' }}>
                  ဤ rule သည် {targetRule.closedAt ? new Date(targetRule.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'ယခင်'} တွင် ပိတ်ထားပြီးဖြစ်သည်။ အရင်လက်ခံထားသော စာရင်းဖြစ်ပါက အချက်အလက်ဖြည့်ပါ။
                </p>
                <label style={{ fontSize: '12px', marginTop: '6px' }}>
                  လက်ခံရရှိချိန် (Received Time)
                  <input
                    type="datetime-local"
                    value={draft.lateReceivedAt}
                    onChange={e => updateDraft({ lateReceivedAt: e.target.value })}
                  />
                </label>
                <label style={{ fontSize: '12px', marginTop: '6px' }}>
                  နောက်ကျရသည့် အကြောင်းရင်း
                  <input
                    value={draft.lateReason}
                    onChange={e => updateDraft({ lateReason: e.target.value })}
                    placeholder="ဥပမာ: ဖုန်းလိုင်းမမိ၍ နောက်ကျမှ သွင်းခြင်း"
                  />
                </label>
              </div>
            )}
          </>
        )}

        <label>
          မှတ်ချက် / အသင်းအမည်
          <input
            value={draft.note}
            onChange={e => updateDraft({ note: e.target.value })}
            placeholder="ဥပမာ: ဦးအောင်, ဖုန်းနံပါတ် သို့မဟုတ် Team name"
          />
        </label>

        <label>
          ထိုးငွေ (Ks)
          <div className="amount-wrap">
            <input
              type="number"
              min="1"
              value={draft.amount}
              onChange={e => updateDraft({ amount: e.target.value })}
              placeholder="ဥပမာ 50000"
            />
            {Number(draft.amount) > 0 && (
              <span className="amount-preview">{money(Number(draft.amount))} Ks</span>
            )}
          </div>
          <div className="quick-stakes">
            {[5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000].map(amt => (
              <button
                key={amt}
                type="button"
                className="stake-chip"
                onClick={() => updateDraft({ amount: String(amt) })}
              >
                {money(amt)}
              </button>
            ))}
            <button
              type="button"
              className="stake-chip clear"
              onClick={() => updateDraft({ amount: '' })}
            >
              ✕ ရှင်းမည်
            </button>
          </div>
        </label>
      </>
    );
  };
  const settlements = useMemo(() => {
    if (!store) return [] as Settlement[];
    const matchById = new Map(matches.map(m => [m.id, m]));
    return sortBets(bets).map(b => {
      const m = matchById.get(b.matchId);
      const r = b.ruleSnapshot ?? m?.rules.find(x => x.id === b.ruleId);
      return m && r ? settle(b, m, r) : null;
    }).filter(Boolean) as Settlement[];
  }, [store, bets, matches]);
  const activeCommission = store ? getChannelSettings(store, activeBookmaker) : fallbackSummarySettings();
  const currentView = store?.settings.view ?? 'dai';
  const daySettlements = useMemo(
    () => settlements.filter(x => x.bet.date === activeDate && x.bet.bookmaker === activeBookmaker),
    [settlements, activeDate, activeBookmaker],
  );
  const reportSettlements = useMemo(
    () => sortSettlements(daySettlements, reportSortMode),
    [daySettlements, reportSortMode],
  );
  const reportTotals = useMemo(
    () => computeReportTotals(daySettlements, activeCommission, currentView),
    [daySettlements, activeCommission, currentView],
  );
  const { betAmount: totalBetAmount, grossWin, grossLoss, winCom, loseCom, netWin, netLoss, columnTotal, commissionEffect, total, commissionRate } = reportTotals;
  const effectiveAnalyticsView = analyticsView ?? currentView;
  const analyticsData = useMemo(() => {
    if (!store || page !== 'analytics') return null;
    const resolveMatchKey = buildMatchKeyResolver(matches);
    const activeChannelIds = new Set(analyticsChannelFilter ?? enabledChannels.map(c => c.id));

    const dateAndChannelSettlements = settlements.filter(s => {
      if (!activeChannelIds.has(s.bet.bookmaker)) return false;
      if (analyticsDateMode === 'day') return s.bet.date === activeDate;
      if (analyticsDateMode === 'range') {
        const from = analyticsFrom <= analyticsTo ? analyticsFrom : analyticsTo;
        const to = analyticsFrom <= analyticsTo ? analyticsTo : analyticsFrom;
        return s.bet.date >= from && s.bet.date <= to;
      }
      return true;
    });

    const matchOptionMap = new Map<string, {
      key: string; date: string; time: string; home: string; away: string;
      apiLeague?: string; resultText: string; betsCount: number; stake: number; channels: Set<string>;
    }>();
    for (const s of dateAndChannelSettlements) {
      const key = resolveMatchKey(s.match);
      const existing = matchOptionMap.get(key);
      const resultText = s.match.postponed ? 'P:P'
        : s.match.homeScore !== null && s.match.awayScore !== null ? `${s.match.homeScore}:${s.match.awayScore}` : 'Pending';
      if (existing) {
        existing.betsCount += 1;
        existing.stake += s.bet.amount;
        existing.channels.add(s.bet.bookmaker);
        if (existing.resultText === 'Pending' && resultText !== 'Pending') existing.resultText = resultText;
        if (!existing.apiLeague && s.match.apiLeague) existing.apiLeague = s.match.apiLeague;
      } else {
        matchOptionMap.set(key, {
          key, date: s.match.date, time: s.match.time, home: s.match.home, away: s.match.away,
          apiLeague: s.match.apiLeague, resultText, betsCount: 1, stake: s.bet.amount, channels: new Set([s.bet.bookmaker]),
        });
      }
    }
    const matchOptions = [...matchOptionMap.values()].sort((a, b) =>
      a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.home.localeCompare(b.home)
    );

    const effectiveMatchKey = analyticsMatchKey !== 'all' && matchOptionMap.has(analyticsMatchKey) ? analyticsMatchKey : 'all';
    const filteredSettlements = effectiveMatchKey === 'all'
      ? dateAndChannelSettlements
      : dateAndChannelSettlements.filter(s => resolveMatchKey(s.match) === effectiveMatchKey);

    const channelRows = channels
      .filter(ch => activeChannelIds.has(ch.id))
      .map(ch => {
        const items = filteredSettlements.filter(s => s.bet.bookmaker === ch.id);
        const settings = getChannelSettings(store, ch.id);
        const chTotals = computeReportTotals(items, settings, effectiveAnalyticsView);
        const settledCount = items.filter(s => s.label !== 'Pending').length;
        return { channel: ch, settings, items, totals: chTotals, settledCount, pendingCount: items.length - settledCount };
      });

    const overallTotals = mergeReportTotals(channelRows.map(r => r.totals));
    const settledCount = filteredSettlements.filter(s => s.label !== 'Pending').length;
    const pendingCount = filteredSettlements.length - settledCount;

    const matchMap = new Map<string, {
      key: string; date: string; time: string; home: string; away: string;
      apiLeague?: string; resultText: string; settlements: Settlement[]; channels: Set<string>;
      bdHomeStake: number; bdAwayStake: number; ouUpStake: number; ouDownStake: number;
      settledCount: number; pendingCount: number;
    }>();

    for (const s of filteredSettlements) {
      const key = resolveMatchKey(s.match);
      let entry = matchMap.get(key);
      if (!entry) {
        const resultText = s.match.postponed ? 'P:P'
          : s.match.homeScore !== null && s.match.awayScore !== null ? `${s.match.homeScore}:${s.match.awayScore}` : 'Pending';
        entry = {
          key, date: s.match.date, time: s.match.time, home: s.match.home, away: s.match.away,
          apiLeague: s.match.apiLeague, resultText, settlements: [], channels: new Set(),
          bdHomeStake: 0, bdAwayStake: 0, ouUpStake: 0, ouDownStake: 0, settledCount: 0, pendingCount: 0,
        };
        matchMap.set(key, entry);
      }
      entry.settlements.push(s);
      entry.channels.add(s.bet.bookmaker);
      if (s.rule.market === 'body') {
        if (s.bet.selection === 'home') entry.bdHomeStake += s.bet.amount;
        else entry.bdAwayStake += s.bet.amount;
      } else {
        if (s.bet.selection === 'up') entry.ouUpStake += s.bet.amount;
        else entry.ouDownStake += s.bet.amount;
      }
      if (s.label === 'Pending') entry.pendingCount += 1;
      else entry.settledCount += 1;
    }

    const matchRows = [...matchMap.values()].map(entry => {
      const perChannel = [...entry.channels].map(chId => {
        const chItems = entry.settlements.filter(s => s.bet.bookmaker === chId);
        return computeReportTotals(chItems, getChannelSettings(store, chId), effectiveAnalyticsView);
      });
      return { ...entry, totals: mergeReportTotals(perChannel) };
    }).sort((a, b) => b.totals.betAmount - a.totals.betAmount || a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

    return { activeChannelIds, matchOptions, effectiveMatchKey, filteredSettlements, channelRows, overallTotals, settledCount, pendingCount, matchRows };
  }, [page, store, matches, settlements, channels, enabledChannels, analyticsChannelFilter, analyticsDateMode, analyticsFrom, analyticsTo, activeDate, analyticsMatchKey, effectiveAnalyticsView]);
  const flash = (message: string) => { setNotice(message); setTimeout(() => setNotice(''), 3500); };
  const stopVoiceOutput = () => {
    voiceRunRef.current += 1;
    window.speechSynthesis?.cancel();
    try { activeVoiceSourceRef.current?.stop(); } catch { /* already stopped */ }
    activeVoiceAudioFinishRef.current?.();
    activeVoiceAudioFinishRef.current = null;
    activeVoiceSourceRef.current = null;
  };
  const speakPart = (text: string, run: number) => new Promise<void>(resolve => {
    if (!text || run !== voiceRunRef.current || !('speechSynthesis' in window)) return resolve();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = store?.settings.voiceConfirmation.rate ?? 1.35;
    utterance.lang = 'en-US';
    const englishVoice = window.speechSynthesis.getVoices().find(voice => voice.lang.toLowerCase().startsWith('en'));
    if (englishVoice) utterance.voice = englishVoice;
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    window.speechSynthesis.speak(utterance);
  });
  const playRecordedClip = async (load: () => Promise<Uint8Array | null>, run: number) => {
    if (run !== voiceRunRef.current) return false;
    try {
      const bytes = await load();
      if (!bytes?.length || run !== voiceRunRef.current) return false;
      const encoded = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(encoded).set(bytes);
      const context = voiceAudioContextRef.current ?? new AudioContext();
      voiceAudioContextRef.current = context;
      if (context.state === 'suspended') await context.resume();
      const audio = await context.decodeAudioData(encoded);
      if (run !== voiceRunRef.current) return false;

      // Find speech in 10 ms windows and skip the quiet lead-in/tail. A small
      // padding keeps consonants natural while removing the long recording gap.
      const windowFrames = Math.max(32, Math.round(audio.sampleRate * 0.01));
      const windows = Math.ceil(audio.length / windowFrames);
      const levels = new Float32Array(windows);
      let peak = 0;
      for (let index = 0; index < windows; index += 1) {
        const from = index * windowFrames;
        const to = Math.min(audio.length, from + windowFrames);
        let squares = 0;
        let samples = 0;
        for (let channel = 0; channel < audio.numberOfChannels; channel += 1) {
          const data = audio.getChannelData(channel);
          for (let frame = from; frame < to; frame += 1) { squares += data[frame] * data[frame]; samples += 1; }
        }
        levels[index] = samples ? Math.sqrt(squares / samples) : 0;
        peak = Math.max(peak, levels[index]);
      }
      const threshold = Math.max(0.006, peak * 0.08);
      let first = 0;
      let last = windows - 1;
      while (first < windows && levels[first] < threshold) first += 1;
      while (last > first && levels[last] < threshold) last -= 1;
      const startFrame = first >= windows ? 0 : Math.max(0, first * windowFrames - Math.round(audio.sampleRate * 0.03));
      const endFrame = first >= windows ? audio.length : Math.min(audio.length, (last + 1) * windowFrames + Math.round(audio.sampleRate * 0.04));
      const offset = startFrame / audio.sampleRate;
      const duration = Math.max(0.05, (endFrame - startFrame) / audio.sampleRate);

      await new Promise<void>(resolve => {
        const source = context.createBufferSource();
        let settled = false;
        const finish = () => { if (!settled) { settled = true; resolve(); } };
        source.buffer = audio;
        source.playbackRate.value = store?.settings.voiceConfirmation.rate ?? 1.35;
        source.connect(context.destination);
        activeVoiceSourceRef.current = source;
        activeVoiceAudioFinishRef.current = finish;
        source.onended = finish;
        source.start(0, offset, duration);
      });
      return true;
    } catch {
      return false;
    } finally {
      activeVoiceSourceRef.current = null;
      activeVoiceAudioFinishRef.current = null;
    }
  };
  const playRecordedTeamName = (team: Team, run: number) => team.hasVoiceClip
    ? playRecordedClip(() => window.footballPos.teamVoice.load(team.id), run)
    : Promise.resolve(false);
  const playCommonVoice = async (key: CommonVoiceKey, fallback: string, run: number) => {
    const hasClip = store?.settings.voiceConfirmation.commonClips.includes(key) ?? false;
    if (hasClip && await playRecordedClip(() => window.footballPos.commonVoice.load(key), run)) return;
    await speakPart(fallback, run);
  };
  const playTeamName = async (teamName: string, run: number) => {
    const team = teams.find(item => item.name === teamName);
    if (!team || run !== voiceRunRef.current) return false;
    if (await playRecordedTeamName(team, run)) return true;
    if (team.voiceName?.trim()) { await speakPart(team.voiceName.trim(), run); return true; }
    return false;
  };
  const voiceGap = (run: number) => new Promise<void>(resolve => window.setTimeout(() => resolve(), run === voiceRunRef.current ? 80 : 0));
  const shortVoiceGap = (run: number) => new Promise<void>(resolve => window.setTimeout(() => resolve(), run === voiceRunRef.current ? 45 : 0));
  const amountVoiceParts = (amount: number): { digits: CommonVoiceKey[]; unit?: CommonVoiceKey } => {
    const rounded = Math.round(Math.abs(amount));
    const units: { key: CommonVoiceKey; value: number }[] = [{ key: 'm', value: 1_000_000 }, { key: 'l', value: 100_000 }, { key: 'w', value: 10_000 }, { key: 'k', value: 1_000 }];
    const unit = units.find(item => rounded >= item.value && rounded % item.value === 0);
    const value = unit ? rounded / unit.value : rounded;
    return { digits: String(value).split('').filter(digit => /\d/.test(digit)) as CommonVoiceKey[], unit: unit?.key };
  };
  const playAmount = async (amount: number, run: number) => {
    const parts = amountVoiceParts(amount);
    for (const digit of parts.digits) {
      await playCommonVoice(digit, digit, run);
      if (run !== voiceRunRef.current) return;
      await shortVoiceGap(run);
    }
    if (parts.unit) await playCommonVoice(parts.unit, parts.unit.toUpperCase(), run);
  };
  const testCommonVoice = async () => {
    if (!store?.settings.voiceConfirmation.enabled) return;
    stopVoiceOutput();
    const run = voiceRunRef.current;
    await playCommonVoice('body', 'Body', run);
    await voiceGap(run);
    await playAmount(250_000, run);
  };
  const speakBetConfirmation = async (match: Match, rule: Rule, selection: Selection, amount: number, quickEntryTeam?: string) => {
    if (!store?.settings.voiceConfirmation.enabled) return;
    stopVoiceOutput();
    const run = voiceRunRef.current;
    let saidTeam = false;
    if (rule.market === 'body') saidTeam = await playTeamName(selection === 'home' ? match.home : match.away, run);
    else if (quickEntryTeam) saidTeam = await playTeamName(quickEntryTeam, run);
    else {
      const saidHome = await playTeamName(match.home, run);
      if (saidHome) await voiceGap(run);
      const saidAway = await playTeamName(match.away, run);
      saidTeam = saidHome || saidAway;
    }
    if (run !== voiceRunRef.current) return;
    if (saidTeam) await voiceGap(run);
    const action: CommonVoiceKey = rule.market === 'body' ? 'body' : selection === 'up' ? 'over' : 'down';
    await playCommonVoice(action, action === 'body' ? 'Body' : action === 'over' ? 'Over' : 'Down', run);
    if (run !== voiceRunRef.current) return;
    await voiceGap(run);
    await playAmount(amount, run);
  };
  const askConfirm = (message: string) => new Promise<boolean>(resolve => setConfirmation({ message, resolve }));
  const closeConfirm = (confirmed: boolean) => { confirmation?.resolve(confirmed); setConfirmation(null); };
  const updateBookmakerSettings = (next: Partial<BookmakerSettings>) => {
    if (!store) return;
    void save({ ...store, settings: { ...store.settings, bookmakerSettings: { ...store.settings.bookmakerSettings, [activeBookmaker]: { ...activeCommission, ...next } } } });
  };
  const renameChannel = async (channel: Channel, value: string) => {
    if (!store) return;
    const name = value.trim();
    if (!name) return flash('Channel name အလွတ်ထား၍မရပါ။');
    if (channels.some(item => item.id !== channel.id && item.name.toLowerCase() === name.toLowerCase())) return flash(`“${name}” channel name ရှိပြီးသားဖြစ်သည်။`);
    if (name === channel.name) return;
    await save({ ...store, settings: { ...store.settings, channels: channels.map(item => item.id === channel.id ? { ...item, name } : item) } });
    flash(`${channel.name} ကို ${name} အဖြစ်ပြောင်းပြီးပါပြီ။`);
  };
  const toggleChannel = async (channel: Channel) => {
    if (!store || channel.id === activeBookmaker) return flash('လက်ရှိအသုံးပြုနေသော channel ကို disable မလုပ်မီ အခြား channel ရွေးပါ။');
    if (channel.enabled && enabledChannels.length <= 1) return flash('အနည်းဆုံး channel တစ်ခု ဖွင့်ထားရပါမည်။');
    await save({ ...store, settings: { ...store.settings, channels: channels.map(item => item.id === channel.id ? { ...item, enabled: !item.enabled } : item) } });
    flash(`${channel.name} ကို ${channel.enabled ? 'ပိတ်' : 'ဖွင့်'}ပြီးပါပြီ။ Data များမပျက်ပါ။`);
  };
  const addChannel = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!store) return;
    const name = newChannelName.trim();
    if (!name) return flash('Channel name ထည့်ပါ။');
    if (channels.some(channel => channel.name.toLowerCase() === name.toLowerCase())) return flash(`“${name}” channel ရှိပြီးသားဖြစ်သည်။`);
    const id = `channel-${uid()}`;
    const baseSettings = newChannelMode === 'direct'
      ? { ...(store.settings.bookmakerSettings.viber ?? { mode: 'direct' as const, playerWinDeduction: 3, playerLossRebate: 2, winTaxRate: 0, turnoverCommissionRate: 0 }), mode: 'direct' as const }
      : { ...(store.settings.bookmakerSettings.messenger ?? fallbackSummarySettings()), mode: 'summary' as const };
    await save({ ...store, settings: { ...store.settings, channels: [...channels, { id, name, enabled: true }], bookmakerSettings: { ...store.settings.bookmakerSettings, [id]: baseSettings } } });
    setNewChannelName('');
    setActiveBookmaker(id);
    flash(`${name} ကို ${newChannelMode === 'direct' ? 'Direct' : 'Summary (Messenger)'} commission rule ဖြင့် ထည့်ပြီးပါပြီ။`);
  };
  const resetMatchForm = () => { setEditingMatchId(null); setQuickRuleCandidates(null); setMatchFormModalOpen(false); setMatchForm({ time: '19:00', nextDay: false, home: '', away: '', rules: [defaultRule('body'), defaultRule('total')] }); };
  const addMatch = async (e: React.FormEvent) => { e.preventDefault(); if (!store || !matchForm.home.trim() || !matchForm.away.trim()) return flash('အသင်းနှစ်သင်းလုံး ထည့်ပါ။'); const unconfirmed = findUnconfirmedCustomRule(matchForm.rules, store.settings.customRuleAliases); if (unconfirmed) return flash(`Rule “${unconfirmed.code || '—'}” ကို Auto-Calculate မသိရှိပါ — Line နှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို စစ်ဆေးအတည်ပြုပါ။`); const previous = editingMatchId ? matches.find(x => x.id === editingMatchId) : undefined; if (!previous) { const duplicate = findSameMatchInChannel(dayMatches, matchForm.home, matchForm.away); if (duplicate) return flash(`“${duplicate.home} vs ${duplicate.away}” ပွဲသည် ယနေ့စာရင်းတွင် ရှိပြီးသားဖြစ်သည်။`); } const history = previous?.rules.filter(rule => rule.status === 'closed') ?? []; const provisionalIds = new Set(previous?.rules.filter(rule => rule.provisional).map(rule => rule.id) ?? []); const finalizedRules = previous ? matchForm.rules.map(rule => provisionalIds.has(rule.id) ? { ...rule, provisional: false } : rule) : matchForm.rules; const nextDayKickoff = matchForm.nextDay || matchForm.time < '06:00'; const updated: Match = { id: previous?.id || uid(), time: matchForm.time, rules: previous ? [...history, ...finalizedRules] : matchForm.rules, date: activeDate, bookmaker: previous?.bookmaker ?? activeBookmaker, home: matchForm.home.trim(), away: matchForm.away.trim(), homeScore: previous?.homeScore ?? null, awayScore: previous?.awayScore ?? null, postponed: previous?.postponed ?? false, kickoffAt: kickoffIso(activeDate, matchForm.time, nextDayKickoff), apiFixtureId: previous?.apiFixtureId, apiHome: previous?.apiHome, apiAway: previous?.apiAway, apiSidesReversed: previous?.apiSidesReversed, apiStatus: previous?.apiStatus, apiLeague: previous?.apiLeague, resultSource: previous?.resultSource, resultCheckedAt: previous?.resultCheckedAt }; const provisionalBets = previous ? bets.filter(bet => bet.matchId === previous.id && provisionalIds.has(bet.ruleId)) : []; if (provisionalBets.length && !await askConfirm(`Temporary rule ဖြင့် ထိုးထားသော record ${provisionalBets.length} ခုကို ယခု actual rule ဖြင့် update လုပ်မလား?`)) return; const refreshedBets = previous ? bets.map(bet => { const newRule = updated.rules.find(rule => rule.id === bet.ruleId); return newRule && provisionalIds.has(bet.ruleId) ? { ...bet, ruleSnapshot: structuredClone(newRule) } : bet; }) : bets; await save({ ...store, matches: previous ? matches.map(x => x.id === previous.id ? updated : x) : [...matches, updated], bets: refreshedBets }); resetMatchForm(); flash(previous && provisionalBets.length ? `Actual rule ကိုအတည်ပြုပြီး record ${provisionalBets.length} ခုကို update လုပ်ပြီးပါပြီ။` : previous ? 'Active rule များကို ပြင်ပြီးပါပြီ။ ပိတ်ထားသော rule history မပြောင်းပါ။' : nextDayKickoff ? `Match ကို ${nextDate(activeDate)} မနက်အစောပိုင်း kickoff အဖြစ် သိမ်းပြီးပါပြီ။` : 'Match နှင့် temporary default rule များကို သိမ်းပြီးပါပြီ။'); };
  const effectiveBulkTargets = useMemo(
    () => (bulkTargetChannels ?? [activeBookmaker]).filter(id => enabledChannels.some(c => c.id === id)),
    [bulkTargetChannels, activeBookmaker, enabledChannels]
  );
  const ensureTeamsInChannel = async (allTeamsList: Team[], sourceTeams: Team[], destinationId: Bookmaker) => {
    let nextTeams = [...allTeamsList];
    const destinationTeams = () => nextTeams.filter(team => team.bookmaker === destinationId);
    const usedCodes = new Set(destinationTeams().map(team => team.code.toLowerCase()));
    const nameMap = new Map<string, string>();
    let created = 0; let updated = 0; let copiedVoices = 0;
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
        nextTarget = { ...nextTarget, hasVoiceClip: true }; changed = true; copiedVoices += 1;
      }
      if (changed) { nextTeams = nextTeams.map(team => team.id === nextTarget.id ? nextTarget : team); updated += 1; }
    }
    return { nextTeams, created, updated, copiedVoices, nameMap };
  };
  const parseBulkMatches = () => {
    setBulkError(''); setBulkPreview(null);
    try {
      const input: unknown = JSON.parse(bulkJson);
      if (!Array.isArray(input) || input.length === 0) throw new Error('JSON သည် match object များပါသော array ဖြစ်ရမည်။');
      if (input.length > 100) throw new Error('တစ်ကြိမ်လျှင် match 100 ပွဲအထိသာ ထည့်နိုင်ပါသည်။');
      const rows: BulkMatchRow[] = input.map((value, index) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Row ${index + 1}: object မဟုတ်ပါ။`);
        const item = value as Record<string, unknown>;
        if (typeof item.nextDay !== 'boolean') throw new Error(`Row ${index + 1}: nextDay ကို true သို့မဟုတ် false ထည့်ပါ။`);
        if (typeof item.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) throw new Error(`Row ${index + 1}: time ကို HH:mm ဖြင့်ထည့်ပါ။`);
        if (!Array.isArray(item.teams) || item.teams.length !== 2 || item.teams.some(team => typeof team !== 'string' || !team.trim())) throw new Error(`Row ${index + 1}: teams တွင် အသင်းနှစ်သင်း အတိအကျလိုအပ်ပါသည်။`);
        const left = String(item.teams[0]).trim(); const right = String(item.teams[1]).trim();
        if (left === right) throw new Error(`Row ${index + 1}: ဘယ်/ညာအသင်း တူနေပါသည်။`);
        const bd = typeof item.bd === 'string' && item.bd.trim() ? item.bd.trim().toUpperCase() : undefined;
        const ou = typeof item.ou === 'string' && item.ou.trim() ? item.ou.trim().toUpperCase() : undefined;
        if (!bd && !ou) throw new Error(`Row ${index + 1}: bd သို့မဟုတ် ou အနည်းဆုံးတစ်ခု လိုအပ်ပါသည်။`);
        if (bd && !parseMyanmarOdds(bd, store?.settings.customRuleAliases)) throw new Error(`Row ${index + 1}: BD rule “${bd}” ကို နားမလည်ပါ။`);
        if (ou && !parseMyanmarOdds(ou, store?.settings.customRuleAliases)) throw new Error(`Row ${index + 1}: O/U rule “${ou}” ကို နားမလည်ပါ။`);
        return { nextDay: item.nextDay, time: item.time, teams: [left, right], bd, ou };
      });
      const rowKeys = new Set<string>();
      rows.forEach((row, index) => {
        const key = `${row.nextDay}:${row.time}:${row.teams[0]}:${row.teams[1]}`.toLowerCase();
        if (rowKeys.has(key)) throw new Error(`Row ${index + 1}: JSON ထဲတွင် match ထပ်နေပါသည်။`);
        rowKeys.add(key);
      });
      const missingCodes: Record<string, string> = {};
      [...new Set(rows.flatMap(row => row.teams))]
        .filter(name => !teams.some(team => normalizeTeamName(team.name) === normalizeTeamName(name)))
        .forEach(name => {
          const fromOther = allTeams.find(team => normalizeTeamName(team.name) === normalizeTeamName(name));
          missingCodes[name] = fromOther?.code ?? '';
        });
      setBulkTargetChannels(current => current ?? [activeBookmaker]);
      setBulkPreview({ rows, missingCodes });
    } catch (error) { setBulkError(error instanceof Error ? error.message : 'JSON ကိုဖတ်မရပါ။'); }
  };
  const saveBulkMatches = async () => {
    if (!store || !bulkPreview) return;
    if (!effectiveBulkTargets.length) return setBulkError('ထည့်သွင်းမည့် Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');
    const entries = Object.entries(bulkPreview.missingCodes);
    const normalizedCodes = entries.map(([name, code]) => [name, code.trim().toLowerCase().replace(/\s+/g, '')] as const);
    const invalid = normalizedCodes.find(([, code]) => !/^[a-z0-9]+$/.test(code));
    if (invalid) return setBulkError(`${invalid[0]} အတွက် English letter/number short code ထည့်ပါ။`);
    const codeMap = new Map<string, string[]>();
    teams.forEach(team => {
      const code = team.code.trim().toLowerCase().replace(/\s+/g, '');
      if (!codeMap.has(code)) codeMap.set(code, []);
      codeMap.get(code)!.push(`${team.name} (ရှိပြီးသား)`);
    });
    normalizedCodes.forEach(([name, code]) => {
      if (!codeMap.has(code)) codeMap.set(code, []);
      codeMap.get(code)!.push(name);
    });
    const duplicateEntries: string[] = [];
    for (const [code, names] of codeMap.entries()) {
      if (names.length > 1 && normalizedCodes.some(([, c]) => c === code)) {
        duplicateEntries.push(`“${code}” (${names.join(', ')})`);
      }
    }
    if (duplicateEntries.length > 0) return setBulkError(`Short code ထပ်နေပါသည်: ${duplicateEntries.join(' · ')}။ မတူသော code များသုံးပါ။`);

    const activeNewTeams: Team[] = normalizedCodes.map(([name, code]) => {
      const donor = allTeams.find(team => normalizeTeamName(team.name) === normalizeTeamName(name));
      return {
        id: uid(),
        bookmaker: activeBookmaker,
        name,
        code,
        ...(donor?.voiceName ? { voiceName: donor.voiceName } : {}),
        ...(donor?.apiTeamId ? { apiTeamId: donor.apiTeamId } : {}),
        ...(donor?.apiName ? { apiName: donor.apiName } : {}),
      };
    });
    const referencedNames = new Set(bulkPreview.rows.flatMap(row => row.teams.map(normalizeTeamName)));
    const sourcePool = [...teams, ...activeNewTeams].filter(team => referencedNames.has(normalizeTeamName(team.name)));

    let workingTeams = [...allTeams];
    let workingMatches = [...matches];
    let totalCreatedMatches = 0;
    let totalNewTeams = 0;
    let skippedExisting = 0;

    for (const destId of effectiveBulkTargets) {
      let nameMap = new Map<string, string>();
      if (destId === activeBookmaker) {
        if (activeNewTeams.length) {
          for (const nt of activeNewTeams) {
            const donor = allTeams.find(team => team.hasVoiceClip && normalizeTeamName(team.name) === normalizeTeamName(nt.name));
            if (donor && await window.footballPos.teamVoice.copy(donor.id, nt.id)) nt.hasVoiceClip = true;
          }
          workingTeams = [...workingTeams, ...activeNewTeams];
          totalNewTeams += activeNewTeams.length;
        }
      } else {
        const res = await ensureTeamsInChannel(workingTeams, sourcePool, destId);
        workingTeams = res.nextTeams;
        nameMap = res.nameMap;
        totalNewTeams += res.created;
      }

      const destDayMatches = workingMatches.filter(m => m.date === activeDate && m.bookmaker === destId);
      for (const row of bulkPreview.rows) {
        const homeName = nameMap.get(normalizeTeamName(row.teams[0])) ?? row.teams[0];
        const awayName = nameMap.get(normalizeTeamName(row.teams[1])) ?? row.teams[1];
        const kickoff = kickoffIso(activeDate, row.time, row.nextDay);
        const alreadyExists = Boolean(findSameMatchInChannel(destDayMatches, homeName, awayName));
        if (alreadyExists) { skippedExisting += 1; continue; }
        const created: Match = {
          id: uid(),
          date: activeDate,
          bookmaker: destId,
          time: row.time,
          home: homeName,
          away: awayName,
          homeScore: null,
          awayScore: null,
          postponed: false,
          kickoffAt: kickoff,
          rules: [...(row.bd ? [ruleFromCode('body', row.bd, store.settings.customRuleAliases)] : []), ...(row.ou ? [ruleFromCode('total', row.ou, store.settings.customRuleAliases)] : [])],
        };
        workingMatches.push(created);
        destDayMatches.push(created);
        totalCreatedMatches += 1;
      }
    }

    if (totalCreatedMatches === 0 && totalNewTeams === 0) {
      return setBulkError('ရွေးထားသော Channel များတွင် ဤ Match များ အားလုံး ရှိပြီးသားဖြစ်သည်။');
    }
    await save({ ...store, teams: workingTeams, matches: workingMatches });
    setBulkPreview(null); setBulkJson(''); setBulkOpen(false); setBulkModalOpen(false); setBulkError('');
    flash(`Channel ${effectiveBulkTargets.length} ခုသို့ Match ${totalCreatedMatches} ပွဲ${totalNewTeams ? ` · Team အသစ် ${totalNewTeams} သင်း` : ''}${skippedExisting ? ` (ရှိပြီးသား ${skippedExisting} ပွဲ ကျော်ခဲ့သည်)` : ''} ထည့်ပြီးပါပြီ။`);
  };
  const openCloneModal = () => {
    setCloneTargets(otherChannels.map(channel => channel.id));
    setCloneSyncTeams(true);
    setCloneBackfillApi(true);
    setCloneModalOpen(true);
  };
  const cloneMatchesToChannels = async () => {
    if (!store || cloneBusy) return;
    const targetIds = cloneTargets.filter(id => otherChannels.some(channel => channel.id === id));
    if (!targetIds.length) return flash('ကူးထည့်မည့် Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');
    if (!dayMatches.length) return flash(`${activeDate} အတွက် ကူးရန် Match မရှိပါ။`);
    setCloneBusy(true);
    try {
      let workingTeams = [...allTeams];
      let workingMatches = [...matches];
      const referencedNames = new Set(dayMatches.flatMap(match => [normalizeTeamName(match.home), normalizeTeamName(match.away)]));
      const sourceTeams = teams.filter(team => referencedNames.has(normalizeTeamName(team.name)));
      const now = new Date().toISOString();
      let createdMatchCount = 0; let updatedApiCount = 0; let createdTeamCount = 0; let copiedVoiceCount = 0;

      for (const destId of targetIds) {
        let nameMap = new Map<string, string>();
        if (cloneSyncTeams && sourceTeams.length > 0) {
          const teamResult = await ensureTeamsInChannel(workingTeams, sourceTeams, destId);
          workingTeams = teamResult.nextTeams;
          nameMap = teamResult.nameMap;
          createdTeamCount += teamResult.created;
          copiedVoiceCount += teamResult.copiedVoices;
        }
        const destDayMatches = workingMatches.filter(match => match.date === activeDate && match.bookmaker === destId);
        const usedFixtureIds = new Set(destDayMatches.filter(match => match.apiFixtureId).map(match => match.apiFixtureId as number));

        for (const source of dayMatches) {
          const destHome = nameMap.get(normalizeTeamName(source.home)) ?? source.home;
          const destAway = nameMap.get(normalizeTeamName(source.away)) ?? source.away;
          const existing = findSameMatchInChannel(destDayMatches, destHome, destAway, source.apiFixtureId);

          if (!existing) {
            const activeRules = source.rules.filter(rule => rule.status !== 'closed');
            const rulesToClone = (activeRules.length ? activeRules : source.rules.slice(-2)).map(rule => ({
              ...structuredClone(rule),
              id: uid(),
              sourceId: undefined,
              status: 'active' as const,
              effectiveAt: now,
              closedAt: undefined,
            }));
            const canUseApi = Boolean(source.apiFixtureId && !usedFixtureIds.has(source.apiFixtureId));
            if (canUseApi && source.apiFixtureId) usedFixtureIds.add(source.apiFixtureId);
            const clonedMatch: Match = {
              id: uid(),
              date: activeDate,
              bookmaker: destId,
              time: source.time,
              home: destHome,
              away: destAway,
              homeScore: source.homeScore,
              awayScore: source.awayScore,
              postponed: source.postponed,
              kickoffAt: source.kickoffAt,
              rules: rulesToClone,
              ...(canUseApi ? {
                apiFixtureId: source.apiFixtureId,
                apiHome: source.apiHome,
                apiAway: source.apiAway,
                apiSidesReversed: source.apiSidesReversed,
                apiStatus: source.apiStatus,
                apiLeague: source.apiLeague,
                resultSource: source.resultSource,
                resultCheckedAt: source.resultCheckedAt,
              } : {}),
            };
            workingMatches.push(clonedMatch);
            destDayMatches.push(clonedMatch);
            createdMatchCount += 1;
          } else if (cloneBackfillApi && source.apiFixtureId) {
            const conflictWithOther = existing.apiFixtureId !== source.apiFixtureId && usedFixtureIds.has(source.apiFixtureId);
            if (conflictWithOther) continue;
            const sidesSwapped = normalizeTeamName(existing.home) === normalizeTeamName(destAway)
              && normalizeTeamName(existing.away) === normalizeTeamName(destHome);
            const expectedReversed = sidesSwapped ? !Boolean(source.apiSidesReversed) : Boolean(source.apiSidesReversed);
            const needsSync = !existing.apiFixtureId
              || (existing.apiFixtureId === source.apiFixtureId && (
                Boolean(existing.apiSidesReversed) !== expectedReversed
                || existing.time !== source.time
                || existing.kickoffAt !== source.kickoffAt
                || existing.apiStatus !== source.apiStatus
              ));
            if (!needsSync) continue;
            usedFixtureIds.add(source.apiFixtureId);
            const canSyncResult = (existing.homeScore === null && existing.awayScore === null && !existing.postponed)
              || existing.resultSource === 'api-football';
            const shouldCopyResult = canSyncResult && (source.postponed || (source.homeScore !== null && source.awayScore !== null));
            const nextHomeScore = sidesSwapped ? source.awayScore : source.homeScore;
            const nextAwayScore = sidesSwapped ? source.homeScore : source.awayScore;
            const updated: Match = {
              ...existing,
              time: source.time,
              kickoffAt: source.kickoffAt,
              apiFixtureId: source.apiFixtureId,
              apiHome: source.apiHome,
              apiAway: source.apiAway,
              apiSidesReversed: expectedReversed,
              apiStatus: source.apiStatus,
              apiLeague: source.apiLeague,
              ...(shouldCopyResult ? {
                homeScore: nextHomeScore,
                awayScore: nextAwayScore,
                postponed: source.postponed,
                resultSource: source.resultSource,
                resultCheckedAt: source.resultCheckedAt,
              } : {}),
            };
            workingMatches = workingMatches.map(match => match.id === existing.id ? updated : match);
            const dIdx = destDayMatches.findIndex(match => match.id === existing.id);
            if (dIdx !== -1) destDayMatches[dIdx] = updated;
            updatedApiCount += 1;
          }
        }
      }

      await save({ ...store, teams: workingTeams, matches: workingMatches });
      setCloneModalOpen(false);
      if (!createdMatchCount && !updatedApiCount && !createdTeamCount && !copiedVoiceCount) {
        flash('ရွေးထားသော Channel များတွင် ယနေ့ Match နှင့် API Link များ တူညီပြီးသားဖြစ်သည်။');
      } else {
        flash(`Channel ${targetIds.length} ခုသို့ Match ${createdMatchCount} ပွဲ${updatedApiCount ? ` · API Link ${updatedApiCount} ခု` : ''}${createdTeamCount ? ` · Team ${createdTeamCount} သင်း` : ''}${copiedVoiceCount ? ` · Voice ${copiedVoiceCount} ခု` : ''} ကူးပြီးပါပြီ။`);
      }
    } catch (error) {
      flash(error instanceof Error ? error.message : 'Match များကို မကူးနိုင်ပါ။');
    } finally {
      setCloneBusy(false);
    }
  };
  const saveResult = async (m: Match, homeScore: string, awayScore: string, postponed: boolean) => { if (!store) return; if (!postponed && (homeScore === '' || awayScore === '')) return flash('Result နှစ်ဖက်လုံး ထည့်ပါ၊ သို့မဟုတ် P:P ကိုရွေးပါ။'); const updated = { ...m, homeScore: postponed ? null : Number(homeScore), awayScore: postponed ? null : Number(awayScore), postponed, resultSource: 'manual' as const }; await save({ ...store, matches: matches.map(x => x.id === m.id ? updated : x) }); flash(postponed ? 'P:P / Refund အဖြစ်သိမ်းပြီးပါပြီ။' : 'Result သိမ်းပြီး settlement ကို update လုပ်ပြီးပါပြီ။'); };
  const resetBetForm = () => { setInsertAfterBetId(null); setBetForm({ matchId: '', ruleId: '', selection: 'home', note: '', amount: '', lateReceivedAt: '', lateReason: '' }); };
  const persistBetEntry = async (draft: typeof betForm, existingBetId?: string): Promise<boolean> => {
    const previousBet = existingBetId ? bets.find(bet => bet.id === existingBetId) : undefined;
    const targetMatch = dayMatches.find(x => x.id === draft.matchId) ?? matches.find(x => x.id === draft.matchId);
    const targetRule = targetMatch?.rules.find(x => x.id === draft.ruleId) ?? (previousBet?.ruleId === draft.ruleId ? previousBet.ruleSnapshot : undefined);
    if (!store || !targetMatch || !targetRule || Number(draft.amount) <= 0) {
      flash('Match, rule နှင့် လောင်းငွေကိုရွေးပါ။');
      return false;
    }
    let lateEntry = false;
    let lateReason = '';
    let placedAt = previousBet?.placedAt || new Date().toISOString();
    if (targetRule.status === 'closed') {
      if (!draft.lateReceivedAt) { flash('Late entry အတွက် လက်ခံရရှိချိန် (Received time) ထည့်ပါ။'); return false; }
      const received = new Date(draft.lateReceivedAt);
      if (Number.isNaN(received.valueOf()) || (targetRule.closedAt && received > new Date(targetRule.closedAt))) {
        flash('Received time သည် rule ပိတ်ချိန်မတိုင်မီ ဖြစ်ရမည်။');
        return false;
      }
      if (!draft.lateReason.trim()) { flash('Late entry ဖြစ်ရသည့် အကြောင်းရင်း ထည့်ပါ။'); return false; }
      lateEntry = true;
      lateReason = draft.lateReason.trim();
      placedAt = received.toISOString();
    }
    const isEditing = Boolean(existingBetId);
    const existingDayBets = sortBets(bets.filter(bet => bet.date === targetMatch.date && bet.bookmaker === targetMatch.bookmaker && bet.id !== existingBetId));
    const insertAt = !isEditing && insertAfterBetId ? Math.max(0, existingDayBets.findIndex(bet => bet.id === insertAfterBetId) + 1) : existingDayBets.length;
    const updated: Bet = {
      id: existingBetId || uid(),
      date: targetMatch.date,
      bookmaker: targetMatch.bookmaker,
      matchId: targetMatch.id,
      ruleId: targetRule.id,
      selection: draft.selection,
      note: draft.note.trim(),
      amount: Number(draft.amount),
      ruleSnapshot: structuredClone(targetRule),
      placedAt,
      lateEntry,
      lateReason,
      sortOrder: isEditing ? previousBet?.sortOrder : insertAt,
    };
    const reorderedDayBets = isEditing ? [] : existingDayBets.map((bet, index) => ({ ...bet, sortOrder: index >= insertAt ? index + 1 : index }));
    const nextBets = isEditing
      ? bets.map(x => x.id === existingBetId ? updated : x)
      : [...bets.filter(bet => bet.date !== targetMatch.date || bet.bookmaker !== targetMatch.bookmaker), ...reorderedDayBets, updated];
    await save({ ...store, bets: nextBets });
    void speakBetConfirmation(targetMatch, targetRule, draft.selection, Number(draft.amount));
    flash(isEditing ? 'လောင်းမှတ်တမ်း ပြင်ပြီးပါပြီ။' : lateEntry ? 'Late entry ကို rule အဟောင်းဖြင့် သိမ်းပြီးပါပြီ။' : 'လောင်းမှတ်တမ်း သိမ်းပြီးပါပြီ။');
    return true;
  };
  const addBet = async (e: React.FormEvent) => {
    e.preventDefault();
    const saved = await persistBetEntry(betForm);
    if (saved) resetBetForm();
  };
  const saveEditedBet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editBetDraft) return;
    const saved = await persistBetEntry(editBetDraft, editBetDraft.betId);
    if (saved) {
      setEditBetDraft(null);
      setEditMatchSearch('');
    }
  };
  const commitAiMatches = async (drafts: AiExtractedMatchDraft[], targetChannelIds: string[]) => {
    if (!store) return;
    const targets = targetChannelIds.filter(id => enabledChannels.some(c => c.id === id));
    if (!targets.length) throw new Error('Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');

    const activeUsedCodes = new Set(teams.map(t => t.code.toLowerCase()));
    const createdActiveTeams: Team[] = [];
    const ensureLocalTeam = (rawName: string): Team => {
      const cleanName = rawName.trim();
      const existing = [...teams, ...createdActiveTeams].find(t => normalizeTeamName(t.name) === normalizeTeamName(cleanName));
      if (existing) return existing;
      const donor = allTeams.find(t => normalizeTeamName(t.name) === normalizeTeamName(cleanName));
      const code = donor?.code && !activeUsedCodes.has(donor.code.toLowerCase())
        ? (() => { activeUsedCodes.add(donor.code.toLowerCase()); return donor.code.toLowerCase(); })()
        : suggestApiShortCode(cleanName, activeUsedCodes);
      const created: Team = {
        id: uid(),
        bookmaker: activeBookmaker,
        name: donor?.name ?? cleanName,
        code,
        voiceName: donor?.voiceName,
        hasVoiceClip: false,
        apiTeamId: donor?.apiTeamId,
        apiName: donor?.apiName,
      };
      createdActiveTeams.push(created);
      return created;
    };

    const resolvedDrafts = drafts.map(d => ({
      ...d,
      homeTeam: ensureLocalTeam(d.home),
      awayTeam: ensureLocalTeam(d.away),
    }));

    let workingTeams = [...allTeams];
    if (createdActiveTeams.length) {
      for (const nt of createdActiveTeams) {
        const donor = allTeams.find(t => t.hasVoiceClip && normalizeTeamName(t.name) === normalizeTeamName(nt.name));
        if (donor && await window.footballPos.teamVoice.copy(donor.id, nt.id)) nt.hasVoiceClip = true;
      }
      workingTeams = [...workingTeams, ...createdActiveTeams];
    }

    const sourcePool = [...teams, ...createdActiveTeams].filter(t =>
      resolvedDrafts.some(d => d.homeTeam.id === t.id || d.awayTeam.id === t.id),
    );

    let workingMatches = [...matches];
    let createdMatchesCount = 0;
    let createdTeamsCount = createdActiveTeams.length;
    let skippedExisting = 0;

    for (const destId of targets) {
      let nameMap = new Map<string, string>();
      if (destId !== activeBookmaker) {
        const res = await ensureTeamsInChannel(workingTeams, sourcePool, destId);
        workingTeams = res.nextTeams;
        nameMap = res.nameMap;
        createdTeamsCount += res.created;
      }
      const destDayMatches = workingMatches.filter(m => m.date === activeDate && m.bookmaker === destId);
      for (const d of resolvedDrafts) {
        const homeName = nameMap.get(normalizeTeamName(d.homeTeam.name)) ?? d.homeTeam.name;
        const awayName = nameMap.get(normalizeTeamName(d.awayTeam.name)) ?? d.awayTeam.name;
        if (findSameMatchInChannel(destDayMatches, homeName, awayName)) {
          skippedExisting += 1;
          continue;
        }
        const nextDayFlag = d.time < '06:00';
        const rules: Rule[] = [];
        if (d.bdCode.trim()) {
          const bdRule = ruleFromCode('body', d.bdCode.trim(), store.settings.customRuleAliases);
          rules.push({ ...bdRule, bodyBaseSide: d.bodyBaseSide });
        }
        if (d.ouCode.trim()) {
          rules.push(ruleFromCode('total', d.ouCode.trim(), store.settings.customRuleAliases));
        }
        const created: Match = {
          id: uid(),
          date: activeDate,
          bookmaker: destId,
          time: d.time,
          home: homeName,
          away: awayName,
          homeScore: null,
          awayScore: null,
          postponed: false,
          kickoffAt: kickoffIso(activeDate, d.time, nextDayFlag),
          rules,
        };
        workingMatches.push(created);
        destDayMatches.push(created);
        createdMatchesCount += 1;
      }
    }

    if (createdMatchesCount === 0 && createdTeamsCount === 0) {
      throw new Error('ရွေးထားသော Channel များတွင် ဤ Match များ အားလုံး ရှိပြီးသားဖြစ်သည်။');
    }
    await save({ ...store, teams: workingTeams, matches: workingMatches });
    flash(`🤖 AI ဖြင့် Channel ${targets.length} ခုသို့ Match ${createdMatchesCount} ပွဲ${createdTeamsCount ? ` · Team အသစ် ${createdTeamsCount} သင်း` : ''}${skippedExisting ? ` (ရှိပြီးသား ${skippedExisting} ပွဲကျော်)` : ''} ထည့်ပြီးပါပြီ။`);
  };
  const commitAiBets = async (drafts: AiExtractedBetDraft[], nextHints: NonNullable<Store['settings']['aiBetHints']>) => {
    if (!store) return;
    const prior = sortBets(bets.filter(item => item.date === activeDate && item.bookmaker === activeBookmaker));
    const requestedIndex = insertAfterBetId ? prior.findIndex(item => item.id === insertAfterBetId) + 1 : prior.length;
    const insertAt = requestedIndex > 0 ? requestedIndex : prior.length;
    const count = drafts.length;
    const shifted = prior.map((item, index) => ({
      ...item,
      sortOrder: index >= insertAt ? index + count : index,
    }));

    const newBets: Bet[] = drafts.map((d, idx) => {
      const match = dayMatches.find(m => m.id === d.matchId);
      if (!match) throw new Error('ရွေးထားသော Match မတွေ့ပါ။');
      const rule =
        match.rules.find(r => r.market === d.market && r.status !== 'closed') ??
        match.rules.find(r => r.market === d.market);
      if (!rule) throw new Error(`${match.home} vs ${match.away} အတွက် ${d.market === 'body' ? 'BD' : 'O/U'} rule မရှိသေးပါ။`);
      const amountNum = Math.round(Number(d.amount));
      if (!Number.isFinite(amountNum) || amountNum <= 0) throw new Error('ထိုးငွေ ပမာဏ မမှန်ကန်ပါ။');
      return {
        id: uid(),
        date: activeDate,
        bookmaker: activeBookmaker,
        matchId: match.id,
        ruleId: rule.id,
        selection: d.selection,
        note: d.note.trim(),
        amount: amountNum,
        sortOrder: insertAt + idx,
        ruleSnapshot: structuredClone(rule),
        placedAt: new Date().toISOString(),
        lateEntry: false,
        lateReason: '',
      };
    });

    await save({
      ...store,
      settings: { ...store.settings, aiBetHints: nextHints },
      bets: [...bets.filter(item => item.date !== activeDate || item.bookmaker !== activeBookmaker), ...shifted, ...newBets],
    });
    setInsertAfterBetId(null);
    const totalAmt = newBets.reduce((n, b) => n + b.amount, 0);
    flash(`🤖 AI ဖြင့် လောင်းမှတ်တမ်း ${newBets.length} ခု (${money(totalAmt)} Ks) သိမ်းပြီးပါပြီ။`);
  };
  const loadFixturesForAiAutoMap = async (): Promise<ApiFixture[]> => {
    const unlinked = dayMatches.filter(m => !m.apiFixtureId);
    const dates = [...new Set([
      activeDate,
      nextDate(activeDate),
      ...unlinked.map(m => kickoffLocalDate(m.kickoffAt) || (m.time < '06:00' ? nextDate(m.date) : m.date)),
    ])];
    const pool = new Map<number, ApiFixture>();
    for (const date of dates) {
      const list = await loadFixtureDate(date);
      list.forEach(f => pool.set(f.id, f));
    }
    return [...pool.values()];
  };
  const applyAiAutoMapSuggestions = async (
    items: { match: Match; fixture: ApiFixture; reversed: boolean }[],
    applyAllChannels: boolean,
  ) => {
    if (!store || !items.length) return;
    let workingMatches = [...matches];
    let workingAllTeams = [...allTeams];
    let linkedCount = 0;

    for (const { match: sourceMatch, fixture, reversed } of items) {
      const final = finalApiStatuses.has(fixture.status);
      const apiHomeScore = fixture.fullTimeHome ?? fixture.homeScore;
      const apiAwayScore = fixture.fullTimeAway ?? fixture.awayScore;
      const applyWithScore = (target: Match, isRev: boolean): Match => {
        const base = matchWithFixture(target, fixture, isRev);
        if (final && apiHomeScore !== null && apiAwayScore !== null) {
          return {
            ...base,
            homeScore: isRev ? apiAwayScore : apiHomeScore,
            awayScore: isRev ? apiHomeScore : apiAwayScore,
            postponed: false,
            resultSource: 'api-football',
          };
        }
        return base;
      };

      const updated = applyWithScore(sourceMatch, reversed);
      workingMatches = workingMatches.map(m => m.id === updated.id ? updated : m);
      workingAllTeams = learnApiTeamsForChannel(workingAllTeams, sourceMatch, fixture, reversed);
      linkedCount += 1;

      if (applyAllChannels && otherChannels.length > 0) {
        for (const destChannel of otherChannels) {
          const destDayMatches = workingMatches.filter(m => m.date === sourceMatch.date && m.bookmaker === destChannel.id);
          const target = findSameMatchInChannel(destDayMatches, sourceMatch.home, sourceMatch.away, fixture.id);
          if (!target) continue;
          const conflict = destDayMatches.find(m => m.id !== target.id && m.apiFixtureId === fixture.id);
          if (conflict) continue;
          const swappedToSource = normalizeTeamName(target.home) === normalizeTeamName(sourceMatch.away)
            && normalizeTeamName(target.away) === normalizeTeamName(sourceMatch.home);
          const destReversed = swappedToSource ? !reversed : reversed;
          const destUpdated = applyWithScore(target, destReversed);
          workingMatches = workingMatches.map(m => m.id === destUpdated.id ? destUpdated : m);
          workingAllTeams = learnApiTeamsForChannel(workingAllTeams, target, fixture, destReversed);
        }
      }
    }

    await save({ ...store, teams: workingAllTeams, matches: workingMatches });
    setBulkApiQueue([]);
    flash(`🤖 AI Auto-Map ဖြင့် Match ${linkedCount} ပွဲ ချိတ်ဆက်ပြီး Team mapping များ မှတ်သားပြီးပါပြီ။`);
  };
  const saveAiReportPreset = async (preset: SavedAiReportPreset) => {
    if (!store) return;
    const prev = store.settings.aiReportPresets ?? [];
    const next = [preset, ...prev.filter(p => p.id !== preset.id)].slice(0, 20);
    await save({ ...store, settings: { ...store.settings, aiReportPresets: next } });
    flash(`Preset “${preset.name}” သိမ်းပြီးပါပြီ။`);
  };
  const deleteAiReportPreset = async (id: string) => {
    if (!store) return;
    const next = (store.settings.aiReportPresets ?? []).filter(p => p.id !== id);
    await save({ ...store, settings: { ...store.settings, aiReportPresets: next } });
  };
  const saveQuickBet = async (request: QuickRequest, match: Match) => {
    if (!store) return;
    const market: Market = request.action === 'b' ? 'body' : 'total';
    const rule = match.rules.find(item => item.market === market && item.status !== 'closed');
    if (!rule) return flash(`${match.home} vs ${match.away} အတွက် ${market === 'body' ? 'BD' : 'O/U'} ဖွင့်ထားသော rule မရှိသေးပါ။`);
    const selection: Selection = request.action === 'b'
      ? (match.home === request.team.name ? 'home' : 'away')
      : request.action === 'u' ? 'up' : 'down';
    const prior = sortBets(bets.filter(item => item.date === activeDate && item.bookmaker === activeBookmaker));
    const requestedIndex = insertAfterBetId ? prior.findIndex(item => item.id === insertAfterBetId) + 1 : prior.length;
    const insertAt = requestedIndex > 0 ? requestedIndex : prior.length;
    const shifted = prior.map((item, index) => ({ ...item, sortOrder: index >= insertAt ? index + 1 : index }));
    const bet: Bet = { id: uid(), date: activeDate, bookmaker: activeBookmaker, matchId: match.id, ruleId: rule.id, selection, note: '', amount: request.amount, sortOrder: insertAt, ruleSnapshot: structuredClone(rule), placedAt: new Date().toISOString(), lateEntry: false, lateReason: '' };
    const saving = save({ ...store, bets: [...bets.filter(item => item.date !== activeDate || item.bookmaker !== activeBookmaker), ...shifted, bet] });
    void speakBetConfirmation(match, rule, selection, request.amount, request.team.name);
    setQuickCandidates(null); setInsertAfterBetId(null);
    const choice = market === 'body' ? (selection === 'home' ? match.home : match.away) : selection === 'up' ? 'Up' : 'Down';
    flash(`✓ ${match.home} vs ${match.away} · ${choice} · ${money(request.amount)} Ks သိမ်းပြီးပါပြီ။`);
    await saving;
  };
  const submitQuickEntry = (rawInput: string): boolean => {
    const parsed = parseQuickEntry(rawInput, teams);
    if (typeof parsed === 'string') { flash(parsed); return false; }
    const candidates = dayMatches.filter(match => match.home === parsed.team.name || match.away === parsed.team.name);
    if (candidates.length === 0) { flash(`${parsed.team.name} ပါသော ${activeDate} match မတွေ့ပါ။`); return false; }
    if (candidates.length > 1) { setQuickCandidates({ request: parsed, matches: candidates }); return false; }
    void saveQuickBet(parsed, candidates[0]);
    return true;
  };
  const clearQuickCandidates = useCallback(() => setQuickCandidates(null), []);
  const clearInsertAfterBetId = useCallback(() => setInsertAfterBetId(null), []);
  const handleLedgerInsertAfter = useCallback((s: Settlement) => insertBetAfter(s), [bets, activeDate, activeBookmaker]);
  const saveCustomRuleAlias = async (code: string, alias: CustomRuleAlias) => {
    if (!store) return;
    const key = code.trim().toUpperCase();
    if (!key) return;
    const nextAliases = { ...(store.settings.customRuleAliases ?? {}), [key]: alias };
    await save({ ...store, settings: { ...store.settings, customRuleAliases: nextAliases } });
    flash(`Rule “${key}” (Line ${alias.line}) ကို နောက်နောင် Auto-Calculate အတွက် မှတ်ထားပြီးပါပြီ။`);
  };
  const quickRulePreview = useMemo(() => {
    if (!quickRuleInput.trim()) return null;
    const parsed = parseQuickRuleChange(quickRuleInput, teams, store?.settings.customRuleAliases);
    if (typeof parsed === 'string') return { error: parsed };
    const candidates = dayMatches.filter(match => match.home === parsed.team.name || match.away === parsed.team.name);
    return { request: parsed, candidates };
  }, [quickRuleInput, teams, dayMatches, store?.settings.customRuleAliases]);
  const applyQuickRuleChange = async (request: QuickRuleRequest, match: Match, overrideAliases?: Record<string, CustomRuleAlias>) => {
    if (!store) return;
    const now = new Date().toISOString();
    const side: BodyBaseSide = match.home === request.team.name ? 'home' : 'away';
    const newRules: Rule[] = request.changes.map(change => ({
      id: uid(),
      market: change.market,
      code: change.code,
      ...change.parsed,
      ...(change.market === 'body' ? { bodyBaseSide: side } : {}),
      status: 'active' as const,
      effectiveAt: now,
      provisional: false,
    }));
    const changingMarkets = new Set(newRules.map(rule => rule.market));
    const updatedMatch: Match = {
      ...match,
      rules: [
        ...match.rules.map(rule => rule.status === 'closed' || !changingMarkets.has(rule.market)
          ? rule
          : { ...rule, status: 'closed' as const, closedAt: now }),
        ...newRules,
      ],
    };
    const nextSettings = overrideAliases
      ? { ...store.settings, customRuleAliases: overrideAliases }
      : store.settings;
    await save({ ...store, settings: nextSettings, matches: matches.map(item => item.id === match.id ? updatedMatch : item) });
    setQuickRuleInput('');
    setQuickRuleCandidates(null);
    const summaryText = request.changes.map(c => c.market === 'body' ? `BD ${c.code} (${request.team.name})` : `O/U ${c.code}`).join(' · ');
    flash(`✓ ${match.home} vs ${match.away} · ${summaryText} ဖွင့်ပြီးပါပြီ။`);
  };
  const proceedQuickRuleWithMatch = async (request: QuickRuleRequest, match: Match) => {
    if (request.unknownItems.length > 0) {
      setQuickRuleCandidates(null);
      setUnknownRulePrompt({
        match,
        request,
        pendingUnknowns: request.unknownItems,
        lineInput: '',
        below: action('loss', 100),
        equal: action('refund', 0),
        above: action('win', 100),
        saveAlias: true,
      });
      return;
    }
    await applyQuickRuleChange(request, match);
  };
  const submitQuickRuleChange = async () => {
    const parsed = parseQuickRuleChange(quickRuleInput, teams, store?.settings.customRuleAliases);
    if (typeof parsed === 'string') return flash(parsed);
    const candidates = dayMatches.filter(match => match.home === parsed.team.name || match.away === parsed.team.name);
    if (candidates.length === 0) return flash(`${parsed.team.name} ပါသော ${activeDate} match မတွေ့ပါ။`);
    if (candidates.length > 1) { setQuickRuleCandidates({ request: parsed, matches: candidates }); return; }
    await proceedQuickRuleWithMatch(parsed, candidates[0]);
  };
  const confirmUnknownRulePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!store || !unknownRulePrompt) return;
    const rawLine = unknownRulePrompt.lineInput.trim();
    const numericLine = Number(rawLine);
    if (!rawLine || !Number.isFinite(numericLine) || numericLine < 0) {
      return flash('Line ဂဏန်း မှန်ကန်စွာ ထည့်သွင်းပါ (ဥပမာ 0, 0.5, 1, 2)။');
    }
    const [current, ...restUnknowns] = unknownRulePrompt.pendingUnknowns;
    const customParsed = {
      line: numericLine,
      below: unknownRulePrompt.below,
      equal: unknownRulePrompt.equal,
      above: unknownRulePrompt.above,
    };
    const nextRequest: QuickRuleRequest = {
      ...unknownRulePrompt.request,
      changes: [...unknownRulePrompt.request.changes, { market: current.market, code: current.code, parsed: customParsed }],
    };
    const baseAliases = unknownRulePrompt.savedAliases ?? store.settings.customRuleAliases ?? {};
    const nextAliases = unknownRulePrompt.saveAlias
      ? { ...baseAliases, [current.code.toUpperCase()]: customParsed }
      : unknownRulePrompt.savedAliases;
    if (restUnknowns.length > 0) {
      setUnknownRulePrompt({
        ...unknownRulePrompt,
        request: nextRequest,
        pendingUnknowns: restUnknowns,
        savedAliases: nextAliases,
        lineInput: '',
        below: action('loss', 100),
        equal: action('refund', 0),
        above: action('win', 100),
      });
      return;
    }
    const targetMatch = unknownRulePrompt.match;
    setUnknownRulePrompt(null);
    await applyQuickRuleChange({ ...nextRequest, unknownItems: [] }, targetMatch, nextAliases);
  };
  const renderQuickRuleBox = (compact = false, showHeader = true) => (
    <div className={`quick-rule-box ${compact ? 'compact' : ''}`}>
      {showHeader && (
        <div className="quick-rule-head">
          <b>🔄 Quick Rule Change</b>
          <small><code>chb1+80</code> (BD) · <code>cho2-60</code> / <code>chu2-60</code> (O/U) · <code>ch b1+80 o2-60</code> (နှစ်ခုလုံး)</small>
        </div>
      )}
      <div className="quick-entry-controls">
        <input
          value={quickRuleInput}
          onChange={e => { setQuickRuleInput(e.target.value); setQuickRuleCandidates(null); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void submitQuickRuleChange(); } }}
          placeholder="team code + b/o/u + rule code (ဥပမာ chb1+80)"
        />
        <button type="button" onClick={() => void submitQuickRuleChange()}>Update ↵</button>
      </div>
      {quickRulePreview && (
        'error' in quickRulePreview ? (
          <div className="quick-rule-preview error">{quickRulePreview.error}</div>
        ) : quickRulePreview.candidates.length === 0 ? (
          <div className="quick-rule-preview error">{quickRulePreview.request.team.name} ပါသော {activeDate} match မတွေ့ပါ။</div>
        ) : quickRulePreview.candidates.length > 1 ? (
          <div className="quick-rule-preview warn">⚠️ {quickRulePreview.request.team.name} ပါသော Match {quickRulePreview.candidates.length} ပွဲတွေ့သည် — Enter နှိပ်ပြီး ရွေးပါ</div>
        ) : (
          <div className="quick-rule-preview ok">
            <span>✓ {quickRulePreview.candidates[0].time} · <b>{quickRulePreview.candidates[0].home} vs {quickRulePreview.candidates[0].away}</b></span>
            <span className="quick-rule-preview-changes">
              {quickRulePreview.request.changes.map(change => {
                const match = quickRulePreview.candidates[0];
                const current = match.rules.find(r => r.market === change.market && r.status !== 'closed');
                return (
                  <span key={change.market}>
                    {change.market === 'body' ? 'BD' : 'O/U'}: <s>{current?.code ?? '—'}</s> ➔ <b>{change.code}</b> (Line {change.parsed.line})
                    {change.market === 'body' && ` (${quickRulePreview.request.team.name} အခြေခံ)`}
                  </span>
                );
              })}
              {quickRulePreview.request.unknownItems.map(item => (
                <span key={`u-${item.market}`} style={{ color: '#9c5a09' }}>
                  ⚠️ {item.market === 'body' ? 'BD' : 'O/U'} “<b>{item.code}</b>” (Unknown — Enter နှိပ်၍ Line နှင့် အချိုး မေးပါမည်)
                </span>
              ))}
            </span>
          </div>
        )
      )}
      {quickRuleCandidates && (
        <div className="quick-candidates">
          <b>{quickRuleCandidates.request.team.name} ပါသော match {quickRuleCandidates.matches.length} ပွဲတွေ့သည် — တစ်ပွဲရွေးပါ</b>
          <div>
            {quickRuleCandidates.matches.map(match => (
              <button type="button" className="secondary" key={match.id} onClick={() => void proceedQuickRuleWithMatch(quickRuleCandidates.request, match)}>
                {match.time} · {match.home} vs {match.away}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
  const stopTeamVoiceRecording = () => {
    if (recordingTimeoutRef.current !== null) { window.clearTimeout(recordingTimeoutRef.current); recordingTimeoutRef.current = null; }
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
  };
  const startTeamVoiceRecording = async (team: Team) => {
    if (!store || recordingTeamId || recordingCommonKey) return;
    if (!navigator.mediaDevices?.getUserMedia || !('MediaRecorder' in window)) return flash('ဤစက်တွင် microphone recording ကို မသုံးနိုင်ပါ။');
    try {
      stopVoiceOutput();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recordingStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      recordingChunksRef.current = [];
      recorder.ondataavailable = event => { if (event.data.size) recordingChunksRef.current.push(event.data); };
      recorder.onerror = () => flash('အသံဖမ်းနေစဉ် error ဖြစ်ပါသည်။');
      recorder.onstop = async () => {
        if (recordingTimeoutRef.current !== null) { window.clearTimeout(recordingTimeoutRef.current); recordingTimeoutRef.current = null; }
        stream.getTracks().forEach(track => track.stop());
        recordingStreamRef.current = null;
        mediaRecorderRef.current = null;
        setRecordingTeamId(null);
        const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        recordingChunksRef.current = [];
        if (!blob.size) return flash('အသံမရပါ။ ထပ်မံဖမ်းကြည့်ပါ။');
        setVoiceClipBusyId(team.id);
        try {
          await window.footballPos.teamVoice.save(team.id, new Uint8Array(await blob.arrayBuffer()));
          const next = { ...store, teams: allTeams.map(item => item.id === team.id ? { ...item, hasVoiceClip: true } : item) };
          await save(next);
          flash(`${team.name} အသံကို သိမ်းပြီးပါပြီ။`);
        } catch (error) {
          flash(error instanceof Error ? error.message : 'အသံကို မသိမ်းနိုင်ပါ။');
        } finally { setVoiceClipBusyId(null); }
      };
      recorder.start();
      setRecordingTeamId(team.id);
      recordingTimeoutRef.current = window.setTimeout(stopTeamVoiceRecording, 4000);
    } catch (error) {
      recordingStreamRef.current?.getTracks().forEach(track => track.stop());
      recordingStreamRef.current = null;
      mediaRecorderRef.current = null;
      setRecordingTeamId(null);
      flash(error instanceof Error ? `Microphone မဖွင့်နိုင်ပါ: ${error.message}` : 'Microphone permission လိုအပ်ပါသည်။');
    }
  };
  const startCommonVoiceRecording = async (key: CommonVoiceKey, label: string) => {
    if (!store || recordingTeamId || recordingCommonKey) return;
    if (!navigator.mediaDevices?.getUserMedia || !('MediaRecorder' in window)) return flash('ဤစက်တွင် microphone recording ကို မသုံးနိုင်ပါ။');
    try {
      stopVoiceOutput();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recordingStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      recordingChunksRef.current = [];
      recorder.ondataavailable = event => { if (event.data.size) recordingChunksRef.current.push(event.data); };
      recorder.onerror = () => flash('အသံဖမ်းနေစဉ် error ဖြစ်ပါသည်။');
      recorder.onstop = async () => {
        if (recordingTimeoutRef.current !== null) { window.clearTimeout(recordingTimeoutRef.current); recordingTimeoutRef.current = null; }
        stream.getTracks().forEach(track => track.stop());
        recordingStreamRef.current = null;
        mediaRecorderRef.current = null;
        setRecordingCommonKey(null);
        const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        recordingChunksRef.current = [];
        if (!blob.size) return flash('အသံမရပါ။ ထပ်မံဖမ်းကြည့်ပါ။');
        setCommonVoiceBusyKey(key);
        try {
          await window.footballPos.commonVoice.save(key, new Uint8Array(await blob.arrayBuffer()));
          const clips = Array.from(new Set([...store.settings.voiceConfirmation.commonClips, key]));
          await save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, commonClips: clips } } });
          flash(`${label} အသံကို သိမ်းပြီးပါပြီ။`);
        } catch (error) {
          flash(error instanceof Error ? error.message : 'အသံကို မသိမ်းနိုင်ပါ။');
        } finally { setCommonVoiceBusyKey(null); }
      };
      recorder.start();
      setRecordingCommonKey(key);
      recordingTimeoutRef.current = window.setTimeout(stopTeamVoiceRecording, 3000);
    } catch (error) {
      recordingStreamRef.current?.getTracks().forEach(track => track.stop());
      recordingStreamRef.current = null;
      mediaRecorderRef.current = null;
      setRecordingCommonKey(null);
      flash(error instanceof Error ? `Microphone မဖွင့်နိုင်ပါ: ${error.message}` : 'Microphone permission လိုအပ်ပါသည်။');
    }
  };
  const previewCommonVoice = async (key: CommonVoiceKey) => {
    stopVoiceOutput();
    const run = voiceRunRef.current;
    if (!await playRecordedClip(() => window.footballPos.commonVoice.load(key), run)) flash('သိမ်းထားသောအသံကို မတွေ့ပါ။');
  };
  const removeCommonVoice = async (key: CommonVoiceKey, label: string) => {
    if (!store || !await askConfirm(`${label} အတွက် ဖမ်းထားသောအသံကို ဖျက်မလား?\n\nဖျက်ပြီးလျှင် system voice ကို ပြန်သုံးမည်။`)) return;
    setCommonVoiceBusyKey(key);
    try {
      await window.footballPos.commonVoice.remove(key);
      await save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, commonClips: store.settings.voiceConfirmation.commonClips.filter(item => item !== key) } } });
      flash(`${label} အသံကို ဖျက်ပြီး system voice fallback ပြန်သုံးပါမည်။`);
    } finally { setCommonVoiceBusyKey(null); }
  };
  const previewTeamVoice = async (team: Team) => {
    stopVoiceOutput();
    const run = voiceRunRef.current;
    if (!await playRecordedTeamName(team, run)) flash('သိမ်းထားသောအသံကို မတွေ့ပါ။');
  };
  const removeTeamVoice = async (team: Team) => {
    if (!store || !await askConfirm(`${team.name} အတွက် ဖမ်းထားသောအသံကို ဖျက်မလား?`)) return;
    setVoiceClipBusyId(team.id);
    try {
      await window.footballPos.teamVoice.remove(team.id);
      await save({ ...store, teams: allTeams.map(item => item.id === team.id ? { ...item, hasVoiceClip: false } : item) });
      flash(`${team.name} အသံကို ဖျက်ပြီးပါပြီ။`);
    } finally { setVoiceClipBusyId(null); }
  };
  const addTeam = async (e: React.FormEvent): Promise<boolean> => {
    e.preventDefault();
    if (!store) return false;
    const name = teamForm.name.trim(); const code = teamForm.code.trim().toLowerCase().replace(/\s+/g, ''); const voiceName = teamForm.voiceName.trim();
    if (!name || !code) { flash('Team name နှင့် short code ထည့်ပါ။'); return false; }
    if (!/^[a-z0-9]+$/.test(code)) { flash('Short code ကို English letter နှင့် number များသာ သုံးပါ။'); return false; }
    if (teams.some(team => normalizeTeamName(team.name) === normalizeTeamName(name))) { flash(`“${name}” သည် Team list ထဲတွင် ရှိပြီးသားဖြစ်သည်။`); return false; }
    if (teams.some(team => team.code.toLowerCase() === code)) { flash(`“${code}” short code ကို အသုံးပြုပြီးသားဖြစ်သည်။`); return false; }
    await save({ ...store, teams: [...allTeams, { id: uid(), bookmaker: activeBookmaker, name, code, voiceName: voiceName || undefined }] });
    setTeamForm({ name: '', code: '', voiceName: '' }); flash(`${name} (${code}) ကို Team list ထဲထည့်ပြီးပါပြီ။`);
    return true;
  };
  const deleteTeam = async (team: Team) => {
    if (!store || !await askConfirm(`${team.name} (${team.code}) ကို Team list မှဖျက်မလား?\n\nရှိပြီးသား match နှင့် record များကို မဖျက်ပါ။`)) return;
    if (team.hasVoiceClip) await window.footballPos.teamVoice.remove(team.id);
    await save({ ...store, teams: allTeams.filter(item => item.id !== team.id) });
    flash(`${team.name} ကို Team list မှဖျက်ပြီးပါပြီ။`);
  };
  const deleteAllTeams = async () => {
    if (!store || teams.length === 0 || deletingAllTeams) return;
    const recordedCount = teams.filter(team => team.hasVoiceClip).length;
    const confirmed = await askConfirm(`${activeChannel?.name ?? activeBookmaker} ရှိ Team ${teams.length} သင်းလုံးကို ဖျက်မလား?\n\nShort code၊ API mapping နှင့် team voice recording ${recordedCount} ခုကိုပါ ဖျက်မည်။ အခြား channel team များ၊ ရှိပြီးသား match နှင့် လောင်းမှတ်တမ်းများကို မဖျက်ပါ။ ဤလုပ်ဆောင်ချက်ကို ပြန်ယူ၍မရပါ။`);
    if (!confirmed) return;
    setDeletingAllTeams(true);
    try {
      await Promise.all(teams.filter(team => team.hasVoiceClip).map(team => window.footballPos.teamVoice.remove(team.id)));
      await save({ ...store, teams: allTeams.filter(team => team.bookmaker !== activeBookmaker) });
      cancelEditingTeamCode();
      setTeamSearch('');
      setTeamForm({ name: '', code: '', voiceName: '' });
      flash(`Team ${teams.length} သင်းလုံးကို ဖျက်ပြီးပါပြီ။ Match နှင့် လောင်းမှတ်တမ်းများကို မပြောင်းပါ။`);
    } catch (error) {
      flash(error instanceof Error ? `Team များကို ဖျက်မရပါ: ${error.message}` : 'Team များကို ဖျက်မရပါ။');
    } finally {
      setDeletingAllTeams(false);
    }
  };
  const startEditingTeamCode = (team: Team) => { setEditingTeamId(team.id); setEditingTeamCode(team.code); setEditingTeamVoiceName(team.voiceName ?? ''); };
  const cancelEditingTeamCode = () => { setEditingTeamId(null); setEditingTeamCode(''); setEditingTeamVoiceName(''); };
  const saveTeamCode = async (team: Team) => {
    if (!store) return;
    const code = editingTeamCode.trim().toLowerCase().replace(/\s+/g, '');
    const voiceName = editingTeamVoiceName.trim();
    if (!code) return flash('Short code ထည့်ပါ။');
    if (!/^[a-z0-9]+$/.test(code)) return flash('Short code ကို English letter နှင့် number များသာ သုံးပါ။');
    if (teams.some(item => item.id !== team.id && item.code.toLowerCase() === code)) return flash(`“${code}” short code ကို အခြား Team တွင် အသုံးပြုပြီးသားဖြစ်သည်။`);
    await save({ ...store, teams: allTeams.map(item => item.id === team.id ? { ...item, code, voiceName: voiceName || undefined } : item) });
    cancelEditingTeamCode();
    flash(`${team.name} short code ကို “${code}” အဖြစ်ပြောင်းပြီးပါပြီ။`);
  };
  const editMatch = (m: Match) => { setEditingMatchId(m.id); setMatchForm({ time: m.time, nextDay: kickoffLocalDate(m.kickoffAt) === nextDate(m.date), home: m.home, away: m.away, rules: m.rules.filter(rule => rule.status !== 'closed') }); setMatchFormModalOpen(true); };
  const commitRuleChange = async (m: Match, drafts: Rule[]) => { const unconfirmed = findUnconfirmedCustomRule(drafts, store?.settings.customRuleAliases); if (unconfirmed) { flash(`Rule “${unconfirmed.code || '—'}” ကို Auto-Calculate မသိရှိပါ — Line နှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို စစ်ဆေးအတည်ပြုပါ။`); return false; } const markets = drafts.map(rule => rule.market); const closing = m.rules.filter(rule => rule.status !== 'closed' && markets.includes(rule.market)).map(rule => `${rule.market === 'body' ? 'BD' : 'O/U'} ${rule.code}`).join(', '); if (!await askConfirm(`${closing || 'လက်ရှိအကြေး'} ကို ပိတ်ပြီး rule အသစ်ဖွင့်မလား?\n\nအရင်လောင်းမှတ်တမ်းများ မပျက်ပါ။`)) return false; const now = new Date().toISOString(); const activeDrafts = drafts.map(rule => ({ ...rule, status: 'active' as const, effectiveAt: now, closedAt: undefined })); const next: Match = { ...m, rules: [...m.rules.map(rule => rule.status === 'closed' || !markets.includes(rule.market) ? rule : { ...rule, status: 'closed' as const, closedAt: now }), ...activeDrafts] }; await save({ ...store!, matches: matches.map(x => x.id === m.id ? next : x) }); flash('Rule အသစ်ကိုဖွင့်ပြီး အဟောင်း rule ကို history အဖြစ်ပိတ်ထားပါပြီ။'); return true; };
  const deleteMatch = async (m: Match) => { const linked = bets.filter(x => x.matchId === m.id).length; if (!await askConfirm(`“${m.home} vs ${m.away}” ကိုဖျက်မလား? ချိတ်ထားသော လောင်းမှတ်တမ်း ${linked} ခုလည်း ဖျက်မည်။`)) return; await save({ ...store!, matches: matches.filter(x => x.id !== m.id), bets: bets.filter(x => x.matchId !== m.id) }); if (editingMatchId === m.id) resetMatchForm(); flash('Match နှင့် ချိတ်ထားသော record များ ဖျက်ပြီးပါပြီ။'); };
  const insertBetAfter = (s: Settlement) => {
    resetBetForm();
    setInsertAfterBetId(s.bet.id);
    setPage('ledger');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    flash(`No. ${daySettlements.findIndex(row => row.bet.id === s.bet.id) + 1} နောက်တွင် record အသစ်ထည့်ပါမည်။`);
  };
  const editBet = (s: Settlement) => {
    setEditMatchSearch('');
    setEditBetDraft({
      betId: s.bet.id,
      matchId: s.bet.matchId,
      ruleId: s.bet.ruleId,
      selection: s.bet.selection,
      note: s.bet.note,
      amount: String(s.bet.amount),
      lateReceivedAt: s.bet.placedAt ? s.bet.placedAt.slice(0, 16) : '',
      lateReason: s.bet.lateReason || '',
    });
  };
  const deleteBet = async (s: Settlement) => { if (!await askConfirm(`ထိုးငွေ ${money(s.bet.amount)} Ks record ကိုဖျက်မလား?`)) return; const remainingDay = sortBets(bets.filter(x => x.date === s.bet.date && x.bookmaker === s.bet.bookmaker && x.id !== s.bet.id)).map((bet, index) => ({ ...bet, sortOrder: index })); await save({ ...store!, bets: [...bets.filter(x => x.date !== s.bet.date || x.bookmaker !== s.bet.bookmaker), ...remainingDay] }); if (editBetDraft?.betId === s.bet.id) { setEditBetDraft(null); setEditMatchSearch(''); } if (insertAfterBetId === s.bet.id) setInsertAfterBetId(null); flash('လောင်းမှတ်တမ်း ဖျက်ပြီးပါပြီ။'); };
  const saveApiKey = async () => {
    if (!apiKeyInput.trim()) return setApiMessage('API key ထည့်ပါ။');
    const saved = await window.footballPos.apiFootball.saveKey(apiKeyInput);
    if (saved) {
      const cfg = await window.footballPos.apiFootball.saveConfig({ source: 'custom' });
      setFixtureConfig(cfg);
      setApiKeyConfigured(cfg.configured);
      fixtureDateCache.current.clear();
    }
    setApiKeyInput('');
    setApiMessage(saved ? 'API key ကို operating system ကာကွယ်ထားသော storage တွင် သိမ်းပြီးပါပြီ။' : 'API key ကို လုံခြုံစွာ မသိမ်းနိုင်ပါ။');
  };
  const switchFixtureSource = async (source: FixtureApiSource) => {
    try {
      const cfg = await window.footballPos.apiFootball.saveConfig({ source });
      setFixtureConfig(cfg);
      setApiKeyConfigured(cfg.configured);
      fixtureDateCache.current.clear();
      setApiMessage(source === 'server'
        ? (cfg.effectiveServerUrl ? 'Shared Server Feed စနစ်သို့ ပြောင်းပြီးပါပြီ (Key ထည့်စရာမလိုပါ)။' : 'Shared Server URL ထည့်ပြီး သိမ်းပါ။')
        : (cfg.hasCustomKey ? 'ကိုယ်ပိုင် API-Football Key စနစ်သို့ ပြောင်းပြီးပါပြီ။' : 'ကိုယ်ပိုင် API-Football Key ထည့်ပြီး သိမ်းပါ။'));
    } catch (error) {
      setApiMessage(error instanceof Error ? error.message : 'Setting ပြောင်းမရပါ။');
    }
  };
  const saveServerUrl = async () => {
    try {
      const cfg = await window.footballPos.apiFootball.saveConfig({ source: 'server', serverUrl: serverUrlInput });
      setFixtureConfig(cfg);
      setServerUrlInput(cfg.serverUrl || cfg.effectiveServerUrl);
      setApiKeyConfigured(cfg.configured);
      fixtureDateCache.current.clear();
      setApiMessage(cfg.effectiveServerUrl ? 'Shared Server URL သိမ်းပြီးပါပြီ။' : 'Shared Server URL ရှင်းပြီးပါပြီ။');
    } catch (error) {
      setApiMessage(error instanceof Error ? error.message : 'Server URL မသိမ်းနိုင်ပါ။');
    }
  };
  const testApi = async () => { setApiMessage('စမ်းသပ်နေသည်…'); const result = await window.footballPos.apiFootball.test(); setApiMessage(result.message); setApiKeyConfigured(result.ok || apiKeyConfigured); };
  const loadFixtureDate = async (date: string, refresh = false) => {
    const cached = refresh ? undefined : fixtureDateCache.current.get(date);
    if (cached) return cached;
    const fixtures = await window.footballPos.apiFootball.fixturesByDate(date);
    fixtureDateCache.current.set(date, fixtures);
    return fixtures;
  };
  const mmTimeHHMM = (iso: string) => new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Yangon',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
  const fetchFixturesForWindow = async (
    baseDate: string,
    mode: 'night_window' | 'active_day' | 'tomorrow' | 'custom',
    customDate: string,
    refresh = false,
  ): Promise<ApiFixture[]> => {
    let list: ApiFixture[] = [];
    if (mode === 'night_window') {
      const [todayRows, tomorrowRows] = await Promise.all([
        loadFixtureDate(baseDate, refresh),
        loadFixtureDate(nextDate(baseDate), refresh),
      ]);
      list = [
        ...todayRows.filter(f => mmTimeHHMM(f.kickoffAt) >= '06:00'),
        ...tomorrowRows.filter(f => mmTimeHHMM(f.kickoffAt) < '12:00'),
      ];
    } else if (mode === 'active_day') {
      list = await loadFixtureDate(baseDate, refresh);
    } else if (mode === 'tomorrow') {
      list = await loadFixtureDate(nextDate(baseDate), refresh);
    } else {
      const target = customDate || nextDate(baseDate);
      list = await loadFixtureDate(target, refresh);
    }
    return [...new Map(list.map(item => [item.id, item])).values()]
      .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt));
  };
  const filterFixturesList = (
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
  const renderFixtureRangeControls = (opts: {
    baseDate: string;
    search: string;
    onSearchChange: (v: string) => void;
    searchPlaceholder: string;
    autoFocus?: boolean;
    leagues: string[];
    league: string;
    onLeagueChange: (v: string) => void;
    loading: boolean;
    onRefresh: () => void;
    rangeMode: 'night_window' | 'active_day' | 'tomorrow' | 'custom';
    onRangeModeChange: (mode: 'night_window' | 'active_day' | 'tomorrow' | 'custom') => void;
    customDate: string;
    onCustomDateChange: (d: string) => void;
    upcomingOnly: boolean;
    onUpcomingOnlyChange: (v: boolean) => void;
    summaryNode: React.ReactNode;
  }) => (
    <>
      <div className="api-modal-toolbar">
        <input
          autoFocus={opts.autoFocus}
          value={opts.search}
          onChange={e => opts.onSearchChange(e.target.value)}
          placeholder={opts.searchPlaceholder}
        />
        <select value={opts.league} onChange={e => opts.onLeagueChange(e.target.value)}>
          <option value="ALL">All Leagues ({opts.leagues.length})</option>
          {opts.leagues.map(lg => <option key={lg} value={lg}>{lg}</option>)}
        </select>
        <button type="button" className="secondary" disabled={opts.loading} onClick={opts.onRefresh}>
          {opts.loading ? 'Loading…' : '🔄 Refresh'}
        </button>
      </div>
      <div className="api-import-meta-row">
        <div className="api-range-pills" role="group" aria-label="Match date window">
          {(
            [
              ['night_window', `🌙 ယနေ့+မနက် (${opts.baseDate.slice(5)} → ${nextDate(opts.baseDate).slice(5)} 12:00)`],
              ['active_day', `📅 ${opts.baseDate}`],
              ['tomorrow', `☀️ မနက်ဖြန် (${nextDate(opts.baseDate)})`],
              ['custom', '🗓 Date ရွေးမည်'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={`btn-swap-order ${opts.rangeMode === mode ? 'active-range' : ''}`}
              onClick={() => opts.onRangeModeChange(mode)}
            >
              {label}
            </button>
          ))}
          {opts.rangeMode === 'custom' && (
            <input
              type="date"
              style={{ width: 'auto', padding: '4px 8px', fontSize: '12px' }}
              value={opts.customDate}
              onChange={e => opts.onCustomDateChange(e.target.value)}
            />
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <label className="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={opts.upcomingOnly} onChange={e => opts.onUpcomingOnlyChange(e.target.checked)}/>
            မပြီးသေးသောပွဲများသာ
          </label>
          <small className="muted">{opts.summaryNode}</small>
        </div>
      </div>
    </>
  );
  const loadApiImportList = async (
    mode: 'night_window' | 'active_day' | 'tomorrow' | 'custom' = apiImportRangeMode,
    customDate = apiImportCustomDate,
    refresh = false,
  ) => {
    setApiImportLoading(true);
    setApiImportError('');
    try {
      const dedup = await fetchFixturesForWindow(activeDate, mode, customDate, refresh);
      setApiImportFixtures(dedup);
      setApiImportPool(prev => {
        const next = { ...prev };
        for (const item of dedup) next[item.id] = item;
        return next;
      });
    } catch (error) {
      setApiImportError(error instanceof Error ? error.message : 'API fixture list ဖတ်မရပါ။');
    } finally {
      setApiImportLoading(false);
    }
  };
  const openApiMatchImport = async () => {
    if (!apiKeyConfigured) return flash('Settings → Automation တွင် Shared Server URL သို့မဟုတ် ကိုယ်ပိုင် API-Football key အရင်ချိတ်ဆက်ပါ။');
    const tomorrow = nextDate(activeDate);
    setApiImportModalOpen(true);
    setApiImportStep('select');
    setApiImportRangeMode('night_window');
    setApiImportCustomDate(tomorrow);
    setApiImportUpcomingOnly(false);
    setApiImportSearch('');
    setApiImportLeague('ALL');
    setApiImportSelectedIds([]);
    setApiImportSwappedIds({});
    setApiImportDrafts({});
    setApiImportPool({});
    setApiImportTargets([activeBookmaker]);
    setApiImportError('');
    await loadApiImportList('night_window', tomorrow, false);
  };
  const goToApiImportRulesStep = () => {
    setApiImportError('');
    if (!apiImportSelectedIds.length) {
      return setApiImportError('ထည့်သွင်းမည့် Match အနည်းဆုံး ၁ ပွဲ ရွေးချယ်ပါ။');
    }
    const defaultBd = apiImportBdCode.trim().toUpperCase();
    const defaultOu = apiImportOuCode.trim().toUpperCase();
    setApiImportDrafts(prev => {
      const next = { ...prev };
      for (const id of apiImportSelectedIds) {
        if (!next[id]) {
          next[id] = {
            bdCode: defaultBd,
            ouCode: defaultOu,
            bodyBaseSide: 'home',
            provisional: apiImportProvisional,
          };
        }
      }
      return next;
    });
    setApiImportStep('rules');
  };
  const resolveApiKnownTeam = (apiId: number, apiName: string, channelId = activeBookmaker) => {
    const inChannel = allTeams.find(t =>
      t.bookmaker === channelId && (
        (t.apiTeamId && t.apiTeamId === apiId)
        || Boolean(t.apiName && normalizeApiName(t.apiName) === normalizeApiName(apiName))
        || normalizeTeamName(t.name) === normalizeTeamName(apiName)
      ));
    if (inChannel) return inChannel;
    return allTeams.find(t =>
      (t.apiTeamId && t.apiTeamId === apiId)
      || Boolean(t.apiName && normalizeApiName(t.apiName) === normalizeApiName(apiName))
      || normalizeTeamName(t.name) === normalizeTeamName(apiName));
  };
  const confirmApiMatchImport = async () => {
    if (!store) return;
    setApiImportError('');
    const targets = (apiImportTargets ?? [activeBookmaker]).filter(id => enabledChannels.some(c => c.id === id));
    if (!targets.length) return setApiImportError('ထည့်သွင်းမည့် Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');
    const selectedFixtures = apiImportSelectedIds
      .map(id => apiImportPool[id] ?? apiImportFixtures.find(f => f.id === id))
      .filter((f): f is ApiFixture => Boolean(f));
    if (!selectedFixtures.length) return setApiImportError('ထည့်သွင်းမည့် Match အနည်းဆုံး ၁ ပွဲ ရွေးချယ်ပါ။');

    const customAliases = store.settings.customRuleAliases;
    const parsedByFixture = new Map<number, {
      bdCode: string;
      parsedBd: ReturnType<typeof parseMyanmarOdds>;
      ouCode: string;
      parsedOu: ReturnType<typeof parseMyanmarOdds>;
      bodyBaseSide: BodyBaseSide;
      provisional: boolean;
    }>();

    for (const fixture of selectedFixtures) {
      const draft = apiImportDrafts[fixture.id] ?? {
        bdCode: apiImportBdCode,
        ouCode: apiImportOuCode,
        bodyBaseSide: 'home' as BodyBaseSide,
        provisional: apiImportProvisional,
      };
      const bdCode = draft.bdCode.trim().toUpperCase();
      const ouCode = draft.ouCode.trim().toUpperCase();
      if (!bdCode && !ouCode) {
        return setApiImportError(`${fixture.home} vs ${fixture.away}: BD သို့မဟုတ် O/U rule အနည်းဆုံး ၁ ခု ထည့်ပါ။`);
      }
      const parsedBd = bdCode ? parseMyanmarOdds(bdCode, customAliases) : null;
      const parsedOu = ouCode ? parseMyanmarOdds(ouCode, customAliases) : null;
      if (bdCode && !parsedBd) {
        return setApiImportError(`${fixture.home} vs ${fixture.away}: BD rule “${bdCode}” ကို နားမလည်ပါ။`);
      }
      if (ouCode && !parsedOu) {
        return setApiImportError(`${fixture.home} vs ${fixture.away}: O/U rule “${ouCode}” ကို နားမလည်ပါ။`);
      }
      parsedByFixture.set(fixture.id, {
        bdCode,
        parsedBd,
        ouCode,
        parsedOu,
        bodyBaseSide: draft.bodyBaseSide,
        provisional: draft.provisional,
      });
    }

    let workingTeams = [...allTeams];
    let workingMatches = [...matches];
    let createdMatchCount = 0;
    let createdTeamCount = 0;
    let skippedExisting = 0;
    const now = new Date().toISOString();

    for (const destId of targets) {
      const destUsedCodes = new Set(workingTeams.filter(t => t.bookmaker === destId).map(t => t.code.toLowerCase()));
      const ensureTeamForApi = async (apiId: number, apiName: string): Promise<Team> => {
        const existingInDest = workingTeams.find(t =>
          t.bookmaker === destId && (
            (apiId && t.apiTeamId === apiId)
            || Boolean(t.apiName && normalizeApiName(t.apiName) === normalizeApiName(apiName))
            || normalizeTeamName(t.name) === normalizeTeamName(apiName)
          ));
        if (existingInDest) {
          if ((!existingInDest.apiTeamId && apiId) || (!existingInDest.apiName && apiName)) {
            const patched: Team = {
              ...existingInDest,
              apiTeamId: existingInDest.apiTeamId ?? (apiId || undefined),
              apiName: existingInDest.apiName ?? apiName,
              voiceName: existingInDest.voiceName ?? apiName,
            };
            workingTeams = workingTeams.map(t => t.id === existingInDest.id ? patched : t);
            return patched;
          }
          return existingInDest;
        }
        const donor = workingTeams.find(t =>
          (apiId && t.apiTeamId === apiId)
          || Boolean(t.apiName && normalizeApiName(t.apiName) === normalizeApiName(apiName))
          || normalizeTeamName(t.name) === normalizeTeamName(apiName));
        const newId = uid();
        const code = donor?.code && !destUsedCodes.has(donor.code.toLowerCase())
          ? (() => { destUsedCodes.add(donor.code.toLowerCase()); return donor.code.toLowerCase(); })()
          : suggestApiShortCode(apiName, destUsedCodes);
        const voiceCopied = donor?.hasVoiceClip ? await window.footballPos.teamVoice.copy(donor.id, newId) : false;
        const created: Team = {
          id: newId,
          bookmaker: destId,
          ...(donor?.sourceId ? { sourceId: donor.sourceId } : {}),
          name: donor?.name ?? apiName,
          code,
          voiceName: donor?.voiceName ?? apiName,
          hasVoiceClip: voiceCopied,
          ...(apiId ? { apiTeamId: apiId } : {}),
          apiName,
        };
        workingTeams.push(created);
        createdTeamCount += 1;
        return created;
      };

      const destDayMatches = workingMatches.filter(m => m.date === activeDate && m.bookmaker === destId);
      for (const fixture of selectedFixtures) {
        const swapped = Boolean(apiImportSwappedIds[fixture.id]);
        const leftApi = swapped ? { id: fixture.awayId, name: fixture.away } : { id: fixture.homeId, name: fixture.home };
        const rightApi = swapped ? { id: fixture.homeId, name: fixture.home } : { id: fixture.awayId, name: fixture.away };
        const leftTeam = await ensureTeamForApi(leftApi.id, leftApi.name);
        const rightTeam = await ensureTeamForApi(rightApi.id, rightApi.name);

        if (findSameMatchInChannel(destDayMatches, leftTeam.name, rightTeam.name, fixture.id)) {
          skippedExisting += 1;
          continue;
        }

        const spec = parsedByFixture.get(fixture.id)!;
        const rules: Rule[] = [
          ...(spec.parsedBd ? [{
            id: uid(),
            market: 'body' as const,
            code: spec.bdCode,
            ...spec.parsedBd,
            bodyBaseSide: spec.bodyBaseSide,
            status: 'active' as const,
            effectiveAt: now,
            provisional: spec.provisional,
          }] : []),
          ...(spec.parsedOu ? [{
            id: uid(),
            market: 'total' as const,
            code: spec.ouCode,
            ...spec.parsedOu,
            status: 'active' as const,
            effectiveAt: now,
            provisional: spec.provisional,
          }] : []),
        ];

        const final = finalApiStatuses.has(fixture.status);
        const apiHomeScore = fixture.fullTimeHome ?? fixture.homeScore;
        const apiAwayScore = fixture.fullTimeAway ?? fixture.awayScore;
        const hasFinalScore = final && apiHomeScore !== null && apiAwayScore !== null;

        const createdMatch: Match = {
          id: uid(),
          date: activeDate,
          bookmaker: destId,
          time: mmTimeHHMM(fixture.kickoffAt),
          home: leftTeam.name,
          away: rightTeam.name,
          homeScore: hasFinalScore ? (swapped ? apiAwayScore : apiHomeScore) : null,
          awayScore: hasFinalScore ? (swapped ? apiHomeScore : apiAwayScore) : null,
          postponed: false,
          kickoffAt: fixture.kickoffAt,
          apiFixtureId: fixture.id,
          apiHome: fixture.home,
          apiAway: fixture.away,
          apiSidesReversed: swapped,
          apiStatus: fixture.status,
          apiLeague: fixture.league,
          ...(hasFinalScore ? { resultSource: 'api-football' as const } : {}),
          resultCheckedAt: now,
          rules,
        };
        workingMatches.push(createdMatch);
        destDayMatches.push(createdMatch);
        createdMatchCount += 1;
      }
    }

    if (createdMatchCount === 0 && createdTeamCount === 0) {
      return setApiImportError('ရွေးထားသော Channel များတွင် ဤ Match များ အားလုံး ရှိပြီးသားဖြစ်သည်။');
    }
    await save({ ...store, teams: workingTeams, matches: workingMatches });
    setApiImportModalOpen(false);
    flash(`API မှ Match ${createdMatchCount} ပွဲ${createdTeamCount ? ` · Team အသစ် ${createdTeamCount} သင်း` : ''}${skippedExisting ? ` (ရှိပြီးသား ${skippedExisting} ပွဲ ကျော်ခဲ့သည်)` : ''} ထည့်ပြီးပါပြီ။`);
  };
  const sortFixturesForMatch = (match: Match, fixtures: ApiFixture[]) => {
    const targetTime = new Date(match.kickoffAt ?? kickoffIso(match.date, match.time, match.time < '06:00')).valueOf();
    const left = teams.find(team => team.name === match.home); const right = teams.find(team => team.name === match.away);
    const knownTeamHits = (fixture: ApiFixture) => [left, right].filter(team => team && (teamMatchesApi(team, fixture.homeId, fixture.home) || teamMatchesApi(team, fixture.awayId, fixture.away))).length;
    return [...fixtures].sort((a, b) => knownTeamHits(b) - knownTeamHits(a) || Math.abs(new Date(a.kickoffAt).valueOf() - targetTime) - Math.abs(new Date(b.kickoffAt).valueOf() - targetTime));
  };
  const openFixtureForMatch = async (match: Match) => {
    const searchDate = kickoffLocalDate(match.kickoffAt) || (match.time < '06:00' ? nextDate(match.date) : match.date);
    const fixtures = sortFixturesForMatch(match, await fetchFixturesForWindow(match.date, 'night_window', searchDate, false));
    setFixtureFilter('');
    setFixturePicker({ match, fixtures, rangeMode: 'night_window', searchDate, league: 'ALL', upcomingOnly: false });
  };
  const teamMatchesApi = (team: Team | undefined, apiId: number, apiName: string) => {
    if (!team) return false;
    if (team.apiTeamId) return team.apiTeamId === apiId;
    const knownName = team.apiName?.trim() || team.voiceName?.trim();
    return Boolean(knownName && normalizeApiName(knownName) === normalizeApiName(apiName));
  };
  const mappedFixtureForMatch = (match: Match, fixtures: ApiFixture[], teamList: Team[]) => {
    const left = teamList.find(team => team.name === match.home);
    const right = teamList.find(team => team.name === match.away);
    const targetTime = new Date(match.kickoffAt ?? kickoffIso(match.date, match.time, match.time < '06:00')).valueOf();
    const candidates = fixtures.flatMap(fixture => {
      if (Math.abs(new Date(fixture.kickoffAt).valueOf() - targetTime) > 3 * 60 * 60 * 1_000) return [];
      if (teamMatchesApi(left, fixture.homeId, fixture.home) && teamMatchesApi(right, fixture.awayId, fixture.away)) return [{ fixture, reversed: false }];
      if (teamMatchesApi(left, fixture.awayId, fixture.away) && teamMatchesApi(right, fixture.homeId, fixture.home)) return [{ fixture, reversed: true }];
      return [];
    });
    return candidates.length === 1 ? candidates[0] : null;
  };
  const matchWithFixture = (match: Match, fixture: ApiFixture, apiSidesReversed: boolean): Match => ({
    ...match,
    time: new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Yangon', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(fixture.kickoffAt)),
    kickoffAt: fixture.kickoffAt, apiFixtureId: fixture.id, apiHome: fixture.home, apiAway: fixture.away, apiSidesReversed,
    apiStatus: fixture.status, apiLeague: fixture.league, resultCheckedAt: new Date().toISOString(),
    homeScore: null, awayScore: null, resultSource: undefined,
  });
  const learnApiTeamsForChannel = (teamList: Team[], match: Match, fixture: ApiFixture, reversed: boolean) => {
    const leftApi = reversed ? { id: fixture.awayId, name: fixture.away } : { id: fixture.homeId, name: fixture.home };
    const rightApi = reversed ? { id: fixture.homeId, name: fixture.home } : { id: fixture.awayId, name: fixture.away };
    return teamList.map(team => {
      if (team.bookmaker !== match.bookmaker) return team;
      if (team.name === match.home) return { ...team, apiTeamId: leftApi.id, apiName: leftApi.name };
      if (team.name === match.away) return { ...team, apiTeamId: rightApi.id, apiName: rightApi.name };
      return team;
    });
  };
  const learnApiTeams = (teamList: Team[], match: Match, fixture: ApiFixture, reversed: boolean) => learnApiTeamsForChannel(teamList, match, fixture, reversed);
  const learnExistingApiNames = (teamList: Team[]) => matches.filter(match => match.bookmaker === activeBookmaker).reduce((knownTeams, match) => {
    if (!match.apiHome || !match.apiAway) return knownTeams;
    const leftName = match.apiSidesReversed ? match.apiAway : match.apiHome;
    const rightName = match.apiSidesReversed ? match.apiHome : match.apiAway;
    return knownTeams.map(team => team.name === match.home && !team.apiName ? { ...team, apiName: leftName } : team.name === match.away && !team.apiName ? { ...team, apiName: rightName } : team);
  }, teamList);
  const matchTeam = (match: Match, name: string) => allTeams.find(team => team.bookmaker === match.bookmaker && team.name === name);
  const sameTeamIdentity = (left: Team | undefined, leftName: string, right: Team | undefined, rightName: string) => {
    if (left && right && (left.sourceId ?? left.id) === (right.sourceId ?? right.id)) return true;
    if (left?.apiTeamId && right?.apiTeamId) return left.apiTeamId === right.apiTeamId;
    return normalizeTeamName(leftName) === normalizeTeamName(rightName);
  };
  const linkedReferenceForMatch = (target: Match) => {
    const targetHome = matchTeam(target, target.home); const targetAway = matchTeam(target, target.away);
    const targetTime = new Date(target.kickoffAt ?? kickoffIso(target.date, target.time, target.time < '06:00')).valueOf();
    const candidates = matches.flatMap(reference => {
      if (reference.bookmaker === target.bookmaker || reference.date !== target.date || !reference.apiFixtureId || !reference.apiHome || !reference.apiAway) return [];
      const referenceTime = new Date(reference.kickoffAt ?? kickoffIso(reference.date, reference.time, reference.time < '06:00')).valueOf();
      if (Math.abs(referenceTime - targetTime) > 6 * 60 * 60 * 1_000) return [];
      const referenceHome = matchTeam(reference, reference.home); const referenceAway = matchTeam(reference, reference.away);
      const direct = sameTeamIdentity(targetHome, target.home, referenceHome, reference.home) && sameTeamIdentity(targetAway, target.away, referenceAway, reference.away);
      const swapped = sameTeamIdentity(targetHome, target.home, referenceAway, reference.away) && sameTeamIdentity(targetAway, target.away, referenceHome, reference.home);
      return direct || swapped ? [{ reference, swapped }] : [];
    });
    const fixtureIds = new Set(candidates.map(item => item.reference.apiFixtureId));
    return fixtureIds.size === 1 ? candidates[0] : null;
  };
  const matchWithReference = (match: Match, reference: Match, swapped: boolean): Match => ({
    ...match,
    time: reference.time,
    kickoffAt: reference.kickoffAt,
    apiFixtureId: reference.apiFixtureId,
    apiHome: reference.apiHome,
    apiAway: reference.apiAway,
    apiSidesReversed: swapped ? !Boolean(reference.apiSidesReversed) : Boolean(reference.apiSidesReversed),
    apiStatus: reference.apiStatus,
    apiLeague: reference.apiLeague,
    resultCheckedAt: new Date().toISOString(),
    homeScore: null,
    awayScore: null,
    resultSource: undefined,
  });
  const learnReferenceTeams = (teamList: Team[], target: Match, reference: Match, swapped: boolean) => {
    const referenceHome = matchTeam(reference, reference.home); const referenceAway = matchTeam(reference, reference.away);
    const referenceHomeApi = reference.apiSidesReversed ? reference.apiAway : reference.apiHome;
    const referenceAwayApi = reference.apiSidesReversed ? reference.apiHome : reference.apiAway;
    const targetHomeSource = swapped ? { team: referenceAway, apiName: referenceAwayApi } : { team: referenceHome, apiName: referenceHomeApi };
    const targetAwaySource = swapped ? { team: referenceHome, apiName: referenceHomeApi } : { team: referenceAway, apiName: referenceAwayApi };
    return teamList.map(team => {
      const source = team.name === target.home ? targetHomeSource : team.name === target.away ? targetAwaySource : null;
      if (!source) return team;
      return { ...team, apiTeamId: team.apiTeamId ?? source.team?.apiTeamId, apiName: team.apiName ?? source.team?.apiName ?? source.apiName };
    });
  };
  const linkApiFixture = async (match: Match) => {
    if (!apiKeyConfigured) return flash('Settings → Automation တွင် Shared Server URL သို့မဟုတ် ကိုယ်ပိုင် API-Football key အရင်ချိတ်ဆက်ပါ။');
    try {
      setBulkApiQueue([]);
      await openFixtureForMatch(match);
    } catch (error) { flash(error instanceof Error ? error.message : 'Fixture ရှာမရပါ။'); }
  };
  const reloadFixturePicker = async (
    mode: 'night_window' | 'active_day' | 'tomorrow' | 'custom',
    customDate: string,
    refresh = false,
  ) => {
    if (!fixturePicker || fixturePickerLoading) return;
    setFixturePickerLoading(true);
    try {
      const fixtures = await fetchFixturesForWindow(fixturePicker.match.date, mode, customDate, refresh);
      const sorted = sortFixturesForMatch(fixturePicker.match, fixtures);
      setFixturePicker(current => current ? { ...current, rangeMode: mode, searchDate: customDate, fixtures: sorted } : null);
    } catch (error) { flash(error instanceof Error ? error.message : 'Fixture ရှာမရပါ။'); }
    finally { setFixturePickerLoading(false); }
  };
  const chooseApiFixture = async (fixture: ApiFixture, apiSidesReversed: boolean) => {
    if (!store || !fixturePicker) return;
    const sourceMatch = fixturePicker.match;
    const alreadyLinked = matches.find(match => match.id !== sourceMatch.id
      && match.date === sourceMatch.date
      && match.bookmaker === sourceMatch.bookmaker
      && match.apiFixtureId === fixture.id);
    if (alreadyLinked) return flash(`ဒီ API fixture ကို ${alreadyLinked.home} vs ${alreadyLinked.away} နှင့် ချိတ်ထားပြီးသားဖြစ်သည်။`);
    const final = finalApiStatuses.has(fixture.status);
    const apiHomeScore = fixture.fullTimeHome ?? fixture.homeScore;
    const apiAwayScore = fixture.fullTimeAway ?? fixture.awayScore;
    const applyWithScore = (target: Match, reversed: boolean): Match => {
      const base = matchWithFixture(target, fixture, reversed);
      if (final && apiHomeScore !== null && apiAwayScore !== null) {
        return {
          ...base,
          homeScore: reversed ? apiAwayScore : apiHomeScore,
          awayScore: reversed ? apiHomeScore : apiAwayScore,
          postponed: false,
          resultSource: 'api-football',
        };
      }
      return base;
    };

    const updated = applyWithScore(sourceMatch, apiSidesReversed);
    const remaining = bulkApiQueue.filter(id => id !== updated.id);
    let updatedMatches = matches.map(match => match.id === updated.id ? updated : match);
    let workingAllTeams = learnApiTeamsForChannel([...allTeams], sourceMatch, fixture, apiSidesReversed);

    let syncedOtherCount = 0;
    if (fixtureApplyAllChannels && otherChannels.length > 0) {
      for (const destChannel of otherChannels) {
        const destDayMatches = updatedMatches.filter(m => m.date === sourceMatch.date && m.bookmaker === destChannel.id);
        const target = findSameMatchInChannel(destDayMatches, sourceMatch.home, sourceMatch.away, fixture.id)
          ?? (sourceMatch.apiFixtureId ? destDayMatches.find(m => m.apiFixtureId === sourceMatch.apiFixtureId) : undefined);
        if (!target) continue;
        const conflict = destDayMatches.find(m => m.id !== target.id && m.apiFixtureId === fixture.id);
        if (conflict) continue;
        const swappedToSource = normalizeTeamName(target.home) === normalizeTeamName(sourceMatch.away)
          && normalizeTeamName(target.away) === normalizeTeamName(sourceMatch.home);
        const destReversed = swappedToSource ? !apiSidesReversed : apiSidesReversed;
        const syncedMatch = applyWithScore(target, destReversed);
        updatedMatches = updatedMatches.map(m => m.id === target.id ? syncedMatch : m);
        workingAllTeams = learnApiTeamsForChannel(workingAllTeams, target, fixture, destReversed);
        syncedOtherCount += 1;
      }
    }

    let updatedActiveTeams = workingAllTeams.filter(team => team.bookmaker === activeBookmaker);
    const usedFixtureIds = new Set(updatedMatches
      .filter(match => match.apiFixtureId && match.date === sourceMatch.date && match.bookmaker === sourceMatch.bookmaker)
      .map(match => match.apiFixtureId as number));
    const unresolved: string[] = [];
    let newlyAutoLinked = 0;
    for (const id of remaining) {
      const queued = updatedMatches.find(match => match.id === id);
      if (!queued) continue;
      const date = kickoffLocalDate(queued.kickoffAt) || (queued.time < '06:00' ? nextDate(queued.date) : queued.date);
      const mapped = mappedFixtureForMatch(queued, fixtureDateCache.current.get(date) ?? [], updatedActiveTeams);
      if (!mapped || usedFixtureIds.has(mapped.fixture.id)) { unresolved.push(id); continue; }
      const linked = matchWithFixture(queued, mapped.fixture, mapped.reversed);
      updatedMatches = updatedMatches.map(match => match.id === id ? linked : match);
      updatedActiveTeams = learnApiTeams(updatedActiveTeams, queued, mapped.fixture, mapped.reversed);
      usedFixtureIds.add(mapped.fixture.id); newlyAutoLinked += 1;
    }
    const finalAllTeams = [...workingAllTeams.filter(team => team.bookmaker !== activeBookmaker), ...updatedActiveTeams];
    await save({ ...store, teams: finalAllTeams, matches: updatedMatches });
    setBulkApiQueue(unresolved);
    setFixturePicker(null);
    const syncNote = syncedOtherCount > 0 ? ` · အခြား Channel ${syncedOtherCount} ခုသို့ပါ Sync ပြီး` : '';
    if (unresolved.length) {
      const next = updatedMatches.find(match => match.id === unresolved[0]);
      if (next) await openFixtureForMatch(next);
      flash(`Team mapping မှတ်ထားပြီး${syncNote}${newlyAutoLinked ? ` · ${newlyAutoLinked} ပွဲ auto-link` : ''} · ကျန် ${unresolved.length} ပွဲ။`);
    } else flash(`API Fixture #${fixture.id} ချိတ်ပြီးပါပြီ${syncNote}${newlyAutoLinked ? ` · နောက်ထပ် ${newlyAutoLinked} ပွဲ auto-link ပြီးပါပြီ` : ''}။`);
  };
  const bulkLinkApiMatches = async () => {
    if (!store || bulkApiBusy) return;
    const targets = dayMatches.filter(match => !match.apiFixtureId);
    if (!targets.length) return flash('ဤစာရင်းရက်ရှိ match အားလုံး API ချိတ်ပြီးသားဖြစ်သည်။');
    setBulkApiBusy(true);
    try {
      let nextTeams = learnExistingApiNames(teams);
      let referenceCount = 0;
      const usedFixtureIds = new Set(matches
        .filter(match => match.apiFixtureId && match.date === activeDate && match.bookmaker === activeBookmaker)
        .map(match => match.apiFixtureId as number));
      let nextMatches = matches.map(match => {
        if (!targets.some(target => target.id === match.id)) return match;
        const linkedReference = linkedReferenceForMatch(match);
        const fixtureId = linkedReference?.reference.apiFixtureId;
        if (!linkedReference || !fixtureId || usedFixtureIds.has(fixtureId)) return match;
        usedFixtureIds.add(fixtureId); referenceCount += 1;
        nextTeams = learnReferenceTeams(nextTeams, match, linkedReference.reference, linkedReference.swapped);
        return matchWithReference(match, linkedReference.reference, linkedReference.swapped);
      });
      let remaining = targets.filter(target => !nextMatches.find(match => match.id === target.id)?.apiFixtureId);
      if (referenceCount) await save({ ...store, teams: withActiveTeams(nextTeams), matches: nextMatches });
      if (!remaining.length) {
        setBulkApiQueue([]);
        flash(`အခြား channel reference ဖြင့် Match ${referenceCount} ပွဲလုံး API auto-link ပြီးပါပြီ။ API request မသုံးပါ။`);
        return;
      }
      if (!apiKeyConfigured) {
        setBulkApiQueue(remaining.map(match => match.id));
        flash(`${referenceCount ? `အခြား channel reference ဖြင့် ${referenceCount} ပွဲ ချိတ်ပြီးပါပြီ။ ` : ''}ကျန် ${remaining.length} ပွဲအတွက် Settings → Automation တွင် Shared Server URL သို့မဟုတ် API-Football key ထည့်ပါ။`);
        return;
      }
      const dates = [...new Set(remaining.map(match => kickoffLocalDate(match.kickoffAt) || (match.time < '06:00' ? nextDate(match.date) : match.date)))];
      const fixturesByDate = new Map<string, ApiFixture[]>();
      for (const date of dates) fixturesByDate.set(date, await loadFixtureDate(date));
      let apiCount = 0;
      const unresolved: string[] = [];
      const remainingIds = new Set(remaining.map(match => match.id));
      nextMatches = nextMatches.map(match => {
        if (!remainingIds.has(match.id)) return match;
        const date = kickoffLocalDate(match.kickoffAt) || (match.time < '06:00' ? nextDate(match.date) : match.date);
        const mapped = mappedFixtureForMatch(match, fixturesByDate.get(date) ?? [], nextTeams);
        if (!mapped || usedFixtureIds.has(mapped.fixture.id)) { unresolved.push(match.id); return match; }
        apiCount += 1;
        usedFixtureIds.add(mapped.fixture.id);
        nextTeams = learnApiTeams(nextTeams, match, mapped.fixture, mapped.reversed);
        return matchWithFixture(match, mapped.fixture, mapped.reversed);
      });
      await save({ ...store, teams: withActiveTeams(nextTeams), matches: nextMatches });
      setBulkApiQueue(unresolved);
      if (unresolved.length) {
        const first = nextMatches.find(match => match.id === unresolved[0]);
        if (first) await openFixtureForMatch(first);
        flash(`${referenceCount ? `အခြား channel reference ${referenceCount} ပွဲ · ` : ''}API search ${apiCount} ပွဲ auto-link ပြီးပါပြီ။ မသိသေးသော ${unresolved.length} ပွဲကို တစ်ပွဲစီရွေးပါ။`);
      } else flash(`Match ${referenceCount + apiCount} ပွဲလုံး auto-link ပြီးပါပြီ${referenceCount ? ` · အခြား channel reference ${referenceCount} ပွဲ` : ''}။`);
    } catch (error) { flash(error instanceof Error ? error.message : 'API fixtures များကို မချိတ်နိုင်ပါ။'); }
    finally { setBulkApiBusy(false); }
  };
  const toggleApiSides = async (match: Match, applyAllChannels = true) => {
    if (!store || !match.apiFixtureId) return;
    const nextReversed = !match.apiSidesReversed;
    let workingTeams = [...allTeams];
    const swapTeamApiMemory = (target: Match, reversedAfter: boolean) => {
      const homeTeam = workingTeams.find(t => t.bookmaker === target.bookmaker && t.name === target.home);
      const awayTeam = workingTeams.find(t => t.bookmaker === target.bookmaker && t.name === target.away);
      const prevHomeApiId = homeTeam?.apiTeamId;
      const prevAwayApiId = awayTeam?.apiTeamId;
      const newLeftApiName = reversedAfter ? target.apiAway : target.apiHome;
      const newRightApiName = reversedAfter ? target.apiHome : target.apiAway;
      workingTeams = workingTeams.map(team => {
        if (team.bookmaker !== target.bookmaker) return team;
        if (team.name === target.home) {
          return {
            ...team,
            ...(prevAwayApiId ? { apiTeamId: prevAwayApiId } : {}),
            ...(newLeftApiName ? { apiName: newLeftApiName } : {}),
          };
        }
        if (team.name === target.away) {
          return {
            ...team,
            ...(prevHomeApiId ? { apiTeamId: prevHomeApiId } : {}),
            ...(newRightApiName ? { apiName: newRightApiName } : {}),
          };
        }
        return team;
      });
    };

    const touchedChannels: string[] = [];
    const nextMatches = matches.map(item => {
      if (item.id === match.id) {
        touchedChannels.push(item.bookmaker);
        swapTeamApiMemory(item, nextReversed);
        return {
          ...item,
          apiSidesReversed: nextReversed,
          homeScore: item.resultSource === 'api-football' ? item.awayScore : item.homeScore,
          awayScore: item.resultSource === 'api-football' ? item.homeScore : item.awayScore,
        };
      }
      if (
        applyAllChannels
        && item.date === match.date
        && item.apiFixtureId === match.apiFixtureId
      ) {
        const direct = sameTeamIdentity(matchTeam(item, item.home), item.home, matchTeam(match, match.home), match.home)
          && sameTeamIdentity(matchTeam(item, item.away), item.away, matchTeam(match, match.away), match.away);
        const swapped = !direct
          && sameTeamIdentity(matchTeam(item, item.home), item.home, matchTeam(match, match.away), match.away)
          && sameTeamIdentity(matchTeam(item, item.away), item.away, matchTeam(match, match.home), match.home);
        if (!direct && !swapped) return item;
        const targetReversed = swapped ? !nextReversed : nextReversed;
        if (Boolean(item.apiSidesReversed) === targetReversed) return item;
        touchedChannels.push(item.bookmaker);
        swapTeamApiMemory(item, targetReversed);
        return {
          ...item,
          apiSidesReversed: targetReversed,
          homeScore: item.resultSource === 'api-football' ? item.awayScore : item.homeScore,
          awayScore: item.resultSource === 'api-football' ? item.homeScore : item.awayScore,
        };
      }
      return item;
    });

    const nextStore = { ...store, teams: workingTeams, matches: nextMatches };
    await save(nextStore);
    if (store.settings.automation.autoExportPdf) {
      for (const chId of new Set(touchedChannels)) {
        const changedMatch = nextMatches.find(m => m.bookmaker === chId && m.date === match.date && m.apiFixtureId === match.apiFixtureId);
        if (changedMatch?.resultSource === 'api-football') {
          const report = automatedReport(nextStore, match.date, chId);
          if (report.count) await window.footballPos.data.exportPdfAuto(report.title, report.html);
        }
      }
    }
    const chCount = new Set(touchedChannels).size;
    flash(`API ဘက်ပြောင်း mapping ကို ${nextReversed ? 'ပြောင်း' : 'မူရင်း'} အဖြစ် ပြင်ပြီး (${chCount > 1 ? `Channel ${chCount} ခုနှင့် Team memory ပါ` : 'Team memory ပါ'} Update ပြီးပါပြီ)။`);
  };
  const processReadyReports = async (baseStore: Store, candidateKeys: string[]) => {
    const exported = new Set(baseStore.settings.automation.exportedReports);
    const sent = new Set(baseStore.settings.viberDelivery.sentReports);
    const pending = new Set(baseStore.settings.viberDelivery.pendingReports);
    let delivery = baseStore.settings.viberDelivery;
    const viberTargetIds = new Set(
      delivery.targetChannels !== undefined
        ? delivery.targetChannels
        : baseStore.settings.channels.filter(c => c.enabled).map(c => c.id)
    );
    const candidateDates = [...new Set(candidateKeys.map(key => key.split(':')[0]).filter(Boolean))].sort();
    for (const date of candidateDates) {
      const channelReports = baseStore.settings.channels.filter(channel => channel.enabled).map(channel => {
        const bookmakerValue = channel.id;
        const key = `${date}:${bookmakerValue}`;
        const groupBets = baseStore.bets.filter(bet => bet.date === date && bet.bookmaker === bookmakerValue);
        const involvedIds = new Set(groupBets.map(bet => bet.matchId));
        const ready = groupBets.length > 0 && [...involvedIds].every(id => {
          const match = baseStore.matches.find(item => item.id === id);
          return Boolean(match && (match.postponed || (match.homeScore !== null && match.awayScore !== null)));
        });
        return { bookmakerValue, channelName: channel.name, key, hasBets: groupBets.length > 0, ready };
      });
      const readyUnsent = channelReports.filter(item => item.ready && !sent.has(item.key));
      if (delivery.autoSend && delivery.groupName.trim()) {
        readyUnsent.filter(item => viberTargetIds.has(item.bookmakerValue)).forEach(item => pending.add(item.key));
      }

      // Exporting can happen as soon as each report is complete. Delivery is grouped by
      // accounting date: wait for every targeted channel that has bets before opening
      // Viber, then send all ready PDFs back-to-back in this automation cycle.
      const filePaths = new Map<string, string>();
      for (const item of readyUnsent) {
        if (!baseStore.settings.automation.autoExportPdf) continue;
        try {
          const report = automatedReport(baseStore, date, item.bookmakerValue);
          if (!report.count) continue;
          filePaths.set(item.key, await window.footballPos.data.exportPdfAuto(report.title, report.html));
          exported.add(item.key);
        } catch (error) {
          delivery = { ...delivery, lastStatus: 'failed', lastMessage: error instanceof Error ? error.message : 'PDF auto export မအောင်မြင်ပါ။' };
        }
      }

      if (!delivery.autoSend || !delivery.groupName.trim()) continue;
      const viberCandidateReports = channelReports.filter(item => viberTargetIds.has(item.bookmakerValue));
      const unsentExpected = viberCandidateReports.filter(item => item.hasBets && !sent.has(item.key));
      if (!unsentExpected.length || !unsentExpected.every(item => item.ready)) continue;

      const sentLabels: string[] = [];
      let sendFailed = false;
      for (const item of unsentExpected) {
        try {
          let filePath = filePaths.get(item.key) ?? '';
          if (!filePath) {
            const report = automatedReport(baseStore, date, item.bookmakerValue);
            if (!report.count) continue;
            filePath = await window.footballPos.data.exportPdfAuto(report.title, report.html);
            exported.add(item.key);
          }
          const result = await window.footballPos.viber.sendFile(delivery.groupName, filePath);
          if (!result.ok) {
            delivery = { ...delivery, lastStatus: 'failed', lastMessage: result.message };
            sendFailed = true;
            break;
          }
          sent.add(item.key);
          pending.delete(item.key);
          sentLabels.push(item.channelName);
        } catch (error) {
          delivery = { ...delivery, lastStatus: 'failed', lastMessage: error instanceof Error ? error.message : 'PDF auto export/send မအောင်မြင်ပါ။' };
          sendFailed = true;
          break;
        }
      }
      if (sentLabels.length && !sendFailed) {
        delivery = { ...delivery, lastStatus: 'sent', lastMessage: `${date} ${sentLabels.join(' + ')} PDF ကို Viber group သို့ အလိုအလျောက်ပို့ပြီးပါပြီ။`, lastSentAt: new Date().toISOString() };
      }
    }
    return {
      ...baseStore,
      settings: {
        ...baseStore.settings,
        automation: { ...baseStore.settings.automation, exportedReports: [...exported] },
        viberDelivery: { ...delivery, sentReports: [...sent], pendingReports: [...pending] },
      },
    };
  };
  const reportKeysForDates = (dates: string[]) => {
    const targetIds = new Set(
      store?.settings.viberDelivery.targetChannels !== undefined
        ? store.settings.viberDelivery.targetChannels
        : enabledChannels.map(c => c.id)
    );
    return [...new Set(dates)].flatMap(date => enabledChannels.filter(c => targetIds.has(c.id)).map(channel => `${date}:${channel.id}`));
  };
  const checkApiResults = async (manual = false) => {
    if (!store || !apiKeyConfigured || automationBusy) return;
    const linked = matches.filter(match => match.apiFixtureId && match.resultSource !== 'manual' && (!match.apiHome || !match.apiAway || !match.apiStatus || !finalApiStatuses.has(match.apiStatus) || match.homeScore === null || match.awayScore === null));
    const retryDeliveryKeys = store.settings.viberDelivery.autoSend ? store.settings.viberDelivery.pendingReports : [];
    const manualDeliveryKeys = manual && store.settings.viberDelivery.autoSend ? reportKeysForDates([activeDate]) : [];
    if (!linked.length && !retryDeliveryKeys.length && !manualDeliveryKeys.length) { if (manual) flash('စစ်ဆေးရန် ချိတ်ထားသော pending match မရှိပါ။'); return; }
    setAutomationBusy(true);
    try {
      if (!linked.length) {
        const sentBefore = new Set(store.settings.viberDelivery.sentReports).size;
        const deliveredStore = await processReadyReports(store, [...retryDeliveryKeys, ...manualDeliveryKeys]);
        await save(deliveredStore);
        if (manual) {
          const sentCount = new Set(deliveredStore.settings.viberDelivery.sentReports).size - sentBefore;
          flash(sentCount > 0 ? `Ready ဖြစ်သော PDF ${sentCount} ဖိုင်ကို Viber သို့ပို့ပြီးပါပြီ။` : 'လက်ရှိရက်၏ enabled channel report များကို စစ်ပြီးပါပြီ။ ပို့ရန် ready ဖြစ်သော PDF အသစ်မရှိပါ။');
        }
        return;
      }
      const fixtures: ApiFixture[] = [];
      const pendingDates = [...new Set(linked.map(match => kickoffLocalDate(match.kickoffAt) || match.date))].sort();
      for (const date of pendingDates) fixtures.push(...await window.footballPos.apiFootball.fixturesByDate(date));
      const byId = new Map(fixtures.map(fixture => [fixture.id, fixture]));
      let settledCount = 0;
      const checkedAt = new Date().toISOString();
      const nextMatches = matches.map(match => {
        if (!match.apiFixtureId || match.resultSource === 'manual') return match;
        const fixture = byId.get(match.apiFixtureId);
        if (!fixture) return match;
        const final = finalApiStatuses.has(fixture.status);
        const apiHomeScore = fixture.fullTimeHome ?? fixture.homeScore;
        const apiAwayScore = fixture.fullTimeAway ?? fixture.awayScore;
        const homeScore = match.apiSidesReversed ? apiAwayScore : apiHomeScore;
        const awayScore = match.apiSidesReversed ? apiHomeScore : apiAwayScore;
        if (final && homeScore !== null && awayScore !== null) { settledCount += match.homeScore === null || match.awayScore === null ? 1 : 0; return { ...match, homeScore, awayScore, postponed: false, apiHome: fixture.home, apiAway: fixture.away, apiLeague: fixture.league, apiStatus: fixture.status, resultSource: 'api-football' as const, resultCheckedAt: checkedAt }; }
        return { ...match, apiHome: fixture.home, apiAway: fixture.away, apiLeague: fixture.league, apiStatus: fixture.status, resultCheckedAt: checkedAt };
      });
      let nextStore: Store = { ...store, matches: nextMatches };
      await save(nextStore);
      // A result check is date-based, not tied to the channel currently selected in the UI.
      // When any channel has a match checked for an accounting date, evaluate every enabled channel so
      // a ready, unsent counterpart is not left behind until another result changes.
      const affectedDates = [
        ...linked.map(match => match.date),
        ...retryDeliveryKeys.map(key => key.split(':')[0]).filter(Boolean),
      ];
      const groupKeys = [...new Set([...reportKeysForDates(affectedDates), ...retryDeliveryKeys, ...manualDeliveryKeys])];
      const sentBefore = new Set(nextStore.settings.viberDelivery.sentReports).size;
      nextStore = await processReadyReports(nextStore, groupKeys);
      await save(nextStore);
      if (manual) {
        const sentCount = new Set(nextStore.settings.viberDelivery.sentReports).size - sentBefore;
        const resultMessage = settledCount ? `API မှ result ${settledCount} ပွဲ update လုပ်ပြီးပါပြီ။` : 'API စစ်ပြီးပါပြီ။ Final result အသစ်မရှိသေးပါ။';
        flash(sentCount > 0 ? `${resultMessage} PDF ${sentCount} ဖိုင်ကို Viber သို့ပို့ပြီးပါပြီ။` : resultMessage);
      }
    } catch (error) { if (manual) flash(error instanceof Error ? error.message : 'Result စစ်ဆေးမှု မအောင်မြင်ပါ။'); }
    finally { setAutomationBusy(false); }
  };
  checkApiResultsRef.current = checkApiResults;
  useEffect(() => {
    const automation = store?.settings.automation;
    if (!automation?.enabled || !apiKeyConfigured) { setNextAutomationCheckAt(null); return; }
    const pollMs = Math.max(5, automation.pollMinutes) * 60_000;
    const inWindow = () => inTimeWindow(myanmarClock(), automation.windowStart, automation.windowEnd);
    if (inWindow()) void checkApiResultsRef.current();
    setNextAutomationCheckAt(Date.now() + pollMs);
    const scheduler = window.setInterval(() => {
      setNextAutomationCheckAt(Date.now() + pollMs);
      if (inWindow()) void checkApiResultsRef.current();
    }, pollMs);
    return () => { window.clearInterval(scheduler); };
  }, [store?.settings.automation.enabled, store?.settings.automation.pollMinutes, store?.settings.automation.windowStart, store?.settings.automation.windowEnd, apiKeyConfigured]);
  const exportTransferFile = async () => {
    if (!store || transferBusy) return;
    if (!dayMatches.length && !dayBets.length) return flash(`${activeDate} အတွက် export လုပ်ရန် data မရှိပါ။`);
    setTransferBusy(true);
    try {
      const matchIds = new Map(dayMatches.map(match => [match.id, match.sourceId ?? match.id]));
      const ruleIds = new Map(dayMatches.flatMap(match => match.rules.map(rule => [`${match.id}:${rule.id}`, rule.sourceId ?? rule.id] as const)));
      const referencedTeamNames = new Set(dayMatches.flatMap(match => [normalizeTeamName(match.home), normalizeTeamName(match.away)]));
      const transferTeams = teams.filter(team => referencedTeamNames.has(normalizeTeamName(team.name))).map(team => {
        const { bookmaker: _bookmaker, hasVoiceClip: _hasVoiceClip, sourceId, ...rest } = team;
        return { ...rest, id: sourceId ?? team.id };
      });
      const transferMatches = dayMatches.map(match => {
        const { bookmaker: _bookmaker, date: _date, sourceId, rules, ...rest } = match;
        return { ...rest, id: sourceId ?? match.id, rules: rules.map(rule => { const { sourceId: ruleSourceId, ...ruleRest } = rule; return { ...ruleRest, id: ruleSourceId ?? rule.id }; }) };
      });
      const transferBets = sortBets(dayBets).map(bet => {
        const { bookmaker: _bookmaker, date: _date, sourceId, ruleSnapshot, ...rest } = bet;
        const mappedRuleId = ruleIds.get(`${bet.matchId}:${bet.ruleId}`) ?? bet.ruleId;
        const snapshot = ruleSnapshot ? (() => { const { sourceId: snapshotSourceId, ...snapshotRest } = ruleSnapshot; return { ...snapshotRest, id: snapshotSourceId ?? mappedRuleId }; })() : undefined;
        return { ...rest, id: sourceId ?? bet.id, matchId: matchIds.get(bet.matchId) ?? bet.matchId, ruleId: mappedRuleId, ruleSnapshot: snapshot };
      });
      const exported = await window.footballPos.transfer.export({ format: 'football-bet-pos-transfer', version: 1, packageId: uid(), exportedAt: new Date().toISOString(), sourceDate: activeDate, data: { teams: transferTeams, matches: transferMatches, bets: transferBets } });
      if (exported) flash(`${activeDate} data ကို .fbpos transfer file အဖြစ် export ပြီးပါပြီ။`);
    } catch (error) { flash(error instanceof Error ? error.message : 'Transfer file export မလုပ်နိုင်ပါ။'); }
    finally { setTransferBusy(false); }
  };
  const shareTeamsToChannel = async () => {
    if (!store || teamShareBusy) return;
    const destination = channels.find(channel => channel.id === transferDestination && channel.enabled);
    if (!destination || destination.id === activeBookmaker) return flash('Team ပို့မည့် အခြား channel ကိုရွေးပါ။');
    if (!teams.length) return flash(`${activeChannel?.name ?? activeBookmaker} တွင် share လုပ်ရန် Team မရှိပါ။`);
    if (!await askConfirm(`${activeChannel?.name ?? activeBookmaker} ရှိ Team ${teams.length} သင်းကို ${destination.name} သို့ share လုပ်မလား?\n\nရှိပြီးသား Team ကို မထပ်ထည့်ပါ။ API mapping၊ English voice name နှင့် ဖမ်းထားသော team voice ကိုပါ ကူးပေးမည်။`)) return;
    setTeamShareBusy(true);
    try {
      const { nextTeams, created, updated, copiedVoices } = await ensureTeamsInChannel(allTeams, teams, destination.id);
      await save({ ...store, teams: nextTeams });
      flash(`${destination.name} သို့ Team ${created} သင်းအသစ်ထည့်ပြီး ${updated} သင်း update လုပ်ပါပြီ · Voice ${copiedVoices} ခုကူးပြီးပါပြီ။`);
    } catch (error) { flash(error instanceof Error ? error.message : 'Team များကို share မလုပ်နိုင်ပါ။'); }
    finally { setTeamShareBusy(false); }
  };
  const chooseTransferFile = async () => {
    if (!store || transferBusy) return;
    setTransferBusy(true);
    try {
      const packageData = await window.footballPos.transfer.import();
      if (!packageData) return;
      if (!packageData.sourceDate || packageData.data.matches.some(match => !match.id || !Array.isArray(match.rules)) || packageData.data.bets.some(bet => !bet.id || !bet.matchId || !bet.ruleId)) throw new Error('Transfer data structure မပြည့်စုံပါ။');
      const importedMatchRules = new Map(packageData.data.matches.map(match => [match.id, new Set(match.rules.map(rule => rule.id))]));
      if (packageData.data.bets.some(bet => !importedMatchRules.get(bet.matchId)?.has(bet.ruleId))) throw new Error('Transfer file ထဲရှိ record နှင့် match/rule ဆက်စပ်မှု မမှန်ပါ။');
      const usedCodes = new Set(teams.map(team => team.code.toLowerCase()));
      const teamPlans = packageData.data.teams.map(source => {
        const existing = teams.find(team => team.sourceId === source.id || team.id === source.id || (source.apiTeamId && team.apiTeamId === source.apiTeamId) || normalizeTeamName(team.name) === normalizeTeamName(source.name));
        return { source, existing, code: existing?.code ?? uniqueImportCode(source.code, usedCodes) };
      });
      const duplicateMatchIds = new Set(packageData.data.matches.filter(source => matches.some(match => match.bookmaker === activeBookmaker && match.date === activeDate && (match.sourceId === source.id || match.id === source.id))).map(match => match.id));
      const duplicateBetIds = new Set(packageData.data.bets.filter(source => bets.some(bet => bet.bookmaker === activeBookmaker && bet.date === activeDate && (bet.sourceId === source.id || bet.id === source.id))).map(bet => bet.id));
      setTransferPreview({ packageData, teamPlans, newMatches: packageData.data.matches.length - duplicateMatchIds.size, duplicateMatches: duplicateMatchIds.size, newBets: packageData.data.bets.length - duplicateBetIds.size, duplicateBets: duplicateBetIds.size });
    } catch (error) { flash(error instanceof Error ? error.message : 'Transfer file import မလုပ်နိုင်ပါ။'); }
    finally { setTransferBusy(false); }
  };
  const updateImportTeamCode = (sourceId: string, code: string) => setTransferPreview(current => current ? { ...current, teamPlans: current.teamPlans.map(plan => plan.source.id === sourceId ? { ...plan, code } : plan) } : null);
  const confirmTransferImport = async () => {
    if (!store || !transferPreview || transferBusy) return;
    const newPlans = transferPreview.teamPlans.filter(plan => !plan.existing);
    const codes = [...teams.map(team => team.code.toLowerCase()), ...newPlans.map(plan => plan.code.trim().toLowerCase())];
    if (newPlans.some(plan => !/^[a-z0-9]+$/.test(plan.code.trim().toLowerCase()))) return flash('Imported team short code များကို English letter/number ဖြင့်ဖြည့်ပါ။');
    if (new Set(codes).size !== codes.length) return flash('Imported team short code ထပ်နေပါသည်။ မတူသော code ပြင်ပေးပါ။');
    setTransferBusy(true);
    try {
      const backupPath = await window.footballPos.data.backup(store);
      const importedTeams: Team[] = newPlans.map(plan => ({ ...plan.source, id: uid(), sourceId: plan.source.id, bookmaker: activeBookmaker, code: plan.code.trim().toLowerCase(), hasVoiceClip: false }));
      const teamBySourceId = new Map<string, Team>();
      transferPreview.teamPlans.forEach(plan => { const target = plan.existing ?? importedTeams.find(team => team.sourceId === plan.source.id); if (target) teamBySourceId.set(plan.source.id, target); });
      const teamNameMap = new Map(transferPreview.teamPlans.map(plan => [normalizeTeamName(plan.source.name), (plan.existing ?? teamBySourceId.get(plan.source.id))?.name ?? plan.source.name]));
      const importedMatches: Match[] = [];
      const updatedExistingMatches = new Map<string, Match>();
      const matchBySourceId = new Map<string, Match>();
      const ruleBySourceKey = new Map<string, Rule>();
      for (const source of transferPreview.packageData.data.matches) {
        const existing = matches.find(match => match.bookmaker === activeBookmaker && match.date === activeDate && (match.sourceId === source.id || match.id === source.id));
        if (existing) {
          let updated = updatedExistingMatches.get(existing.id) ?? existing;
          source.rules.forEach(sourceRule => {
            let targetRule = updated.rules.find(rule => rule.sourceId === sourceRule.id || rule.id === sourceRule.id);
            if (!targetRule) {
              targetRule = { ...sourceRule, id: uid(), sourceId: sourceRule.id };
              updated = { ...updated, rules: [...updated.rules, targetRule] };
            }
            ruleBySourceKey.set(`${source.id}:${sourceRule.id}`, targetRule);
          });
          updatedExistingMatches.set(existing.id, updated);
          matchBySourceId.set(source.id, updated);
          continue;
        }
        const rules = source.rules.map(sourceRule => { const rule: Rule = { ...sourceRule, id: uid(), sourceId: sourceRule.id }; ruleBySourceKey.set(`${source.id}:${sourceRule.id}`, rule); return rule; });
        const nextDayKickoff = kickoffLocalDate(source.kickoffAt) === nextDate(transferPreview.packageData.sourceDate) || (!source.kickoffAt && source.time < '06:00');
        const match: Match = { ...source, id: uid(), sourceId: source.id, bookmaker: activeBookmaker, date: activeDate, home: teamNameMap.get(normalizeTeamName(source.home)) ?? source.home, away: teamNameMap.get(normalizeTeamName(source.away)) ?? source.away, kickoffAt: kickoffIso(activeDate, source.time, nextDayKickoff), rules };
        importedMatches.push(match); matchBySourceId.set(source.id, match);
      }
      const existingDayCount = bets.filter(bet => bet.bookmaker === activeBookmaker && bet.date === activeDate).length;
      const importedBets: Bet[] = [];
      for (const source of transferPreview.packageData.data.bets) {
        if (bets.some(bet => bet.bookmaker === activeBookmaker && bet.date === activeDate && (bet.sourceId === source.id || bet.id === source.id))) continue;
        const match = matchBySourceId.get(source.matchId);
        const rule = ruleBySourceKey.get(`${source.matchId}:${source.ruleId}`);
        if (!match || !rule) continue;
        const snapshot = source.ruleSnapshot ? { ...source.ruleSnapshot, id: rule.id, sourceId: source.ruleId } : structuredClone(rule);
        importedBets.push({ ...source, id: uid(), sourceId: source.id, bookmaker: activeBookmaker, date: activeDate, matchId: match.id, ruleId: rule.id, ruleSnapshot: snapshot, sortOrder: existingDayCount + importedBets.length });
      }
      const nextMatches = matches.map(match => updatedExistingMatches.get(match.id) ?? match);
      await save({ ...store, teams: [...allTeams, ...importedTeams], matches: [...nextMatches, ...importedMatches], bets: [...bets, ...importedBets] });
      setTransferPreview(null);
      flash(`Import ပြီးပါပြီ — Team ${importedTeams.length} · Match ${importedMatches.length} · Record ${importedBets.length}။ Backup: ${backupPath}`);
    } catch (error) { flash(error instanceof Error ? error.message : 'Transfer data import မလုပ်နိုင်ပါ။'); }
    finally { setTransferBusy(false); }
  };
  const transferDayData = async (mode: 'move' | 'copy') => {
    if (!store) return;
    const destination = transferDestination;
    const destinationChannel = channels.find(channel => channel.id === destination && channel.enabled);
    if (!destinationChannel || destination === activeBookmaker) return flash('Data ပို့မည့် အခြား channel ကိုရွေးပါ။');
    const destinationLabel = destinationChannel.name;
    if (!dayMatches.length && !dayBets.length) return flash(`${activeDate} အတွက် ပြောင်းရွှေ့ရန် data မရှိပါ။`);
    const destinationMatches = matches.filter(match => match.date === activeDate && match.bookmaker === destination).length;
    const destinationBets = bets.filter(bet => bet.date === activeDate && bet.bookmaker === destination).length;
    const warning = destinationMatches || destinationBets ? `\n\n${destinationLabel} တွင် ယနေ့ match ${destinationMatches} ပွဲ၊ record ${destinationBets} ခု ရှိပြီးသားဖြစ်သည်။ အသစ်များကို ထပ်ပေါင်းမည်။` : '';
    if (!await askConfirm(`${activeDate} မှ match ${dayMatches.length} ပွဲနှင့် record ${dayBets.length} ခုကို ${destinationLabel} သို့ ${mode === 'move' ? 'ရွှေ့' : 'ကူးယူ'}မလား?${warning}`)) return;
    const referencedNames = new Set(dayMatches.flatMap(match => [normalizeTeamName(match.home), normalizeTeamName(match.away)]));
    const destinationTeams = allTeams.filter(team => team.bookmaker === destination);
    const usedDestinationCodes = new Set(destinationTeams.map(team => team.code.toLowerCase()));
    const copiedDestinationTeams: Team[] = [];
    const destinationTeamName = new Map<string, string>();
    teams.filter(team => referencedNames.has(normalizeTeamName(team.name))).forEach(sourceTeam => {
      const existing = destinationTeams.find(team => (sourceTeam.apiTeamId && team.apiTeamId === sourceTeam.apiTeamId) || normalizeTeamName(team.name) === normalizeTeamName(sourceTeam.name));
      const target = existing ?? {
        ...structuredClone(sourceTeam),
        id: uid(),
        sourceId: sourceTeam.sourceId ?? sourceTeam.id,
        bookmaker: destination,
        code: uniqueImportCode(sourceTeam.code, usedDestinationCodes),
        hasVoiceClip: false,
      };
      if (!existing) copiedDestinationTeams.push(target);
      destinationTeamName.set(normalizeTeamName(sourceTeam.name), target.name);
    });
    const forDestination = (match: Match): Match => ({
      ...match,
      bookmaker: destination,
      home: destinationTeamName.get(normalizeTeamName(match.home)) ?? match.home,
      away: destinationTeamName.get(normalizeTeamName(match.away)) ?? match.away,
    });
    if (mode === 'move') {
      await save({
        ...store,
        teams: [...allTeams, ...copiedDestinationTeams],
        matches: matches.map(match => match.date === activeDate && match.bookmaker === activeBookmaker ? forDestination(match) : match),
        bets: bets.map(bet => bet.date === activeDate && bet.bookmaker === activeBookmaker ? { ...bet, bookmaker: destination } : bet),
      });
    } else {
      const matchIdMap = new Map<string, string>();
      const ruleIdMap = new Map<string, string>();
      const copiedMatches = dayMatches.map(match => {
        const matchId = uid();
        matchIdMap.set(match.id, matchId);
        const rules = match.rules.map(rule => { const ruleId = uid(); ruleIdMap.set(`${match.id}:${rule.id}`, ruleId); return { ...structuredClone(rule), id: ruleId, sourceId: rule.sourceId ?? rule.id }; });
        return forDestination({ ...structuredClone(match), id: matchId, sourceId: match.sourceId ?? match.id, rules });
      });
      const destinationOrderStart = bets.filter(bet => bet.date === activeDate && bet.bookmaker === destination).length;
      const copiedBets = sortBets(dayBets).flatMap((bet, index) => {
        const matchId = matchIdMap.get(bet.matchId);
        const ruleId = ruleIdMap.get(`${bet.matchId}:${bet.ruleId}`);
        if (!matchId || !ruleId) return [];
        const ruleSnapshot = bet.ruleSnapshot ? { ...structuredClone(bet.ruleSnapshot), id: ruleId } : undefined;
        return [{ ...structuredClone(bet), id: uid(), sourceId: bet.sourceId ?? bet.id, bookmaker: destination, matchId, ruleId, ruleSnapshot, sortOrder: destinationOrderStart + index }];
      });
      await save({ ...store, teams: [...allTeams, ...copiedDestinationTeams], matches: [...matches, ...copiedMatches], bets: [...bets, ...copiedBets] });
    }
    resetBetForm(); resetMatchForm(); setActiveBookmaker(destination);
    flash(`${activeDate} data ကို ${destinationLabel} သို့ ${mode === 'move' ? 'ရွှေ့' : 'ကူးယူ'}ပြီးပါပြီ။`);
  };
  (window as any).footballPosActions = { editMatch, deleteMatch, editBet, deleteBet, insertBetAfter, commitRuleChange, linkApiFixture, toggleApiSides, customAliases: store?.settings.customRuleAliases, saveCustomRuleAlias };
  const reportSummaryRows = (): [string, string][] => {
    const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '-' : ''}${money(value)}`;
    return [
      ['WIN gross', signed(grossWin)], ['WIN Com', signed(winCom)], ['WIN final', signed(netWin)],
      ['LOSE gross', signed(grossLoss)], ['LOSE Com', signed(loseCom)], ['LOSE final', signed(netLoss)],
      ...(commissionRate ? [[`Turnover Com (${commissionRate}%)`, signed(commissionEffect)] as [string, string]] : []),
      ['TOTAL', signed(total)],
    ];
  };
  const reportRows = () => {
    const exportSettlements = sortSettlements(daySettlements, 'ledger');
    const details = exportSettlements.map((s, i) => { const result = viewResult(s, activeCommission, store!.settings.view); return [String(i + 1), `${s.match.home} vs ${s.match.away}`, exportRuleLabel(s), selectionLabel(s), money(s.bet.amount), s.match.postponed ? 'P:P' : s.match.homeScore === null ? '' : `${s.match.homeScore}:${s.match.awayScore}`, result.gross > 0 ? String(s.band.rate) : '', result.gross < 0 ? String(s.band.rate) : '', result.gross > 0 ? money(result.gross) : '', result.gross < 0 ? `-${money(result.gross)}` : '', result.adjustment ? `${result.adjustment < 0 ? '-' : '+'}${money(result.adjustment)} (${adjustmentRate(result)}%)` : '', result.final ? `${result.final < 0 ? '-' : ''}${money(result.final)}` : '', s.label === 'Pending' ? 'Pending' : s.band.outcome === 'refund' ? 'Refund' : result.finalLabel]; });
    return [['No.', 'Match', 'Rule', 'ရွေးချယ်မှု', 'လောင်းငွေ', 'Result', '% (+)', '% (-)', 'WIN', 'LOSE', 'Com', 'Final', 'Status'], ...details, ['TOTAL', '', '', '', money(totalBetAmount), '', '', '', money(grossWin), `-${money(grossLoss)}`, `WIN ${winCom < 0 ? '-' : '+'}${money(winCom)} | LOSE ${loseCom < 0 ? '-' : '+'}${money(loseCom)}`, `${columnTotal < 0 ? '-' : ''}${money(columnTotal)}`, 'Final column total']];
  };
  const csvRows = () => [...reportRows(), [], ['Summary', 'Value'], ...reportSummaryRows()];
  const pdfCell = (value: string, column: number) => { const safe = escapeHtml(value); const positive = (column === 8 && Boolean(value)) || (column === 10 && value.startsWith('+')) || (column === 11 && Boolean(value) && !value.startsWith('-')); const negative = (column === 9 && Boolean(value)) || (column === 10 && value.startsWith('-')) || (column === 11 && value.startsWith('-')); return `<td class="${positive ? 'positive' : negative ? 'negative' : ''}">${safe}</td>`; };
  const exportPdf = async () => {
    const rows = reportRows();
    const summary = reportSummaryRows();
    const title = `${channelName(store!, activeBookmaker)} · ${store!.settings.view === 'dai' ? 'Dai View' : 'Player View'}`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;padding:22px;color:#13261a}h1{font-size:20px}h2{font-size:14px;margin:18px 0 6px}table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #8da393;padding:5px;text-align:left}th{background:#d6e7b0}.summary{width:320px}.summary td:last-child{text-align:right}.positive{color:#137645;font-weight:bold}.negative{color:#b23b36;font-weight:bold}.legend{font-size:10px;color:#5e715f}</style></head><body><h1>Football Bet POS — ${escapeHtml(title)} (${activeDate})</h1><table><thead><tr>${rows[0].map(x => `<th>${escapeHtml(x)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(r => `<tr>${r.map((x, index) => pdfCell(x, index)).join('')}</tr>`).join('')}</tbody></table><h2>Summary</h2><table class="summary"><thead><tr><th>Summary</th><th>Value</th></tr></thead><tbody>${summary.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td class="${value.startsWith('+') ? 'positive' : value.startsWith('-') ? 'negative' : ''}">${escapeHtml(value)}</td></tr>`).join('')}</tbody></table><p class="legend">↔ = BD မူရင်းအခြေခံ rule သည် ညာအသင်းဘက်ဖြစ်သည်။</p></body></html>`;
    if (await window.footballPos.data.exportPdf(`football-settlement-${channelFileName(store!, activeBookmaker)}-${activeDate}`, html)) flash('PDF export ပြီးပါပြီ။');
  };
  const testViberGroupSelection = async () => {
    if (!store || viberSendBusy) return;
    const groupName = store.settings.viberDelivery.groupName.trim();
    if (!groupName) return flash('Settings တွင် Viber group name အတိအကျ ထည့်ပါ။');
    setViberSendBusy(true);
    try {
      const result = await window.footballPos.viber.selectGroup(groupName);
      const nextDelivery = {
        ...store.settings.viberDelivery,
        lastStatus: result.ok ? 'idle' as const : 'failed' as const,
        lastMessage: result.message,
        lastSentAt: undefined,
      };
      await save({ ...store, settings: { ...store.settings, viberDelivery: nextDelivery } });
      flash(result.message);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Viber group ကို မရွေးနိုင်ပါ။';
      await save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, lastStatus: 'failed', lastMessage: message, lastSentAt: undefined } } });
      flash(message);
    }
    finally { setViberSendBusy(false); }
  };
  const sendCurrentReportToViber = async () => {
    if (!store || viberSendBusy) return;
    const delivery = store.settings.viberDelivery;
    if (!delivery.groupName.trim()) return flash('Settings တွင် Viber test group name အတိအကျ ထည့်ပါ။');
    const report = automatedReport(store, activeDate, activeBookmaker);
    if (!report.count) return flash(`${activeDate} အတွက် ပို့ရန် report record မရှိပါ။`);
    setViberSendBusy(true);
    try {
      const filePath = await window.footballPos.data.exportPdfAuto(report.title, report.html);
      const result = await window.footballPos.viber.sendFile(delivery.groupName, filePath);
      const reportKey = `${activeDate}:${activeBookmaker}`;
      const nextDelivery = {
        ...delivery,
        sentReports: result.ok ? [...new Set([...delivery.sentReports, reportKey])] : delivery.sentReports,
        pendingReports: result.ok ? delivery.pendingReports.filter(key => key !== reportKey) : delivery.pendingReports,
        lastStatus: result.ok ? 'sent' as const : 'failed' as const,
        lastMessage: result.message,
        lastSentAt: result.ok ? new Date().toISOString() : delivery.lastSentAt,
      };
      await save({ ...store, settings: { ...store.settings, viberDelivery: nextDelivery } });
      flash(result.message);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Viber သို့ PDF မပို့နိုင်ပါ။';
      await save({ ...store, settings: { ...store.settings, viberDelivery: { ...delivery, lastStatus: 'failed', lastMessage: message, lastSentAt: undefined } } });
      flash(message);
    } finally { setViberSendBusy(false); }
  };
  const automationSettings = store?.settings.automation;
  (window as Window & { footballPosReportMode?: boolean }).footballPosReportMode = page === 'report';
  const renderBulkImportBox = () => (
    <div className="bulk-import-box">
      <textarea value={bulkJson} onChange={e => { setBulkJson(e.target.value); setBulkPreview(null); setBulkError(''); }} spellCheck={false} placeholder={'[\n  {\n    "nextDay": true,\n    "time": "01:45",\n    "teams": ["လိုင်ယွန်", "ပဲလေ့စ်"],\n    "bd": "D",\n    "ou": "3D"\n  }\n]'}/>
      <div className="bulk-actions"><button type="button" className="secondary" onClick={() => { setBulkJson('[\n  {\n    "nextDay": true,\n    "time": "01:45",\n    "teams": ["လိုင်ယွန်", "ပဲလေ့စ်"],\n    "bd": "D",\n    "ou": "3D"\n  },\n  {\n    "nextDay": true,\n    "time": "01:45",\n    "teams": ["လေဗာကူဆင်", "လက်ပေါ့နန်"],\n    "bd": "1-50",\n    "ou": "4+90"\n  }\n]'); setBulkPreview(null); setBulkError(''); }}>နမူနာထည့်မည်</button><button type="button" onClick={parseBulkMatches}>JSON စစ်မည်</button></div>
      {bulkError && <div className="bulk-error">{bulkError}</div>}
      {bulkPreview && <div className="bulk-preview">
        <div className="bulk-summary"><b>✓ Match {bulkPreview.rows.length} ပွဲ မှန်ကန်သည်</b><span>Team အသစ် {Object.keys(bulkPreview.missingCodes).length} သင်း</span></div>
        {Object.keys(bulkPreview.missingCodes).length > 0 && <div className="bulk-team-codes">
          <b>Team အသစ်များအတွက် Quick Entry short code ဖြည့်ပါ</b>
          {Object.keys(bulkPreview.missingCodes).map(name => {
            const rawCode = bulkPreview.missingCodes[name] ?? '';
            const normCode = rawCode.trim().toLowerCase().replace(/\s+/g, '');
            const isDupe = normCode !== '' && bulkDuplicateCodes.has(normCode);
            return (
              <label key={name} className={isDupe ? 'duplicate-team-code' : undefined}>
                <span>{name}</span>
                <input
                  value={rawCode}
                  maxLength={12}
                  placeholder="ဥပမာ ly"
                  onChange={e => {
                    setBulkError('');
                    setBulkPreview(current => current ? { ...current, missingCodes: { ...current.missingCodes, [name]: e.target.value } } : null);
                  }}
                />
              </label>
            );
          })}
        </div>}
        <div className="bulk-match-preview">{bulkPreview.rows.map((row, index) => <div key={`${row.time}-${index}`}><span>{row.nextDay ? nextDate(activeDate) : activeDate} · {row.time}</span><b>{row.teams[0]} <em>vs</em> {row.teams[1]}</b><small>{row.bd ? `BD ${row.bd}` : ''}{row.bd && row.ou ? ' · ' : ''}{row.ou ? `O/U ${row.ou}` : ''}</small></div>)}</div>
        <div className="viber-channel-selector" style={{ marginTop: '12px' }}>
          <div className="analytics-filter-head" style={{ marginBottom: '6px' }}>
            <span className="viber-channel-selector-title" style={{ margin: 0 }}>
              ထည့်သွင်းမည့် Channel များ ({effectiveBulkTargets.length}/{enabledChannels.length})
            </span>
            <div style={{ display: 'flex', gap: '10px' }}>
              <button type="button" className="link" onClick={() => { setBulkTargetChannels([activeBookmaker]); setBulkError(''); }}>လက်ရှိ Channel တစ်ခုတည်း</button>
              <button type="button" className="link" onClick={() => { setBulkTargetChannels(enabledChannels.map(channel => channel.id)); setBulkError(''); }}>Channel အားလုံးရွေးမည်</button>
            </div>
          </div>
          <div className="viber-channel-chips">
            {enabledChannels.map(channel => {
              const checked = effectiveBulkTargets.includes(channel.id);
              return (
                <label key={channel.id} className={`viber-channel-chip ${checked ? 'active' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={e => {
                      const next = e.target.checked
                        ? [...new Set([...effectiveBulkTargets, channel.id])]
                        : effectiveBulkTargets.filter(id => id !== channel.id);
                      setBulkTargetChannels(next);
                      setBulkError('');
                    }}
                  />
                  <span>{channel.name}</span>
                </label>
              );
            })}
          </div>
          <small className="viber-channel-hint">
            ရွေးထားသော Channel အားလုံးထဲသို့ Match နှင့် Team အသစ်များ တစ်ခါတည်း ထည့်ပေးမည်။ (ရှိပြီးသား Match/Team များကို မထပ်ပါ)
          </small>
        </div>
        <button type="button" onClick={() => void saveBulkMatches()}>အားလုံးသိမ်းမည်</button>
      </div>}
    </div>
  );
  if (!licenseStatus) return <main className="loading">License စစ်ဆေးနေသည်…</main>;
  if (!licenseStatus.valid) {
    const reasonText =
      licenseStatus.reason === 'missing'
        ? 'License Key မထည့်သွင်းရသေးပါ။ အောက်ပါ Device ID ကို Admin ထံပေးပို့၍ License Key တောင်းခံပါ။'
        : licenseStatus.reason === 'expired'
          ? `License သက်တမ်းကုန်ဆုံးသွားပါပြီ (${licenseStatus.exp ?? '—'})။ သက်တမ်းတိုး License Key အသစ်ထည့်သွင်းပါ။`
          : licenseStatus.reason === 'wrong_device'
            ? 'ဤ License Key သည် ဤစက်အတွက် မဟုတ်ပါ။ ဤစက်၏ Device ID ဖြင့် ထုတ်ပေးထားသော Key ကိုသာ ထည့်သွင်းပါ။'
            : licenseStatus.reason === 'clock_tampered'
              ? 'စက်၏ နေ့စွဲ/အချိန် (System Clock) နောက်ပြန်ရွှေ့ထားသည်ကို တွေ့ရှိရပါသည်။ နေ့စွဲအမှန်ပြန်ပြင်ပြီး "ပြန်စစ်မည်" ကို နှိပ်ပါ။'
              : 'License Key မမှန်ကန်ပါ (သို့) ပျက်စီးနေပါသည်။';
    return <main className="license-gate">
      <section className="card license-card">
        <p className="eyebrow">OFFLINE LICENSE ACTIVATION</p>
        <h1>Football Bet POS</h1>
        <p className="license-reason-msg">{reasonText}</p>
        {licenseStatus.message && licenseStatus.message !== reasonText && <p className="muted" style={{ marginTop: 4 }}>{licenseStatus.message}</p>}
        <div className="license-device-box">
          <div>
            <small>YOUR DEVICE ID</small>
            <code>{licenseStatus.deviceId}</code>
          </div>
          <button type="button" className="secondary" onClick={() => void copyDeviceId()}>{deviceIdCopied ? '✓ Copy ပြီးပါပြီ' : '📋 Device ID Copy ယူမည်'}</button>
        </div>
        <form className="license-activate-form" onSubmit={e => { e.preventDefault(); void submitLicenseActivation(licenseKeyInput, 'gate'); }}>
          <label>
            License Key (FBPOS-...)
            <textarea rows={3} value={licenseKeyInput} onChange={e => setLicenseKeyInput(e.target.value)} placeholder="Admin ထံမှ ရရှိသော License Key ကို ဤနေရာတွင် Paste ချပါ…" spellCheck={false}/>
          </label>
          {licenseError && <div className="license-error-box">{licenseError}</div>}
          <div className="license-gate-actions">
            <button type="submit" disabled={licenseBusy}>{licenseBusy ? 'စစ်ဆေးနေသည်…' : '🔓 Activate လုပ်မည်'}</button>
            <button type="button" className="secondary" disabled={licenseBusy} onClick={() => void recheckLicenseStatus()}>🔄 ပြန်စစ်မည်</button>
          </div>
        </form>
        <p className="muted license-safe-note">မှတ်ချက် — သိမ်းဆည်းထားသော Match နှင့် လောင်းမှတ်တမ်း Data များကို မဖျက်ပါ။ License မှန်ကန်သည်နှင့် ချက်ချင်းပြန်ပေါ်လာပါမည်။</p>
      </section>
    </main>;
  }
  if (!store) return <main className="loading">Football Bet POS ဖွင့်နေသည်…</main>;
  const showExpiryWarning = typeof licenseStatus.daysLeft === 'number' && licenseStatus.daysLeft <= 7;
  return <main><header><div><p className="eyebrow">OFFLINE DESKTOP POS</p><h1>Football Bet POS</h1></div><div className="workspace-picker" style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}><div className="day-picker"><label>ဒိုင် / Channel<select value={activeBookmaker} onChange={e => { setActiveBookmaker(e.target.value); resetBetForm(); resetMatchForm(); }}>{enabledChannels.map(channel => <option value={channel.id} key={channel.id}>{channel.name}</option>)}</select></label><small>Match နှင့် လောင်းကြေး သီးခြားထားသည်</small></div><div className="day-picker"><label>အလုပ်လုပ်မည့်ရက်<input type="date" value={activeDate} onChange={e => { setActiveDate(e.target.value); resetBetForm(); resetMatchForm(); }}/></label><small>ရက်ပြောင်းလျှင် စာရင်းများ မပေါင်းပါ</small></div></div><nav>{([['matches','Matches & Rules'],['ledger','လောင်းမှတ်တမ်း'],['report','Daily Report'],['analytics','Analytics'],['settings','Settings']] as const).map(([id, text]) => <button key={id} className={page === id ? 'active' : ''} onClick={() => setPage(id)}>{text}</button>)}</nav></header>{showExpiryWarning && <div className="license-warning-banner"><span>⚠️ License သက်တမ်း {licenseStatus.daysLeft === 0 ? 'ယနေ့ ကုန်ဆုံးပါမည်' : `${licenseStatus.daysLeft} ရက်သာ ကျန်တော့သည်`} (သက်တမ်းကုန်ရက်: {licenseStatus.exp ?? '—'})</span><button type="button" className="secondary" onClick={() => { setPage('settings'); setSettingsTab('general'); }}>သက်တမ်းတိုးရန် →</button></div>}{notice && <div className="notice">{notice}</div>}<div className="page-content">
  {page === 'matches' && <div className="matches-workspace">
    {!onboardingDismissed && (teams.length === 0 || dayMatches.length === 0) && (
      <section className="card onboarding-guide compact-onboarding">
        <div className="onboarding-head">
          <div>
            <p className="eyebrow">QUICK START GUIDE</p>
            <h3>စတင်အသုံးပြုရန် အဆင့် (၃) ဆင့်</h3>
          </div>
          <button type="button" className="link" onClick={() => setOnboardingDismissed(true)}>✕ ပိတ်မည်</button>
        </div>
        <div className="onboarding-steps">
          <div className={`onboarding-step ${teams.length > 0 ? 'done' : ''}`}>
            <b>① Teams ({teams.length} သင်း)</b>
            <small>အသင်းအမည်နှင့် Quick Entry Short Code များ ထည့်ပါ။</small>
            <button type="button" className="secondary" onClick={() => setQuickTeamModalOpen(true)}>+ Team အမြန်ထည့်</button>
          </div>
          <div className={`onboarding-step ${dayMatches.length > 0 ? 'done' : ''}`}>
            <b>② Today Matches ({dayMatches.length} ပွဲ)</b>
            <small>API List မှ ရွေးထည့်ခြင်း၊ JSON Import သို့မဟုတ် + Match အသစ်ဖြင့် ထည့်ပါ။</small>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button type="button" className="secondary" onClick={() => void openApiMatchImport()}>🌐 API မှ Match ထည့်</button>
              <button type="button" className="secondary" onClick={() => setAiMatchModalOpen(true)}>🤖 AI Match/ကြေးထည့်</button>
              <button type="button" className="secondary" onClick={() => { setBulkModalOpen(true); setBulkError(''); }}>⚡ JSON Import</button>
              <button type="button" className="secondary" onClick={() => { resetMatchForm(); setMatchFormModalOpen(true); }}>+ Match အသစ်</button>
            </div>
          </div>
          <div className={`onboarding-step ${dayMatches.length > 0 && dayMatches.every(m => m.apiFixtureId) ? 'done' : ''}`}>
            <b>③ API Link &amp; Channel Sync</b>
            <small>API ချိတ်ပြီး ကျန် Channel များသို့ တစ်ချက်တည်း ကူးထည့်ပါ။</small>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button type="button" className="secondary" disabled={bulkApiBusy || dayMatches.length === 0} onClick={() => void bulkLinkApiMatches()}>🔗 API အားလုံးချိတ်</button>
              {otherChannels.length > 0 && <button type="button" className="secondary" disabled={dayMatches.length === 0} onClick={openCloneModal}>📤 Channel ကူး</button>}
            </div>
          </div>
        </div>
      </section>
    )}
    <article className="card scroll-list-card matches-full-card">
      <div className="matches-compact-header">
        <div className="matches-compact-title">
          <h2>{activeDate} · {activeChannel?.name ?? activeBookmaker} Match များ ({dayMatches.length})</h2>
        </div>
        <div className="matches-compact-actions">
          <button type="button" onClick={() => { resetMatchForm(); setMatchFormModalOpen(true); }}>+ Match အသစ်</button>
          <button type="button" className="secondary" onClick={() => void openApiMatchImport()}>🌐 API မှ Match ထည့်</button>
          <button type="button" className="secondary" onClick={() => setAiMatchModalOpen(true)}>🤖 AI Match/ကြေးထည့်</button>
          <button type="button" className="secondary" onClick={() => { setBulkModalOpen(true); setBulkError(''); }}>⚡ JSON Import</button>
          <button type="button" className={dayMatches.some(m => !m.apiFixtureId) ? '' : 'secondary'} disabled={bulkApiBusy || dayMatches.length === 0} onClick={() => void bulkLinkApiMatches()}>{bulkApiBusy ? 'API ရှာနေသည်…' : '🔗 API အားလုံးချိတ်'}</button>
          {dayMatches.some(m => !m.apiFixtureId) && (
            <button type="button" className="secondary" onClick={() => setAiAutoMapModalOpen(true)}>🤖 AI API Map</button>
          )}
          {otherChannels.length > 0 && <button type="button" className="secondary" disabled={dayMatches.length === 0} onClick={openCloneModal}>📤 Channel များသို့ ကူးမည်</button>}
          <button type="button" className="secondary" onClick={() => setQuickTeamModalOpen(true)}>👥 + Team</button>
        </div>
      </div>

      {enabledChannels.length > 1 && (
        <div className="channel-sync-strip compact-sync-strip">
          <small>Channel:</small>
          {enabledChannels.map(channel => {
            const chMatches = matches.filter(m => m.date === activeDate && m.bookmaker === channel.id);
            const linkedCount = chMatches.filter(m => m.apiFixtureId).length;
            const isActive = channel.id === activeBookmaker;
            return (
              <button
                key={channel.id}
                type="button"
                className={`channel-sync-pill ${isActive ? 'active' : ''} ${chMatches.length > 0 && linkedCount === chMatches.length ? 'synced' : ''}`}
                onClick={() => { setActiveBookmaker(channel.id); resetBetForm(); resetMatchForm(); }}
                title="ဤ Channel သို့ ပြောင်းကြည့်ရန် နှိပ်ပါ"
              >
                <b>{channel.name}</b>
                <span>{chMatches.length} · API {linkedCount}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="matches-utility-row">
        <div className="matches-utility-rule">
          {renderQuickRuleBox(true, false)}
        </div>
        <div className="matches-utility-search">
          <div className="match-list-search">
            <input value={matchListSearch} onChange={e => setMatchListSearch(e.target.value)} placeholder="🔍 Team, time, league, rule code ရှာရန်"/>
            {matchListSearch && <button type="button" className="link" onClick={() => setMatchListSearch('')}>ရှင်း</button>}
          </div>
          <span className="matches-count-pill">{visibleMatchCards.length} / {dayMatches.length} ပွဲ</span>
        </div>
      </div>

      <div className="card-scroll matches-scroll-area">
        {dayMatches.length === 0 ? (
          <p className="muted" style={{ padding: '12px 0' }}>
            ဤရက်အတွက် Match မရှိသေးပါ။ အပေါ်ရှိ <b>+ Match အသစ်</b> သို့မဟုတ် <b>⚡ JSON Import</b> ဖြင့် ထည့်နိုင်သည်။
          </p>
        ) : visibleMatchCards.length === 0 ? (
          <p className="empty">“{matchListSearch}” နှင့်ကိုက်ညီသော Match မတွေ့ပါ။</p>
        ) : (
          visibleMatchCards.map(m => <MatchCard key={m.id} match={m} onSave={saveResult}/>)
        )}
      </div>
    </article>
  </div>}
  {page === 'ledger' && (
    <section className="grid ledger-grid">
      <article className="card form-card">
        <div className="ledger-entry-header">
          <div>
            <h2>လောင်းမှတ်တမ်း ထည့်ရန်</h2>
            <p className="muted" style={{ marginBottom: 0 }}>{activeDate} · {activeChannel?.name ?? activeBookmaker}</p>
          </div>
          <div className="quick-mode-tabs" role="tablist" aria-label="Bet entry mode">
            <button type="button" role="tab" aria-selected={quickEntryMode === 'bet'} className={quickEntryMode === 'bet' ? 'selected' : ''} onClick={() => setQuickEntryMode('bet')}>⚡ Quick Bet</button>
            <button type="button" role="tab" aria-selected={quickEntryMode === 'manual'} className={quickEntryMode === 'manual' ? 'selected' : ''} onClick={() => setQuickEntryMode('manual')}>📝 Normal Bet</button>
            <button type="button" onClick={() => setAiBetModalOpen(true)}>🤖 AI Bet</button>
          </div>
        </div>

        {quickEntryMode === 'bet' ? (
          <QuickBetBox
            dayMatches={dayMatches}
            teams={teams}
            insertAfterBetId={insertAfterBetId}
            quickCandidates={quickCandidates}
            onClearInsertAfter={clearInsertAfterBetId}
            onClearCandidates={clearQuickCandidates}
            onSubmitQuickEntry={submitQuickEntry}
            onPickCandidate={(req, match) => void saveQuickBet(req, match)}
          />
        ) : (
          <form onSubmit={addBet}>
            {insertAfterBetId && <div className="late-entry-box"><b>↳ ရွေးထားသော record ၏နောက်တွင် ထည့်မည်</b><button type="button" className="link" style={{ float: 'right' }} onClick={() => setInsertAfterBetId(null)}>မထည့်တော့ပါ</button><small style={{ display: 'block', marginTop: '3px' }}>သိမ်းပြီးလျှင် နောက်က No. များ အလိုအလျောက်ရွှေ့မည်။</small></div>}
            {renderBetFields(
              betForm,
              patch => setBetForm(curr => ({ ...curr, ...patch })),
              matchSearch,
              setMatchSearch,
            )}
            <div className="form-actions">
              {(betForm.matchId || betForm.amount || betForm.note) && (
                <button type="button" className="secondary" onClick={resetBetForm}>✕ ရှင်းမည်</button>
              )}
              <button type="submit">+ လောင်းမှတ်တမ်း သိမ်းမည်</button>
            </div>
          </form>
        )}
      </article>

      <article className="card scroll-list-card">
        <h2>{activeDate} မှတ်တမ်းများ ({dayBets.length})</h2>
        <LedgerTable rows={daySettlements} settings={activeCommission} view={store.settings.view} onInsertAfter={handleLedgerInsertAfter} sortable />
      </article>
    </section>
  )}
  {page === 'settings' && <nav className="settings-tabs" aria-label="Settings sections">
    <button type="button" className={settingsTab === 'general' ? 'selected' : ''} onClick={() => setSettingsTab('general')}>⚙️ General</button>
    <button type="button" className={settingsTab === 'report' ? 'selected' : ''} onClick={() => setSettingsTab('report')}>📊 Report & Data</button>
    <button type="button" className={settingsTab === 'matches' ? 'selected' : ''} onClick={() => setSettingsTab('matches')}>⚽ Match Setup</button>
    <button type="button" className={settingsTab === 'voice' ? 'selected' : ''} onClick={() => setSettingsTab('voice')}>🔊 Voice</button>
    <button type="button" className={settingsTab === 'automation' ? 'selected' : ''} onClick={() => setSettingsTab('automation')}>🌙 Automation</button>
  </nav>}
  {page === 'settings' && settingsTab === 'general' && <div className="settings-card-stack"><section className="card appearance-card"><p className="eyebrow">APPEARANCE</p><h2>App Theme</h2><p className="muted">ညပိုင်းအသုံးပြုရာတွင် မျက်စိမစူးစေရန် Dark theme သို့ပြောင်းနိုင်သည်။ PDF report များသည် print ထုတ်ရန် Light ပုံစံအတိုင်းရှိမည်။</p><div className="theme-toggle" role="group" aria-label="App theme"><button type="button" className={store.settings.theme === 'light' ? 'selected' : ''} onClick={() => void save({ ...store, settings: { ...store.settings, theme: 'light' } })}>☀️ Light</button><button type="button" className={store.settings.theme === 'dark' ? 'selected' : ''} onClick={() => void save({ ...store, settings: { ...store.settings, theme: 'dark' } })}>🌙 Dark</button></div></section><section className="card license-settings-card"><p className="eyebrow">LICENSE & DEVICE</p><h2>License အခြေအနေ</h2><p className="muted">Offline Device-locked License ဖြစ်သည်။ သက်တမ်းတိုးလိုပါက အောက်ပါ Device ID ကို Admin ထံပေးပို့၍ Key အသစ်တောင်းခံနိုင်ပါသည်။</p><div className="license-meta-grid"><div><small>Device ID</small><div className="license-device-inline"><code>{licenseStatus.deviceId}</code><button type="button" className="secondary" onClick={() => void copyDeviceId()}>{deviceIdCopied ? '✓ Copied' : 'Copy'}</button></div></div><div><small>အခြေအနေ</small><strong className="license-active-pill">Active · {licenseStatus.daysLeft ?? 0} ရက်ကျန်</strong></div><div><small>သက်တမ်းကုန်ရက်</small><strong>{licenseStatus.exp ?? '—'}</strong></div>{licenseStatus.note && <div><small>မှတ်ချက် / အမည်</small><strong>{licenseStatus.note}</strong></div>}</div><form className="license-renewal-form" onSubmit={e => { e.preventDefault(); void submitLicenseActivation(renewalKeyInput, 'renewal'); }}><label>သက်တမ်းတိုး License Key အသစ် (FBPOS-...)<input value={renewalKeyInput} onChange={e => setRenewalKeyInput(e.target.value)} placeholder="Key အသစ်ထည့်ပြီး သက်တမ်းတိုးနိုင်သည်" spellCheck={false}/></label>{renewalError && <div className="license-error-box">{renewalError}</div>}<button type="submit" disabled={renewalBusy}>{renewalBusy ? 'စစ်ဆေးနေသည်…' : '🔄 License သက်တမ်းတိုးမည်'}</button></form></section><section className="card channel-management-card"><p className="eyebrow">CHANNEL MANAGEMENT</p><h2>ဒိုင် / Channel များ</h2><p className="muted">Channel တစ်ခုစီ၏ team list၊ match၊ လောင်းမှတ်တမ်း၊ commission နှင့် PDF သီးခြားဖြစ်သည်။ API key၊ automation schedule နှင့် Viber destination ကို အားလုံးမျှဝေသုံးသည်။</p><div className="channel-list">{channels.map(channel => <div className={channel.enabled ? '' : 'disabled'} key={channel.id}><span className="channel-status-dot"/><input key={`${channel.id}:${channel.name}`} defaultValue={channel.name} aria-label={`${channel.name} name`} onBlur={e => void renameChannel(channel, e.target.value)}/><small>{getChannelSettings(store, channel.id).mode === 'direct' ? 'Direct commission' : 'Summary / Messenger commission'}</small><button type="button" className="secondary" disabled={channel.id === activeBookmaker} onClick={() => void toggleChannel(channel)}>{channel.enabled ? 'Disable' : 'Enable'}</button></div>)}</div><form className="add-channel-form" onSubmit={addChannel}><label>Channel အသစ်<input value={newChannelName} onChange={e => setNewChannelName(e.target.value)} placeholder="ဥပမာ Channel 5"/></label><label>Commission Rule<select value={newChannelMode} onChange={e => setNewChannelMode(e.target.value as 'direct' | 'summary')}><option value="direct">Direct Rule (Win ဖြတ် / Lose ပြန်ပေး)</option><option value="summary">Summary Rule (Gross WIN / Turnover Com)</option></select></label><button type="submit">+ Channel ထည့်မည်</button></form><p className="muted">Channel အသစ်ထည့်စဉ် Commission Rule ကို ရွေးချယ်နိုင်သလို Report & Data Settings မှာလည်း အချိန်မရွေး ပြောင်းလဲနိုင်ပါသည်။</p></section></div>}
  {page === 'settings' && settingsTab === 'voice' && <section className="card voice-confirmation-card settings-tab-card">
    <p className="eyebrow">VOICE CONFIRMATION</p>
    <h2>လောင်းမှတ်တမ်း အသံဖြင့်အတည်ပြုရန်</h2>
    <p className="muted">Team၊ Body/Over/Down၊ ဂဏန်းနှင့် unit အသံဖိုင်ရှိလျှင် recorded voice ကိုသုံးမည်။ မဖမ်းရသေးသောအသံတိုင်းကို system voice ဖြင့် အလိုအလျောက် fallback ပြောမည်။ အသံမြန်နှုန်းသည် recorded နှင့် system voice နှစ်မျိုးလုံးကို သက်ရောက်သည်။</p>
    <label className="check" style={{ margin: '12px 0' }}><input type="checkbox" checked={store.settings.voiceConfirmation.enabled} onChange={e => { if (!e.target.checked) stopVoiceOutput(); void save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, enabled: e.target.checked } } }); }}/> Record သိမ်းပြီးတိုင်း အသံထွက်မည်</label>
    <div className="voice-controls"><label>အသံအားလုံး၏ မြန်နှုန်း<select value={store.settings.voiceConfirmation.rate} onChange={e => void save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, rate: Number(e.target.value) } } })}><option value={1}>Normal</option><option value={1.2}>Fast</option><option value={1.35}>Faster</option><option value={1.5}>Very fast</option></select></label><button type="button" className="secondary" disabled={!store.settings.voiceConfirmation.enabled} onClick={() => void testCommonVoice()}>🔊 Body 250,000 စမ်းမည်</button></div>
    <h3 className="common-voice-title">Common voice recordings</h3>
    <p className="muted">အသံတစ်ခုချင်းကိုပြောပြီး ရပ်ပြီးသိမ်းမည်ကိုနှိပ်ပါ။ မနှိပ်လျှင် ၃ စက္ကန့်တွင် အလိုအလျောက်သိမ်းမည်။</p>
    <div className="common-voice-grid">{commonVoiceOptions.map(option => {
      const hasClip = store.settings.voiceConfirmation.commonClips.includes(option.key);
      const recording = recordingCommonKey === option.key;
      const anyRecording = Boolean(recordingCommonKey || recordingTeamId);
      return <div className={`common-voice-item ${hasClip ? 'has-recording' : ''}`} key={option.key}>
        <b>{option.label}</b><small>{hasClip ? '🎙 Recorded' : 'System voice fallback'}</small>
        <div><button type="button" className={recording ? 'recording' : 'secondary'} disabled={(anyRecording && !recording) || commonVoiceBusyKey === option.key} onClick={() => recording ? stopTeamVoiceRecording() : void startCommonVoiceRecording(option.key, option.label)}>{recording ? '⏹ သိမ်း' : hasClip ? '🎙 ပြန်ဖမ်း' : '🎙 ဖမ်း'}</button>{hasClip && <button type="button" className="secondary" disabled={anyRecording || commonVoiceBusyKey === option.key} onClick={() => void previewCommonVoice(option.key)}>▶</button>}{hasClip && <button type="button" className="link danger" disabled={anyRecording || commonVoiceBusyKey === option.key} onClick={() => void removeCommonVoice(option.key, option.label)}>ဖျက်</button>}</div>
      </div>;
    })}</div>
  </section>}
  {page === 'settings' && settingsTab === 'automation' && <div className="settings-card-stack"><section className="card"><p className="eyebrow">OVERNIGHT AUTOMATION</p><h2>Fixture &amp; Result API Connection</h2><p className="muted">Admin Shared Server Feed သုံးပါက User များ API-Football key ထည့်စရာမလိုဘဲ Server cache မှတစ်ဆင့် မျှဝေသုံးနိုင်သည် (Quota အများကြီး သက်သာသည်)။ ကိုယ်ပိုင် API Key သုံးလိုပါကလည်း ပြောင်းသုံးနိုင်သည်။</p><div className="theme-toggle" role="group" aria-label="Fixture API source" style={{ marginBottom: '12px' }}><button type="button" className={(fixtureConfig?.source ?? 'server') === 'server' ? 'selected' : ''} onClick={() => void switchFixtureSource('server')}>☁️ Shared Server Feed (Default)</button><button type="button" className={fixtureConfig?.source === 'custom' ? 'selected' : ''} onClick={() => void switchFixtureSource('custom')}>🔑 Own API-Football Key</button></div>{(fixtureConfig?.source ?? 'server') === 'server' ? <>
    <label>Shared Fixture Server URL<input type="url" value={serverUrlInput} onChange={e => setServerUrlInput(e.target.value)} placeholder="https://your-admin.vercel.app"/></label>
    <button type="button" onClick={() => void saveServerUrl()}>Server URL သိမ်းမည်</button>
    <button type="button" className="secondary" onClick={() => void testApi()}>Connection စမ်းမည်</button>
  </> : <>
    <label>API Key (Own Key)<input type="password" autoComplete="off" value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} placeholder={fixtureConfig?.hasCustomKey ? 'Key သိမ်းပြီးသား — အသစ်ပြောင်းရန်သာ ထည့်ပါ' : 'API-Football key ထည့်ပါ'}/></label>
    <button type="button" onClick={() => void saveApiKey()}>Key လုံခြုံစွာသိမ်းမည်</button>
    <button type="button" className="secondary" onClick={() => void testApi()}>Connection စမ်းမည်</button>
  </>}{!apiMessage && (fixtureConfig?.source ?? 'server') === 'server' && fixtureConfig?.effectiveServerUrl && <p className="muted" style={{ color: '#1b5e36' }}>✓ Built-in Shared Server ချိတ်ဆက်ပြီးသားဖြစ်သည် ({fixtureConfig.effectiveServerUrl}) — User မှ ထပ်ထည့်စရာမလိုပါ။</p>}{apiMessage && <p className="muted">{apiMessage}</p>}<label className="check" style={{ margin: '14px 0 8px' }}><input type="checkbox" checked={store.settings.automation.enabled} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, enabled: e.target.checked } } })}/> ညပိုင်း result အလိုအလျောက်စစ်မည် · Computer/display awake ထားမည်</label><div className="form-grid"><label>စစ်ဆေးချိန်မှ<input type="time" value={store.settings.automation.windowStart} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, windowStart: e.target.value } } })}/></label><label>စစ်ဆေးချိန်အထိ<input type="time" value={store.settings.automation.windowEnd} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, windowEnd: e.target.value } } })}/></label><label>မိနစ်ခြား<input type="number" min="5" max="60" value={store.settings.automation.pollMinutes} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, pollMinutes: Math.max(5, Number(e.target.value) || 10) } } })}/></label></div><button type="button" disabled={automationBusy} onClick={() => void checkApiResults(true)}>{automationBusy ? 'စစ်ဆေးနေသည်…' : 'Result ယခုစစ်မည်'}</button><AutomationStatusBanner automationSettings={automationSettings} automationBusy={automationBusy} apiKeyConfigured={apiKeyConfigured} nextAutomationCheckAt={nextAutomationCheckAt}/></section>
  <section className="card viber-delivery-card"><p className="eyebrow">VIBER AUTO DELIVERY</p><h2>PDF ကို Viber Group သို့ပို့ရန်</h2><p className="muted">ပို့မည့်အချိန်တွင် configured group name ကို Viber conversation search ဖြင့်ရှာပြီး ရွေးပါမည်။ Accounting date တစ်ရက်တွင် ရွေးထားသော channel များ၌ data ရှိပါက အဆိုပါ report အားလုံး ready ဖြစ်သည်အထိစောင့်ပြီး PDF များကို တစ်ဆက်တည်းပို့မည်။</p><label>Viber Group Name<input value={store.settings.viberDelivery.groupName} onChange={e => void save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, groupName: e.target.value } } })} placeholder="ဥပမာ ဒိုင် gp စစ် test"/></label><button type="button" className="secondary" disabled={viberSendBusy || !store.settings.viberDelivery.groupName.trim()} onClick={() => void testViberGroupSelection()}>{viberSendBusy ? 'Viber ကိုစစ်နေသည်…' : 'Configured Group ကို ရှာဖွင့် စမ်းမည်'}</button><label className="check" style={{ margin: '14px 0 8px' }}><input type="checkbox" checked={store.settings.viberDelivery.autoSend} disabled={!store.settings.viberDelivery.groupName.trim()} onChange={e => void save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, autoSend: e.target.checked } } })}/> PDF ထွက်ပြီးလျှင် ဤ Viber group သို့ အလိုအလျောက်ပို့မည်</label><div className="viber-channel-selector"><div className="viber-channel-selector-title">Viber သို့ အလိုအလျောက် ပို့မည့် ဒိုင် / Channel များ:</div><div className="viber-channel-chips">{enabledChannels.map(channel => { const currentTargets = store.settings.viberDelivery.targetChannels ?? enabledChannels.map(c => c.id); const isChecked = currentTargets.includes(channel.id); return <label key={channel.id} className={`viber-channel-chip ${isChecked ? 'active' : ''}`}><input type="checkbox" checked={isChecked} onChange={e => { const next = e.target.checked ? [...new Set([...currentTargets, channel.id])] : currentTargets.filter(id => id !== channel.id); void save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, targetChannels: next } } }); }}/><span>{channel.name}</span></label>; })}</div><small className="viber-channel-hint">အမှန်ခြစ်ထားသော Channel များ၏ ပွဲများပြီးပါက Viber group သို့ အလိုအလျောက် ပို့မည်။ (အခြား Channel များကို စောင့်ဆိုင်းမည်မဟုတ်ပါ)</small></div><button type="button" disabled={viberSendBusy || !store.settings.viberDelivery.groupName.trim()} onClick={() => void sendCurrentReportToViber()}>{viberSendBusy ? 'Viber သို့ပို့နေသည်…' : `လက်ရှိ ${activeChannel?.name ?? activeBookmaker} Report PDF ကို Test ပို့မည်`}</button>{store.settings.viberDelivery.lastMessage && <div className={`automation-status ${store.settings.viberDelivery.lastStatus === 'sent' ? 'active' : ''}`}><span className="automation-dot"/><div><b>{store.settings.viberDelivery.lastMessage}</b>{store.settings.viberDelivery.lastSentAt && <small>{new Date(store.settings.viberDelivery.lastSentAt).toLocaleString('en-GB', { timeZone: 'Asia/Yangon' })}</small>}</div></div>}<p className="muted">App နှင့် Viber ကိုဖွင့်ထားရမည်။ Group name ကို အခြား chat နှင့် မတူအောင် unique ဖြစ်စေပါ။ ရှာဖွေရွေးချယ်မှု မအောင်မြင်လျှင် PDF မပို့ဘဲ နောက် interval တွင် retry လုပ်သည်။ ပို့ပြီးသော date/channel ကို ထပ်မပို့ပါ။</p></section><AiSettingsCard config={aiConfig} hasServerUrl={Boolean(fixtureConfig?.effectiveServerUrl)} onSyncServer={async () => { const next = await window.footballPos.ai.syncServerConfig(); setAiConfig(next); }} onSaveConfig={async input => { const next = await window.footballPos.ai.saveConfig(input); setAiConfig(next); }} onTest={() => window.footballPos.ai.test()}/></div>}
  {page === 'settings' && settingsTab === 'report' && <section className="card settings-tab-card"><p className="eyebrow">CURRENT DATE DATA</p><h2>{activeDate} · {activeChannel?.name ?? activeBookmaker}</h2><p className="muted">Match {dayMatches.length} ပွဲနှင့် လောင်းမှတ်တမ်း {dayBets.length} ခုကို ရွေးထားသော channel သို့ ရွှေ့နိုင်သည်၊ သို့မဟုတ် မူရင်းကိုထားပြီး copy ကူးနိုင်သည်။</p><label className="transfer-destination">ပို့မည့် Channel<select value={transferDestination} onChange={e => setTransferDestination(e.target.value)}>{otherChannels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}</select></label><button type="button" disabled={!transferDestination} onClick={() => void transferDayData('move')}>ရွေးထားသော Channel သို့ ရွှေ့မည်</button><button type="button" className="secondary" disabled={!transferDestination} onClick={() => void transferDayData('copy')}>မူရင်းထားပြီး Copy ကူးမည်</button></section>}
  {page === 'settings' && settingsTab === 'report' && <section className="card settings-tab-card transfer-file-card"><p className="eyebrow">DEVICE TRANSFER</p><h2>.fbpos Import / Export</h2><p className="muted">လက်ရှိရွေးထားသော <b>{activeChannel?.name ?? activeBookmaker}</b> · <b>{activeDate}</b> data ကို transfer လုပ်သည်။ Commission၊ voice files၊ API key၊ automation နှင့် Viber setting မပါပါ။</p><button type="button" disabled={transferBusy || (!dayMatches.length && !dayBets.length)} onClick={() => void exportTransferFile()}>{transferBusy ? 'လုပ်ဆောင်နေသည်…' : '⬆ .fbpos Export'}</button><button type="button" className="secondary" disabled={transferBusy} onClick={() => void chooseTransferFile()}>{transferBusy ? 'ဖတ်နေသည်…' : '⬇ .fbpos Import ရွေးမည်'}</button>{transferPreview && <div className="transfer-preview"><div className="transfer-preview-head"><b>Import Preview</b><span>Target: {activeChannel?.name ?? activeBookmaker} · {activeDate}</span></div>{transferPreview.packageData.sourceDate !== activeDate && <div className="transfer-date-warning">မူရင်းရက် {transferPreview.packageData.sourceDate} ကို ရွေးထားသော {activeDate} သို့ ပြောင်းထည့်မည်။</div>}<div className="transfer-counts"><span>Teams <b>{transferPreview.teamPlans.filter(plan => !plan.existing).length} new</b> / {transferPreview.teamPlans.filter(plan => plan.existing).length} existing</span><span>Matches <b>{transferPreview.newMatches} new</b> / {transferPreview.duplicateMatches} duplicate</span><span>Records <b>{transferPreview.newBets} new</b> / {transferPreview.duplicateBets} duplicate</span></div>{transferPreview.teamPlans.some(plan => !plan.existing) && <div className="transfer-team-codes"><b>အသစ်ထည့်မည့် Team short codes</b>{transferPreview.teamPlans.filter(plan => !plan.existing).map(plan => <label key={plan.source.id}><span>{plan.source.name}</span><input value={plan.code} maxLength={12} onChange={e => updateImportTeamCode(plan.source.id, e.target.value)}/></label>)}</div>}<div className="transfer-preview-actions"><button type="button" className="secondary" onClick={() => setTransferPreview(null)}>မလုပ်တော့ပါ</button><button type="button" disabled={transferBusy} onClick={() => void confirmTransferImport()}>Backup ယူပြီး Import မည်</button></div></div>}</section>}
  {page === 'report' && <section className="card report"><div className="report-head"><div><p className="eyebrow">{(activeChannel?.name ?? activeBookmaker).toUpperCase()} DAILY SETTLEMENT · {store.settings.view === 'dai' ? 'ဒိုင် View' : 'Player View'}</p><h2>{activeDate} စာရင်း</h2></div><div><button className="secondary" onClick={async () => { if (await window.footballPos.data.exportCsv(csvRows())) flash('Excel CSV export ပြီးပါပြီ။'); }}>Excel CSV ထုတ်</button><button onClick={() => void exportPdf()}>PDF ထုတ်</button></div></div><LedgerTable rows={reportSettlements} settings={activeCommission} view={store.settings.view} totals={reportTotals} sortable sortMode={reportSortMode} onSortModeChange={setReportSortMode}/><SummaryPanel totals={reportTotals}/></section>}
  {page === 'analytics' && analyticsData && (() => {
    const { activeChannelIds, matchOptions, effectiveMatchKey, filteredSettlements, channelRows, overallTotals, settledCount, pendingCount, matchRows } = analyticsData;
    const signedFmt = (v: number) => `${v > 0 ? '+' : v < 0 ? '-' : ''}${money(v)}`;
    const matchQuery = analyticsMatchSearch.trim().toLowerCase();
    const visibleMatchOptions = matchQuery
      ? matchOptions.filter(opt => `${opt.home} ${opt.away} ${opt.apiLeague ?? ''} ${opt.time} ${opt.date}`.toLowerCase().includes(matchQuery))
      : matchOptions;
    const detailQuery = analyticsDetailSearch.trim().toLowerCase();
    const analyticsBetLabel = (s: Settlement) => s.rule.market === 'body'
      ? (s.bet.selection === 'home' ? s.match.home : s.match.away)
      : `${s.match.home} ${s.bet.selection === 'up' ? 'G+' : 'G-'}`;
    const matchedDetailRows = detailQuery
      ? filteredSettlements.filter(s =>
        `${s.bet.note} ${s.match.home} ${s.match.away} ${channelName(store, s.bet.bookmaker)} ${s.rule.code} ${analyticsBetLabel(s)}`.toLowerCase().includes(detailQuery)
      )
      : filteredSettlements;
    const channelOrder = new Map(channels.map((ch, idx) => [ch.id, idx]));
    const detailRows = [...matchedDetailRows].sort((a, b) =>
      (channelOrder.get(a.bet.bookmaker) ?? 999) - (channelOrder.get(b.bet.bookmaker) ?? 999)
    );
    const parsedMultiplier = Number(analyticsMultiplier);
    const effectiveMultiplier = analyticsMultiplier.trim() !== '' && Number.isFinite(parsedMultiplier) ? parsedMultiplier : 1;
    const calcMultiplierNet = (winAmount: number, loseAmountAbs: number) => (winAmount - loseAmountAbs) * effectiveMultiplier;

    const detailGroups: { channelId: string; rows: Settlement[]; totalStake: number; totalWin: number; totalLose: number; net: number }[] = [];
    const groupMap = new Map<string, Settlement[]>();
    for (const s of detailRows) {
      const list = groupMap.get(s.bet.bookmaker);
      if (list) list.push(s);
      else groupMap.set(s.bet.bookmaker, [s]);
    }
    for (const [channelId, rows] of groupMap.entries()) {
      const chSettings = getChannelSettings(store, channelId);
      let totalStake = 0;
      let totalWin = 0;
      let totalLose = 0;
      for (const s of rows) {
        totalStake += s.bet.amount;
        const res = viewResult(s, chSettings, effectiveAnalyticsView);
        if (res.gross > 0) totalWin += res.gross;
        else if (res.gross < 0) totalLose += Math.abs(res.gross);
      }
      detailGroups.push({ channelId, rows, totalStake, totalWin, totalLose, net: calcMultiplierNet(totalWin, totalLose) });
    }
    const detailGrandStake = detailGroups.reduce((sum, g) => sum + g.totalStake, 0);
    const detailGrandWin = detailGroups.reduce((sum, g) => sum + g.totalWin, 0);
    const detailGrandLose = detailGroups.reduce((sum, g) => sum + g.totalLose, 0);
    const detailGrandNet = calcMultiplierNet(detailGrandWin, detailGrandLose);
    const channelOverallNet = calcMultiplierNet(overallTotals.grossWin, Math.abs(overallTotals.grossLoss));
    const dateScopeLabel = analyticsDateMode === 'day'
      ? activeDate
      : analyticsDateMode === 'range'
        ? `${analyticsFrom <= analyticsTo ? analyticsFrom : analyticsTo} to ${analyticsFrom <= analyticsTo ? analyticsTo : analyticsFrom}`
        : 'All Dates';
    const selectedMatchOpt = effectiveMatchKey !== 'all' ? matchOptions.find(opt => opt.key === effectiveMatchKey) : undefined;
    const scopeSubtitle = `${dateScopeLabel} · ${effectiveAnalyticsView === 'dai' ? 'Dai View' : 'Player View'} · Multiplier ×${effectiveMultiplier}${selectedMatchOpt ? ` · ${selectedMatchOpt.home} vs ${selectedMatchOpt.away}` : ''}`;
    const pdfBaseStyle = '@page{margin:8mm}body{font-family:Arial,"Noto Sans Myanmar",sans-serif;padding:0;margin:0;color:#13261a}h1{font-size:15px;margin:0 0 3px}p.sub{margin:0 0 10px;font-size:10px;color:#556b59}table{width:auto;max-width:100%;border-collapse:collapse;font-size:10px}tr{break-inside:avoid;page-break-inside:avoid}td,th{border:1px solid #8da393;padding:4px 6px;text-align:left}th{background:#d6e7b0;white-space:nowrap}.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.positive{color:#137645;font-weight:bold}.negative{color:#b23b36;font-weight:bold}.group-start td{border-top:2px solid #7f9d79}.group-total td{background:#eef5e9;font-weight:bold;border-top:1px solid #9db695;border-bottom:2px solid #7f9d79}.grand-total td{background:#e4eedc;font-weight:bold;border-top:2px solid #6b8b65}';

    const exportAnalyticsChannelsPdf = async () => {
      if (!channelRows.length) return flash('PDF ထုတ်ရန် Channel data မရှိပါ။');
      const rowsHtml = channelRows.map(({ channel, totals: t }) => {
        const netVal = calcMultiplierNet(t.grossWin, Math.abs(t.grossLoss));
        const netClass = netVal > 0 ? 'positive' : netVal < 0 ? 'negative' : '';
        return `<tr><td><b>${escapeHtml(channel.name)}</b></td><td class="num positive">${t.grossWin ? `+${money(t.grossWin)}` : '0'}</td><td class="num negative">${t.grossLoss ? `-${money(t.grossLoss)}` : '0'}</td><td class="num ${netClass}"><b>${escapeHtml(signedFmt(netVal))}</b></td></tr>`;
      }).join('');
      const overallClass = channelOverallNet > 0 ? 'positive' : channelOverallNet < 0 ? 'negative' : '';
      const footerHtml = `<tr class="grand-total"><td>TOTAL (${channelRows.length} Channels)</td><td class="num positive">+${money(overallTotals.grossWin)}</td><td class="num negative">-${money(overallTotals.grossLoss)}</td><td class="num ${overallClass}"><b>${escapeHtml(signedFmt(channelOverallNet))}</b></td></tr>`;
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>${pdfBaseStyle}</style></head><body><h1>Channel အလိုက် နှိုင်းယှဉ်ချက်</h1><p class="sub">${escapeHtml(scopeSubtitle)}</p><table><thead><tr><th>Channel / ဒိုင်</th><th class="num">WIN (Gross)</th><th class="num">LOSE (Gross)</th><th class="num">Net TOTAL (×${escapeHtml(String(effectiveMultiplier))})</th></tr></thead><tbody>${rowsHtml}${footerHtml}</tbody></table></body></html>`;
      if (await window.footballPos.data.exportPdf(`analytics-channels-${dateScopeLabel.replace(/\s+/g, '-')}`, html, { pageSize: 'A5', landscape: false })) {
        flash('Channel နှိုင်းယှဉ်ချက် PDF export ပြီးပါပြီ။');
      }
    };

    const exportAnalyticsDetailsPdf = async () => {
      if (!detailGroups.length) return flash('PDF ထုတ်ရန် မှတ်တမ်းမရှိပါ။');
      const bodyHtml = detailGroups.map((group, groupIdx) => {
        const chSettings = getChannelSettings(store, group.channelId);
        const chName = channelName(store, group.channelId);
        const itemRows = group.rows.map((s, rowIdx) => {
          const res = viewResult(s, chSettings, effectiveAnalyticsView);
          const isGroupStart = groupIdx > 0 && rowIdx === 0;
          return `<tr${isGroupStart ? ' class="group-start"' : ''}><td>${escapeHtml(chName)}</td><td><b>${escapeHtml(analyticsBetLabel(s))}</b></td><td>${escapeHtml(`${marketLabel(s.rule)} ${s.rule.code}`)}</td><td class="num">${money(s.bet.amount)}</td><td class="num positive">${res.gross > 0 ? money(res.gross) : ''}</td><td class="num negative">${res.gross < 0 ? `-${money(res.gross)}` : ''}</td><td></td></tr>`;
        }).join('');
        const netClass = group.net > 0 ? 'positive' : group.net < 0 ? 'negative' : '';
        const groupTotalRow = `<tr class="group-total"><td colspan="3">${escapeHtml(chName)} — TOTAL (${group.rows.length} ခု)</td><td class="num">${money(group.totalStake)}</td><td class="num positive">${group.totalWin ? `+${money(group.totalWin)}` : '0'}</td><td class="num negative">${group.totalLose ? `-${money(group.totalLose)}` : '0'}</td><td class="num ${netClass}">${escapeHtml(signedFmt(group.net))}</td></tr>`;
        return itemRows + groupTotalRow;
      }).join('');
      const grandClass = detailGrandNet > 0 ? 'positive' : detailGrandNet < 0 ? 'negative' : '';
      const footerHtml = `<tr class="grand-total"><td colspan="3">GRAND TOTAL (${detailRows.length} ခု)</td><td class="num">${money(detailGrandStake)}</td><td class="num positive">+${money(detailGrandWin)}</td><td class="num negative">-${money(detailGrandLose)}</td><td class="num ${grandClass}">${escapeHtml(signedFmt(detailGrandNet))}</td></tr>`;
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>${pdfBaseStyle}</style></head><body><h1>အသေးစိတ် မှတ်တမ်းများ</h1><p class="sub">${escapeHtml(scopeSubtitle)}</p><table><thead><tr><th>Group</th><th>Bet</th><th>Rule</th><th class="num">ထိုးငွေ</th><th class="num">WIN</th><th class="num">LOSE</th><th class="num">Net (×${escapeHtml(String(effectiveMultiplier))})</th></tr></thead><tbody>${bodyHtml}${footerHtml}</tbody></table></body></html>`;
      if (await window.footballPos.data.exportPdf(`analytics-details-${dateScopeLabel.replace(/\s+/g, '-')}`, html, { pageSize: 'A5', landscape: false })) {
        flash('အသေးစိတ် မှတ်တမ်းများ PDF export ပြီးပါပြီ။');
      }
    };

    const exposureLinesForMatch = (row: (typeof matchRows)[number]) => {
      const bdDiff = Math.abs(row.bdHomeStake - row.bdAwayStake);
      const ouDiff = Math.abs(row.ouUpStake - row.ouDownStake);
      return [
        { label: row.home, amount: row.bdHomeStake, diff: row.bdHomeStake > row.bdAwayStake && bdDiff > 0 ? bdDiff : 0 },
        { label: row.away, amount: row.bdAwayStake, diff: row.bdAwayStake > row.bdHomeStake && bdDiff > 0 ? bdDiff : 0 },
        { label: `${row.home} G+`, amount: row.ouUpStake, diff: row.ouUpStake > row.ouDownStake && ouDiff > 0 ? ouDiff : 0 },
        { label: `${row.home} G-`, amount: row.ouDownStake, diff: row.ouDownStake > row.ouUpStake && ouDiff > 0 ? ouDiff : 0 },
      ];
    };

    const exportAnalyticsMatchExposurePdf = async () => {
      if (!matchRows.length) return flash('PDF ထုတ်ရန် Match မှတ်တမ်းမရှိပါ။');
      const bodyHtml = matchRows.map((row, matchIdx) =>
        exposureLinesForMatch(row).map((line, lineIdx) => {
          const isGroupStart = matchIdx > 0 && lineIdx === 0;
          return `<tr${isGroupStart ? ' class="group-start"' : ''}><td><b>${escapeHtml(line.label)}</b></td><td class="num">${money(line.amount)}</td><td class="num positive">${line.diff > 0 ? `(+${money(line.diff)})` : ''}</td></tr>`;
        }).join('')
      ).join('');
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>${pdfBaseStyle}</style></head><body><h1>Match Side Exposure</h1><p class="sub">${escapeHtml(scopeSubtitle)}</p><table><thead><tr><th>Bet / အသင်း</th><th class="num">ထိုးငွေ</th><th class="num">ပိုငွေ (+)</th></tr></thead><tbody>${bodyHtml}</tbody></table></body></html>`;
      if (await window.footballPos.data.exportPdf(`analytics-exposure-${dateScopeLabel.replace(/\s+/g, '-')}`, html, { pageSize: 'A5', landscape: false })) {
        flash('Match Side Exposure PDF export ပြီးပါပြီ။');
      }
    };

    return <section className="analytics-page">
      <div className="card analytics-header-card">
        <div className="analytics-head">
          <div>
            <p className="eyebrow">OVERALL ANALYTICS · {effectiveAnalyticsView === 'dai' ? 'ဒိုင် VIEW' : 'PLAYER VIEW'}</p>
            <h2>Channel အားလုံး စုစုပေါင်း စာရင်းချုပ်</h2>
          </div>
          <div className="analytics-head-controls">
            <div className="analytics-multiplier-box">
              <label>
                <span>Net Multiplier (×)</span>
                <input
                  type="number"
                  step="0.01"
                  value={analyticsMultiplier}
                  onChange={e => {
                    const val = e.target.value;
                    setAnalyticsMultiplier(val);
                    if (val.trim() !== '' && !val.endsWith('.') && Number.isFinite(Number(val))) {
                      void save({ ...store, settings: { ...store.settings, analyticsMultiplier: val.trim() } });
                    }
                  }}
                  onBlur={() => {
                    const cleaned = analyticsMultiplier.trim();
                    const nextVal = cleaned !== '' && Number.isFinite(Number(cleaned)) ? cleaned : '1';
                    if (nextVal !== analyticsMultiplier) setAnalyticsMultiplier(nextVal);
                    if (store.settings.analyticsMultiplier !== nextVal) {
                      void save({ ...store, settings: { ...store.settings, analyticsMultiplier: nextVal } });
                    }
                  }}
                  placeholder="1"
                />
              </label>
              <div className="analytics-multiplier-presets">
                {['1', '0.95', '0.9', '0.5'].map(preset => (
                  <button
                    key={preset}
                    type="button"
                    className={`stake-chip ${analyticsMultiplier === preset ? 'active-chip' : ''}`}
                    onClick={() => {
                      setAnalyticsMultiplier(preset);
                      void save({ ...store, settings: { ...store.settings, analyticsMultiplier: preset } });
                    }}
                  >
                    ×{preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="analytics-view-toggle" role="group" aria-label="Analytics view mode">
              <button type="button" className={effectiveAnalyticsView === 'dai' ? 'selected' : ''} onClick={() => setAnalyticsView('dai')}>ဒိုင် View</button>
              <button type="button" className={effectiveAnalyticsView === 'player' ? 'selected' : ''} onClick={() => setAnalyticsView('player')}>Player View</button>
            </div>
            <button type="button" onClick={() => setAiReportModalOpen(true)}>🤖 AI Custom PDF</button>
          </div>
        </div>

        <div className="analytics-filters">
          <div className="analytics-filter-group">
            <span className="analytics-filter-label">ရက်စွဲ (Date Scope)</span>
            <div className="analytics-pill-row">
              <button type="button" className={`rule-pill ${analyticsDateMode === 'day' ? 'selected' : ''}`} onClick={() => setAnalyticsDateMode('day')}>လက်ရှိရက် ({activeDate})</button>
              <button type="button" className={`rule-pill ${analyticsDateMode === 'range' ? 'selected' : ''}`} onClick={() => { setAnalyticsDateMode('range'); setAnalyticsFrom(activeDate); setAnalyticsTo(activeDate); }}>ရက်အပိုင်းအခြား</button>
              <button type="button" className={`rule-pill ${analyticsDateMode === 'all' ? 'selected' : ''}`} onClick={() => setAnalyticsDateMode('all')}>ရက်အားလုံး</button>
            </div>
            {analyticsDateMode === 'range' && (
              <div className="analytics-date-range">
                <label>မှ<input type="date" value={analyticsFrom} onChange={e => setAnalyticsFrom(e.target.value)}/></label>
                <label>အထိ<input type="date" value={analyticsTo} onChange={e => setAnalyticsTo(e.target.value)}/></label>
              </div>
            )}
          </div>

          <div className="analytics-filter-group">
            <div className="analytics-filter-head">
              <span className="analytics-filter-label">ဒိုင် / Channel များ ({activeChannelIds.size}/{enabledChannels.length})</span>
              {analyticsChannelFilter !== null && (
                <button type="button" className="link" onClick={() => setAnalyticsChannelFilter(null)}>အားလုံးရွေးမည်</button>
              )}
            </div>
            <div className="viber-channel-chips">
              {enabledChannels.map(ch => {
                const isChecked = activeChannelIds.has(ch.id);
                return (
                  <label key={ch.id} className={`viber-channel-chip ${isChecked ? 'active' : ''}`}>
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={e => {
                        const current = [...activeChannelIds];
                        const next = e.target.checked
                          ? [...new Set([...current, ch.id])]
                          : current.filter(id => id !== ch.id);
                        setAnalyticsChannelFilter(next);
                      }}
                    />
                    <span>{ch.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="analytics-filter-group analytics-match-filter">
            <div className="analytics-filter-head">
              <span className="analytics-filter-label">Match Filter ({matchOptions.length} ပွဲ)</span>
              {effectiveMatchKey !== 'all' && (
                <button type="button" className="link danger" onClick={() => setAnalyticsMatchKey('all')}>✕ Match Filter ရှင်းမည်</button>
              )}
            </div>
            <div className="analytics-match-controls">
              <input
                type="text"
                value={analyticsMatchSearch}
                onChange={e => setAnalyticsMatchSearch(e.target.value)}
                placeholder="🔍 Match / အသင်းနာမည် ရှာရန်..."
              />
              <select value={effectiveMatchKey} onChange={e => setAnalyticsMatchKey(e.target.value)}>
                <option value="all">-- ပွဲအားလုံး ({matchOptions.length} ပွဲ) --</option>
                {visibleMatchOptions.map(opt => (
                  <option key={opt.key} value={opt.key}>
                    {analyticsDateMode !== 'day' ? `${opt.date} · ` : ''}{opt.time} · {opt.home} vs {opt.away} [{opt.resultText}] ({opt.betsCount} ခု · {money(opt.stake)} Ks)
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      <div className="analytics-kpi-grid">
        <div className="card analytics-kpi">
          <span>စုစုပေါင်း ထိုးငွေ (Total Stake)</span>
          <strong>{money(overallTotals.betAmount)} Ks</strong>
          <small>Record {filteredSettlements.length} ခု · ပြီး {settledCount} · Pending {pendingCount}</small>
        </div>
        <div className="card analytics-kpi">
          <span>Gross WIN / LOSE</span>
          <div className="analytics-kpi-split">
            <b className="win">+{money(overallTotals.grossWin)}</b>
            <b className="loss">-{money(overallTotals.grossLoss)}</b>
          </div>
          <small>Net WIN {signedFmt(overallTotals.netWin)} · Net LOSE {signedFmt(overallTotals.netLoss)}</small>
        </div>
        <div className="card analytics-kpi">
          <span>Commission & Adjustments</span>
          <strong className={overallTotals.winCom + overallTotals.loseCom + overallTotals.commissionEffect >= 0 ? 'win' : 'loss'}>
            {signedFmt(overallTotals.winCom + overallTotals.loseCom + overallTotals.commissionEffect)} Ks
          </strong>
          <small>WIN Com {signedFmt(overallTotals.winCom)} · LOSE Com {signedFmt(overallTotals.loseCom)} · Turnover Com {signedFmt(overallTotals.commissionEffect)}</small>
        </div>
        <div className={`card analytics-kpi analytics-kpi-total ${overallTotals.total > 0 ? 'positive' : overallTotals.total < 0 ? 'negative' : ''}`}>
          <span>Combined Net TOTAL</span>
          <strong>{signedFmt(overallTotals.total)} Ks</strong>
          <small>{effectiveAnalyticsView === 'dai' ? 'ဒိုင်ဘက် စုစုပေါင်း အသားတင်' : 'Player ဘက် စုစုပေါင်း အသားတင်'}</small>
        </div>
      </div>

      <div className="card">
        <div className="analytics-section-head">
          <div>
            <h2>Channel အလိုက် နှိုင်းယှဉ်ချက်</h2>
            <span className="muted">Net TOTAL = (WIN - LOSE) × {effectiveMultiplier}</span>
          </div>
          <button type="button" className="compact-export-btn" disabled={channelRows.length === 0} onClick={() => void exportAnalyticsChannelsPdf()}>PDF ထုတ်</button>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Channel / ဒိုင်</th>
                <th>WIN (Gross)</th>
                <th>LOSE (Gross)</th>
                <th>Net TOTAL (×{effectiveMultiplier})</th>
              </tr>
            </thead>
            <tbody>
              {channelRows.length === 0 ? (
                <tr><td colSpan={4} className="empty">Channel ရွေးချယ်ထားခြင်းမရှိပါ</td></tr>
              ) : channelRows.map(({ channel, totals: t }) => {
                const netVal = calcMultiplierNet(t.grossWin, Math.abs(t.grossLoss));
                return (
                  <tr key={channel.id}>
                    <td><b>{channel.name}</b></td>
                    <td className="win">{t.grossWin ? `+${money(t.grossWin)}` : '0'}</td>
                    <td className="loss">{t.grossLoss ? `-${money(t.grossLoss)}` : '0'}</td>
                    <td className={netVal > 0 ? 'win' : netVal < 0 ? 'loss' : ''}><b>{signedFmt(netVal)}</b></td>
                  </tr>
                );
              })}
            </tbody>
            {channelRows.length > 0 && (
              <tfoot>
                <tr className="table-total-row">
                  <td>TOTAL ({channelRows.length} Channels)</td>
                  <td className="win">+{money(overallTotals.grossWin)}</td>
                  <td className="loss">-{money(overallTotals.grossLoss)}</td>
                  <td className={channelOverallNet > 0 ? 'win' : channelOverallNet < 0 ? 'loss' : ''}>
                    <b>{signedFmt(channelOverallNet)}</b>
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      <div className="card">
        <div className="analytics-section-head">
          <div>
            <h2>Match အလိုက် စာရင်းချုပ် & Side Exposure ({matchRows.length} ပွဲ)</h2>
            <span className="muted">
              {analyticsMatchView === 'summary'
                ? 'Match Row ကို နှိပ်၍ 4 ဖက်လောင်းငွေ အသေးစိတ် ကြည့်/Copy လုပ်နိုင်ပြီး Filter ခလုတ်ဖြင့် စစ်ထုတ်နိုင်သည်'
                : 'Match တစ်ပွဲချင်းစီ၏ 4 ဖက်လောင်းငွေနှင့် ဘက်တစ်ဖက်ပိုနေသော ငွေပမာဏ (+)'}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div className="analytics-view-toggle" role="group" aria-label="Match table view">
              <button type="button" className={analyticsMatchView === 'summary' ? 'selected' : ''} onClick={() => setAnalyticsMatchView('summary')}>စာရင်းချုပ်</button>
              <button type="button" className={analyticsMatchView === 'exposure' ? 'selected' : ''} onClick={() => setAnalyticsMatchView('exposure')}>4 ဖက် Exposure</button>
            </div>
            {analyticsMatchView === 'exposure' && (
              <button type="button" className="compact-export-btn" disabled={matchRows.length === 0} onClick={() => void exportAnalyticsMatchExposurePdf()}>PDF ထုတ်</button>
            )}
          </div>
        </div>
        <div className="table-wrap">
          {analyticsMatchView === 'summary' ? (
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Match</th>
                  <th>Result</th>
                  <th>Records</th>
                  <th>ထိုးငွေ</th>
                  <th>BD (ဘယ် / ညာ)</th>
                  <th>O/U (Up / Down)</th>
                  <th>WIN / LOSE</th>
                  <th>Net TOTAL</th>
                  <th>Filter</th>
                </tr>
              </thead>
              <tbody>
                {matchRows.length === 0 ? (
                  <tr><td colSpan={10} className="empty">ရွေးထားသော filter အတွက် match မှတ်တမ်းမရှိပါ</td></tr>
                ) : matchRows.map(row => (
                  <tr key={row.key} className={`analytics-clickable-row ${effectiveMatchKey === row.key ? 'analytics-selected-row' : ''}`} onClick={() => { setAnalyticsCopied(false); setAnalyticsDetailMatchKey(row.key); }}>
                    <td>{analyticsDateMode !== 'day' ? `${row.date} ` : ''}{row.time}</td>
                    <td>
                      <b>{row.home}</b> vs <b>{row.away}</b>
                      <div className="analytics-match-channels">
                        {[...row.channels].map(chId => (
                          <span key={chId} className="analytics-channel-tag">{channelName(store, chId)}</span>
                        ))}
                      </div>
                    </td>
                    <td>{row.resultText}</td>
                    <td>{row.settlements.length} ခု</td>
                    <td><b>{money(row.totals.betAmount)}</b></td>
                    <td>
                      <small style={{ marginTop: 0 }}>
                        {row.bdHomeStake || row.bdAwayStake ? `${money(row.bdHomeStake)} / ${money(row.bdAwayStake)}` : '—'}
                      </small>
                    </td>
                    <td>
                      <small style={{ marginTop: 0 }}>
                        {row.ouUpStake || row.ouDownStake ? `${money(row.ouUpStake)} / ${money(row.ouDownStake)}` : '—'}
                      </small>
                    </td>
                    <td>
                      <span className="win">+{money(row.totals.grossWin)}</span>
                      {' / '}
                      <span className="loss">-{money(row.totals.grossLoss)}</span>
                    </td>
                    <td className={row.totals.total > 0 ? 'win' : row.totals.total < 0 ? 'loss' : ''}>
                      <b>{signedFmt(row.totals.total)}</b>
                    </td>
                    <td>
                      {effectiveMatchKey === row.key ? (
                        <button type="button" className="table-action delete" onClick={e => { e.stopPropagation(); setAnalyticsMatchKey('all'); }}>✕ ဖြုတ်</button>
                      ) : (
                        <button type="button" className="table-action" onClick={e => { e.stopPropagation(); setAnalyticsMatchKey(row.key); }}>Filter</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Bet / အသင်း</th>
                  <th>ထိုးငွေ</th>
                  <th>ပိုငွေ (+)</th>
                </tr>
              </thead>
              <tbody>
                {matchRows.length === 0 ? (
                  <tr><td colSpan={3} className="empty">ရွေးထားသော filter အတွက် match မှတ်တမ်းမရှိပါ</td></tr>
                ) : matchRows.map((row, matchIdx) => (
                  <Fragment key={row.key}>
                    {exposureLinesForMatch(row).map((line, lineIdx) => {
                      const isGroupStart = matchIdx > 0 && lineIdx === 0;
                      return (
                        <tr
                          key={`${row.key}-${lineIdx}`}
                          className={`analytics-clickable-row ${isGroupStart ? 'analytics-group-start' : ''} ${effectiveMatchKey === row.key ? 'analytics-selected-row' : ''}`}
                          onClick={() => { setAnalyticsCopied(false); setAnalyticsDetailMatchKey(row.key); }}
                        >
                          <td><b>{line.label}</b></td>
                          <td>{money(line.amount)}</td>
                          <td className="win">{line.diff > 0 ? <b>(+{money(line.diff)})</b> : ''}</td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="card">
        <div className="analytics-section-head">
          <h2>အသေးစိတ် မှတ်တမ်းများ ({detailRows.length})</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="text"
              className="table-search-input"
              placeholder="🔍 မှတ်ချက် / Channel / အသင်း ရှာရန်..."
              value={analyticsDetailSearch}
              onChange={e => setAnalyticsDetailSearch(e.target.value)}
            />
            <button type="button" className="compact-export-btn" disabled={detailGroups.length === 0} onClick={() => void exportAnalyticsDetailsPdf()}>PDF ထုတ်</button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Group</th>
                <th>Bet</th>
                <th>Rule</th>
                <th>ထိုးငွေ</th>
                <th>WIN</th>
                <th>LOSE</th>
                <th>Net (×{effectiveMultiplier})</th>
              </tr>
            </thead>
            <tbody>
              {detailGroups.length === 0 ? (
                <tr><td colSpan={7} className="empty">မှတ်တမ်းမရှိပါ</td></tr>
              ) : detailGroups.map((group, groupIdx) => {
                const chSettings = getChannelSettings(store, group.channelId);
                return (
                  <Fragment key={group.channelId}>
                    {group.rows.map((s, rowIdx) => {
                      const res = viewResult(s, chSettings, effectiveAnalyticsView);
                      const isGroupStart = groupIdx > 0 && rowIdx === 0;
                      return (
                        <tr key={s.bet.id} className={isGroupStart ? 'analytics-group-start' : undefined}>
                          <td><span className="analytics-channel-tag">{channelName(store, s.bet.bookmaker)}</span></td>
                          <td><b>{analyticsBetLabel(s)}</b></td>
                          <td>{marketLabel(s.rule)} {s.rule.code}</td>
                          <td>{money(s.bet.amount)}</td>
                          <td className="win">{res.gross > 0 ? money(res.gross) : ''}</td>
                          <td className="loss">{res.gross < 0 ? `-${money(res.gross)}` : ''}</td>
                          <td></td>
                        </tr>
                      );
                    })}
                    <tr className="analytics-group-total-row">
                      <td colSpan={3}>
                        <b>{channelName(store, group.channelId)} — TOTAL</b> <small style={{ display: 'inline', marginLeft: '6px' }}>({group.rows.length} ခု)</small>
                      </td>
                      <td><b>{money(group.totalStake)}</b></td>
                      <td className="win">{group.totalWin ? `+${money(group.totalWin)}` : '0'}</td>
                      <td className="loss">{group.totalLose ? `-${money(group.totalLose)}` : '0'}</td>
                      <td className={group.net > 0 ? 'win' : group.net < 0 ? 'loss' : ''}><b>{signedFmt(group.net)}</b></td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
            {detailGroups.length > 0 && (
              <tfoot>
                <tr className="table-total-row">
                  <td colSpan={3}>GRAND TOTAL ({detailRows.length} ခု)</td>
                  <td><b>{money(detailGrandStake)}</b></td>
                  <td className="win">+{money(detailGrandWin)}</td>
                  <td className="loss">-{money(detailGrandLose)}</td>
                  <td className={detailGrandNet > 0 ? 'win' : detailGrandNet < 0 ? 'loss' : ''}><b>{signedFmt(detailGrandNet)}</b></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </section>;
  })()}
  {page === 'settings' && (settingsTab === 'report' || settingsTab === 'matches') && <section className={`settings-page settings-page-${settingsTab}`}>
    {settingsTab === 'report' && <article className="card settings">
      <h2>{activeChannel?.name ?? activeBookmaker} Report Settings</h2>
      <p className="muted">ဒိုင်တစ်ခုချင်းစီ၏ commission rule ကို သီးခြားသိမ်းသည်။ View ပြောင်းခြင်းသည် record data ကို မပြောင်းပါ။</p>
      <label>View<select value={store.settings.view} onChange={e => void save({ ...store, settings: { ...store.settings, view: e.target.value as ViewMode } })}><option value="dai">ဒိုင် View</option><option value="player">Player View</option></select></label>
      <label>Commission Rule Mode<select value={activeCommission.mode} onChange={e => {
        const nextMode = e.target.value as 'direct' | 'summary';
        if (nextMode === 'direct') {
          const viberDefaults = store.settings.bookmakerSettings.viber;
          const keepExisting = activeCommission.playerWinDeduction !== 0 || activeCommission.playerLossRebate !== 0;
          updateBookmakerSettings({
            mode: 'direct',
            playerWinDeduction: keepExisting ? activeCommission.playerWinDeduction : (viberDefaults?.playerWinDeduction ?? 3),
            playerLossRebate: keepExisting ? activeCommission.playerLossRebate : (viberDefaults?.playerLossRebate ?? 2),
          });
        } else {
          const messengerDefaults = store.settings.bookmakerSettings.messenger ?? fallbackSummarySettings();
          const keepExisting = activeCommission.winTaxRate !== 0 || activeCommission.turnoverCommissionRate !== 0;
          updateBookmakerSettings({
            mode: 'summary',
            winTaxRate: keepExisting ? activeCommission.winTaxRate : messengerDefaults.winTaxRate,
            turnoverCommissionRate: keepExisting ? activeCommission.turnoverCommissionRate : messengerDefaults.turnoverCommissionRate,
          });
        }
      }}><option value="direct">Direct Rule (Player Win ဖြတ် % / Lose ပြန်ပေး %)</option><option value="summary">Summary Rule (Gross WIN % / WIN+LOSE Commission %)</option></select></label>
      {activeCommission.mode === 'direct' ? <>
        <label>Player နိုင်လျှင် ဖြတ်မည့်နှုန်း (%)<input type="number" min="0" max="100" value={activeCommission.playerWinDeduction} onChange={e => updateBookmakerSettings({ playerWinDeduction: percent(Number(e.target.value)) })}/></label>
        <label>Player ရှုံးလျှင် ပြန်ပေးမည့်နှုန်း (%)<input type="number" min="0" max="100" value={activeCommission.playerLossRebate} onChange={e => updateBookmakerSettings({ playerLossRebate: percent(Number(e.target.value)) })}/></label>
        <p className="muted">Direct rule: Player Win {activeCommission.playerWinDeduction}% · Player Lose {activeCommission.playerLossRebate}%</p>
      </> : <>
        <label>Gross WIN မှ ဖြတ်မည့်နှုန်း (%)<input type="number" min="0" max="100" value={activeCommission.winTaxRate} onChange={e => updateBookmakerSettings({ winTaxRate: percent(Number(e.target.value)) })}/></label>
        <label>Gross WIN + LOSE ပေါ် Player ကိုပေးမည့် Commission (%)<input type="number" min="0" max="100" value={activeCommission.turnoverCommissionRate} onChange={e => updateBookmakerSettings({ turnoverCommissionRate: percent(Number(e.target.value)) })}/></label>
        <p className="muted">Summary rule: WIN ကို {activeCommission.winTaxRate}% ဖြတ်ပြီး စုစုပေါင်း settled turnover ပေါ် {activeCommission.turnoverCommissionRate}% ကို Player အား ပြန်ပေးသည်။</p>
      </>}
    </article>}
    {settingsTab === 'matches' && <article className="card bulk-import-card">
      <p className="eyebrow">BULK MATCH SETUP</p>
      <h2>{activeDate} Match များကို JSON ဖြင့်ထည့်ရန်</h2>
      <p className="muted">JSON ၏ left team ကို Body base team အဖြစ်ယူသည်။ <code>nextDay: true</code> သည် accounting date နောက်တစ်နေ့ kickoff ဖြစ်သော်လည်း report ကို {activeDate} ထဲမှာပဲထားမည်။</p>
      <button type="button" className="secondary" onClick={() => { setBulkOpen(open => !open); setBulkError(''); }}>{bulkOpen ? 'JSON Import ပိတ်မည်' : '⚡ JSON Import ဖွင့်မည်'}</button>
      <button type="button" disabled={bulkApiBusy || dayMatches.length === 0} onClick={() => void bulkLinkApiMatches()}>{bulkApiBusy ? 'API fixtures ရှာနေသည်…' : `API မချိတ်ရသေးသော Match အားလုံးချိတ်မည်`}</button>
      {otherChannels.length > 0 && <button type="button" className="secondary" disabled={dayMatches.length === 0} onClick={openCloneModal}>📤 ယနေ့ Match များ Channel များသို့ ကူးမည်</button>}
      <p className="muted">တူညီသော accounting date ရှိ အခြား channel တွင် ချိတ်ပြီးသား match ကို အရင် reference ယူမည်။ မတွေ့မှသာ actual kickoff date အလိုက် API request သုံးပြီး၊ မသိသေးသောပွဲများကို တစ်ပွဲစီရွေးခိုင်းမည်။</p>
      {bulkOpen && renderBulkImportBox()}
    </article>}
    {settingsTab === 'matches' && <article className="card team-card">
      <div className="team-card-heading"><h2>{activeChannel?.name ?? activeBookmaker} Team list · Quick Code · Voice</h2><button type="button" className="danger-button" disabled={teams.length === 0 || deletingAllTeams} onClick={() => void deleteAllTeams()}>{deletingAllTeams ? 'ဖျက်နေသည်…' : `Team အားလုံးဖျက်မည် (${teams.length})`}</button></div>
      <p className="muted">မြန်မာအသင်းအမည်နှင့် Quick Entry short code သတ်မှတ်ပါ။ Team name အသံကိုဖမ်းနိုင်ပြီး English voice name သည် မထည့်လည်းရပါသည်။</p>
      <div className="team-share-bar"><label>Team များ share မည့် Channel<select value={transferDestination} onChange={e => setTransferDestination(e.target.value)}>{otherChannels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}</select></label><button type="button" className="secondary" disabled={teamShareBusy || teams.length === 0 || !transferDestination} onClick={() => void shareTeamsToChannel()}>{teamShareBusy ? 'Team များကူးနေသည်…' : 'Team + Voice များ Share မည်'}</button><small>ရှိပြီးသား Team ကို မထပ်ထည့်ဘဲ voice နှင့် API mapping လိုအပ်တာသာ ဖြည့်ပေးမည်။</small></div>
      <form className="team-form" onSubmit={addTeam}>
        <label>Team name<input value={teamForm.name} onChange={e => setTeamForm({ ...teamForm, name: e.target.value })} placeholder="မန်ချက်စတာ ယူနိုက်တက်"/></label>
        <label>Short code<input value={teamForm.code} onChange={e => setTeamForm({ ...teamForm, code: e.target.value })} placeholder="mu" maxLength={12}/></label>
        <label>English voice name (optional)<input value={teamForm.voiceName} onChange={e => setTeamForm({ ...teamForm, voiceName: e.target.value })} placeholder="Manchester United"/></label>
        <button type="submit">+ Team ထည့်မည်</button>
      </form>
      <div className="team-list-toolbar"><input value={teamSearch} onChange={e => setTeamSearch(e.target.value)} placeholder="🔍 Team name, short code, voice/API name ရှာရန်"/><span>{filteredTeams.length} / {teams.length}</span></div>
      {teams.length === 0 ? <p className="muted">Team မရှိသေးပါ။</p> : filteredTeams.length === 0 ? <p className="muted">“{teamSearch}” နှင့်ကိုက်ညီသော Team မတွေ့ပါ။</p> : <div className="team-list">{filteredTeams.map(team => <div key={team.id}>
        <b>{team.name}</b>
        {editingTeamId === team.id ? <div className="team-code-edit">
          <input autoFocus value={editingTeamCode} onChange={e => setEditingTeamCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveTeamCode(team); } if (e.key === 'Escape') cancelEditingTeamCode(); }} placeholder="Short code" maxLength={12}/>
          <input value={editingTeamVoiceName} onChange={e => setEditingTeamVoiceName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveTeamCode(team); } if (e.key === 'Escape') cancelEditingTeamCode(); }} placeholder="English name (optional)"/>
          <button type="button" onClick={() => void saveTeamCode(team)}>သိမ်းမည်</button>
          <button type="button" className="secondary" onClick={cancelEditingTeamCode}>မလုပ်တော့ပါ</button>
        </div> : <>
          <span className="team-voice-name">{team.hasVoiceClip ? '🎙 အသံရှိ' : team.voiceName ? `🔊 ${team.voiceName}` : 'အသံမရှိ'}</span>
          {team.apiName && <span className="team-api-name">API: {team.apiName}</span>}
          <code>{team.code}</code>
          <button type="button" className="link" onClick={() => startEditingTeamCode(team)}>Code/Voice ပြင်</button>
          <button type="button" className="link danger" onClick={() => void deleteTeam(team)}>ဖျက်</button>
        </>}
        <div className="team-voice-actions">
          <button type="button" className={recordingTeamId === team.id ? 'recording' : 'secondary'} disabled={Boolean(recordingCommonKey) || Boolean(recordingTeamId && recordingTeamId !== team.id) || voiceClipBusyId === team.id} onClick={() => recordingTeamId === team.id ? stopTeamVoiceRecording() : void startTeamVoiceRecording(team)}>{recordingTeamId === team.id ? '⏹ ရပ်ပြီးသိမ်းမည်' : team.hasVoiceClip ? '🎙 ပြန်ဖမ်းမည်' : '🎙 အသံဖမ်းမည်'}</button>
          {team.hasVoiceClip && <button type="button" className="secondary" disabled={voiceClipBusyId === team.id || Boolean(recordingTeamId)} onClick={() => void previewTeamVoice(team)}>▶ နားထောင်မည်</button>}
          {team.hasVoiceClip && <button type="button" className="link danger" disabled={voiceClipBusyId === team.id || Boolean(recordingTeamId)} onClick={() => void removeTeamVoice(team)}>အသံဖျက်</button>}
        </div>
      </div>)}</div>}
    </article>}
  </section>}
  </div>{page === 'analytics' && analyticsData && analyticsDetailMatchKey && (() => {
    const detailRow = analyticsData.matchRows.find(r => r.key === analyticsDetailMatchKey);
    if (!detailRow) return null;
    const copyLines = [
      `${detailRow.home} ${detailRow.bdHomeStake}`,
      `${detailRow.away} ${detailRow.bdAwayStake}`,
      `${detailRow.home} G+ ${detailRow.ouUpStake}`,
      `${detailRow.home} G- ${detailRow.ouDownStake}`,
    ];
    const copyText = copyLines.join('\n');
    const copySummary = async () => {
      try {
        await navigator.clipboard.writeText(copyText);
        setAnalyticsCopied(true);
        flash('Match 4 ဖက်လောင်းငွေ စာသားကို Copy ကူးပြီးပါပြီ။');
      } catch {
        flash('Clipboard သို့ Copy ကူးမရပါ။');
      }
    };
    return <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setAnalyticsDetailMatchKey(null)}><div className="confirm-modal match-exposure-modal" onClick={e => e.stopPropagation()}>
      <div className="match-exposure-head">
        <div>
          <p className="eyebrow">MATCH SIDE EXPOSURE</p>
          <h3>{detailRow.home} vs {detailRow.away}</h3>
          <small>{detailRow.date} · {detailRow.time} · Result: <b>{detailRow.resultText}</b></small>
        </div>
      </div>
      <div className="match-exposure-grid">
        <div className="exposure-stat"><span>{detailRow.home} (BD)</span><b>{money(detailRow.bdHomeStake)} Ks</b></div>
        <div className="exposure-stat"><span>{detailRow.away} (BD)</span><b>{money(detailRow.bdAwayStake)} Ks</b></div>
        <div className="exposure-stat"><span>{detailRow.home} G+ (Up)</span><b>{money(detailRow.ouUpStake)} Ks</b></div>
        <div className="exposure-stat"><span>{detailRow.home} G- (Down)</span><b>{money(detailRow.ouDownStake)} Ks</b></div>
      </div>
      <div className="exposure-copy-box">
        <div className="exposure-copy-head">
          <span>Copyable Format</span>
          <button type="button" className="copy-icon-btn" title="Copy to clipboard" onClick={() => void copySummary()}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            <span>{analyticsCopied ? 'Copied ✓' : 'Copy'}</span>
          </button>
        </div>
        <pre>{copyText}</pre>
      </div>
      <div className="exposure-modal-actions">
        <button type="button" className="secondary" onClick={() => setAnalyticsDetailMatchKey(null)}>ပိတ်မည်</button>
        <button type="button" onClick={() => void copySummary()}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: '-2px', marginRight: '6px' }} aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          {analyticsCopied ? 'Copied ✓' : 'Copy All'}
        </button>
      </div>
    </div></div>;
  })()}
  {cloneModalOpen && <div className="confirm-overlay" role="dialog" aria-modal="true"><div className="confirm-modal clone-modal">
    <h3>Match များကို အခြား Channel များသို့ ကူးမည်</h3>
    <p>မူရင်း: <b>{activeChannel?.name ?? activeBookmaker}</b> ({activeDate}) · Match <b>{dayMatches.length}</b> ပွဲ (API ချိတ်ပြီး <b>{dayMatches.filter(m => m.apiFixtureId).length}</b> ပွဲ)</p>
    <div className="viber-channel-selector" style={{ margin: '10px 0' }}>
      <div className="analytics-filter-head" style={{ marginBottom: '8px' }}>
        <span className="viber-channel-selector-title" style={{ margin: 0 }}>ကူးထည့်မည့် Channel များ ({cloneTargets.length}/{otherChannels.length})</span>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button type="button" className="link" onClick={() => setCloneTargets(otherChannels.map(channel => channel.id))}>အားလုံးရွေး</button>
          <button type="button" className="link" onClick={() => setCloneTargets([])}>ရှင်းမည်</button>
        </div>
      </div>
      <div className="viber-channel-chips">
        {otherChannels.map(channel => {
          const checked = cloneTargets.includes(channel.id);
          const existingCount = matches.filter(m => m.date === activeDate && m.bookmaker === channel.id).length;
          return (
            <label key={channel.id} className={`viber-channel-chip ${checked ? 'active' : ''}`}>
              <input
                type="checkbox"
                checked={checked}
                onChange={e => setCloneTargets(current => e.target.checked ? [...new Set([...current, channel.id])] : current.filter(id => id !== channel.id))}
              />
              <span>{channel.name} <small style={{ opacity: 0.7 }}>({existingCount} ပွဲ)</small></span>
            </label>
          );
        })}
      </div>
    </div>
    <div className="clone-options">
      <label className="check"><input type="checkbox" checked={cloneSyncTeams} onChange={e => setCloneSyncTeams(e.target.checked)}/> မရှိသေးသော Team + Short Code + Voice များကိုပါ ကူးမည်</label>
      <label className="check"><input type="checkbox" checked={cloneBackfillApi} onChange={e => setCloneBackfillApi(e.target.checked)}/> ရှိပြီးသား Match များတွင် API Link မရှိသေးပါက မူရင်းမှ ဖြည့်ပေးမည်</label>
    </div>
    <small className="viber-channel-hint" style={{ marginBottom: '12px' }}>ရှိပြီးသား Match များကို Duplicate ထပ်မထည့်ပါ။ API Link &amp; ဘက်ပြောင်း Sync ကိုသာ Update လုပ်ပေးမည် (Bets များကို မထိပါ)။</small>
    <div><button type="button" className="secondary" disabled={cloneBusy} onClick={() => setCloneModalOpen(false)}>မလုပ်တော့ပါ</button><button type="button" disabled={cloneBusy || cloneTargets.length === 0} onClick={() => void cloneMatchesToChannels()}>{cloneBusy ? 'ကူးနေသည်…' : `Channel ${cloneTargets.length} ခုသို့ ကူးမည်`}</button></div>
  </div></div>}
  {matchFormModalOpen && <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={resetMatchForm}><div className="confirm-modal match-form-modal" onClick={e => e.stopPropagation()}>
    <div className="match-exposure-head">
      <div>
        <p className="eyebrow">{editingMatchId ? 'EDIT MATCH & RULES' : 'NEW MATCH & RULES'} · {activeDate}</p>
        <h3>{editingMatchId ? 'Match နှင့် Rule ပြင်ဆင်ရန်' : `Match အသစ်ထည့်ရန် (${activeChannel?.name ?? activeBookmaker})`}</h3>
      </div>
      <button type="button" className="secondary" onClick={resetMatchForm}>✕ ပိတ်မည်</button>
    </div>
    {teams.length === 0 && <div className="team-warning"><span>Team list မရှိသေးပါ။</span> <button type="button" className="link" onClick={() => setQuickTeamModalOpen(true)}>+ Team အမြန်ထည့်မည်</button></div>}
    <form onSubmit={addMatch}>
      <div className="form-grid" style={{ gridTemplateColumns: '0.7fr 1.15fr 1.15fr' }}>
        <label>Time<input type="time" value={matchForm.time} onChange={e => setMatchForm({ ...matchForm, time: e.target.value })}/></label>
        <TeamSelect label="ဘယ်အသင်း" value={matchForm.home} teams={teams} onChange={home => setMatchForm({ ...matchForm, home })}/>
        <TeamSelect label="ညာအသင်း" value={matchForm.away} teams={teams} onChange={away => setMatchForm({ ...matchForm, away })}/>
      </div>
      {matchForm.rules.map((rule, index) => (
        <div className="rule-box" key={rule.id}>
          <div className="rule-head">
            <b>{index + 1}. Flexible rule</b>
            {matchForm.rules.length > 1 && <button type="button" className="link danger" onClick={() => setMatchForm({ ...matchForm, rules: matchForm.rules.filter(x => x.id !== rule.id) })}>ဖျက်</button>}
          </div>
          <RuleEditor rule={rule} home={matchForm.home} away={matchForm.away} customAliases={store.settings.customRuleAliases} onSaveAlias={saveCustomRuleAlias} onChange={next => setMatchForm({ ...matchForm, rules: matchForm.rules.map(x => x.id === rule.id ? next : x) })}/>
        </div>
      ))}
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'space-between', flexWrap: 'wrap', marginTop: '4px' }}>
        <button type="button" className="secondary" onClick={() => setMatchForm({ ...matchForm, rules: [...matchForm.rules, defaultRule('body')] })}>+ Rule ထပ်ထည့်</button>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button type="button" className="secondary" onClick={resetMatchForm}>မလုပ်တော့ပါ</button>
          <button type="submit">💾 Match သိမ်းမည်</button>
        </div>
      </div>
    </form>
  </div></div>}
  {fixturePicker && (() => {
    const pickerLeagues = [...new Set(fixturePicker.fixtures.map(f => f.league).filter(Boolean))].sort();
    const visible = filterFixturesList(
      fixturePicker.fixtures,
      fixtureFilter,
      fixturePicker.league,
      fixturePicker.upcomingOnly,
    ).slice(0, 120);
    return (
      <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setFixturePicker(null)}>
        <div className="confirm-modal api-fixture-modal" onClick={e => e.stopPropagation()}>
          <div className="match-exposure-head">
            <div>
              <p className="eyebrow">LINK API FIXTURE · {fixturePicker.match.date} · {fixturePicker.match.time}</p>
              <h3>Software: {fixturePicker.match.home} <em>vs</em> {fixturePicker.match.away}</h3>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="secondary" onClick={() => { setFixturePicker(null); setAiAutoMapModalOpen(true); }}>🤖 AI ဖြင့် Auto-Map</button>
              <button type="button" className="secondary" onClick={() => setFixturePicker(null)}>✕ ပိတ်မည်</button>
            </div>
          </div>
          {otherChannels.length > 0 && (
            <label className="check api-modal-sync-check">
              <input type="checkbox" checked={fixtureApplyAllChannels} onChange={e => setFixtureApplyAllChannels(e.target.checked)}/>
              ဤနေ့ ({fixturePicker.match.date}) တွင် တူညီသော Match ရှိသည့် Channel အားလုံးသို့ပါ API Link အတူထည့်/ပြင်မည်
            </label>
          )}
          {renderFixtureRangeControls({
            baseDate: fixturePicker.match.date,
            search: fixtureFilter,
            onSearchChange: setFixtureFilter,
            searchPlaceholder: '🔍 English team or league name ရှာပါ',
            autoFocus: true,
            leagues: pickerLeagues,
            league: fixturePicker.league,
            onLeagueChange: v => setFixturePicker(curr => curr ? { ...curr, league: v } : null),
            loading: fixturePickerLoading,
            onRefresh: () => void reloadFixturePicker(fixturePicker.rangeMode, fixturePicker.searchDate, true),
            rangeMode: fixturePicker.rangeMode,
            onRangeModeChange: mode => {
              setFixturePicker(curr => curr ? { ...curr, rangeMode: mode } : null);
              void reloadFixturePicker(mode, fixturePicker.searchDate, false);
            },
            customDate: fixturePicker.searchDate,
            onCustomDateChange: d => {
              setFixturePicker(curr => curr ? { ...curr, searchDate: d } : null);
              if (d) void reloadFixturePicker('custom', d, false);
            },
            upcomingOnly: fixturePicker.upcomingOnly,
            onUpcomingOnlyChange: v => setFixturePicker(curr => curr ? { ...curr, upcomingOnly: v } : null),
            summaryNode: <>တွေ့ရှိ: <b>{visible.length}</b> ပွဲ</>,
          })}
          <small className="muted" style={{ display: 'block', margin: '4px 0 8px' }}>
            API Match ၏ Home/Away နှင့် Software ၏ ဘယ်/ညာကို နှိုင်းပြီး ချိတ်နည်းရွေးပါ (မှားလျှင် result ပြောင်းပြန်ဖြစ်နိုင်သည်)။
          </small>
          <div className="table-wrap api-modal-table-wrap">
            <table>
              <thead><tr><th>MM Time</th><th>League</th><th>API Match</th><th>Status</th><th>Mapping ရွေးရန်</th></tr></thead>
              <tbody>
                {visible.map(fixture => (
                  <tr key={fixture.id}>
                    <td>{new Date(fixture.kickoffAt).toLocaleString('en-GB', { timeZone: 'Asia/Yangon', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                    <td><small>{fixture.league}</small></td>
                    <td><b>{fixture.home}</b> vs <b>{fixture.away}</b></td>
                    <td>{fixture.status}</td>
                    <td>
                      <div style={{ display: 'flex', gap: '5px', flexWrap: 'nowrap' }}>
                        <button type="button" style={{ margin: 0, padding: '6px 9px', fontSize: '11px' }} onClick={() => void chooseApiFixture(fixture, false)}>API အစဉ်အတိုင်း</button>
                        <button type="button" className="secondary" style={{ margin: 0, padding: '6px 9px', fontSize: '11px' }} onClick={() => void chooseApiFixture(fixture, true)}>ဘယ်/ညာ ပြောင်းချိတ်</button>
                      </div>
                    </td>
                  </tr>
                ))}
                {visible.length === 0 && <tr><td colSpan={5} className="empty">ကိုက်ညီသော fixture မတွေ့ပါ။ English အသင်းနာမည် တစ်စိတ်တစ်ပိုင်းဖြင့် ရှာပါ။</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  })()}
  {apiImportModalOpen && (() => {
    const leagues = [...new Set(apiImportFixtures.map(f => f.league).filter(Boolean))].sort();
    const visibleFixtures = filterFixturesList(
      apiImportFixtures,
      apiImportSearch,
      apiImportLeague,
      apiImportUpcomingOnly,
    );
    const effectiveTargets = (apiImportTargets ?? [activeBookmaker]).filter(id => enabledChannels.some(c => c.id === id));
    const selectedFixturesList = apiImportSelectedIds
      .map(id => apiImportPool[id] ?? apiImportFixtures.find(f => f.id === id))
      .filter((f): f is ApiFixture => Boolean(f))
      .sort((a, b) => a.kickoffAt.localeCompare(b.kickoffAt));
    const applyDefaultRulesToAll = () => {
      const bd = apiImportBdCode.trim().toUpperCase();
      const ou = apiImportOuCode.trim().toUpperCase();
      setApiImportError('');
      setApiImportDrafts(prev => {
        const next = { ...prev };
        for (const id of apiImportSelectedIds) {
          next[id] = {
            ...(next[id] ?? { bodyBaseSide: 'home', provisional: apiImportProvisional }),
            bdCode: bd,
            ouCode: ou,
            provisional: apiImportProvisional,
          };
        }
        return next;
      });
    };
    return (
      <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setApiImportModalOpen(false)}>
        <div className="confirm-modal api-fixture-modal" onClick={e => e.stopPropagation()}>
          <div className="match-exposure-head">
            <div>
              <p className="eyebrow">
                {apiImportStep === 'select'
                  ? `STEP 1 / 2 · SELECT MATCHES · ${activeDate}`
                  : `STEP 2 / 2 · SET RULES (${selectedFixturesList.length} MATCHES) · ${activeDate}`}
              </p>
              <h3>
                {apiImportStep === 'select'
                  ? '🌐 API List မှ Match & Team များ ရွေးချယ်ရန်'
                  : '⚙️ Match တစ်ပွဲချင်းစီအတွက် BD / O/U Rule သတ်မှတ်ရန်'}
              </h3>
            </div>
            <button type="button" className="secondary" onClick={() => setApiImportModalOpen(false)}>✕ ပိတ်မည်</button>
          </div>
          {apiImportStep === 'select' ? <>
            {renderFixtureRangeControls({
              baseDate: activeDate,
              search: apiImportSearch,
              onSearchChange: setApiImportSearch,
              searchPlaceholder: '🔍 Team or League name ရှာရန်...',
              leagues,
              league: apiImportLeague,
              onLeagueChange: setApiImportLeague,
              loading: apiImportLoading,
              onRefresh: () => void loadApiImportList(apiImportRangeMode, apiImportCustomDate, true),
              rangeMode: apiImportRangeMode,
              onRangeModeChange: mode => {
                setApiImportRangeMode(mode);
                void loadApiImportList(mode, apiImportCustomDate, false);
              },
              customDate: apiImportCustomDate,
              onCustomDateChange: d => {
                setApiImportCustomDate(d);
                if (d) void loadApiImportList('custom', d, false);
              },
              upcomingOnly: apiImportUpcomingOnly,
              onUpcomingOnlyChange: setApiImportUpcomingOnly,
              summaryNode: <>တွေ့ရှိ: <b>{visibleFixtures.length}</b> · ရွေးထားသည်: <b>{apiImportSelectedIds.length}</b> (<b>{activeDate}</b> စာရင်းထဲသိမ်းမည်)</>,
            })}
            <div className="table-wrap api-modal-table-wrap">
              {apiImportLoading && apiImportFixtures.length === 0 ? (
                <p className="empty">API fixtures ရယူနေသည်…</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: '36px' }}>ရွေး</th>
                      <th>MM Time</th>
                      <th>League</th>
                      <th>Software Order (ဘယ် vs ညာ)</th>
                      <th>Side Order</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleFixtures.map(f => {
                      const checked = apiImportSelectedIds.includes(f.id);
                      const swapped = Boolean(apiImportSwappedIds[f.id]);
                      const homeKnown = resolveApiKnownTeam(f.homeId, f.home);
                      const awayKnown = resolveApiKnownTeam(f.awayId, f.away);
                      const leftName = swapped ? (awayKnown?.name ?? f.away) : (homeKnown?.name ?? f.home);
                      const rightName = swapped ? (homeKnown?.name ?? f.home) : (awayKnown?.name ?? f.away);
                      const existsInActive = Boolean(findSameMatchInChannel(dayMatches, leftName, rightName, f.id));
                      const mmTime = mmTimeHHMM(f.kickoffAt);
                      const koDate = kickoffLocalDate(f.kickoffAt);
                      return (
                        <tr key={f.id} className={checked ? 'analytics-selected-row' : undefined}>
                          <td>
                            <input
                              type="checkbox"
                              style={{ width: 'auto' }}
                              checked={checked}
                              onChange={e => setApiImportSelectedIds(curr => e.target.checked ? [...new Set([...curr, f.id])] : curr.filter(id => id !== f.id))}
                            />
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <b>{mmTime}</b>
                            {koDate && koDate !== activeDate && <small style={{ color: '#8a5b16' }}>↳ {koDate.slice(5)}</small>}
                          </td>
                          <td><small>{f.league}</small></td>
                          <td>
                            <b>{leftName}</b> <em style={{ fontStyle: 'normal', color: '#7a8d7d' }}>vs</em> <b>{rightName}</b>
                            {existsInActive && <span className="compact-nextday-badge" style={{ marginLeft: '6px' }}>ရှိပြီး</span>}
                            <small>API: {f.home} vs {f.away}</small>
                          </td>
                          <td>
                            <button
                              type="button"
                              className={`btn-swap-order ${swapped ? 'swapped' : ''}`}
                              onClick={() => setApiImportSwappedIds(curr => ({ ...curr, [f.id]: !curr[f.id] }))}
                            >
                              {swapped ? '↔ ဘယ်/ညာ ပြောင်းထား' : 'API အစဉ် (Home←Left)'}
                            </button>
                          </td>
                          <td>{f.status}</td>
                        </tr>
                      );
                    })}
                    {visibleFixtures.length === 0 && (
                      <tr><td colSpan={6} className="empty">ကိုက်ညီသော fixture မတွေ့ပါ။</td></tr>
                    )}
                  </tbody>
                </table>
              )}
            </div>
            <div className="api-import-footer">
              <div className="api-import-rules">
                <label>Default BD Rule<input value={apiImportBdCode} onChange={e => { setApiImportBdCode(e.target.value); setApiImportError(''); }} placeholder="ဥပမာ 1+80"/></label>
                <label>Default O/U Rule<input value={apiImportOuCode} onChange={e => { setApiImportOuCode(e.target.value); setApiImportError(''); }} placeholder="ဥပမာ 2-60"/></label>
                <label className="check" style={{ margin: '0 0 8px' }}>
                  <input type="checkbox" checked={apiImportProvisional} onChange={e => setApiImportProvisional(e.target.checked)}/>
                  ယာယီ Default Rule ဖြင့်စမည်
                </label>
              </div>
              {apiImportError && <div className="bulk-error" style={{ marginTop: '4px' }}>{apiImportError}</div>}
              <div className="api-import-actions">
                <button type="button" className="secondary" onClick={() => setApiImportModalOpen(false)}>မလုပ်တော့ပါ</button>
                <button type="button" disabled={apiImportSelectedIds.length === 0} onClick={goToApiImportRulesStep}>
                  နောက်တစ်ဆင့် → Rule များသတ်မှတ်မည် ({apiImportSelectedIds.length} ပွဲ)
                </button>
              </div>
            </div>
          </> : <>
            <datalist id="fbpos-bd-presets">{BODY_ODDS_PRESETS.map(p => <option key={p.code} value={p.code}>{p.label}</option>)}</datalist>
            <datalist id="fbpos-ou-presets">{TOTAL_ODDS_PRESETS.map(p => <option key={p.code} value={p.code}>{p.label}</option>)}</datalist>
            <div className="api-import-meta-row">
              <small className="muted">Match တစ်ပွဲချင်းစီ၏ <b>BD</b> နှင့် <b>O/U</b> rule code (ဥပမာ <code>1+80</code>, <code>2-60</code>, <code>D</code>, <code>=-50</code>, <code>0.5</code>) ကို ရိုက်ထည့်ပါ (Tab နှိပ်ပြီး ဆက်ရိုက်နိုင်သည်)။</small>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button type="button" className="secondary" style={{ margin: 0, padding: '5px 9px', fontSize: '11px' }} onClick={applyDefaultRulesToAll}>
                  အားလုံးကို Default ({apiImportBdCode || '—'} / {apiImportOuCode || '—'}) ဖြည့်မည်
                </button>
                <button
                  type="button"
                  className="secondary"
                  style={{ margin: 0, padding: '5px 9px', fontSize: '11px' }}
                  onClick={() => setApiImportDrafts(prev => {
                    const next = { ...prev };
                    const anyConfirmed = selectedFixturesList.some(f => !(next[f.id]?.provisional ?? true));
                    for (const f of selectedFixturesList) {
                      next[f.id] = { ...(next[f.id] ?? { bdCode: apiImportBdCode, ouCode: apiImportOuCode, bodyBaseSide: 'home', provisional: true }), provisional: anyConfirmed };
                    }
                    return next;
                  })}
                >
                  All ယာယီ / အတည် ပြောင်း
                </button>
              </div>
            </div>
            <div className="table-wrap api-modal-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Match (ဘယ် vs ညာ)</th>
                    <th>BD အခြေခံ</th>
                    <th>BD Rule</th>
                    <th>O/U Rule</th>
                    <th>ယာယီ</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedFixturesList.map(f => {
                    const swapped = Boolean(apiImportSwappedIds[f.id]);
                    const homeKnown = resolveApiKnownTeam(f.homeId, f.home);
                    const awayKnown = resolveApiKnownTeam(f.awayId, f.away);
                    const leftName = swapped ? (awayKnown?.name ?? f.away) : (homeKnown?.name ?? f.home);
                    const rightName = swapped ? (homeKnown?.name ?? f.home) : (awayKnown?.name ?? f.away);
                    const draft = apiImportDrafts[f.id] ?? {
                      bdCode: apiImportBdCode,
                      ouCode: apiImportOuCode,
                      bodyBaseSide: 'home' as BodyBaseSide,
                      provisional: apiImportProvisional,
                    };
                    const bdTrim = draft.bdCode.trim().toUpperCase();
                    const ouTrim = draft.ouCode.trim().toUpperCase();
                    const parsedBd = bdTrim ? parseMyanmarOdds(bdTrim, store?.settings.customRuleAliases) : null;
                    const parsedOu = ouTrim ? parseMyanmarOdds(ouTrim, store?.settings.customRuleAliases) : null;
                    const bdInvalid = Boolean(bdTrim) && !parsedBd;
                    const ouInvalid = Boolean(ouTrim) && !parsedOu;
                    const updateDraft = (patch: Partial<typeof draft>) => {
                      setApiImportError('');
                      setApiImportDrafts(prev => ({ ...prev, [f.id]: { ...draft, ...patch } }));
                    };
                    return (
                      <tr key={f.id}>
                        <td style={{ whiteSpace: 'nowrap' }}><b>{mmTimeHHMM(f.kickoffAt)}</b></td>
                        <td>
                          <div><b>{leftName}</b> <em style={{ fontStyle: 'normal', color: '#7a8d7d' }}>vs</em> <b>{rightName}</b></div>
                          <button
                            type="button"
                            className={`btn-swap-order ${swapped ? 'swapped' : ''}`}
                            style={{ marginTop: '4px', padding: '3px 7px', fontSize: '10px' }}
                            onClick={() => setApiImportSwappedIds(curr => ({ ...curr, [f.id]: !curr[f.id] }))}
                          >
                            {swapped ? '↔ ဘယ်/ညာ ပြောင်းထား' : '↔ ဘယ်/ညာ ပြောင်း'}
                          </button>
                        </td>
                        <td>
                          <select
                            className="api-step2-select"
                            value={draft.bodyBaseSide}
                            onChange={e => updateDraft({ bodyBaseSide: e.target.value as BodyBaseSide })}
                          >
                            <option value="home">{leftName} (ဘယ်)</option>
                            <option value="away">{rightName} (ညာ)</option>
                          </select>
                        </td>
                        <td>
                          <input
                            list="fbpos-bd-presets"
                            className={`api-step2-code-input ${bdInvalid ? 'invalid' : ''}`}
                            value={draft.bdCode}
                            onChange={e => updateDraft({ bdCode: e.target.value })}
                            placeholder="1+80"
                          />
                          {bdTrim && (
                            <small className={`api-step2-hint ${bdInvalid ? 'invalid' : ''}`}>
                              {parsedBd ? `✓ L:${parsedBd.line} · ${formatBandSummary(parsedBd.equal)}` : '⚠ Unknown'}
                            </small>
                          )}
                        </td>
                        <td>
                          <input
                            list="fbpos-ou-presets"
                            className={`api-step2-code-input ${ouInvalid ? 'invalid' : ''}`}
                            value={draft.ouCode}
                            onChange={e => updateDraft({ ouCode: e.target.value })}
                            placeholder="2-60"
                          />
                          {ouTrim && (
                            <small className={`api-step2-hint ${ouInvalid ? 'invalid' : ''}`}>
                              {parsedOu ? `✓ L:${parsedOu.line} · ${formatBandSummary(parsedOu.equal)}` : '⚠ Unknown'}
                            </small>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={draft.provisional}
                            onChange={e => updateDraft({ provisional: e.target.checked })}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="api-import-footer">
              {enabledChannels.length > 1 && (
                <div className="viber-channel-selector" style={{ margin: '0' }}>
                  <div className="analytics-filter-head" style={{ marginBottom: '4px' }}>
                    <span className="viber-channel-selector-title" style={{ margin: 0 }}>
                      ထည့်မည့် Channel များ ({effectiveTargets.length}/{enabledChannels.length})
                    </span>
                    <button type="button" className="link" onClick={() => setApiImportTargets(enabledChannels.map(c => c.id))}>Channel အားလုံးရွေး</button>
                  </div>
                  <div className="viber-channel-chips">
                    {enabledChannels.map(channel => {
                      const checked = effectiveTargets.includes(channel.id);
                      return (
                        <label key={channel.id} className={`viber-channel-chip ${checked ? 'active' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => {
                              const next = e.target.checked
                                ? [...new Set([...effectiveTargets, channel.id])]
                                : effectiveTargets.filter(id => id !== channel.id);
                              setApiImportTargets(next);
                            }}
                          />
                          <span>{channel.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              {apiImportError && <div className="bulk-error" style={{ marginTop: '4px' }}>{apiImportError}</div>}
              <div className="api-import-actions">
                <button type="button" className="secondary" onClick={() => { setApiImportError(''); setApiImportStep('select'); }}>
                  ← နောက်သို့ (Match ပြန်ရွေး)
                </button>
                <button type="button" onClick={() => void confirmApiMatchImport()}>
                  ✓ Match ({selectedFixturesList.length}) ပွဲ + Team အားလုံးသိမ်းမည်
                </button>
              </div>
            </div>
          </>}
        </div>
      </div>
    );
  })()}
  {bulkModalOpen && <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setBulkModalOpen(false)}><div className="confirm-modal bulk-modal" onClick={e => e.stopPropagation()}>
    <div className="match-exposure-head">
      <div>
        <p className="eyebrow">BULK MATCH SETUP</p>
        <h3>{activeDate} Match များကို JSON ဖြင့်ထည့်ရန်</h3>
      </div>
      <button type="button" className="secondary" onClick={() => setBulkModalOpen(false)}>✕ ပိတ်မည်</button>
    </div>
    {renderBulkImportBox()}
  </div></div>}
  {quickTeamModalOpen && <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setQuickTeamModalOpen(false)}><div className="confirm-modal quick-team-modal" onClick={e => e.stopPropagation()}>
    <div className="match-exposure-head">
      <div>
        <p className="eyebrow">QUICK TEAM ADD · {activeChannel?.name ?? activeBookmaker}</p>
        <h3>အသင်းအသစ် အမြန်ထည့်ရန်</h3>
      </div>
      <button type="button" className="secondary" onClick={() => setQuickTeamModalOpen(false)}>✕ ပိတ်မည်</button>
    </div>
    <form className="quick-team-modal-form" onSubmit={async e => { if (await addTeam(e)) setQuickTeamModalOpen(false); }}>
      <label>Team name<input autoFocus value={teamForm.name} onChange={e => setTeamForm({ ...teamForm, name: e.target.value })} placeholder="ဥပမာ မန်ချက်စတာ ယူနိုက်တက်" required/></label>
      <label>Short code<input value={teamForm.code} onChange={e => setTeamForm({ ...teamForm, code: e.target.value })} placeholder="ဥပမာ mu" maxLength={12} required/></label>
      <label>English voice name (optional)<input value={teamForm.voiceName} onChange={e => setTeamForm({ ...teamForm, voiceName: e.target.value })} placeholder="Manchester United"/></label>
      <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '6px' }}>
        <button type="button" className="secondary" onClick={() => setQuickTeamModalOpen(false)}>မလုပ်တော့ပါ</button>
        <button type="submit">+ Team သိမ်းမည်</button>
      </div>
    </form>
  </div></div>}
  {unknownRulePrompt && (() => {
    const currentUnknown = unknownRulePrompt.pendingUnknowns[0];
    return <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setUnknownRulePrompt(null)}><div className="confirm-modal quick-team-modal" style={{ width: 'min(560px, 95vw)' }} onClick={e => e.stopPropagation()}>
      <div className="match-exposure-head">
        <div>
          <p className="eyebrow">CUSTOM RULE CALCULATION</p>
          <h3>Rule “{currentUnknown.code}” ၏ တွက်ချက်ပုံစံ သတ်မှတ်ရန်</h3>
        </div>
        <button type="button" className="secondary" onClick={() => setUnknownRulePrompt(null)}>✕ ပိတ်မည်</button>
      </div>
      <p className="muted" style={{ marginBottom: '10px' }}>
        <b>{unknownRulePrompt.match.home} vs {unknownRulePrompt.match.away}</b> · {currentUnknown.market === 'body' ? `BD (${unknownRulePrompt.request.team.name} အခြေခံ)` : 'O/U'}
      </p>
      <div className="rule-unknown-alert" style={{ marginBottom: '12px' }}>
        <b>⚠️ “{currentUnknown.code}” ကို Auto-Calculate မသိရှိပါ</b>
        <small>မှားယွင်းတွက်ချက်မှု မဖြစ်စေရန် အလိုအလျောက် မခန့်မှန်းပါ။ Line ဂဏန်းနှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို ကိုယ်တိုင်သတ်မှတ်ပေးပါ။</small>
      </div>
      <form className="quick-team-modal-form" onSubmit={e => void confirmUnknownRulePrompt(e)}>
        <label>
          Line (ဂဏန်း — ဥပမာ 0, 0.5, 1, 1.5, 2)
          <input
            autoFocus
            type="number"
            step="0.25"
            min="0"
            value={unknownRulePrompt.lineInput}
            onChange={e => setUnknownRulePrompt(curr => curr ? { ...curr, lineInput: e.target.value } : null)}
            placeholder="Line ဂဏန်း ထည့်ပါ (ဥပမာ 0)"
            required
          />
        </label>
        <div className="bands" style={{ margin: '4px 0' }}>
          <BandFields label="Line အောက်" value={unknownRulePrompt.below} onChange={below => setUnknownRulePrompt(curr => curr ? { ...curr, below } : null)} />
          <BandFields label="Line တိတိ" value={unknownRulePrompt.equal} onChange={equal => setUnknownRulePrompt(curr => curr ? { ...curr, equal } : null)} />
          <BandFields label="Line အထက်" value={unknownRulePrompt.above} onChange={above => setUnknownRulePrompt(curr => curr ? { ...curr, above } : null)} />
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={unknownRulePrompt.saveAlias}
            onChange={e => setUnknownRulePrompt(curr => curr ? { ...curr, saveAlias: e.target.checked } : null)}
          />
          နောက်နောင် “<b>{currentUnknown.code}</b>” ကို ဤတွက်ချက်ပုံစံအတိုင်း Auto-Calculate မှတ်ထားမည်
        </label>
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px' }}>
          <button type="button" className="secondary" onClick={() => setUnknownRulePrompt(null)}>မလုပ်တော့ပါ</button>
          <button type="submit">✓ အတည်ပြုပြီး Rule Update လုပ်မည်</button>
        </div>
      </form>
    </div></div>;
  })()}
  {editBetDraft && (() => {
    const editingRowBet = bets.find(b => b.id === editBetDraft.betId);
    const closeEditBetModal = () => { setEditBetDraft(null); setEditMatchSearch(''); };
    return (
      <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={closeEditBetModal}>
        <div className="confirm-modal edit-bet-modal" onClick={e => e.stopPropagation()}>
          <div className="edit-bet-modal-head">
            <div>
              <p className="eyebrow">EDIT BET RECORD</p>
              <h3>✏️ လောင်းမှတ်တမ်း ပြင်ရန်</h3>
            </div>
            <button type="button" className="secondary" onClick={closeEditBetModal}>✕ ပိတ်မည်</button>
          </div>
          <form onSubmit={saveEditedBet}>
            {renderBetFields(
              editBetDraft,
              patch => setEditBetDraft(curr => curr ? { ...curr, ...patch } : null),
              editMatchSearch,
              setEditMatchSearch,
              editingRowBet?.ruleSnapshot,
            )}
            <div className="form-actions">
              <button type="button" className="secondary" onClick={closeEditBetModal}>✕ မပြင်တော့ပါ</button>
              <button type="submit">💾 ပြင်ဆင်ချက် သိမ်းမည်</button>
            </div>
          </form>
        </div>
      </div>
    );
  })()}
  <AiMatchImportModal
    open={aiMatchModalOpen}
    onClose={() => setAiMatchModalOpen(false)}
    activeDate={activeDate}
    activeBookmaker={activeBookmaker}
    channels={enabledChannels}
    teams={teams}
    customAliases={store.settings.customRuleAliases}
    onCommitMatches={commitAiMatches}
  />
  <AiBetImportModal
    open={aiBetModalOpen}
    onClose={() => setAiBetModalOpen(false)}
    activeDate={activeDate}
    channelName={activeChannel?.name ?? activeBookmaker}
    dayMatches={dayMatches}
    teams={teams}
    hints={store.settings.aiBetHints ?? []}
    insertAfterBetId={insertAfterBetId}
    onCommitBets={commitAiBets}
  />
  <AiAutoMapModal
    open={aiAutoMapModalOpen}
    onClose={() => setAiAutoMapModalOpen(false)}
    activeDate={activeDate}
    unlinkedMatches={dayMatches.filter(m => !m.apiFixtureId)}
    loadFixturesForDates={loadFixturesForAiAutoMap}
    hasOtherChannels={otherChannels.length > 0}
    onApplySuggestions={applyAiAutoMapSuggestions}
  />
  <AiCustomReportModal
    open={aiReportModalOpen}
    onClose={() => setAiReportModalOpen(false)}
    store={store}
    settlements={settlements}
    activeDate={activeDate}
    defaultView={analyticsView ?? currentView}
    defaultMultiplier={Number.isFinite(Number(analyticsMultiplier)) && Number(analyticsMultiplier) > 0 ? Number(analyticsMultiplier) : 1}
    channels={enabledChannels}
    presets={store.settings.aiReportPresets ?? []}
    onSavePreset={saveAiReportPreset}
    onDeletePreset={deleteAiReportPreset}
    onExportPdf={async (title, html) => {
      if (await window.footballPos.data.exportPdf(title, html, { pageSize: 'A5', landscape: false })) {
        flash('AI Custom Report PDF export ပြီးပါပြီ။');
      }
    }}
  />
  {confirmation && <div className="confirm-overlay" role="dialog" aria-modal="true"><div className="confirm-modal"><h3>အတည်ပြုပါ</h3><p>{confirmation.message}</p><div><button type="button" className="secondary" onClick={() => closeConfirm(false)}>မလုပ်တော့ပါ</button><button type="button" autoFocus onClick={() => closeConfirm(true)}>အတည်ပြုမည်</button></div></div></div>}</main>;
}
function MatchCard({ match, onSave }: { match: Match; onSave: (m: Match, h: string, a: string, p: boolean) => void }) {
  const [h, setH] = useState(match.homeScore?.toString() ?? '');
  const [a, setA] = useState(match.awayScore?.toString() ?? '');
  const [p, setP] = useState(match.postponed);
  const [drafts, setDrafts] = useState<Rule[] | null>(null);
  useEffect(() => { setH(match.homeScore?.toString() ?? ''); setA(match.awayScore?.toString() ?? ''); setP(match.postponed); }, [match.homeScore, match.awayScore, match.postponed]);
  const actions = (window as any).footballPosActions;
  const compact = { padding: '5px 8px', margin: '0 3px 0 0', fontSize: '11px' };
  const group = { display: 'flex', alignItems: 'center', gap: '3px' };
  const startChange = (markets: Market[]) => setDrafts(markets.map(market => { const current = match.rules.find(rule => rule.market === market && rule.status !== 'closed'); return current ? { ...structuredClone(current), id: uid(), status: 'active' as const, effectiveAt: new Date().toISOString(), closedAt: undefined } : defaultRule(market); }));
  const describe = (band: Band) => band.outcome === 'refund' ? 'Refund' : `${band.rate}% ${band.outcome === 'win' ? 'Win' : 'Loss'}`;
  const kickoffDate = kickoffLocalDate(match.kickoffAt);
  const mappedApiHome = match.apiSidesReversed ? match.apiAway : match.apiHome;
  const mappedApiAway = match.apiSidesReversed ? match.apiHome : match.apiAway;
  return <div className="match compact-match-card">
    <div className="compact-match-info">
      <div className="compact-match-top">
        <span className="compact-match-time">{match.time}</span>
        <b className="compact-match-teams">{match.home} <em>vs</em> {match.away}</b>
        {kickoffDate && kickoffDate !== match.date && <span className="compact-nextday-badge">↳ {kickoffDate.slice(5)} မနက်</span>}
        {match.apiFixtureId ? (
          <span className="compact-api-badge" data-final={finalApiStatuses.has(match.apiStatus ?? '') ? 'true' : 'false'}>
            ✓ #{match.apiFixtureId} · {match.apiStatus || 'NS'} · {match.home}←{mappedApiHome || '?'} | {match.away}←{mappedApiAway || '?'}
          </span>
        ) : (
          <span className="compact-api-missing">⚠ API မချိတ်ရသေး</span>
        )}
      </div>
      <div className="compact-rules-row">
        {match.rules.map(r => (
          <div
            key={r.id}
            className={`compact-rule-chip ${r.status === 'closed' ? 'closed' : r.provisional ? 'provisional' : 'active'}`}
            title={`အောက် ${describe(r.below)} · တိတိ ${describe(r.equal)} · အထက် ${describe(r.above)}`}
          >
            <b>{r.market === 'body' ? 'BD' : 'O/U'} {r.code}</b>
            {r.market === 'body' && <span>({ruleBaseLabel(match, r)})</span>}
            {r.status === 'closed' ? <em>[ပိတ်]</em> : r.provisional ? <em>[ယာယီ]</em> : null}
            <small>အောက် {describe(r.below)} · တိတိ {describe(r.equal)} · အထက် {describe(r.above)}</small>
          </div>
        ))}
      </div>
    </div>
    <div className="result compact-match-controls">
      <div className="match-action-row" style={group}>
        <span style={{ fontSize: '11px', color: '#607565', fontWeight: 700 }}>RESULT</span>
        <input type="number" min="0" disabled={p} value={h} onChange={e => setH(e.target.value)}/>
        <span>:</span>
        <input type="number" min="0" disabled={p} value={a} onChange={e => setA(e.target.value)}/>
        <label className="check"><input type="checkbox" checked={p} onChange={e => setP(e.target.checked)}/>P:P</label>
        <button style={compact} onClick={() => onSave(match, h, a, p)}>သိမ်း</button>
      </div>
      <div className="match-action-row" style={group}>
        <button style={compact} className="secondary" onClick={() => void actions.linkApiFixture(match)}>{match.apiFixtureId ? '🔗 API ပြောင်း' : '🔗 API ချိတ်'}</button>
        {match.apiFixtureId && <button style={compact} className="secondary" title="API ဘယ်/ညာ ပြောင်းပြီး Channel အားလုံးသို့ Sync လုပ်မည်" onClick={() => void actions.toggleApiSides(match)}>🔄 ဘက်ပြောင်း</button>}
        <span className="match-action-sep">|</span>
        <span style={{ fontSize: '11px', color: '#607565', fontWeight: 700 }}>ကြေး:</span>
        <button style={compact} className="secondary" onClick={() => startChange(['body'])}>BD</button>
        <button style={compact} className="secondary" onClick={() => startChange(['total'])}>O/U</button>
        <button style={compact} className="secondary" onClick={() => startChange(['body', 'total'])}>Both</button>
        <span className="match-action-sep">|</span>
        <button style={compact} className="secondary" onClick={() => actions.editMatch(match)}>ပြင်</button>
        <button style={{ ...compact, background: '#a13c35', color: '#fff' }} onClick={() => void actions.deleteMatch(match)}>ဖျက်</button>
      </div>
    </div>
    {drafts && (
      <div style={{ flexBasis: '100%', background: '#f5f8f0', border: '1px solid #bdd6ad', borderRadius: '8px', padding: '10px', marginTop: '4px' }}>
        <b style={{ fontSize: '12px' }}>Rule အသစ် — ပိတ်မည့်အကြေးကို confirm မလုပ်မီ ပြင်ပါ</b>
        {drafts.map(rule => <RuleEditor key={rule.id} rule={rule} home={match.home} away={match.away} customAliases={actions.customAliases} onSaveAlias={actions.saveCustomRuleAlias} onChange={next => setDrafts(current => current?.map(x => x.id === rule.id ? next : x) ?? null)}/>)}
        <button style={compact} className="secondary" onClick={() => setDrafts(null)}>Cancel</button>
        <button style={compact} onClick={async () => { if (await actions.commitRuleChange(match, drafts)) setDrafts(null); }}>Confirm &amp; ဖွင့်</button>
      </div>
    )}
  </div>;
}
const QuickBetBox = memo(function QuickBetBox({
  dayMatches,
  teams,
  insertAfterBetId,
  quickCandidates,
  onClearInsertAfter,
  onClearCandidates,
  onSubmitQuickEntry,
  onPickCandidate,
}: {
  dayMatches: Match[];
  teams: Team[];
  insertAfterBetId: string | null;
  quickCandidates: { request: QuickRequest; matches: Match[] } | null;
  onClearInsertAfter: () => void;
  onClearCandidates: () => void;
  onSubmitQuickEntry: (input: string) => boolean;
  onPickCandidate: (request: QuickRequest, match: Match) => void;
}) {
  const [text, setText] = useState('');
  const teamCodeMap = useMemo(() => new Map(teams.map(t => [t.name, t.code])), [teams]);
  const triggerSubmit = () => {
    if (onSubmitQuickEntry(text)) setText('');
  };
  return (
    <div className="quick-entry-box">
      <div className="quick-entry-mode-header">
        <b>⚡ Code ဖြင့် အမြန်ထည့်ရန်</b>
        <small>ဥပမာ <code>chb50000</code> (BD) · <code>chu50k</code> (Up) · <code>mud5w</code> (Down)</small>
      </div>
      <div className="quick-entry-controls">
        <input
          autoFocus
          value={text}
          onChange={e => {
            setText(e.target.value);
            if (quickCandidates) onClearCandidates();
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              triggerSubmit();
            }
          }}
          placeholder="team code + b/u/d + amount"
        />
        <button type="button" onClick={triggerSubmit}>Enter ↵</button>
      </div>
      <small><b>b</b> = Body · <b>u</b> = Up · <b>d</b> = Down · <b>k</b> = 1,000 · <b>w</b> = 10,000 · <b>l</b> = 100,000 · <b>m</b> = 1,000,000</small>
      {insertAfterBetId && (
        <small className="quick-insert-note">
          ↳ Quick Entry record ကို ရွေးထားသော No. ၏နောက်သို့ ထည့်မည်
          <button type="button" className="link" style={{ marginLeft: '8px', fontSize: '11px' }} onClick={onClearInsertAfter}>မထည့်တော့ပါ</button>
        </small>
      )}
      {quickCandidates && (
        <div className="quick-candidates">
          <b>{quickCandidates.request.team.name} ပါသော match {quickCandidates.matches.length} ပွဲတွေ့သည် — တစ်ပွဲရွေးပါ</b>
          <div>
            {quickCandidates.matches.map(match => (
              <button
                type="button"
                className="secondary"
                key={match.id}
                onClick={() => {
                  setText('');
                  onPickCandidate(quickCandidates.request, match);
                }}
              >
                {match.time} · {match.home} vs {match.away}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="quick-match-reference">
        <b>ဒီနေ့ Match code များ</b>
        <div>
          {dayMatches.length === 0 ? (
            <small>Match မရှိသေးပါ။</small>
          ) : (
            dayMatches.map(match => (
              <div className="quick-match-card" key={match.id}>
                <span>{match.time}</span>
                <b>{match.home} <code>{teamCodeMap.get(match.home) ?? '—'}</code></b>
                <em>vs</em>
                <b>{match.away} <code>{teamCodeMap.get(match.away) ?? '—'}</code></b>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
});

function AutomationStatusBanner({
  automationSettings,
  automationBusy,
  apiKeyConfigured,
  nextAutomationCheckAt,
}: {
  automationSettings?: Store['settings']['automation'];
  automationBusy: boolean;
  apiKeyConfigured: boolean;
  nextAutomationCheckAt: number | null;
}) {
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!automationSettings?.enabled || !apiKeyConfigured) return;
    const id = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [automationSettings?.enabled, apiKeyConfigured]);
  const windowActive = automationSettings ? inTimeWindow(myanmarClock(new Date(clock)), automationSettings.windowStart, automationSettings.windowEnd) : false;
  const secondsLeft = nextAutomationCheckAt ? Math.max(0, Math.ceil((nextAutomationCheckAt - clock) / 1_000)) : 0;
  const status = automationBusy
    ? 'Result စစ်ဆေးနေသည်…'
    : !automationSettings?.enabled
      ? 'Automation ပိတ်ထားသည်။'
      : !apiKeyConfigured
        ? 'Shared Server URL သို့မဟုတ် API key မချိတ်ရသေးသောကြောင့် automation မစနိုင်ပါ။'
        : windowActive
          ? `နောက်တစ်ကြိမ် အလိုအလျောက်စစ်ရန် ${countdownLabel(secondsLeft)}`
          : `စစ်ဆေးချိန်ပြင်ပ · Scheduler နိုးရန် ${countdownLabel(secondsLeft)} · API request မသုံးပါ`;
  return (
    <div className={`automation-status ${windowActive ? 'active' : ''}`}>
      <span className="automation-dot"/>
      <div>
        <b>{status}</b>
        {automationSettings?.enabled && (
          <small>Computer/display awake · Myanmar time window {automationSettings.windowStart}–{automationSettings.windowEnd} · {automationSettings.pollMinutes} မိနစ်ခြား</small>
        )}
      </div>
    </div>
  );
}

const LedgerTable = memo(function LedgerTable({ rows, settings, view, totals, onInsertAfter, sortable = false, sortMode: controlledSortMode, onSortModeChange }: { rows: Settlement[]; settings: BookmakerSettings; view: ViewMode; totals?: ReportTotals; onInsertAfter?: (settlement: Settlement) => void; sortable?: boolean; sortMode?: 'latest' | 'ledger'; onSortModeChange?: (mode: 'latest' | 'ledger') => void }) {
  const [filterText, setFilterText] = useState('');
  const [localSortMode, setLocalSortMode] = useState<'latest' | 'ledger'>('latest');
  const [expandedBaseBetIds, setExpandedBaseBetIds] = useState<Set<string>>(() => new Set());
  const sortMode = controlledSortMode ?? localSortMode;
  const editable = !(window as Window & { footballPosReportMode?: boolean }).footballPosReportMode;
  const actions = (window as any).footballPosActions;
  const rowNumberByBetId = useMemo(() => new Map(rows.map((r, i) => [r.bet.id, i + 1])), [rows]);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(s =>
      s.bet.note.toLowerCase().includes(q) ||
      s.match.home.toLowerCase().includes(q) ||
      s.match.away.toLowerCase().includes(q) ||
      s.rule.code.toLowerCase().includes(q) ||
      selectionLabel(s).toLowerCase().includes(q) ||
      s.label.toLowerCase().includes(q)
    );
  }, [rows, filterText]);
  const displayRows = useMemo(() => sortMode === 'latest'
    ? [...filtered].sort((a, b) => (b.bet.placedAt ?? '').localeCompare(a.bet.placedAt ?? '') || b.bet.id.localeCompare(a.bet.id))
    : filtered, [filtered, sortMode]);

  return (
    <div className="table-wrap">
      <div className="table-header-tools">
        <span style={{ fontSize: '12px', color: '#68786c' }}>
          မှတ်တမ်း <b>{rows.length}</b> ခု {filterText && `(တွေ့ရှိ: ${filtered.length})`}
        </span>
        <input
          type="text"
          className="table-search-input"
          placeholder="🔍 မှတ်ချက် / အသင်း ရှာရန်..."
          value={filterText}
          onChange={e => setFilterText(e.target.value)}
        />
        {sortable && <select className="ledger-sort" value={sortMode} onChange={e => { const next = e.target.value as 'latest' | 'ledger'; onSortModeChange ? onSortModeChange(next) : setLocalSortMode(next); }}><option value="latest">နောက်ဆုံးသွင်းထားတာ အပေါ်</option><option value="ledger">No. အစဉ်အတိုင်း</option></select>}
      </div>
      <table>
        <thead>
          <tr>
            <th>No.</th>
            <th>မှတ်ချက်</th>
            <th>Match / Rule</th>
            <th>ထိုးငွေ</th>
            <th>Result</th>
            <th>% (+)</th>
            <th>% (-)</th>
            <th>WIN</th>
            <th>LOSE</th>
            <th>Com</th>
            <th>Final</th>
            <th>Status</th>
            {editable && <th>Action</th>}
          </tr>
        </thead>
        <tbody>
          {displayRows.length === 0 ? (
            <tr>
              <td colSpan={editable ? 13 : 12} className="empty">
                {filterText ? 'ရှာဖွေမှုနှင့် ကိုက်ညီသော မှတ်တမ်းမရှိပါ' : 'မှတ်တမ်းမရှိသေးပါ'}
              </td>
            </tr>
          ) : (
            displayRows.map(s => { const result = viewResult(s, settings, view); const comRate = adjustmentRate(result); const hasBaseReference = isOppositeSelection(s.bet, s.rule); const baseExpanded = expandedBaseBetIds.has(s.bet.id); return <tr key={s.bet.id}>
                <td>{rowNumberByBetId.get(s.bet.id) ?? 0}</td>
                <td>{s.bet.note || '—'}</td>
                <td>
                  <b>{s.match.home}</b> vs <b>{s.match.away}</b>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '5px', alignItems: 'center' }}>
                    <span style={{ background: '#edf5e8', color: '#164e2d', border: '1px solid #c9dec2', borderRadius: '4px', padding: '2px 5px', fontSize: '11px', fontWeight: 700 }}>{selectionLabel(s)}</span>
                    <span style={{ background: '#f4f6f2', color: '#34513b', border: '1px solid #d9e2d5', borderRadius: '4px', padding: '2px 5px', fontSize: '11px', fontWeight: 700 }}>{usedRuleLabel(s)}</span>
                    {hasBaseReference && <button type="button" title={`ဒိုင်မူရင်း: ${sourceRuleLabel(s)}`} onClick={() => setExpandedBaseBetIds(current => { const next = new Set(current); baseExpanded ? next.delete(s.bet.id) : next.add(s.bet.id); return next; })} style={{ background: '#fff8e8', color: '#75551e', border: '1px solid #e6c46e', borderRadius: '4px', padding: '2px 5px', fontSize: '11px', margin: 0 }}>Base {baseExpanded ? '▾' : '▸'}</button>}
                  </div>
                  {hasBaseReference && baseExpanded && <small style={{ color: '#75551e' }}>Base: {baseRuleReference(s)}</small>}
                </td>
                <td>{money(s.bet.amount)}</td>
                <td>{s.match.postponed ? 'P:P' : s.match.homeScore === null ? '—' : `${s.match.homeScore}:${s.match.awayScore}`}</td>
                <td>{result.gross > 0 ? s.band.rate : ''}</td>
                <td>{result.gross < 0 ? s.band.rate : ''}</td>
                <td className={result.gross > 0 ? 'win' : ''} style={result.gross > 0 ? { color: '#137645', fontWeight: 700 } : undefined}>{result.gross > 0 ? money(result.gross) : ''}</td>
                <td className={result.gross < 0 ? 'loss' : ''} style={result.gross < 0 ? { color: '#b23b36', fontWeight: 700 } : undefined}>{result.gross < 0 ? `-${money(result.gross)}` : ''}</td>
                <td className={result.adjustment > 0 ? 'win' : result.adjustment < 0 ? 'loss' : ''}>{result.adjustment ? <>{result.adjustment > 0 ? '+' : '-'}{money(result.adjustment)} <small>({comRate}%)</small></> : ''}</td>
                <td className={result.final > 0 ? 'win' : result.final < 0 ? 'loss' : ''}>{result.final ? `${result.final < 0 ? '-' : ''}${money(result.final)}` : '—'}</td>
                <td>{s.label === 'Pending' ? 'Pending' : s.band.outcome === 'refund' ? 'Refund' : result.finalLabel}</td>
                {editable && (
                  <td>
                    {onInsertAfter && <button className="table-action" title="ဤ record ၏နောက်တွင် အသစ်ထည့်ရန်" onClick={() => onInsertAfter(s)}>အောက်ထည့်</button>}
                    <button className="table-action" onClick={() => actions.editBet(s)}>ပြင်</button>
                    <button className="table-action delete" onClick={() => void actions.deleteBet(s)}>ဖျက်</button>
                  </td>
                )}
              </tr>; })
          )}
        </tbody>
        {totals && <tfoot><tr className="table-total-row"><td colSpan={3}>TOTAL</td><td>{money(totals.betAmount)}</td><td colSpan={3}></td><td className="win">{money(totals.grossWin)}</td><td className="loss">-{money(totals.grossLoss)}</td><td className="com-total"><span className={totals.winCom < 0 ? 'loss' : 'win'}>WIN {totals.winCom < 0 ? '-' : '+'}{money(totals.winCom)}</span><span className={totals.loseCom < 0 ? 'loss' : 'win'}>LOSE {totals.loseCom < 0 ? '-' : '+'}{money(totals.loseCom)}</span></td><td className={totals.columnTotal > 0 ? 'win' : totals.columnTotal < 0 ? 'loss' : ''}>{totals.columnTotal < 0 ? '-' : ''}{money(totals.columnTotal)}</td><td>Final column total</td></tr></tfoot>}
      </table>
    </div>
  );
});
