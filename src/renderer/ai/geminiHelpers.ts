import type {
  AiBetHint,
  AiMediaPart,
  AiReportSpec,
  ApiFixture,
  BodyBaseSide,
  Channel,
  Market,
  Match,
  Selection,
  Team,
  ViewMode,
} from '../../shared/models';
import { cleanShortCode, normalizeTeamName, suggestApiShortCode } from '../utils/betting';

export interface AiExtractedMatchDraft {
  id: string;
  selected: boolean;
  time: string;
  home: string;
  away: string;
  homeCode: string;
  awayCode: string;
  bdCode: string;
  ouCode: string;
  bodyBaseSide: BodyBaseSide;
  provisional: boolean;
  note: string;
}

export interface AiExtractedBetDraft {
  id: string;
  selected: boolean;
  matchId: string;
  market: Market;
  selection: Selection;
  amount: string;
  note: string;
  sourceText: string;
  uncertain: boolean;
  originalMatchLabel: string;
  originalTeamHint: string;
}

export interface AiApiFixtureMatchSuggestion {
  matchId: string;
  apiFixtureId: number;
  reversed: boolean;
  confidence: 'high' | 'medium';
  reason: string;
}

const cleanText = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();

export function parseGeminiJson<T>(rawText: string): T {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

export async function fileToAiMedia(file: File | Blob, fallbackMime = 'image/jpeg'): Promise<AiMediaPart> {
  const mime = file.type || fallbackMime;
  if (mime.startsWith('image/')) {
    try {
      const bitmap = await createImageBitmap(file);
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const base64 = dataUrl.split(',')[1] ?? '';
        if (base64) return { mimeType: 'image/jpeg', data: base64 };
      }
    } catch {
      /* fallback to raw bytes below */
    }
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { mimeType: mime, data: btoa(binary) };
}

/* ---------------- Flow B: AI Match & Rule Import ---------------- */

const MATCH_EXTRACT_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    matches: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          time: { type: 'STRING', description: 'HH:MM 24h kickoff time (e.g. 20:30 or 02:30). Use 19:00 if absent.' },
          home: { type: 'STRING', description: 'Left/First team name (prefer matching existing Burmese team name if given).' },
          away: { type: 'STRING', description: 'Right/Second team name (prefer matching existing Burmese team name if given).' },
          bdCode: { type: 'STRING', description: 'Myanmar Body rule code like 1+80, -50, +20, 1D, D, 2-60. Empty if absent.' },
          ouCode: { type: 'STRING', description: 'Myanmar Over/Under rule code like 2-60, 3+50, 2D. Empty if absent.' },
          bodyBaseSide: { type: 'STRING', enum: ['home', 'away'], description: 'Team that gives handicap/base of bdCode.' },
          note: { type: 'STRING', description: 'Any short ambiguity or extra note.' },
        },
        required: ['time', 'home', 'away', 'bdCode', 'ouCode', 'bodyBaseSide', 'note'],
      },
    },
  },
  required: ['matches'],
};

