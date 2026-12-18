import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ApiFixture,
  Band,
  Bet,
  BodyBaseSide,
  Bookmaker,
  Channel,
  CustomRuleAlias,
  Match,
  Rule,
  Store,
  Team,
} from '../../shared/models';
import { BODY_ODDS_PRESETS, TOTAL_ODDS_PRESETS, formatBandSummary, parseMyanmarOdds } from '../../shared/odds';
import { AiAutoMapModal, AiMatchImportModal } from '../ai/AiModals';
import type { AiExtractedMatchDraft } from '../ai/geminiHelpers';
import { BulkImportBox } from '../components/BulkImportBox';
import { BandFields, FixtureRangeControls, MatchCard, RuleEditor, TeamSelect } from '../components/MatchComponents';
import {
  action,
  buildNewTeam,
  cleanShortCode,
  defaultRule,
  ensureTeamsInChannel,
  filterFixturesList,
  finalApiStatuses,
  findSameMatchInChannel,
  findUnconfirmedCustomRule,
  isValidShortCode,
  kickoffIso,
  kickoffLocalDate,
  learnApiTeamsForChannel,
  matchWithFixture,
  mmTimeHHMM,
  nextDate,
  normalizeApiName,
  normalizeTeamName,
  parseQuickRuleChange,
  ruleFromCode,
  suggestApiShortCode,
  uid,
  type QuickRuleRequest,
  type QuickRuleUnknownItem,
} from '../utils/betting';

interface MatchesPageProps {
  store: Store;
  activeBookmaker: Bookmaker;
  activeChannel: Channel | undefined;
  activeDate: string;
  enabledChannels: Channel[];
  otherChannels: Channel[];
  teams: Team[];
  allTeams: Team[];
  matches: Match[];
  dayMatches: Match[];
  bets: Bet[];
  apiKeyConfigured: boolean;
  bulkApiBusy: boolean;
  aiAutoMapSignal: number;
  save: (next: Store) => Promise<void>;
  flash: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  setActiveBookmaker: (id: Bookmaker) => void;
  fetchFixturesForWindow: (
    baseDate: string,
    mode: 'night_window' | 'active_day' | 'tomorrow' | 'custom',
    customDate: string,
    refresh?: boolean,
  ) => Promise<ApiFixture[]>;
  loadFixtureDate: (date: string, refresh?: boolean) => Promise<ApiFixture[]>;
  linkApiFixture: (match: Match) => Promise<void>;
  toggleApiSides: (match: Match, applyAllChannels?: boolean) => Promise<void>;
  bulkLinkApiMatches: () => Promise<void>;
  openCloneModal: () => void;
  onClearBulkApiQueue: () => void;
}

