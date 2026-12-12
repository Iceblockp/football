import { useEffect, useMemo, useRef, useState } from 'react';
import type { AiConfigView, ApiFixture, Bet, Bookmaker, CommonVoiceKey, FixtureApiConfig, LicenseStatus, Match, Rule, Selection, Settlement, Store, Team } from '../shared/models';
import { fallbackSummarySettings, getChannelSettings } from '../shared/reportUtils';
import { FixtureRangeControls } from './components/MatchComponents';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { LedgerPage } from './pages/LedgerPage';
import { MatchesPage } from './pages/MatchesPage';
import { ReportPage } from './pages/ReportPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  ensureTeamsInChannel,
  filterFixturesList,
  finalApiStatuses,
  findSameMatchInChannel,
  inTimeWindow,
  kickoffIso,
  kickoffLocalDate,
  learnApiTeamsForChannel,
  matchWithFixture,
  mmTimeHHMM,
  myanmarClock,
  normalizeApiName,
  normalizeTeamName,
  settle,
  sortBets,
  today,
  nextDate,
  uid,
  automatedReport,
} from './utils/betting';
export function App() {
  const [store, setStore] = useState<Store | null>(null); const [page, setPage] = useState<'matches' | 'ledger' | 'report' | 'analytics' | 'settings'>('matches'); const [notice, setNotice] = useState(''); const [activeDate, setActiveDate] = useState(today());
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatus | null>(null);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseError, setLicenseError] = useState('');
  const [deviceIdCopied, setDeviceIdCopied] = useState(false);
  const [activeBookmaker, setActiveBookmaker] = useState<Bookmaker>('viber');
  const [confirmation, setConfirmation] = useState<{ message: string; resolve: (confirmed: boolean) => void } | null>(null);
  const [apiKeyConfigured, setApiKeyConfigured] = useState(false); const [fixtureConfig, setFixtureConfig] = useState<FixtureApiConfig | null>(null); const [serverUrlInput, setServerUrlInput] = useState(''); const [apiMessage, setApiMessage] = useState(''); const [automationBusy, setAutomationBusy] = useState(false); const [nextAutomationCheckAt, setNextAutomationCheckAt] = useState<number | null>(null);
  const [fixturePicker, setFixturePicker] = useState<{ match: Match; fixtures: ApiFixture[]; rangeMode: 'night_window' | 'active_day' | 'tomorrow' | 'custom'; searchDate: string; league: string; upcomingOnly: boolean } | null>(null); const [fixtureFilter, setFixtureFilter] = useState(''); const [fixturePickerLoading, setFixturePickerLoading] = useState(false); const [fixtureApplyAllChannels, setFixtureApplyAllChannels] = useState(true);
  const [bulkApiQueue, setBulkApiQueue] = useState<string[]>([]); const [bulkApiBusy, setBulkApiBusy] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiConfigView | null>(null);
  const [aiAutoMapSignal, setAiAutoMapSignal] = useState(0);
  const [cloneModalOpen, setCloneModalOpen] = useState(false); const [cloneTargets, setCloneTargets] = useState<string[]>([]); const [cloneMatchIds, setCloneMatchIds] = useState<string[]>([]); const [cloneMatchSearch, setCloneMatchSearch] = useState(''); const [cloneSyncTeams, setCloneSyncTeams] = useState(true); const [cloneBackfillApi, setCloneBackfillApi] = useState(true); const [cloneBusy, setCloneBusy] = useState(false);
  const fixtureDateCache = useRef(new Map<string, ApiFixture[]>());
  const checkApiResultsRef = useRef<(manual?: boolean) => Promise<void>>(async () => undefined);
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
  const submitLicenseActivation = async (rawKey: string) => {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      setLicenseError('License Key ထည့်သွင်းပါ။');
      return;
    }
    setLicenseBusy(true);
    setLicenseError('');
    try {
      const nextStatus = await window.footballPos.license.activate(trimmed);
      setLicenseStatus(nextStatus);
      if (nextStatus.valid) {
        setLicenseKeyInput('');
        if (!store) await loadAuthorizedApp();
      } else {
        setLicenseError(nextStatus.message || 'License Key မမှန်ကန်ပါ။');
      }
    } catch (err) {
      setLicenseError(err instanceof Error ? err.message : 'License activate လုပ်ရာတွင် အမှားရှိနေသည်။');
    } finally {
      setLicenseBusy(false);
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
  useEffect(() => {
    if (!store || enabledChannels.some(channel => channel.id === activeBookmaker)) return;
    const first = enabledChannels[0];
    if (first) setActiveBookmaker(first.id);
  }, [store, activeBookmaker, enabledChannels]);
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
  const daySettlements = useMemo(
    () => settlements.filter(x => x.bet.date === activeDate && x.bet.bookmaker === activeBookmaker),
    [settlements, activeDate, activeBookmaker],
  );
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
  const nextVoiceRun = () => {
    stopVoiceOutput();
    return voiceRunRef.current;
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
  const openCloneModal = () => {
    setCloneTargets(otherChannels.map(channel => channel.id));
    setCloneMatchIds(dayMatches.map(match => match.id));
    setCloneMatchSearch('');
    setCloneSyncTeams(true);
    setCloneBackfillApi(true);
    setCloneModalOpen(true);
  };
  const cloneMatchesToChannels = async () => {
    if (!store || cloneBusy) return;
    const targetIds = cloneTargets.filter(id => otherChannels.some(channel => channel.id === id));
    if (!targetIds.length) return flash('ကူးထည့်မည့် Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');
    if (!dayMatches.length) return flash(`${activeDate} အတွက် ကူးရန် Match မရှိပါ။`);
    const selectedIdSet = new Set(cloneMatchIds);
    const selectedMatches = dayMatches.filter(match => selectedIdSet.has(match.id));
    if (!selectedMatches.length) return flash('ကူးထည့်မည့် Match အနည်းဆုံး ၁ ပွဲ ရွေးချယ်ပါ။');
    setCloneBusy(true);
    try {
      let workingTeams = [...allTeams];
      let workingMatches = [...matches];
      const referencedNames = new Set(selectedMatches.flatMap(match => [normalizeTeamName(match.home), normalizeTeamName(match.away)]));
      const sourceTeams = teams.filter(team => referencedNames.has(normalizeTeamName(team.name)));
      const now = new Date().toISOString();
      let createdMatchCount = 0; let updatedApiCount = 0; let skippedExistingCount = 0; let createdTeamCount = 0; let copiedVoiceCount = 0;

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

        for (const source of selectedMatches) {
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
            if (conflictWithOther) { skippedExistingCount += 1; continue; }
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
            if (!needsSync) { skippedExistingCount += 1; continue; }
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
          } else {
            skippedExistingCount += 1;
          }
        }
      }

      await save({ ...store, teams: workingTeams, matches: workingMatches });
      setCloneModalOpen(false);
      if (!createdMatchCount && !updatedApiCount && !createdTeamCount && !copiedVoiceCount) {
        flash('ရွေးထားသော Match များသည် Target Channel များတွင် ရှိပြီးသားဖြစ်၍ ကျော်ခဲ့ပါသည်။');
      } else {
        flash(`Channel ${targetIds.length} ခုသို့ Match ${createdMatchCount} ပွဲ${updatedApiCount ? ` · API Link ${updatedApiCount} ခု` : ''}${skippedExistingCount ? ` · ရှိပြီးသား ${skippedExistingCount} ခုကျော်` : ''}${createdTeamCount ? ` · Team ${createdTeamCount} သင်း` : ''}${copiedVoiceCount ? ` · Voice ${copiedVoiceCount} ခု` : ''} ကူးပြီးပါပြီ။`);
      }
    } catch (error) {
      flash(error instanceof Error ? error.message : 'Match များကို မကူးနိုင်ပါ။');
    } finally {
      setCloneBusy(false);
    }
  };
  const loadFixtureDate = async (date: string, refresh = false) => {
    const cached = refresh ? undefined : fixtureDateCache.current.get(date);
    if (cached) return cached;
    const fixtures = await window.footballPos.apiFootball.fixturesByDate(date);
    fixtureDateCache.current.set(date, fixtures);
    return fixtures;
  };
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
  (window as Window & { footballPosReportMode?: boolean }).footballPosReportMode = page === 'report';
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
        <form className="license-activate-form" onSubmit={e => { e.preventDefault(); void submitLicenseActivation(licenseKeyInput); }}>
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
  return <main><header><div><p className="eyebrow">OFFLINE DESKTOP POS</p><h1>Football Bet POS</h1></div><div className="workspace-picker" style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}><div className="day-picker"><label>ဒိုင် / Channel<select value={activeBookmaker} onChange={e => setActiveBookmaker(e.target.value)}>{enabledChannels.map(channel => <option value={channel.id} key={channel.id}>{channel.name}</option>)}</select></label><small>Match နှင့် လောင်းကြေး သီးခြားထားသည်</small></div><div className="day-picker"><label>အလုပ်လုပ်မည့်ရက်<input type="date" value={activeDate} onChange={e => setActiveDate(e.target.value)}/></label><small>ရက်ပြောင်းလျှင် စာရင်းများ မပေါင်းပါ</small></div></div><nav>{([['matches','Matches & Rules'],['ledger','လောင်းမှတ်တမ်း'],['report','Daily Report'],['analytics','Analytics'],['settings','Settings']] as const).map(([id, text]) => <button key={id} className={page === id ? 'active' : ''} onClick={() => setPage(id)}>{text}</button>)}</nav></header>{showExpiryWarning && <div className="license-warning-banner"><span>⚠️ License သက်တမ်း {licenseStatus.daysLeft === 0 ? 'ယနေ့ ကုန်ဆုံးပါမည်' : `${licenseStatus.daysLeft} ရက်သာ ကျန်တော့သည်`} (သက်တမ်းကုန်ရက်: {licenseStatus.exp ?? '—'})</span><button type="button" className="secondary" onClick={() => setPage('settings')}>သက်တမ်းတိုးရန် →</button></div>}{notice && <div className="notice">{notice}</div>}<div className="page-content">
  {page === 'matches' && (
    <MatchesPage
      store={store}
      activeBookmaker={activeBookmaker}
      activeChannel={activeChannel}
      activeDate={activeDate}
      enabledChannels={enabledChannels}
      otherChannels={otherChannels}
      teams={teams}
      allTeams={allTeams}
      matches={matches}
      dayMatches={dayMatches}
      bets={bets}
      apiKeyConfigured={apiKeyConfigured}
      bulkApiBusy={bulkApiBusy}
      aiAutoMapSignal={aiAutoMapSignal}
      save={save}
      flash={flash}
      askConfirm={askConfirm}
      setActiveBookmaker={setActiveBookmaker}
      fetchFixturesForWindow={fetchFixturesForWindow}
      loadFixtureDate={loadFixtureDate}
      linkApiFixture={linkApiFixture}
      toggleApiSides={toggleApiSides}
      bulkLinkApiMatches={bulkLinkApiMatches}
      openCloneModal={openCloneModal}
      onClearBulkApiQueue={() => setBulkApiQueue([])}
    />
  )}
  {page === 'ledger' && (
    <LedgerPage
      store={store}
      activeBookmaker={activeBookmaker}
      activeChannel={activeChannel}
      activeDate={activeDate}
      activeCommission={activeCommission}
      matches={matches}
      dayMatches={dayMatches}
      bets={bets}
      dayBets={dayBets}
      daySettlements={daySettlements}
      teams={teams}
      save={save}
      flash={flash}
      askConfirm={askConfirm}
      speakBetConfirmation={speakBetConfirmation}
    />
  )}
  {page === 'report' && <ReportPage store={store} activeBookmaker={activeBookmaker} activeChannel={activeChannel} activeDate={activeDate} activeCommission={activeCommission} daySettlements={daySettlements} flash={flash} />}
  {page === 'analytics' && <AnalyticsPage store={store} activeDate={activeDate} channels={channels} enabledChannels={enabledChannels} matches={matches} settlements={settlements} save={save} flash={flash} />}
  {page === 'settings' && (
    <SettingsPage
      store={store}
      activeBookmaker={activeBookmaker}
      activeChannel={activeChannel}
      activeDate={activeDate}
      activeCommission={activeCommission}
      channels={channels}
      enabledChannels={enabledChannels}
      otherChannels={otherChannels}
      teams={teams}
      allTeams={allTeams}
      matches={matches}
      bets={bets}
      dayMatches={dayMatches}
      dayBets={dayBets}
      licenseStatus={licenseStatus}
      fixtureConfig={fixtureConfig}
      apiKeyConfigured={apiKeyConfigured}
      serverUrlInput={serverUrlInput}
      apiMessage={apiMessage}
      automationBusy={automationBusy}
      nextAutomationCheckAt={nextAutomationCheckAt}
      bulkApiBusy={bulkApiBusy}
      aiConfig={aiConfig}
      save={save}
      flash={flash}
      askConfirm={askConfirm}
      setActiveBookmaker={setActiveBookmaker}
      setLicenseStatus={setLicenseStatus}
      setFixtureConfig={setFixtureConfig}
      setApiKeyConfigured={setApiKeyConfigured}
      setServerUrlInput={setServerUrlInput}
      setApiMessage={setApiMessage}
      clearFixtureDateCache={() => fixtureDateCache.current.clear()}
      checkApiResults={checkApiResults}
      bulkLinkApiMatches={bulkLinkApiMatches}
      openCloneModal={openCloneModal}
      setAiConfig={setAiConfig}
      stopVoiceOutput={stopVoiceOutput}
      playRecordedClip={playRecordedClip}
      playRecordedTeamName={playRecordedTeamName}
      nextVoiceRun={nextVoiceRun}
      testCommonVoice={testCommonVoice}
      onDataTransferred={() => undefined}
    />
  )}
  </div>
  {cloneModalOpen && (() => {
    const selectedIdSet = new Set(cloneMatchIds);
    const selectedCloneCount = dayMatches.filter(m => selectedIdSet.has(m.id)).length;
    const targetIdSet = new Set(cloneTargets);
    const activeTargetMatchesByChannel = otherChannels
      .filter(c => targetIdSet.has(c.id))
      .map(c => matches.filter(m => m.date === activeDate && m.bookmaker === c.id));
    const q = cloneMatchSearch.trim().toLowerCase();
    const visibleCloneMatches = q
      ? dayMatches.filter(m => {
        const homeCode = teams.find(t => t.name === m.home)?.code ?? '';
        const awayCode = teams.find(t => t.name === m.away)?.code ?? '';
        const rulesText = m.rules.filter(r => r.status !== 'closed').map(r => r.code).join(' ');
        return `${m.time} ${m.home} ${awayCode} ${homeCode} ${m.away} ${rulesText}`.toLowerCase().includes(q);
      })
      : dayMatches;

    return <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => !cloneBusy && setCloneModalOpen(false)}><div className="confirm-modal clone-modal" onClick={e => e.stopPropagation()}>
      <div className="match-exposure-head">
        <div>
          <p className="eyebrow">CLONE MATCHES · {activeDate}</p>
          <h3>Match များကို အခြား Channel များသို့ ကူးမည်</h3>
        </div>
        <button type="button" className="secondary" disabled={cloneBusy} onClick={() => setCloneModalOpen(false)}>✕ ပိတ်မည်</button>
      </div>
      <p style={{ margin: '0 0 2px' }}>မူရင်း: <b>{activeChannel?.name ?? activeBookmaker}</b> · Match <b>{dayMatches.length}</b> ပွဲ (API ချိတ်ပြီး <b>{dayMatches.filter(m => m.apiFixtureId).length}</b> ပွဲ)</p>

      <div className="viber-channel-selector">
        <div className="analytics-filter-head" style={{ marginBottom: '6px' }}>
          <span className="viber-channel-selector-title" style={{ margin: 0 }}>ကူးမည့် Match များ ({selectedCloneCount}/{dayMatches.length})</span>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button type="button" className="link" onClick={() => setCloneMatchIds(dayMatches.map(m => m.id))}>အားလုံးရွေး</button>
            {activeTargetMatchesByChannel.length > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  const missingSomewhere = dayMatches
                    .filter(m => activeTargetMatchesByChannel.some(list => !findSameMatchInChannel(list, m.home, m.away, m.apiFixtureId)))
                    .map(m => m.id);
                  setCloneMatchIds(missingSomewhere);
                }}
              >
                မရှိသေးသောပွဲသာရွေး
              </button>
            )}
            <button type="button" className="link" onClick={() => setCloneMatchIds([])}>ရှင်းမည်</button>
          </div>
        </div>
        <input
          type="text"
          className="clone-match-search"
          value={cloneMatchSearch}
          onChange={e => setCloneMatchSearch(e.target.value)}
          placeholder="🔍 Match / အသင်း / rule ရှာရန်..."
        />
        <div className="clone-match-list">
          {visibleCloneMatches.length === 0 ? (
            <div className="clone-match-empty">ကိုက်ညီသော Match မတွေ့ပါ</div>
          ) : visibleCloneMatches.map(m => {
            const isSelected = selectedIdSet.has(m.id);
            const activeRules = m.rules.filter(r => r.status !== 'closed');
            const displayRules = activeRules.length ? activeRules : m.rules.slice(-2);
            const existingInTargets = activeTargetMatchesByChannel.filter(list =>
              Boolean(findSameMatchInChannel(list, m.home, m.away, m.apiFixtureId))
            ).length;
            return (
              <label key={m.id} className={`clone-match-row ${isSelected ? 'active' : ''}`}>
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={e => setCloneMatchIds(curr => e.target.checked ? [...new Set([...curr, m.id])] : curr.filter(id => id !== m.id))}
                />
                <span className="clone-match-time">{m.time}</span>
                <div className="clone-match-info">
                  <div className="clone-match-title">
                    <b>{m.home}</b> <em>vs</em> <b>{m.away}</b>
                  </div>
                  <div className="clone-match-meta">
                    {displayRules.map(r => (
                      <span key={r.id} className="clone-match-rule">
                        {r.market === 'body' ? 'BD' : 'O/U'} {r.code}
                      </span>
                    ))}
                    <span className={`clone-match-api ${m.apiFixtureId ? 'linked' : ''}`}>
                      {m.apiFixtureId ? `✓ #${m.apiFixtureId}` : '⚠ API မရှိ'}
                    </span>
                  </div>
                </div>
                {existingInTargets > 0 && (
                  <span className="clone-match-exists">
                    {existingInTargets === activeTargetMatchesByChannel.length ? 'အားလုံးရှိပြီး (Skip)' : `${existingInTargets}/${activeTargetMatchesByChannel.length} ရှိပြီး`}
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </div>

      <div className="viber-channel-selector">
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
      <small className="viber-channel-hint" style={{ marginTop: 0 }}>ရှိပြီးသား Match များကို Duplicate ထပ်မထည့်ဘဲ အလိုအလျောက် Skip လုပ်ပါမည် (Bets များကို မထိပါ)။</small>
      <div className="clone-modal-actions"><button type="button" className="secondary" disabled={cloneBusy} onClick={() => setCloneModalOpen(false)}>မလုပ်တော့ပါ</button><button type="button" disabled={cloneBusy || cloneTargets.length === 0 || selectedCloneCount === 0} onClick={() => void cloneMatchesToChannels()}>{cloneBusy ? 'ကူးနေသည်…' : `Match ${selectedCloneCount} ပွဲ → Channel ${cloneTargets.length} ခုသို့ ကူးမည်`}</button></div>
    </div></div>;
  })()}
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
              <button type="button" className="secondary" onClick={() => { setFixturePicker(null); setPage('matches'); setAiAutoMapSignal(n => n + 1); }}>🤖 AI ဖြင့် Auto-Map</button>
              <button type="button" className="secondary" onClick={() => setFixturePicker(null)}>✕ ပိတ်မည်</button>
            </div>
          </div>
          {otherChannels.length > 0 && (
            <label className="check api-modal-sync-check">
              <input type="checkbox" checked={fixtureApplyAllChannels} onChange={e => setFixtureApplyAllChannels(e.target.checked)}/>
              ဤနေ့ ({fixturePicker.match.date}) တွင် တူညီသော Match ရှိသည့် Channel အားလုံးသို့ပါ API Link အတူထည့်/ပြင်မည်
            </label>
          )}
          <FixtureRangeControls
            baseDate={fixturePicker.match.date}
            search={fixtureFilter}
            onSearchChange={setFixtureFilter}
            searchPlaceholder="🔍 English team or league name ရှာပါ"
            autoFocus
            leagues={pickerLeagues}
            league={fixturePicker.league}
            onLeagueChange={v => setFixturePicker(curr => curr ? { ...curr, league: v } : null)}
            loading={fixturePickerLoading}
            onRefresh={() => void reloadFixturePicker(fixturePicker.rangeMode, fixturePicker.searchDate, true)}
            rangeMode={fixturePicker.rangeMode}
            onRangeModeChange={mode => {
              setFixturePicker(curr => curr ? { ...curr, rangeMode: mode } : null);
              void reloadFixturePicker(mode, fixturePicker.searchDate, false);
            }}
            customDate={fixturePicker.searchDate}
            onCustomDateChange={d => {
              setFixturePicker(curr => curr ? { ...curr, searchDate: d } : null);
              if (d) void reloadFixturePicker('custom', d, false);
            }}
            upcomingOnly={fixturePicker.upcomingOnly}
            onUpcomingOnlyChange={v => setFixturePicker(curr => curr ? { ...curr, upcomingOnly: v } : null)}
            summaryNode={<>တွေ့ရှိ: <b>{visible.length}</b> ပွဲ</>}
          />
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
  {confirmation && <div className="confirm-overlay" role="dialog" aria-modal="true"><div className="confirm-modal"><h3>အတည်ပြုပါ</h3><p>{confirmation.message}</p><div><button type="button" className="secondary" onClick={() => closeConfirm(false)}>မလုပ်တော့ပါ</button><button type="button" autoFocus onClick={() => closeConfirm(true)}>အတည်ပြုမည်</button></div></div></div>}</main>;
}