export async function extractMatchesWithAi(input: {
  text?: string;
  media?: AiMediaPart[];
  teams: Team[];
  allTeams?: Team[];
  defaultBdCode: string;
  defaultOuCode: string;
}): Promise<{ drafts: AiExtractedMatchDraft[]; modelUsed: string }> {
  const knownTeams = input.teams.slice(0, 200).map(t => ({
    name: t.name,
    code: t.code,
    apiName: t.apiName || undefined,
  }));

  const prompt = [
    'Extract football match listings and Myanmar handicap/goal rules from the supplied text or screenshot.',
    'Myanmar Football Betting Rules Guide:',
    '- Body (BD) handicap formats: "1+80" (1 goal -80% win), "1-50", "+20" (0+20), "-50" (0-50), "1D" or "D" (level equal refund), "2D".',
    '- Over/Under (O/U) total goals formats: "2-60", "3+50", "2D", "3-20". Usually placed next to or below Body rule.',
    '- Sometimes written inline like "ဘိုင်ယန် 1+80 ဘီလာရီးရဲ 2-60", or "11:30 ဘိုင်ယန် vs ဆလားဗီးယား 1-50 / 2+80", or table columns.',
    '- If one team is highlighted or marked as stronger/upper team (အပေါ်/ဘေးဘက်/အကြေးပေး), set that team or use bodyBaseSide ("home" if left team gives odds, "away" if right team gives odds).',
    '- Keep team names in Burmese/English matching EXISTING TEAMS below whenever phonetically or semantically the same team.',
    '- Convert times like 8:30 PM -> 20:30, 1:45 AM -> 01:45.',
    `- If BD or O/U rule is missing for a match, return "" (do not invent fake odds). Defaults can be suggested by caller (${input.defaultBdCode} / ${input.defaultOuCode}).`,
    `EXISTING TEAMS CONTEXT: ${JSON.stringify(knownTeams)}`,
    input.text?.trim() ? `INPUT TEXT:\n${input.text.trim()}` : 'INPUT: See attached screenshot image(s).',
  ].join('\n');

  const res = await window.footballPos.ai.generate({
    prompt,
    media: input.media,
    responseSchema: MATCH_EXTRACT_SCHEMA,
    temperature: 0.1,
  });

  const parsed = parseGeminiJson<{ matches?: Array<Record<string, unknown>> }>(res.text);
  const rawList = Array.isArray(parsed.matches) ? parsed.matches : [];
  const usedCodes = new Set(input.teams.map(t => cleanShortCode(t.code)).filter(Boolean));
  const newCodeByTeam = new Map<string, string>();
  const resolveDraftCode = (rawTeamName: string): string => {
    const norm = normalizeTeamName(rawTeamName);
    const existing = input.teams.find(t => normalizeTeamName(t.name) === norm);
    if (existing) return existing.code;
    const assigned = newCodeByTeam.get(norm);
    if (assigned) return assigned;
    const donor = input.allTeams?.find(t => normalizeTeamName(t.name) === norm);
    const donorCode = donor ? cleanShortCode(donor.code) : '';
    const picked = donorCode && !usedCodes.has(donorCode)
      ? (() => { usedCodes.add(donorCode); return donorCode; })()
      : suggestApiShortCode(rawTeamName, usedCodes);
    newCodeByTeam.set(norm, picked);
    return picked;
  };
  const drafts: AiExtractedMatchDraft[] = rawList
    .map((row, idx): AiExtractedMatchDraft | null => {
      const home = cleanText(row.home);
      const away = cleanText(row.away);
      if (!home || !away) return null;
      const rawTime = cleanText(row.time);
      const time = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '19:00';
      return {
        id: `ai-m-${idx}-${Date.now()}`,
        selected: true,
        time,
        home,
        away,
        homeCode: resolveDraftCode(home),
        awayCode: resolveDraftCode(away),
        bdCode: cleanText(row.bdCode).toUpperCase().replace(/\s+/g, '') || input.defaultBdCode,
        ouCode: cleanText(row.ouCode).toUpperCase().replace(/\s+/g, '') || input.defaultOuCode,
        bodyBaseSide: row.bodyBaseSide === 'away' ? 'away' : 'home',
        provisional: false,
        note: cleanText(row.note),
      };
    })
    .filter((x): x is AiExtractedMatchDraft => Boolean(x));

  return { drafts, modelUsed: res.modelUsed };
}

/* ---------------- Flow A: AI Smart Bet Import ---------------- */

const BET_EXTRACT_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    transcript: { type: 'STRING', description: 'Faithful transcript if audio was provided, else empty.' },
    bets: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          matchId: { type: 'STRING', description: 'Exact id from TODAY MATCHES list, or empty string if unclear.' },
          market: { type: 'STRING', enum: ['body', 'total'] },
          selection: { type: 'STRING', enum: ['home', 'away', 'up', 'down'] },
          amount: { type: 'NUMBER', description: 'Stake amount in Kyats (positive integer). E.g. 5w -> 50000, 2သောင်း -> 20000.' },
          note: { type: 'STRING', description: 'Customer name, agent note, phone or short remark if mentioned. Empty if none.' },
          sourceText: { type: 'STRING', description: 'Exact snippet from message/slip/audio for this bet.' },
          originalTeamHint: { type: 'STRING', description: 'Team/slang word heard/read for matching.' },
          uncertain: { type: 'BOOLEAN', description: 'True if match, side, or amount is ambiguous.' },
        },
        required: ['matchId', 'market', 'selection', 'amount', 'note', 'sourceText', 'originalTeamHint', 'uncertain'],
      },
    },
  },
  required: ['transcript', 'bets'],
};