export function MatchesPage({
  store,
  activeBookmaker,
  activeChannel,
  activeDate,
  enabledChannels,
  otherChannels,
  teams,
  allTeams,
  matches,
  dayMatches,
  bets,
  apiKeyConfigured,
  bulkApiBusy,
  aiAutoMapSignal,
  save,
  flash,
  askConfirm,
  setActiveBookmaker,
  fetchFixturesForWindow,
  loadFixtureDate,
  linkApiFixture,
  toggleApiSides,
  bulkLinkApiMatches,
  openCloneModal,
  onClearBulkApiQueue,
}: MatchesPageProps) {
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [matchListSearch, setMatchListSearch] = useState('');
  const [matchForm, setMatchForm] = useState({
    time: '19:00',
    nextDay: false,
    home: '',
    away: '',
    rules: [defaultRule('body'), defaultRule('total')] as Rule[],
  });
  const [editingMatchId, setEditingMatchId] = useState<string | null>(null);
  const [matchFormModalOpen, setMatchFormModalOpen] = useState(false);

  const [quickRuleInput, setQuickRuleInput] = useState('');
  const [quickRuleCandidates, setQuickRuleCandidates] = useState<{ request: QuickRuleRequest; matches: Match[] } | null>(null);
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

  const [teamForm, setTeamForm] = useState({ name: '', code: '', voiceName: '' });
  const [quickTeamModalOpen, setQuickTeamModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [aiMatchModalOpen, setAiMatchModalOpen] = useState(false);
  const [aiAutoMapModalOpen, setAiAutoMapModalOpen] = useState(false);

  const [apiImportModalOpen, setApiImportModalOpen] = useState(false);
  const [apiImportStep, setApiImportStep] = useState<'select' | 'rules'>('select');
  const [apiImportLoading, setApiImportLoading] = useState(false);
  const [apiImportFixtures, setApiImportFixtures] = useState<ApiFixture[]>([]);
  const [apiImportPool, setApiImportPool] = useState<Record<number, ApiFixture>>({});
  const [apiImportSearch, setApiImportSearch] = useState('');
  const [apiImportLeague, setApiImportLeague] = useState('ALL');
  const [apiImportRangeMode, setApiImportRangeMode] = useState<'night_window' | 'active_day' | 'tomorrow' | 'custom'>('night_window');
  const [apiImportCustomDate, setApiImportCustomDate] = useState('');
  const [apiImportUpcomingOnly, setApiImportUpcomingOnly] = useState(false);
  const [apiImportSelectedIds, setApiImportSelectedIds] = useState<number[]>([]);
  const [apiImportSwappedIds, setApiImportSwappedIds] = useState<Record<number, boolean>>({});
  const [apiImportDrafts, setApiImportDrafts] = useState<Record<number, { bdCode: string; ouCode: string; bodyBaseSide: BodyBaseSide; provisional: boolean }>>({});
  const [apiImportTeamCodes, setApiImportTeamCodes] = useState<Record<string, string>>({});
  const [apiImportTargets, setApiImportTargets] = useState<string[] | null>(null);
  const [apiImportBdCode, setApiImportBdCode] = useState('1+80');
  const [apiImportOuCode, setApiImportOuCode] = useState('2-60');
  const [apiImportProvisional, setApiImportProvisional] = useState(false);
  const [apiImportError, setApiImportError] = useState('');

  const resetMatchForm = useCallback(() => {
    setEditingMatchId(null);
    setQuickRuleCandidates(null);
    setMatchFormModalOpen(false);
    setMatchForm({ time: '19:00', nextDay: false, home: '', away: '', rules: [defaultRule('body'), defaultRule('total')] });
  }, []);

  useEffect(() => {
    resetMatchForm();
  }, [activeBookmaker, activeDate, resetMatchForm]);

  useEffect(() => {
    if (aiAutoMapSignal > 0) setAiAutoMapModalOpen(true);
  }, [aiAutoMapSignal]);

  const visibleMatchCards = useMemo(() => {
    const query = matchListSearch.trim().toLowerCase();
    if (!query) return dayMatches;
    return dayMatches.filter(match => {
      const homeCode = teams.find(team => team.name === match.home)?.code ?? '';
      const awayCode = teams.find(team => team.name === match.away)?.code ?? '';
      return [
        match.time,
        match.home,
        homeCode,
        match.away,
        awayCode,
        match.apiHome ?? '',
        match.apiAway ?? '',
        match.apiLeague ?? '',
        match.apiStatus ?? '',
        ...match.rules.map(rule => `${rule.market === 'body' ? 'bd body' : 'ou over under'} ${rule.code}`),
      ].join(' ').toLowerCase().includes(query);
    });
  }, [dayMatches, matchListSearch, teams]);

  const saveCustomRuleAlias = async (code: string, alias: CustomRuleAlias) => {
    const key = code.trim().toUpperCase();
    if (!key) return;
    const nextAliases = { ...(store.settings.customRuleAliases ?? {}), [key]: alias };
    await save({ ...store, settings: { ...store.settings, customRuleAliases: nextAliases } });
    flash(`Rule “${key}” (Line ${alias.line}) ကို နောက်နောင် Auto-Calculate အတွက် မှတ်ထားပြီးပါပြီ။`);
  };

  const addMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matchForm.home.trim() || !matchForm.away.trim()) return flash('အသင်းနှစ်သင်းလုံး ထည့်ပါ။');
    const unconfirmed = findUnconfirmedCustomRule(matchForm.rules, store.settings.customRuleAliases);
    if (unconfirmed) return flash(`Rule “${unconfirmed.code || '—'}” ကို Auto-Calculate မသိရှိပါ — Line နှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို စစ်ဆေးအတည်ပြုပါ။`);
    const previous = editingMatchId ? matches.find(x => x.id === editingMatchId) : undefined;
    if (!previous) {
      const duplicate = findSameMatchInChannel(dayMatches, matchForm.home, matchForm.away);
      if (duplicate) return flash(`“${duplicate.home} vs ${duplicate.away}” ပွဲသည် ယနေ့စာရင်းတွင် ရှိပြီးသားဖြစ်သည်။`);
    }
    const history = previous?.rules.filter(rule => rule.status === 'closed') ?? [];
    const provisionalIds = new Set(previous?.rules.filter(rule => rule.provisional).map(rule => rule.id) ?? []);
    const finalizedRules = previous
      ? matchForm.rules.map(rule => provisionalIds.has(rule.id) ? { ...rule, provisional: false } : rule)
      : matchForm.rules;
    const nextDayKickoff = matchForm.nextDay || matchForm.time < '06:00';
    const updated: Match = {
      id: previous?.id || uid(),
      time: matchForm.time,
      rules: previous ? [...history, ...finalizedRules] : matchForm.rules,
      date: activeDate,
      bookmaker: previous?.bookmaker ?? activeBookmaker,
      home: matchForm.home.trim(),
      away: matchForm.away.trim(),
      homeScore: previous?.homeScore ?? null,
      awayScore: previous?.awayScore ?? null,
      postponed: previous?.postponed ?? false,
      kickoffAt: kickoffIso(activeDate, matchForm.time, nextDayKickoff),
      apiFixtureId: previous?.apiFixtureId,
      apiHome: previous?.apiHome,
      apiAway: previous?.apiAway,
      apiSidesReversed: previous?.apiSidesReversed,
      apiStatus: previous?.apiStatus,
      apiLeague: previous?.apiLeague,
      resultSource: previous?.resultSource,
      resultCheckedAt: previous?.resultCheckedAt,
    };
    const provisionalBets = previous ? bets.filter(bet => bet.matchId === previous.id && provisionalIds.has(bet.ruleId)) : [];
    if (provisionalBets.length && !await askConfirm(`Temporary rule ဖြင့် ထိုးထားသော record ${provisionalBets.length} ခုကို ယခု actual rule ဖြင့် update လုပ်မလား?`)) return;
    const refreshedBets = previous ? bets.map(bet => {
      const newRule = updated.rules.find(rule => rule.id === bet.ruleId);
      return newRule && provisionalIds.has(bet.ruleId) ? { ...bet, ruleSnapshot: structuredClone(newRule) } : bet;
    }) : bets;
    await save({ ...store, matches: previous ? matches.map(x => x.id === previous.id ? updated : x) : [...matches, updated], bets: refreshedBets });
    resetMatchForm();
    flash(previous && provisionalBets.length
      ? `Actual rule ကိုအတည်ပြုပြီး record ${provisionalBets.length} ခုကို update လုပ်ပြီးပါပြီ။`
      : previous ? 'Active rule များကို ပြင်ပြီးပါပြီ။ ပိတ်ထားသော rule history မပြောင်းပါ။' : nextDayKickoff ? `Match ကို ${nextDate(activeDate)} မနက်အစောပိုင်း kickoff အဖြစ် သိမ်းပြီးပါပြီ။` : 'Match နှင့် temporary default rule များကို သိမ်းပြီးပါပြီ။');
  };

  const editMatch = (m: Match) => {
    setEditingMatchId(m.id);
    setMatchForm({
      time: m.time,
      nextDay: kickoffLocalDate(m.kickoffAt) === nextDate(m.date),
      home: m.home,
      away: m.away,
      rules: m.rules.filter(rule => rule.status !== 'closed'),
    });
    setMatchFormModalOpen(true);
  };

  const commitRuleChange = async (m: Match, drafts: Rule[]) => {
    const unconfirmed = findUnconfirmedCustomRule(drafts, store.settings.customRuleAliases);
    if (unconfirmed) {
      flash(`Rule “${unconfirmed.code || '—'}” ကို Auto-Calculate မသိရှိပါ — Line နှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို စစ်ဆေးအတည်ပြုပါ။`);
      return false;
    }
    const markets = drafts.map(rule => rule.market);
    const closing = m.rules.filter(rule => rule.status !== 'closed' && markets.includes(rule.market)).map(rule => `${rule.market === 'body' ? 'BD' : 'O/U'} ${rule.code}`).join(', ');
    if (!await askConfirm(`${closing || 'လက်ရှိအကြေး'} ကို ပိတ်ပြီး rule အသစ်ဖွင့်မလား?\n\nအရင်လောင်းမှတ်တမ်းများ မပျက်ပါ။`)) return false;
    const now = new Date().toISOString();
    const activeDrafts = drafts.map(rule => ({ ...rule, status: 'active' as const, effectiveAt: now, closedAt: undefined }));
    const next: Match = {
      ...m,
      rules: [...m.rules.map(rule => rule.status === 'closed' || !markets.includes(rule.market) ? rule : { ...rule, status: 'closed' as const, closedAt: now }), ...activeDrafts],
    };
    await save({ ...store, matches: matches.map(x => x.id === m.id ? next : x) });
    flash('Rule အသစ်ကိုဖွင့်ပြီး အဟောင်း rule ကို history အဖြစ်ပိတ်ထားပါပြီ။');
    return true;
  };

  const deleteMatch = async (m: Match) => {
    const linked = bets.filter(x => x.matchId === m.id).length;
    if (!await askConfirm(`“${m.home} vs ${m.away}” ကိုဖျက်မလား? ချိတ်ထားသော လောင်းမှတ်တမ်း ${linked} ခုလည်း ဖျက်မည်။`)) return;
    await save({ ...store, matches: matches.filter(x => x.id !== m.id), bets: bets.filter(x => x.matchId !== m.id) });
    if (editingMatchId === m.id) resetMatchForm();
    flash('Match နှင့် ချိတ်ထားသော record များ ဖျက်ပြီးပါပြီ။');
  };

  const saveResult = async (m: Match, homeScore: string, awayScore: string, postponed: boolean) => {
    if (!postponed && (homeScore === '' || awayScore === '')) return flash('Result နှစ်ဖက်လုံး ထည့်ပါ၊ သို့မဟုတ် P:P ကိုရွေးပါ။');
    const updated = { ...m, homeScore: postponed ? null : Number(homeScore), awayScore: postponed ? null : Number(awayScore), postponed, resultSource: 'manual' as const };
    await save({ ...store, matches: matches.map(x => x.id === m.id ? updated : x) });
    flash(postponed ? 'P:P / Refund အဖြစ်သိမ်းပြီးပါပြီ။' : 'Result သိမ်းပြီး settlement ကို update လုပ်ပြီးပါပြီ။');
  };

  const addTeam = async (e: React.FormEvent): Promise<boolean> => {
    e.preventDefault();
    const res = buildNewTeam(teams, activeBookmaker, teamForm);
    if (!res.ok) {
      flash(res.error);
      return false;
    }
    await save({ ...store, teams: [...allTeams, res.team] });
    setTeamForm({ name: '', code: '', voiceName: '' });
    flash(`${res.team.name} (${res.team.code}) ကို Team list ထဲထည့်ပြီးပါပြီ။`);
    return true;
  };

  const quickRulePreview = useMemo(() => {
    if (!quickRuleInput.trim()) return null;
    const parsed = parseQuickRuleChange(quickRuleInput, teams, store.settings.customRuleAliases);
    if (typeof parsed === 'string') return { error: parsed };
    const candidates = dayMatches.filter(match => match.home === parsed.team.name || match.away === parsed.team.name);
    return { request: parsed, candidates };
  }, [quickRuleInput, teams, dayMatches, store.settings.customRuleAliases]);

  const applyQuickRuleChange = async (request: QuickRuleRequest, match: Match, overrideAliases?: Record<string, CustomRuleAlias>) => {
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
    const parsed = parseQuickRuleChange(quickRuleInput, teams, store.settings.customRuleAliases);
    if (typeof parsed === 'string') return flash(parsed);
    const candidates = dayMatches.filter(match => match.home === parsed.team.name || match.away === parsed.team.name);
    if (candidates.length === 0) return flash(`${parsed.team.name} ပါသော ${activeDate} match မတွေ့ပါ။`);
    if (candidates.length > 1) {
      setQuickRuleCandidates({ request: parsed, matches: candidates });
      return;
    }
    await proceedQuickRuleWithMatch(parsed, candidates[0]);
  };

  const confirmUnknownRulePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unknownRulePrompt) return;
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

  const commitAiMatches = async (drafts: AiExtractedMatchDraft[], targetChannelIds: string[]) => {
    const targets = targetChannelIds.filter(id => enabledChannels.some(c => c.id === id));
    if (!targets.length) throw new Error('Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');

    const activeUsedCodes = new Set(teams.map(t => t.code.toLowerCase()));
    const createdActiveTeams: Team[] = [];
    const ensureLocalTeam = (rawName: string, requestedCode?: string): Team => {
      const cleanName = rawName.trim();
      const existing = [...teams, ...createdActiveTeams].find(t => normalizeTeamName(t.name) === normalizeTeamName(cleanName));
      if (existing) return existing;
      const donor = allTeams.find(t => normalizeTeamName(t.name) === normalizeTeamName(cleanName));
      const cleanedReq = requestedCode ? cleanShortCode(requestedCode) : '';
      const preferred = cleanedReq && isValidShortCode(cleanedReq) && !activeUsedCodes.has(cleanedReq)
        ? cleanedReq
        : (donor?.code && !activeUsedCodes.has(donor.code.toLowerCase()) ? donor.code.toLowerCase() : '');
      const code = preferred
        ? (() => { activeUsedCodes.add(preferred); return preferred; })()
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
      homeTeam: ensureLocalTeam(d.home, d.homeCode),
      awayTeam: ensureLocalTeam(d.away, d.awayCode),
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
          rules.push({ ...bdRule, bodyBaseSide: d.bodyBaseSide, provisional: Boolean(d.provisional) });
        }
        if (d.ouCode.trim()) {
          const ouRule = ruleFromCode('total', d.ouCode.trim(), store.settings.customRuleAliases);
          rules.push({ ...ouRule, provisional: Boolean(d.provisional) });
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
    if (!items.length) return;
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
    onClearBulkApiQueue();
    flash(`🤖 AI Auto-Map ဖြင့် Match ${linkedCount} ပွဲ ချိတ်ဆက်ပြီး Team mapping များ မှတ်သားပြီးပါပြီ။`);
  };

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
    setApiImportTeamCodes({});
    setApiImportProvisional(false);
    setApiImportPool({});
    setApiImportTargets([activeBookmaker]);
    setApiImportError('');
    await loadApiImportList('night_window', tomorrow, false);
  };

  const apiTeamCodeKey = (apiId?: number, apiName?: string) =>
    (apiId ? `id:${apiId}` : `name:${normalizeApiName(apiName ?? '')}`);

  const findActiveApiTeam = (apiId: number, apiName: string) =>
    teams.find(t =>
      (t.apiTeamId && t.apiTeamId === apiId)
      || Boolean(t.apiName && normalizeApiName(t.apiName) === normalizeApiName(apiName))
      || normalizeTeamName(t.name) === normalizeTeamName(apiName));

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
    const usedCodes = new Set(teams.map(t => t.code.toLowerCase()));
    const selectedList = apiImportSelectedIds
      .map(id => apiImportPool[id] ?? apiImportFixtures.find(f => f.id === id))
      .filter((f): f is ApiFixture => Boolean(f));
    setApiImportTeamCodes(prev => {
      const next = { ...prev };
      for (const k of Object.keys(next)) {
        if (next[k]) usedCodes.add(next[k].toLowerCase());
      }
      for (const f of selectedList) {
        for (const [apiId, apiName] of [[f.homeId, f.home], [f.awayId, f.away]] as const) {
          if (findActiveApiTeam(apiId, apiName)) continue;
          const key = apiTeamCodeKey(apiId, apiName);
          if (next[key]) continue;
          const donor = resolveApiKnownTeam(apiId, apiName);
          const preferred = donor?.code && !usedCodes.has(donor.code.toLowerCase())
            ? (() => { usedCodes.add(donor.code.toLowerCase()); return donor.code.toLowerCase(); })()
            : suggestApiShortCode(donor?.name ?? apiName, usedCodes);
          next[key] = preferred;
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
    setApiImportError('');
    const targets = (apiImportTargets ?? [activeBookmaker]).filter(id => enabledChannels.some(c => c.id === id));
    if (!targets.length) return setApiImportError('ထည့်သွင်းမည့် Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');
    const selectedFixtures = apiImportSelectedIds
      .map(id => apiImportPool[id] ?? apiImportFixtures.find(f => f.id === id))
      .filter((f): f is ApiFixture => Boolean(f));
    if (!selectedFixtures.length) return setApiImportError('ထည့်သွင်းမည့် Match အနည်းဆုံး ၁ ပွဲ ရွေးချယ်ပါ။');

    const activeTeamByCode = new Map(teams.map(t => [t.code.toLowerCase(), t]));
    const batchTeamCodes = new Map<string, { key: string; name: string }>();
    for (const fixture of selectedFixtures) {
      for (const [apiId, apiName] of [[fixture.homeId, fixture.home], [fixture.awayId, fixture.away]] as const) {
        if (findActiveApiTeam(apiId, apiName)) continue;
        const key = apiTeamCodeKey(apiId, apiName);
        const donor = resolveApiKnownTeam(apiId, apiName);
        const displayName = donor?.name ?? apiName;
        const code = cleanShortCode(apiImportTeamCodes[key] ?? '');
        if (!code || !isValidShortCode(code)) {
          return setApiImportError(`${displayName}: Short code ကို a-z, 0-9 ဖြင့်သာ ထည့်ပါ (ဥပမာ ars)။`);
        }
        const existingOwner = activeTeamByCode.get(code);
        if (existingOwner) {
          return setApiImportError(`“${displayName}” ၏ Short code “${code}” သည် ရှိပြီးသား “${existingOwner.name}” နှင့် တူနေပါသည်။`);
        }
        const batchOwner = batchTeamCodes.get(code);
        if (batchOwner && batchOwner.key !== key) {
          return setApiImportError(`Short code “${code}” သည် “${batchOwner.name}” နှင့် “${displayName}” တွင် ထပ်နေပါသည်။`);
        }
        batchTeamCodes.set(code, { key, name: displayName });
      }
    }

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
        const userCode = cleanShortCode(apiImportTeamCodes[apiTeamCodeKey(apiId, apiName)] ?? '');
        const code = userCode && isValidShortCode(userCode) && !destUsedCodes.has(userCode)
          ? (() => { destUsedCodes.add(userCode); return userCode; })()
          : donor?.code && !destUsedCodes.has(donor.code.toLowerCase())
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

  return (
    <>
      <div className="matches-workspace">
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
                  <button type="button" className="secondary" onClick={() => setBulkModalOpen(true)}>⚡ JSON Import</button>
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
              <button type="button" className="secondary" onClick={() => setBulkModalOpen(true)}>⚡ JSON Import</button>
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
                    onClick={() => { setActiveBookmaker(channel.id); resetMatchForm(); }}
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
              <div className="quick-rule-box compact">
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
              visibleMatchCards.map(m => (
                <MatchCard
                  key={m.id}
                  match={m}
                  onSave={saveResult}
                  onEdit={editMatch}
                  onDelete={deleteMatch}
                  onCommitRuleChange={commitRuleChange}
                  onLinkApiFixture={linkApiFixture}
                  onToggleApiSides={toggleApiSides}
                  customAliases={store.settings.customRuleAliases}
                  onSaveAlias={saveCustomRuleAlias}
                />
              ))
            )}
          </div>
        </article>
      </div>

      {matchFormModalOpen && (
        <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={resetMatchForm}>
          <div className="confirm-modal match-form-modal" onClick={e => e.stopPropagation()}>
            <div className="match-exposure-head">
              <div>
                <p className="eyebrow">{editingMatchId ? 'EDIT MATCH & RULES' : 'NEW MATCH & RULES'} · {activeDate}</p>
                <h3>{editingMatchId ? 'Match နှင့် Rule ပြင်ဆင်ရန်' : `Match အသစ်ထည့်ရန် (${activeChannel?.name ?? activeBookmaker})`}</h3>
              </div>
              <button type="button" className="secondary" onClick={resetMatchForm}>✕ ပိတ်မည်</button>
            </div>
            {teams.length === 0 && (
              <div className="team-warning">
                <span>Team list မရှိသေးပါ။</span> <button type="button" className="link" onClick={() => setQuickTeamModalOpen(true)}>+ Team အမြန်ထည့်မည်</button>
              </div>
            )}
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
                  <RuleEditor
                    rule={rule}
                    home={matchForm.home}
                    away={matchForm.away}
                    customAliases={store.settings.customRuleAliases}
                    onSaveAlias={saveCustomRuleAlias}
                    onChange={next => setMatchForm({ ...matchForm, rules: matchForm.rules.map(x => x.id === rule.id ? next : x) })}
                  />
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
          </div>
        </div>
      )}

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
              {apiImportStep === 'select' ? (
                <>
                  <FixtureRangeControls
                    baseDate={activeDate}
                    search={apiImportSearch}
                    onSearchChange={setApiImportSearch}
                    searchPlaceholder="🔍 Team or League name ရှာရန်..."
                    leagues={leagues}
                    league={apiImportLeague}
                    onLeagueChange={setApiImportLeague}
                    loading={apiImportLoading}
                    onRefresh={() => void loadApiImportList(apiImportRangeMode, apiImportCustomDate, true)}
                    rangeMode={apiImportRangeMode}
                    onRangeModeChange={mode => {
                      setApiImportRangeMode(mode);
                      void loadApiImportList(mode, apiImportCustomDate, false);
                    }}
                    customDate={apiImportCustomDate}
                    onCustomDateChange={d => {
                      setApiImportCustomDate(d);
                      if (d) void loadApiImportList('custom', d, false);
                    }}
                    upcomingOnly={apiImportUpcomingOnly}
                    onUpcomingOnlyChange={setApiImportUpcomingOnly}
                    summaryNode={<>တွေ့ရှိ: <b>{visibleFixtures.length}</b> · ရွေးထားသည်: <b>{apiImportSelectedIds.length}</b> (<b>{activeDate}</b> စာရင်းထဲသိမ်းမည်)</>}
                  />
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
                </>
              ) : (
                <>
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
                          const anyConfirmed = selectedFixturesList.some(f => !(next[f.id]?.provisional ?? apiImportProvisional));
                          for (const f of selectedFixturesList) {
                            next[f.id] = { ...(next[f.id] ?? { bdCode: apiImportBdCode, ouCode: apiImportOuCode, bodyBaseSide: 'home', provisional: apiImportProvisional }), provisional: anyConfirmed };
                          }
                          return next;
                        })}
                      >
                        All ယာယီ / အတည် ပြောင်း
                      </button>
                    </div>
                  </div>
                  {(() => {
                    const activeByCode = new Map(teams.map(t => [t.code.toLowerCase(), t]));
                    const batchCodeOwners = new Map<string, Set<string>>();
                    for (const fx of selectedFixturesList) {
                      for (const [id, name] of [[fx.homeId, fx.home], [fx.awayId, fx.away]] as const) {
                        if (findActiveApiTeam(id, name)) continue;
                        const code = cleanShortCode(apiImportTeamCodes[apiTeamCodeKey(id, name)] ?? '');
                        if (!code) continue;
                        const keys = batchCodeOwners.get(code) ?? new Set<string>();
                        keys.add(apiTeamCodeKey(id, name));
                        batchCodeOwners.set(code, keys);
                      }
                    }
                    const hasApiCodeProblem = (apiId: number, apiName: string) => {
                      if (findActiveApiTeam(apiId, apiName)) return false;
                      const code = cleanShortCode(apiImportTeamCodes[apiTeamCodeKey(apiId, apiName)] ?? '');
                      if (!code || !isValidShortCode(code)) return true;
                      if (activeByCode.has(code)) return true;
                      return (batchCodeOwners.get(code)?.size ?? 0) > 1;
                    };
                    return (
                  <div className="table-wrap api-modal-table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Time</th>
                          <th>Match (ဘယ် vs ညာ) &amp; Short Code</th>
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
                          const leftApiId = swapped ? f.awayId : f.homeId;
                          const leftApiName = swapped ? f.away : f.home;
                          const rightApiId = swapped ? f.homeId : f.awayId;
                          const rightApiName = swapped ? f.home : f.away;
                          const leftName = swapped ? (awayKnown?.name ?? f.away) : (homeKnown?.name ?? f.home);
                          const rightName = swapped ? (homeKnown?.name ?? f.home) : (awayKnown?.name ?? f.away);
                          const leftActive = findActiveApiTeam(leftApiId, leftApiName);
                          const rightActive = findActiveApiTeam(rightApiId, rightApiName);
                          const leftCodeKey = apiTeamCodeKey(leftApiId, leftApiName);
                          const rightCodeKey = apiTeamCodeKey(rightApiId, rightApiName);
                          const draft = apiImportDrafts[f.id] ?? {
                            bdCode: apiImportBdCode,
                            ouCode: apiImportOuCode,
                            bodyBaseSide: 'home' as BodyBaseSide,
                            provisional: apiImportProvisional,
                          };
                          const bdTrim = draft.bdCode.trim().toUpperCase();
                          const ouTrim = draft.ouCode.trim().toUpperCase();
                          const parsedBd = bdTrim ? parseMyanmarOdds(bdTrim, store.settings.customRuleAliases) : null;
                          const parsedOu = ouTrim ? parseMyanmarOdds(ouTrim, store.settings.customRuleAliases) : null;
                          const bdInvalid = Boolean(bdTrim) && !parsedBd;
                          const ouInvalid = Boolean(ouTrim) && !parsedOu;
                          const updateDraft = (patch: Partial<typeof draft>) => {
                            setApiImportError('');
                            setApiImportDrafts(prev => ({ ...prev, [f.id]: { ...draft, ...patch } }));
                          };
                          const updateTeamCode = (key: string, val: string) => {
                            setApiImportError('');
                            setApiImportTeamCodes(prev => ({ ...prev, [key]: cleanShortCode(val) }));
                          };
                          return (
                            <tr key={f.id}>
                              <td style={{ whiteSpace: 'nowrap' }}><b>{mmTimeHHMM(f.kickoffAt)}</b></td>
                              <td>
                                <div className="api-step2-teams-row">
                                  <div className="inline-team-cell">
                                    <b>{leftName}</b>
                                    <div className="inline-team-code-row">
                                      {leftActive ? (
                                        <span className="inline-team-code-locked" title="ရှိပြီးသား Short Code">{leftActive.code}</span>
                                      ) : (
                                        <input
                                          className={`inline-team-code-input ${hasApiCodeProblem(leftApiId, leftApiName) ? 'ai-invalid-input' : ''}`}
                                          maxLength={12}
                                          placeholder="code"
                                          value={apiImportTeamCodes[leftCodeKey] ?? ''}
                                          onChange={e => updateTeamCode(leftCodeKey, e.target.value)}
                                        />
                                      )}
                                    </div>
                                  </div>
                                  <em style={{ fontStyle: 'normal', color: '#7a8d7d', paddingTop: '2px' }}>vs</em>
                                  <div className="inline-team-cell">
                                    <b>{rightName}</b>
                                    <div className="inline-team-code-row">
                                      {rightActive ? (
                                        <span className="inline-team-code-locked" title="ရှိပြီးသား Short Code">{rightActive.code}</span>
                                      ) : (
                                        <input
                                          className={`inline-team-code-input ${hasApiCodeProblem(rightApiId, rightApiName) ? 'ai-invalid-input' : ''}`}
                                          maxLength={12}
                                          placeholder="code"
                                          value={apiImportTeamCodes[rightCodeKey] ?? ''}
                                          onChange={e => updateTeamCode(rightCodeKey, e.target.value)}
                                        />
                                      )}
                                    </div>
                                  </div>
                                </div>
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
                    );
                  })()}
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
                </>
              )}
            </div>
          </div>
        );
      })()}

      {bulkModalOpen && (
        <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setBulkModalOpen(false)}>
          <div className="confirm-modal bulk-modal" onClick={e => e.stopPropagation()}>
            <div className="match-exposure-head">
              <div>
                <p className="eyebrow">BULK MATCH SETUP</p>
                <h3>{activeDate} Match များကို JSON ဖြင့်ထည့်ရန်</h3>
              </div>
              <button type="button" className="secondary" onClick={() => setBulkModalOpen(false)}>✕ ပိတ်မည်</button>
            </div>
            <BulkImportBox
              store={store}
              activeBookmaker={activeBookmaker}
              activeDate={activeDate}
              enabledChannels={enabledChannels}
              teams={teams}
              allTeams={allTeams}
              matches={matches}
              save={save}
              flash={flash}
              onCompleted={() => setBulkModalOpen(false)}
            />
          </div>
        </div>
      )}

      {quickTeamModalOpen && (
        <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setQuickTeamModalOpen(false)}>
          <div className="confirm-modal quick-team-modal" onClick={e => e.stopPropagation()}>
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
          </div>
        </div>
      )}

      {unknownRulePrompt && (() => {
        const currentUnknown = unknownRulePrompt.pendingUnknowns[0];
        return (
          <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setUnknownRulePrompt(null)}>
            <div className="confirm-modal quick-team-modal" style={{ width: 'min(560px, 95vw)' }} onClick={e => e.stopPropagation()}>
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
        allTeams={allTeams}
        customAliases={store.settings.customRuleAliases}
        onCommitMatches={commitAiMatches}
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
    </>
  );
}