export async function extractBetsWithAi(input: {
  text?: string;
  media?: AiMediaPart[];
  dayMatches: Match[];
  teams: Team[];
  hints: AiBetHint[];
}): Promise<{ transcript: string; drafts: AiExtractedBetDraft[]; modelUsed: string }> {
  const matchContext = input.dayMatches.map(m => {
    const homeCode = input.teams.find(t => t.name === m.home)?.code ?? '';
    const awayCode = input.teams.find(t => t.name === m.away)?.code ?? '';
    return {
      matchId: m.id,
      time: m.time,
      home: m.home,
      homeCode,
      away: m.away,
      awayCode,
      rules: m.rules.filter(r => r.status !== 'closed').map(r => ({ market: r.market, code: r.code })),
    };
  });

  const prompt = [
    'Extract individual football bet slips from the supplied Burmese/English chat text, image, or voice audio.',
    'Myanmar Betting Shorthand Rules:',
    '- Units: "k" / "ထောင်" = 1,000; "w" / "သောင်း" / "မ" = 10,000 (e.g. 5w = 50000, ၂သောင်း = 20000); "l" / "သိန်း" = 100,000 (e.g. 1l / ၁သိန်း = 100000); "m" / "သန်း" = 1,000,000.',
    '- Short codes: "<teamcode>b<amt>" = body on that team, "<teamcode>u<amt>" = Over (up), "<teamcode>d<amt>" = Under (down).',
    '- Phrases like "ဂိုးပေါ် / အပေါ် / Up / Over / G+" -> market: "total", selection: "up".',
    '- Phrases like "ဂိုးအောက် / အောက် / Down / Under / G-" -> market: "total", selection: "down".',
    '- If a team name belongs to home -> market: "body", selection: "home"; if away -> selection: "away".',
    '- If a message lists a customer header at the top (e.g. "ဦးအောင်:") followed by multiple lines of bets, attach that customer name to note of those bets.',
    '- NEVER invent matches not in TODAY MATCHES; if unclear, set uncertain: true and pick closest matchId or "".',
    `TODAY MATCHES: ${JSON.stringify(matchContext)}`,
    input.hints.length > 0 ? `LEARNED USER SLANG CORRECTIONS: ${JSON.stringify(input.hints.slice(0, 40))}` : '',
    input.text?.trim() ? `INPUT CHAT / TEXT:\n${input.text.trim()}` : 'INPUT: Extract from attached image or voice audio.',
  ].filter(Boolean).join('\n');

  const res = await window.footballPos.ai.generate({
    prompt,
    media: input.media,
    responseSchema: BET_EXTRACT_SCHEMA,
    temperature: 0.1,
  });

  const parsed = parseGeminiJson<{ transcript?: string; bets?: Array<Record<string, unknown>> }>(res.text);
  const rawBets = Array.isArray(parsed.bets) ? parsed.bets : [];
  const drafts: AiExtractedBetDraft[] = rawBets.map((row, idx) => {
    const rawMatchId = cleanText(row.matchId);
    const matched = input.dayMatches.find(m => m.id === rawMatchId) ?? input.dayMatches[0];
    const market: Market = row.market === 'total' ? 'total' : 'body';
    let selection: Selection = market === 'total'
      ? (row.selection === 'down' ? 'down' : 'up')
      : (row.selection === 'away' ? 'away' : 'home');
    const amountNum = Number(row.amount);
    return {
      id: `ai-b-${idx}-${Date.now()}`,
      selected: Boolean(matched && Number.isFinite(amountNum) && amountNum > 0),
      matchId: matched?.id ?? '',
      market,
      selection,
      amount: Number.isFinite(amountNum) && amountNum > 0 ? String(Math.round(amountNum)) : '',
      note: cleanText(row.note),
      sourceText: cleanText(row.sourceText),
      uncertain: Boolean(row.uncertain) || !matched || !Number.isFinite(amountNum) || amountNum <= 0,
      originalMatchLabel: matched ? `${matched.home} vs ${matched.away}` : '',
      originalTeamHint: cleanText(row.originalTeamHint),
    };
  });

  return {
    transcript: cleanText(parsed.transcript),
    drafts,
    modelUsed: res.modelUsed,
  };
}

export function learnBetHints(
  drafts: AiExtractedBetDraft[],
  dayMatches: Match[],
  existingHints: AiBetHint[],
): AiBetHint[] {
  const additions: AiBetHint[] = [];
  for (const d of drafts) {
    if (!d.selected || !d.originalTeamHint) continue;
    const match = dayMatches.find(m => m.id === d.matchId);
    if (!match) continue;
    const targetName =
      d.market === 'body'
        ? (d.selection === 'home' ? match.home : match.away)
        : match.home;
    const heard = d.originalTeamHint.trim();
    if (heard && targetName && heard.toLowerCase() !== targetName.toLowerCase() && heard.length <= 40) {
      additions.push({ heard, target: targetName });
    }
  }
  const merged = [...additions.reverse(), ...existingHints];
  const deduped: AiBetHint[] = [];
  const seen = new Set<string>();
  for (const h of merged) {
    const key = `${h.heard.toLowerCase()}->${h.target.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(h);
    if (deduped.length >= 40) break;
  }
  return deduped;
}

/* ---------------- Flow C: AI API Team Auto-Mapper ---------------- */

const FIXTURE_MAP_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    mappings: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          matchId: { type: 'STRING' },
          apiFixtureId: { type: 'INTEGER', description: 'Exact numeric id from API_FIXTURES, or 0 if no match.' },
          reversed: { type: 'BOOLEAN', description: 'True ONLY if local home team is actually API away team.' },
          confidence: { type: 'STRING', enum: ['high', 'medium'] },
          reason: { type: 'STRING', description: 'Brief Burmese or English explanation e.g. ဘက်တစ် = Real Betis.' },
        },
        required: ['matchId', 'apiFixtureId', 'reversed', 'confidence', 'reason'],
      },
    },
  },
  required: ['mappings'],
};

export async function mapFixturesWithAi(input: {
  unlinkedMatches: Match[];
  fixtures: ApiFixture[];
}): Promise<{ suggestions: AiApiFixtureMatchSuggestion[]; modelUsed: string }> {
  if (!input.unlinkedMatches.length || !input.fixtures.length) {
    return { suggestions: [], modelUsed: 'none' };
  }
  const localPayload = input.unlinkedMatches.map(m => ({
    matchId: m.id,
    time: m.time,
    home: m.home,
    away: m.away,
  }));
  const apiPayload = input.fixtures.map(f => ({
    apiFixtureId: f.id,
    kickoff: f.kickoffAt.slice(11, 16),
    league: f.league,
    home: f.home,
    away: f.away,
  }));

  const prompt = [
    'Match unlinked Burmese/English local football matches to their exact official API_FIXTURES.',
    'Rules:',
    '- Translate or transliterate Burmese football team names (e.g. ဘိုင်ယန် -> Bayern Munich, ကိုမို -> Como, ဘက်တစ် -> Real Betis, ရီးရဲ -> Real Madrid, ရှက်ခ်တာ -> Shakhtar Donetsk).',
    '- Check if local (home vs away) matches API (home vs away) OR is reversed (reversed: true if local home == API away and local away == API home).',
    '- Only return mappings you are confident about; if unsure set apiFixtureId: 0.',
    `LOCAL_MATCHES: ${JSON.stringify(localPayload)}`,
    `API_FIXTURES: ${JSON.stringify(apiPayload)}`,
  ].join('\n');

  const res = await window.footballPos.ai.generate({
    prompt,
    responseSchema: FIXTURE_MAP_SCHEMA,
    temperature: 0.05,
  });

  const parsed = parseGeminiJson<{ mappings?: Array<Record<string, unknown>> }>(res.text);
  const raw = Array.isArray(parsed.mappings) ? parsed.mappings : [];
  const validFixtureIds = new Set(input.fixtures.map(f => f.id));
  const validMatchIds = new Set(input.unlinkedMatches.map(m => m.id));
  const suggestions: AiApiFixtureMatchSuggestion[] = raw
    .map((r): AiApiFixtureMatchSuggestion | null => {
      const matchId = cleanText(r.matchId);
      const apiFixtureId = Number(r.apiFixtureId);
      if (!validMatchIds.has(matchId) || !validFixtureIds.has(apiFixtureId)) return null;
      return {
        matchId,
        apiFixtureId,
        reversed: Boolean(r.reversed),
        confidence: r.confidence === 'medium' ? 'medium' : 'high',
        reason: cleanText(r.reason),
      };
    })
    .filter((x): x is AiApiFixtureMatchSuggestion => Boolean(x));

  return { suggestions, modelUsed: res.modelUsed };
}

/* ---------------- Flow D: AI Custom PDF Report Query Spec ---------------- */

const REPORT_SPEC_SCHEMA: Record<string, unknown> = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING', description: 'Report title in Burmese or English.' },
    subtitle: { type: 'STRING' },
    reportType: { type: 'STRING', enum: ['rows', 'summary', 'exposure'] },
    dateScope: { type: 'STRING', enum: ['active_day', 'all_dates', 'date_range'] },
    dateFrom: { type: 'STRING' },
    dateTo: { type: 'STRING' },
    view: { type: 'STRING', enum: ['dai', 'player'] },
    multiplier: { type: 'NUMBER', description: 'Usually 1, or e.g. 0.95 or 0.9 if asked.' },
    groupBy: { type: 'STRING', enum: ['none', 'channel', 'match', 'note', 'market'] },
    showSubtotals: { type: 'BOOLEAN' },
    showGrandTotal: { type: 'BOOLEAN' },
    columns: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          key: {
            type: 'STRING',
            enum: ['no', 'date', 'group', 'note', 'match', 'betSide', 'rule', 'result', 'stake', 'win', 'lose', 'com', 'net', 'diff', 'status', 'count'],
          },
          label: { type: 'STRING' },
        },
        required: ['key', 'label'],
      },
    },
    channelNames: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Empty means all channels.' },
    matchQuery: { type: 'STRING', description: 'Filter match text if specified, else empty.' },
    market: { type: 'STRING', enum: ['all', 'body', 'total'] },
    minAmount: { type: 'NUMBER', description: '0 if no minimum.' },
    maxAmount: { type: 'NUMBER', description: '0 if no maximum.' },
    noteQuery: { type: 'STRING', description: 'Empty unless filtering by customer/note.' },
    resultFilter: { type: 'STRING', enum: ['all', 'settled', 'pending', 'win_only', 'lose_only'] },
    sortBy: { type: 'STRING', enum: ['latest', 'amount_desc', 'amount_asc', 'net_desc', 'net_asc', 'group'] },
  },
  required: [
    'title', 'reportType', 'dateScope', 'view', 'multiplier', 'groupBy',
    'showSubtotals', 'showGrandTotal', 'columns', 'channelNames', 'matchQuery',
    'market', 'minAmount', 'maxAmount', 'noteQuery', 'resultFilter', 'sortBy',
  ],
};

export async function generateReportSpecWithAi(input: {
  prompt: string;
  activeDate: string;
  defaultView: ViewMode;
  defaultMultiplier: number;
  channels: Channel[];
  matchLabels: string[];
}): Promise<{ spec: AiReportSpec; modelUsed: string }> {
  const prompt = [
    'Convert the user request into a structured Football Bet POS report query specification (JSON only — do NOT calculate any numbers).',
    'Guide:',
    '- reportType "summary": aggregated totals grouped by channel, match, note, or market (uses win, lose, net, stake, count, com).',
    '- reportType "rows": individual bet rows (can still set groupBy: "channel" or "match" with showSubtotals: true for per-group subtotal rows!).',
    '- reportType "exposure": per-match 4-row side exposure table (Home, Away, Home G+, Home G- with stake and diff +).',
    '- Columns guide: use concise mobile-friendly Burmese/English headers so PDF fits neatly on phone screens.',
    '- Never include empty useless columns if user asked for compact columns (e.g. Group, Bet, Rule, Stake, Win, Lose, Net).',
    `DEFAULT CONTEXT: activeDate=${input.activeDate}, view=${input.defaultView}, multiplier=${input.defaultMultiplier}`,
    `AVAILABLE CHANNELS: ${JSON.stringify(input.channels.map(c => c.name))}`,
    `SAMPLE MATCHES: ${JSON.stringify(input.matchLabels.slice(0, 40))}`,
    `USER REPORT REQUEST:\n${input.prompt.trim()}`,
  ].join('\n');

  const res = await window.footballPos.ai.generate({
    prompt,
    responseSchema: REPORT_SPEC_SCHEMA,
    temperature: 0.1,
  });

  const r = parseGeminiJson<Record<string, unknown>>(res.text);
  const colsRaw = Array.isArray(r.columns) ? (r.columns as Array<{ key?: string; label?: string }>) : [];
  const columns = colsRaw
    .filter(c => typeof c.key === 'string' && typeof c.label === 'string' && c.label.trim())
    .map(c => ({ key: c.key as AiReportSpec['columns'][number]['key'], label: cleanText(c.label) }));

  const fallbackCols: AiReportSpec['columns'] = [
    { key: 'group', label: 'Group' },
    { key: 'betSide', label: 'Bet' },
    { key: 'rule', label: 'Rule' },
    { key: 'stake', label: 'ထိုးငွေ' },
    { key: 'win', label: 'WIN' },
    { key: 'lose', label: 'LOSE' },
    { key: 'net', label: 'Net' },
  ];

  const mult = Number(r.multiplier);
  const spec: AiReportSpec = {
    title: cleanText(r.title) || 'AI Custom Report',
    subtitle: cleanText(r.subtitle) || undefined,
    reportType: r.reportType === 'summary' || r.reportType === 'exposure' ? r.reportType : 'rows',
    dateScope: r.dateScope === 'all_dates' || r.dateScope === 'date_range' ? r.dateScope : 'active_day',
    dateFrom: cleanText(r.dateFrom) || undefined,
    dateTo: cleanText(r.dateTo) || undefined,
    view: r.view === 'player' || r.view === 'dai' ? r.view : input.defaultView,
    multiplier: Number.isFinite(mult) && mult > 0 ? mult : input.defaultMultiplier,
    groupBy:
      r.groupBy === 'channel' || r.groupBy === 'match' || r.groupBy === 'note' || r.groupBy === 'market'
        ? r.groupBy
        : 'none',
    showSubtotals: Boolean(r.showSubtotals),
    showGrandTotal: r.showGrandTotal !== false,
    columns: columns.length ? columns : fallbackCols,
    filters: {
      channelNames: Array.isArray(r.channelNames) ? (r.channelNames as unknown[]).map(cleanText).filter(Boolean) : [],
      matchQuery: cleanText(r.matchQuery) || undefined,
      market: r.market === 'body' || r.market === 'total' ? r.market : 'all',
      minAmount: Number(r.minAmount) > 0 ? Number(r.minAmount) : undefined,
      maxAmount: Number(r.maxAmount) > 0 ? Number(r.maxAmount) : undefined,
      noteQuery: cleanText(r.noteQuery) || undefined,
      resultFilter:
        r.resultFilter === 'settled' ||
        r.resultFilter === 'pending' ||
        r.resultFilter === 'win_only' ||
        r.resultFilter === 'lose_only'
          ? r.resultFilter
          : 'all',
    },
    sortBy:
      r.sortBy === 'amount_desc' ||
      r.sortBy === 'amount_asc' ||
      r.sortBy === 'net_desc' ||
      r.sortBy === 'net_asc' ||
      r.sortBy === 'group'
        ? r.sortBy
        : 'latest',
  };

  return { spec, modelUsed: res.modelUsed };
}
