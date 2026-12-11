import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AiConfigView,
  Bet,
  Bookmaker,
  BookmakerSettings,
  Channel,
  CommonVoiceKey,
  FixtureApiConfig,
  FixtureApiSource,
  LicenseStatus,
  Match,
  Rule,
  Store,
  Team,
  ViewMode,
} from '../../shared/models';
import { fallbackSummarySettings } from '../../shared/reportUtils';
import { AiSettingsCard } from '../ai/AiModals';
import { AutomationStatusBanner } from '../components/MatchComponents';
import { BulkImportBox } from '../components/BulkImportBox';
import {
  automatedReport,
  buildNewTeam,
  commonVoiceOptions,
  ensureTeamsInChannel,
  kickoffIso,
  kickoffLocalDate,
  nextDate,
  normalizeTeamName,
  percent,
  sortBets,
  uid,
  uniqueImportCode,
  type TransferPreview,
} from '../utils/betting';

interface SettingsPageProps {
  store: Store;
  activeBookmaker: Bookmaker;
  activeChannel: Channel | undefined;
  activeDate: string;
  activeCommission: BookmakerSettings;
  channels: Channel[];
  enabledChannels: Channel[];
  otherChannels: Channel[];
  teams: Team[];
  allTeams: Team[];
  matches: Match[];
  bets: Bet[];
  dayMatches: Match[];
  dayBets: Bet[];
  licenseStatus: LicenseStatus;
  fixtureConfig: FixtureApiConfig | null;
  apiKeyConfigured: boolean;
  serverUrlInput: string;
  apiMessage: string;
  automationBusy: boolean;
  nextAutomationCheckAt: number | null;
  bulkApiBusy: boolean;
  aiConfig: AiConfigView | null;
  save: (next: Store) => Promise<void>;
  flash: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  setActiveBookmaker: (id: Bookmaker) => void;
  setLicenseStatus: (status: LicenseStatus) => void;
  setFixtureConfig: (cfg: FixtureApiConfig) => void;
  setApiKeyConfigured: (configured: boolean) => void;
  setServerUrlInput: (val: string) => void;
  setApiMessage: (msg: string) => void;
  clearFixtureDateCache: () => void;
  checkApiResults: (manual?: boolean) => Promise<void>;
  bulkLinkApiMatches: () => Promise<void>;
  openCloneModal: () => void;
  setAiConfig: (cfg: AiConfigView) => void;
  stopVoiceOutput: () => void;
  playRecordedClip: (load: () => Promise<Uint8Array | null>, run: number) => Promise<boolean>;
  playRecordedTeamName: (team: Team, run: number) => Promise<boolean>;
  nextVoiceRun: () => number;
  testCommonVoice: () => Promise<void>;
  onDataTransferred: () => void;
}

export function SettingsPage({
  store,
  activeBookmaker,
  activeChannel,
  activeDate,
  activeCommission,
  channels,
  enabledChannels,
  otherChannels,
  teams,
  allTeams,
  matches,
  bets,
  dayMatches,
  dayBets,
  licenseStatus,
  fixtureConfig,
  apiKeyConfigured,
  serverUrlInput,
  apiMessage,
  automationBusy,
  nextAutomationCheckAt,
  bulkApiBusy,
  aiConfig,
  save,
  flash,
  askConfirm,
  setActiveBookmaker,
  setLicenseStatus,
  setFixtureConfig,
  setApiKeyConfigured,
  setServerUrlInput,
  setApiMessage,
  clearFixtureDateCache,
  checkApiResults,
  bulkLinkApiMatches,
  openCloneModal,
  setAiConfig,
  stopVoiceOutput,
  playRecordedClip,
  playRecordedTeamName,
  nextVoiceRun,
  testCommonVoice,
  onDataTransferred,
}: SettingsPageProps) {
  const [settingsTab, setSettingsTab] = useState<'general' | 'report' | 'matches' | 'voice' | 'automation'>('general');
  const [deviceIdCopied, setDeviceIdCopied] = useState(false);
  const [renewalKeyInput, setRenewalKeyInput] = useState('');
  const [renewalBusy, setRenewalBusy] = useState(false);
  const [renewalError, setRenewalError] = useState('');
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelMode, setNewChannelMode] = useState<'direct' | 'summary'>('direct');
  const [transferDestination, setTransferDestination] = useState<Bookmaker>('messenger');
  const [transferPreview, setTransferPreview] = useState<TransferPreview | null>(null);
  const [transferBusy, setTransferBusy] = useState(false);
  const [teamShareBusy, setTeamShareBusy] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [viberSendBusy, setViberSendBusy] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);

  const [teamForm, setTeamForm] = useState({ name: '', code: '', voiceName: '' });
  const [teamSearch, setTeamSearch] = useState('');
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [editingTeamCode, setEditingTeamCode] = useState('');
  const [editingTeamVoiceName, setEditingTeamVoiceName] = useState('');
  const [deletingAllTeams, setDeletingAllTeams] = useState(false);
  const [recordingTeamId, setRecordingTeamId] = useState<string | null>(null);
  const [recordingCommonKey, setRecordingCommonKey] = useState<CommonVoiceKey | null>(null);
  const [voiceClipBusyId, setVoiceClipBusyId] = useState<string | null>(null);
  const [commonVoiceBusyKey, setCommonVoiceBusyKey] = useState<CommonVoiceKey | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingTimeoutRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (recordingTimeoutRef.current !== null) window.clearTimeout(recordingTimeoutRef.current);
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
    recordingStreamRef.current?.getTracks().forEach(track => track.stop());
  }, []);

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

  const copyDeviceId = async () => {
    const id = licenseStatus?.deviceId;
    if (!id) return;
    try {
      await navigator.clipboard.writeText(id);
      setDeviceIdCopied(true);
      window.setTimeout(() => setDeviceIdCopied(false), 2000);
    } catch {
      setRenewalError('Clipboard သို့ Copy ကူးမရပါ — Device ID ကို ကိုယ်တိုင် Select လုပ်ပြီး ကူးယူပါ။');
    }
  };

  const submitRenewalActivation = async (rawKey: string) => {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      setRenewalError('License Key ထည့်သွင်းပါ။');
      return;
    }
    setRenewalBusy(true);
    setRenewalError('');
    try {
      const nextStatus = await window.footballPos.license.activate(trimmed);
      if (nextStatus.valid) {
        setLicenseStatus(nextStatus);
        setRenewalKeyInput('');
        flash(`License သက်တမ်းတိုးပြီးပါပြီ (သက်တမ်းကုန်ရက်: ${nextStatus.exp ?? '—'})`);
      } else {
        setRenewalError(nextStatus.message || 'License Key မမှန်ကန်ပါ။');
      }
    } catch (err) {
      setRenewalError(err instanceof Error ? err.message : 'License activate လုပ်ရာတွင် အမှားရှိနေသည်။');
    } finally {
      setRenewalBusy(false);
    }
  };

  const updateBookmakerSettings = (next: Partial<BookmakerSettings>) => {
    void save({ ...store, settings: { ...store.settings, bookmakerSettings: { ...store.settings.bookmakerSettings, [activeBookmaker]: { ...activeCommission, ...next } } } });
  };

  const renameChannel = async (channel: Channel, value: string) => {
    const name = value.trim();
    if (!name) return flash('Channel name အလွတ်ထား၍မရပါ။');
    if (channels.some(item => item.id !== channel.id && item.name.toLowerCase() === name.toLowerCase())) return flash(`“${name}” channel name ရှိပြီးသားဖြစ်သည်။`);
    if (name === channel.name) return;
    await save({ ...store, settings: { ...store.settings, channels: channels.map(item => item.id === channel.id ? { ...item, name } : item) } });
    flash(`${channel.name} ကို ${name} အဖြစ်ပြောင်းပြီးပါပြီ။`);
  };

  const toggleChannel = async (channel: Channel) => {
    if (channel.id === activeBookmaker) return flash('လက်ရှိအသုံးပြုနေသော channel ကို disable မလုပ်မီ အခြား channel ရွေးပါ။');
    if (channel.enabled && enabledChannels.length <= 1) return flash('အနည်းဆုံး channel တစ်ခု ဖွင့်ထားရပါမည်။');
    await save({ ...store, settings: { ...store.settings, channels: channels.map(item => item.id === channel.id ? { ...item, enabled: !item.enabled } : item) } });
    flash(`${channel.name} ကို ${channel.enabled ? 'ပိတ်' : 'ဖွင့်'}ပြီးပါပြီ။ Data များမပျက်ပါ။`);
  };

  const addChannel = async (event: React.FormEvent) => {
    event.preventDefault();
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

  const getChannelSettingsLabel = (channelId: string) =>
    (store.settings.bookmakerSettings[channelId] ?? fallbackSummarySettings()).mode === 'direct'
      ? 'Direct commission'
      : 'Summary / Messenger commission';

  const stopTeamVoiceRecording = () => {
    if (recordingTimeoutRef.current !== null) {
      window.clearTimeout(recordingTimeoutRef.current);
      recordingTimeoutRef.current = null;
    }
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
  };

  const startTeamVoiceRecording = async (team: Team) => {
    if (recordingTeamId || recordingCommonKey) return;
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
          await save({ ...store, teams: allTeams.map(item => item.id === team.id ? { ...item, hasVoiceClip: true } : item) });
          flash(`${team.name} အသံကို သိမ်းပြီးပါပြီ။`);
        } catch (error) {
          flash(error instanceof Error ? error.message : 'အသံကို မသိမ်းနိုင်ပါ။');
        } finally {
          setVoiceClipBusyId(null);
        }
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
    if (recordingTeamId || recordingCommonKey) return;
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
        } finally {
          setCommonVoiceBusyKey(null);
        }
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
    const run = nextVoiceRun();
    if (!await playRecordedClip(() => window.footballPos.commonVoice.load(key), run)) flash('သိမ်းထားသောအသံကို မတွေ့ပါ။');
  };

  const removeCommonVoice = async (key: CommonVoiceKey, label: string) => {
    if (!await askConfirm(`${label} အတွက် ဖမ်းထားသောအသံကို ဖျက်မလား?\n\nဖျက်ပြီးလျှင် system voice ကို ပြန်သုံးမည်။`)) return;
    setCommonVoiceBusyKey(key);
    try {
      await window.footballPos.commonVoice.remove(key);
      await save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, commonClips: store.settings.voiceConfirmation.commonClips.filter(item => item !== key) } } });
      flash(`${label} အသံကို ဖျက်ပြီး system voice fallback ပြန်သုံးပါမည်။`);
    } finally {
      setCommonVoiceBusyKey(null);
    }
  };

  const previewTeamVoice = async (team: Team) => {
    const run = nextVoiceRun();
    if (!await playRecordedTeamName(team, run)) flash('သိမ်းထားသောအသံကို မတွေ့ပါ။');
  };

  const removeTeamVoice = async (team: Team) => {
    if (!await askConfirm(`${team.name} အတွက် ဖမ်းထားသောအသံကို ဖျက်မလား?`)) return;
    setVoiceClipBusyId(team.id);
    try {
      await window.footballPos.teamVoice.remove(team.id);
      await save({ ...store, teams: allTeams.map(item => item.id === team.id ? { ...item, hasVoiceClip: false } : item) });
      flash(`${team.name} အသံကို ဖျက်ပြီးပါပြီ။`);
    } finally {
      setVoiceClipBusyId(null);
    }
  };

  const addTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = buildNewTeam(teams, activeBookmaker, teamForm);
    if (!res.ok) return flash(res.error);
    await save({ ...store, teams: [...allTeams, res.team] });
    setTeamForm({ name: '', code: '', voiceName: '' });
    flash(`${res.team.name} (${res.team.code}) ကို Team list ထဲထည့်ပြီးပါပြီ။`);
  };

  const deleteTeam = async (team: Team) => {
    if (!await askConfirm(`${team.name} (${team.code}) ကို Team list မှဖျက်မလား?\n\nရှိပြီးသား match နှင့် record များကို မဖျက်ပါ။`)) return;
    if (team.hasVoiceClip) await window.footballPos.teamVoice.remove(team.id);
    await save({ ...store, teams: allTeams.filter(item => item.id !== team.id) });
    flash(`${team.name} ကို Team list မှဖျက်ပြီးပါပြီ။`);
  };

  const deleteAllTeams = async () => {
    if (teams.length === 0 || deletingAllTeams) return;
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

  const startEditingTeamCode = (team: Team) => {
    setEditingTeamId(team.id);
    setEditingTeamCode(team.code);
    setEditingTeamVoiceName(team.voiceName ?? '');
  };
  const cancelEditingTeamCode = () => {
    setEditingTeamId(null);
    setEditingTeamCode('');
    setEditingTeamVoiceName('');
  };
  const saveTeamCode = async (team: Team) => {
    const code = editingTeamCode.trim().toLowerCase().replace(/\s+/g, '');
    const voiceName = editingTeamVoiceName.trim();
    if (!code) return flash('Short code ထည့်ပါ။');
    if (!/^[a-z0-9]+$/.test(code)) return flash('Short code ကို English letter နှင့် number များသာ သုံးပါ။');
    if (teams.some(item => item.id !== team.id && item.code.toLowerCase() === code)) return flash(`“${code}” short code ကို အခြား Team တွင် အသုံးပြုပြီးသားဖြစ်သည်။`);
    await save({ ...store, teams: allTeams.map(item => item.id === team.id ? { ...item, code, voiceName: voiceName || undefined } : item) });
    cancelEditingTeamCode();
    flash(`${team.name} short code ကို “${code}” အဖြစ်ပြောင်းပြီးပါပြီ။`);
  };

  const saveApiKey = async () => {
    if (!apiKeyInput.trim()) return setApiMessage('API key ထည့်ပါ။');
    const saved = await window.footballPos.apiFootball.saveKey(apiKeyInput);
    if (saved) {
      const cfg = await window.footballPos.apiFootball.saveConfig({ source: 'custom' });
      setFixtureConfig(cfg);
      setApiKeyConfigured(cfg.configured);
      clearFixtureDateCache();
    }
    setApiKeyInput('');
    setApiMessage(saved ? 'API key ကို operating system ကာကွယ်ထားသော storage တွင် သိမ်းပြီးပါပြီ။' : 'API key ကို လုံခြုံစွာ မသိမ်းနိုင်ပါ။');
  };

  const switchFixtureSource = async (source: FixtureApiSource) => {
    try {
      const cfg = await window.footballPos.apiFootball.saveConfig({ source });
      setFixtureConfig(cfg);
      setApiKeyConfigured(cfg.configured);
      clearFixtureDateCache();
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
      clearFixtureDateCache();
      setApiMessage(cfg.effectiveServerUrl ? 'Shared Server URL သိမ်းပြီးပါပြီ။' : 'Shared Server URL ရှင်းပြီးပါပြီ။');
    } catch (error) {
      setApiMessage(error instanceof Error ? error.message : 'Server URL မသိမ်းနိုင်ပါ။');
    }
  };

  const testApi = async () => {
    setApiMessage('စမ်းသပ်နေသည်…');
    const result = await window.footballPos.apiFootball.test();
    setApiMessage(result.message);
    setApiKeyConfigured(result.ok || apiKeyConfigured);
  };

  const exportTransferFile = async () => {
    if (transferBusy) return;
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
    } catch (error) {
      flash(error instanceof Error ? error.message : 'Transfer file export မလုပ်နိုင်ပါ။');
    } finally {
      setTransferBusy(false);
    }
  };

  const shareTeamsToChannel = async () => {
    if (teamShareBusy) return;
    const destination = channels.find(channel => channel.id === transferDestination && channel.enabled);
    if (!destination || destination.id === activeBookmaker) return flash('Team ပို့မည့် အခြား channel ကိုရွေးပါ။');
    if (!teams.length) return flash(`${activeChannel?.name ?? activeBookmaker} တွင် share လုပ်ရန် Team မရှိပါ။`);
    if (!await askConfirm(`${activeChannel?.name ?? activeBookmaker} ရှိ Team ${teams.length} သင်းကို ${destination.name} သို့ share လုပ်မလား?\n\nရှိပြီးသား Team ကို မထပ်ထည့်ပါ။ API mapping၊ English voice name နှင့် ဖမ်းထားသော team voice ကိုပါ ကူးပေးမည်။`)) return;
    setTeamShareBusy(true);
    try {
      const { nextTeams, created, updated, copiedVoices } = await ensureTeamsInChannel(allTeams, teams, destination.id);
      await save({ ...store, teams: nextTeams });
      flash(`${destination.name} သို့ Team ${created} သင်းအသစ်ထည့်ပြီး ${updated} သင်း update လုပ်ပါပြီ · Voice ${copiedVoices} ခုကူးပြီးပါပြီ။`);
    } catch (error) {
      flash(error instanceof Error ? error.message : 'Team များကို share မလုပ်နိုင်ပါ။');
    } finally {
      setTeamShareBusy(false);
    }
  };

  const chooseTransferFile = async () => {
    if (transferBusy) return;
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
    } catch (error) {
      flash(error instanceof Error ? error.message : 'Transfer file import မလုပ်နိုင်ပါ။');
    } finally {
      setTransferBusy(false);
    }
  };

  const updateImportTeamCode = (sourceId: string, code: string) =>
    setTransferPreview(current => current ? { ...current, teamPlans: current.teamPlans.map(plan => plan.source.id === sourceId ? { ...plan, code } : plan) } : null);

  const confirmTransferImport = async () => {
    if (!transferPreview || transferBusy) return;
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
        importedMatches.push(match);
        matchBySourceId.set(source.id, match);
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
    } catch (error) {
      flash(error instanceof Error ? error.message : 'Transfer data import မလုပ်နိုင်ပါ။');
    } finally {
      setTransferBusy(false);
    }
  };

  const transferDayData = async (mode: 'move' | 'copy') => {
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
    onDataTransferred();
    setActiveBookmaker(destination);
    flash(`${activeDate} data ကို ${destinationLabel} သို့ ${mode === 'move' ? 'ရွှေ့' : 'ကူးယူ'}ပြီးပါပြီ။`);
  };

  const testViberGroupSelection = async () => {
    if (viberSendBusy) return;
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
    } finally {
      setViberSendBusy(false);
    }
  };

  const sendCurrentReportToViber = async () => {
    if (viberSendBusy) return;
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
    } finally {
      setViberSendBusy(false);
    }
  };

  return (
    <>
      <nav className="settings-tabs" aria-label="Settings sections">
        <button type="button" className={settingsTab === 'general' ? 'selected' : ''} onClick={() => setSettingsTab('general')}>⚙️ General</button>
        <button type="button" className={settingsTab === 'report' ? 'selected' : ''} onClick={() => setSettingsTab('report')}>📊 Report & Data</button>
        <button type="button" className={settingsTab === 'matches' ? 'selected' : ''} onClick={() => setSettingsTab('matches')}>⚽ Match Setup</button>
        <button type="button" className={settingsTab === 'voice' ? 'selected' : ''} onClick={() => setSettingsTab('voice')}>🔊 Voice</button>
        <button type="button" className={settingsTab === 'automation' ? 'selected' : ''} onClick={() => setSettingsTab('automation')}>🌙 Automation</button>
      </nav>

      {settingsTab === 'general' && (
        <div className="settings-card-stack">
          <section className="card appearance-card">
            <p className="eyebrow">APPEARANCE</p>
            <h2>App Theme</h2>
            <p className="muted">ညပိုင်းအသုံးပြုရာတွင် မျက်စိမစူးစေရန် Dark theme သို့ပြောင်းနိုင်သည်။ PDF report များသည် print ထုတ်ရန် Light ပုံစံအတိုင်းရှိမည်။</p>
            <div className="theme-toggle" role="group" aria-label="App theme">
              <button type="button" className={store.settings.theme === 'light' ? 'selected' : ''} onClick={() => void save({ ...store, settings: { ...store.settings, theme: 'light' } })}>☀️ Light</button>
              <button type="button" className={store.settings.theme === 'dark' ? 'selected' : ''} onClick={() => void save({ ...store, settings: { ...store.settings, theme: 'dark' } })}>🌙 Dark</button>
            </div>
          </section>

          <section className="card license-settings-card">
            <p className="eyebrow">LICENSE & DEVICE</p>
            <h2>License အခြေအနေ</h2>
            <p className="muted">Offline Device-locked License ဖြစ်သည်။ သက်တမ်းတိုးလိုပါက အောက်ပါ Device ID ကို Admin ထံပေးပို့၍ Key အသစ်တောင်းခံနိုင်ပါသည်။</p>
            <div className="license-meta-grid">
              <div>
                <small>Device ID</small>
                <div className="license-device-inline">
                  <code>{licenseStatus.deviceId}</code>
                  <button type="button" className="secondary" onClick={() => void copyDeviceId()}>{deviceIdCopied ? '✓ Copied' : 'Copy'}</button>
                </div>
              </div>
              <div>
                <small>အခြေအနေ</small>
                <strong className="license-active-pill">Active · {licenseStatus.daysLeft ?? 0} ရက်ကျန်</strong>
              </div>
              <div>
                <small>သက်တမ်းကုန်ရက်</small>
                <strong>{licenseStatus.exp ?? '—'}</strong>
              </div>
              {licenseStatus.note && (
                <div>
                  <small>မှတ်ချက် / အမည်</small>
                  <strong>{licenseStatus.note}</strong>
                </div>
              )}
            </div>
            <form className="license-renewal-form" onSubmit={e => { e.preventDefault(); void submitRenewalActivation(renewalKeyInput); }}>
              <label>သက်တမ်းတိုး License Key အသစ် (FBPOS-...)<input value={renewalKeyInput} onChange={e => setRenewalKeyInput(e.target.value)} placeholder="Key အသစ်ထည့်ပြီး သက်တမ်းတိုးနိုင်သည်" spellCheck={false}/></label>
              {renewalError && <div className="license-error-box">{renewalError}</div>}
              <button type="submit" disabled={renewalBusy}>{renewalBusy ? 'စစ်ဆေးနေသည်…' : '🔄 License သက်တမ်းတိုးမည်'}</button>
            </form>
          </section>

          <section className="card channel-management-card">
            <p className="eyebrow">CHANNEL MANAGEMENT</p>
            <h2>ဒိုင် / Channel များ</h2>
            <p className="muted">Channel တစ်ခုစီ၏ team list၊ match၊ လောင်းမှတ်တမ်း၊ commission နှင့် PDF သီးခြားဖြစ်သည်။ API key၊ automation schedule နှင့် Viber destination ကို အားလုံးမျှဝေသုံးသည်။</p>
            <div className="channel-list">
              {channels.map(channel => (
                <div className={channel.enabled ? '' : 'disabled'} key={channel.id}>
                  <span className="channel-status-dot"/>
                  <input key={`${channel.id}:${channel.name}`} defaultValue={channel.name} aria-label={`${channel.name} name`} onBlur={e => void renameChannel(channel, e.target.value)}/>
                  <small>{getChannelSettingsLabel(channel.id)}</small>
                  <button type="button" className="secondary" disabled={channel.id === activeBookmaker} onClick={() => void toggleChannel(channel)}>{channel.enabled ? 'Disable' : 'Enable'}</button>
                </div>
              ))}
            </div>
            <form className="add-channel-form" onSubmit={addChannel}>
              <label>Channel အသစ်<input value={newChannelName} onChange={e => setNewChannelName(e.target.value)} placeholder="ဥပမာ Channel 5"/></label>
              <label>Commission Rule
                <select value={newChannelMode} onChange={e => setNewChannelMode(e.target.value as 'direct' | 'summary')}>
                  <option value="direct">Direct Rule (Win ဖြတ် / Lose ပြန်ပေး)</option>
                  <option value="summary">Summary Rule (Gross WIN / Turnover Com)</option>
                </select>
              </label>
              <button type="submit">+ Channel ထည့်မည်</button>
            </form>
            <p className="muted">Channel အသစ်ထည့်စဉ် Commission Rule ကို ရွေးချယ်နိုင်သလို Report & Data Settings မှာလည်း အချိန်မရွေး ပြောင်းလဲနိုင်ပါသည်။</p>
          </section>
        </div>
      )}

      {settingsTab === 'voice' && (
        <section className="card voice-confirmation-card settings-tab-card">
          <p className="eyebrow">VOICE CONFIRMATION</p>
          <h2>လောင်းမှတ်တမ်း အသံဖြင့်အတည်ပြုရန်</h2>
          <p className="muted">Team၊ Body/Over/Down၊ ဂဏန်းနှင့် unit အသံဖိုင်ရှိလျှင် recorded voice ကိုသုံးမည်။ မဖမ်းရသေးသောအသံတိုင်းကို system voice ဖြင့် အလိုအလျောက် fallback ပြောမည်။ အသံမြန်နှုန်းသည် recorded နှင့် system voice နှစ်မျိုးလုံးကို သက်ရောက်သည်။</p>
          <label className="check" style={{ margin: '12px 0' }}>
            <input type="checkbox" checked={store.settings.voiceConfirmation.enabled} onChange={e => { if (!e.target.checked) stopVoiceOutput(); void save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, enabled: e.target.checked } } }); }}/> Record သိမ်းပြီးတိုင်း အသံထွက်မည်
          </label>
          <div className="voice-controls">
            <label>အသံအားလုံး၏ မြန်နှုန်း
              <select value={store.settings.voiceConfirmation.rate} onChange={e => void save({ ...store, settings: { ...store.settings, voiceConfirmation: { ...store.settings.voiceConfirmation, rate: Number(e.target.value) } } })}>
                <option value={1}>Normal</option><option value={1.2}>Fast</option><option value={1.35}>Faster</option><option value={1.5}>Very fast</option>
              </select>
            </label>
            <button type="button" className="secondary" disabled={!store.settings.voiceConfirmation.enabled} onClick={() => void testCommonVoice()}>🔊 Body 250,000 စမ်းမည်</button>
          </div>
          <h3 className="common-voice-title">Common voice recordings</h3>
          <p className="muted">အသံတစ်ခုချင်းကိုပြောပြီး ရပ်ပြီးသိမ်းမည်ကိုနှိပ်ပါ။ မနှိပ်လျှင် ၃ စက္ကန့်တွင် အလိုအလျောက်သိမ်းမည်။</p>
          <div className="common-voice-grid">
            {commonVoiceOptions.map(option => {
              const hasClip = store.settings.voiceConfirmation.commonClips.includes(option.key);
              const recording = recordingCommonKey === option.key;
              const anyRecording = Boolean(recordingCommonKey || recordingTeamId);
              return (
                <div className={`common-voice-item ${hasClip ? 'has-recording' : ''}`} key={option.key}>
                  <b>{option.label}</b><small>{hasClip ? '🎙 Recorded' : 'System voice fallback'}</small>
                  <div>
                    <button type="button" className={recording ? 'recording' : 'secondary'} disabled={(anyRecording && !recording) || commonVoiceBusyKey === option.key} onClick={() => recording ? stopTeamVoiceRecording() : void startCommonVoiceRecording(option.key, option.label)}>{recording ? '⏹ သိမ်း' : hasClip ? '🎙 ပြန်ဖမ်း' : '🎙 ဖမ်း'}</button>
                    {hasClip && <button type="button" className="secondary" disabled={anyRecording || commonVoiceBusyKey === option.key} onClick={() => void previewCommonVoice(option.key)}>▶</button>}
                    {hasClip && <button type="button" className="link danger" disabled={anyRecording || commonVoiceBusyKey === option.key} onClick={() => void removeCommonVoice(option.key, option.label)}>ဖျက်</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {settingsTab === 'automation' && (
        <div className="settings-card-stack">
          <section className="card">
            <p className="eyebrow">OVERNIGHT AUTOMATION</p>
            <h2>Fixture &amp; Result API Connection</h2>
            <p className="muted">Admin Shared Server Feed သုံးပါက User များ API-Football key ထည့်စရာမလိုဘဲ Server cache မှတစ်ဆင့် မျှဝေသုံးနိုင်သည် (Quota အများကြီး သက်သာသည်)။ ကိုယ်ပိုင် API Key သုံးလိုပါကလည်း ပြောင်းသုံးနိုင်သည်။</p>
            <div className="theme-toggle" role="group" aria-label="Fixture API source" style={{ marginBottom: '12px' }}>
              <button type="button" className={(fixtureConfig?.source ?? 'server') === 'server' ? 'selected' : ''} onClick={() => void switchFixtureSource('server')}>☁️ Shared Server Feed (Default)</button>
              <button type="button" className={fixtureConfig?.source === 'custom' ? 'selected' : ''} onClick={() => void switchFixtureSource('custom')}>🔑 Own API-Football Key</button>
            </div>
            {(fixtureConfig?.source ?? 'server') === 'server' ? (
              <>
                <label>Shared Fixture Server URL<input type="url" value={serverUrlInput} onChange={e => setServerUrlInput(e.target.value)} placeholder="https://your-admin.vercel.app"/></label>
                <button type="button" onClick={() => void saveServerUrl()}>Server URL သိမ်းမည်</button>
                <button type="button" className="secondary" onClick={() => void testApi()}>Connection စမ်းမည်</button>
              </>
            ) : (
              <>
                <label>API Key (Own Key)<input type="password" autoComplete="off" value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} placeholder={fixtureConfig?.hasCustomKey ? 'Key သိမ်းပြီးသား — အသစ်ပြောင်းရန်သာ ထည့်ပါ' : 'API-Football key ထည့်ပါ'}/></label>
                <button type="button" onClick={() => void saveApiKey()}>Key လုံခြုံစွာသိမ်းမည်</button>
                <button type="button" className="secondary" onClick={() => void testApi()}>Connection စမ်းမည်</button>
              </>
            )}
            {!apiMessage && (fixtureConfig?.source ?? 'server') === 'server' && fixtureConfig?.effectiveServerUrl && (
              <p className="muted" style={{ color: '#1b5e36' }}>✓ Built-in Shared Server ချိတ်ဆက်ပြီးသားဖြစ်သည် ({fixtureConfig.effectiveServerUrl}) — User မှ ထပ်ထည့်စရာမလိုပါ။</p>
            )}
            {apiMessage && <p className="muted">{apiMessage}</p>}
            <label className="check" style={{ margin: '14px 0 8px' }}>
              <input type="checkbox" checked={store.settings.automation.enabled} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, enabled: e.target.checked } } })}/> ညပိုင်း result အလိုအလျောက်စစ်မည် · Computer/display awake ထားမည်
            </label>
            <div className="form-grid">
              <label>စစ်ဆေးချိန်မှ<input type="time" value={store.settings.automation.windowStart} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, windowStart: e.target.value } } })}/></label>
              <label>စစ်ဆေးချိန်အထိ<input type="time" value={store.settings.automation.windowEnd} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, windowEnd: e.target.value } } })}/></label>
              <label>မိနစ်ခြား<input type="number" min="5" max="60" value={store.settings.automation.pollMinutes} onChange={e => void save({ ...store, settings: { ...store.settings, automation: { ...store.settings.automation, pollMinutes: Math.max(5, Number(e.target.value) || 10) } } })}/></label>
            </div>
            <button type="button" disabled={automationBusy} onClick={() => void checkApiResults(true)}>{automationBusy ? 'စစ်ဆေးနေသည်…' : 'Result ယခုစစ်မည်'}</button>
            <AutomationStatusBanner automationSettings={store.settings.automation} automationBusy={automationBusy} apiKeyConfigured={apiKeyConfigured} nextAutomationCheckAt={nextAutomationCheckAt}/>
          </section>

          <section className="card viber-delivery-card">
            <p className="eyebrow">VIBER AUTO DELIVERY</p>
            <h2>PDF ကို Viber Group သို့ပို့ရန်</h2>
            <p className="muted">ပို့မည့်အချိန်တွင် configured group name ကို Viber conversation search ဖြင့်ရှာပြီး ရွေးပါမည်။ Accounting date တစ်ရက်တွင် ရွေးထားသော channel များ၌ data ရှိပါက အဆိုပါ report အားလုံး ready ဖြစ်သည်အထိစောင့်ပြီး PDF များကို တစ်ဆက်တည်းပို့မည်။</p>
            <label>Viber Group Name<input value={store.settings.viberDelivery.groupName} onChange={e => void save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, groupName: e.target.value } } })} placeholder="ဥပမာ ဒိုင် gp စစ် test"/></label>
            <button type="button" className="secondary" disabled={viberSendBusy || !store.settings.viberDelivery.groupName.trim()} onClick={() => void testViberGroupSelection()}>{viberSendBusy ? 'Viber ကိုစစ်နေသည်…' : 'Configured Group ကို ရှာဖွင့် စမ်းမည်'}</button>
            <label className="check" style={{ margin: '14px 0 8px' }}>
              <input type="checkbox" checked={store.settings.viberDelivery.autoSend} disabled={!store.settings.viberDelivery.groupName.trim()} onChange={e => void save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, autoSend: e.target.checked } } })}/> PDF ထွက်ပြီးလျှင် ဤ Viber group သို့ အလိုအလျောက်ပို့မည်
            </label>
            <div className="viber-channel-selector">
              <div className="viber-channel-selector-title">Viber သို့ အလိုအလျောက် ပို့မည့် ဒိုင် / Channel များ:</div>
              <div className="viber-channel-chips">
                {enabledChannels.map(channel => {
                  const currentTargets = store.settings.viberDelivery.targetChannels ?? enabledChannels.map(c => c.id);
                  const isChecked = currentTargets.includes(channel.id);
                  return (
                    <label key={channel.id} className={`viber-channel-chip ${isChecked ? 'active' : ''}`}>
                      <input type="checkbox" checked={isChecked} onChange={e => { const next = e.target.checked ? [...new Set([...currentTargets, channel.id])] : currentTargets.filter(id => id !== channel.id); void save({ ...store, settings: { ...store.settings, viberDelivery: { ...store.settings.viberDelivery, targetChannels: next } } }); }}/>
                      <span>{channel.name}</span>
                    </label>
                  );
                })}
              </div>
              <small className="viber-channel-hint">အမှန်ခြစ်ထားသော Channel များ၏ ပွဲများပြီးပါက Viber group သို့ အလိုအလျောက် ပို့မည်။ (အခြား Channel များကို စောင့်ဆိုင်းမည်မဟုတ်ပါ)</small>
            </div>
            <button type="button" disabled={viberSendBusy || !store.settings.viberDelivery.groupName.trim()} onClick={() => void sendCurrentReportToViber()}>{viberSendBusy ? 'Viber သို့ပို့နေသည်…' : `လက်ရှိ ${activeChannel?.name ?? activeBookmaker} Report PDF ကို Test ပို့မည်`}</button>
            {store.settings.viberDelivery.lastMessage && (
              <div className={`automation-status ${store.settings.viberDelivery.lastStatus === 'sent' ? 'active' : ''}`}>
                <span className="automation-dot"/>
                <div><b>{store.settings.viberDelivery.lastMessage}</b>{store.settings.viberDelivery.lastSentAt && <small>{new Date(store.settings.viberDelivery.lastSentAt).toLocaleString('en-GB', { timeZone: 'Asia/Yangon' })}</small>}</div>
              </div>
            )}
            <p className="muted">App နှင့် Viber ကိုဖွင့်ထားရမည်။ Group name ကို အခြား chat နှင့် မတူအောင် unique ဖြစ်စေပါ။ ရှာဖွေရွေးချယ်မှု မအောင်မြင်လျှင် PDF မပို့ဘဲ နောက် interval တွင် retry လုပ်သည်။ ပို့ပြီးသော date/channel ကို ထပ်မပို့ပါ။</p>
          </section>

          <AiSettingsCard
            config={aiConfig}
            hasServerUrl={Boolean(fixtureConfig?.effectiveServerUrl)}
            onSyncServer={async () => { const next = await window.footballPos.ai.syncServerConfig(); setAiConfig(next); }}
            onSaveConfig={async input => { const next = await window.footballPos.ai.saveConfig(input); setAiConfig(next); }}
            onTest={() => window.footballPos.ai.test()}
          />
        </div>
      )}

      {settingsTab === 'report' && (
        <>
          <section className="card settings-tab-card">
            <p className="eyebrow">CURRENT DATE DATA</p>
            <h2>{activeDate} · {activeChannel?.name ?? activeBookmaker}</h2>
            <p className="muted">Match {dayMatches.length} ပွဲနှင့် လောင်းမှတ်တမ်း {dayBets.length} ခုကို ရွေးထားသော channel သို့ ရွှေ့နိုင်သည်၊ သို့မဟုတ် မူရင်းကိုထားပြီး copy ကူးနိုင်သည်။</p>
            <label className="transfer-destination">ပို့မည့် Channel<select value={transferDestination} onChange={e => setTransferDestination(e.target.value)}>{otherChannels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}</select></label>
            <button type="button" disabled={!transferDestination} onClick={() => void transferDayData('move')}>ရွေးထားသော Channel သို့ ရွှေ့မည်</button>
            <button type="button" className="secondary" disabled={!transferDestination} onClick={() => void transferDayData('copy')}>မူရင်းထားပြီး Copy ကူးမည်</button>
          </section>

          <section className="card settings-tab-card transfer-file-card">
            <p className="eyebrow">DEVICE TRANSFER</p>
            <h2>.fbpos Import / Export</h2>
            <p className="muted">လက်ရှိရွေးထားသော <b>{activeChannel?.name ?? activeBookmaker}</b> · <b>{activeDate}</b> data ကို transfer လုပ်သည်။ Commission၊ voice files၊ API key၊ automation နှင့် Viber setting မပါပါ။</p>
            <button type="button" disabled={transferBusy || (!dayMatches.length && !dayBets.length)} onClick={() => void exportTransferFile()}>{transferBusy ? 'လုပ်ဆောင်နေသည်…' : '⬆ .fbpos Export'}</button>
            <button type="button" className="secondary" disabled={transferBusy} onClick={() => void chooseTransferFile()}>{transferBusy ? 'ဖတ်နေသည်…' : '⬇ .fbpos Import ရွေးမည်'}</button>
            {transferPreview && (
              <div className="transfer-preview">
                <div className="transfer-preview-head"><b>Import Preview</b><span>Target: {activeChannel?.name ?? activeBookmaker} · {activeDate}</span></div>
                {transferPreview.packageData.sourceDate !== activeDate && <div className="transfer-date-warning">မူရင်းရက် {transferPreview.packageData.sourceDate} ကို ရွေးထားသော {activeDate} သို့ ပြောင်းထည့်မည်။</div>}
                <div className="transfer-counts">
                  <span>Teams <b>{transferPreview.teamPlans.filter(plan => !plan.existing).length} new</b> / {transferPreview.teamPlans.filter(plan => plan.existing).length} existing</span>
                  <span>Matches <b>{transferPreview.newMatches} new</b> / {transferPreview.duplicateMatches} duplicate</span>
                  <span>Records <b>{transferPreview.newBets} new</b> / {transferPreview.duplicateBets} duplicate</span>
                </div>
                {transferPreview.teamPlans.some(plan => !plan.existing) && (
                  <div className="transfer-team-codes">
                    <b>အသစ်ထည့်မည့် Team short codes</b>
                    {transferPreview.teamPlans.filter(plan => !plan.existing).map(plan => (
                      <label key={plan.source.id}><span>{plan.source.name}</span><input value={plan.code} maxLength={12} onChange={e => updateImportTeamCode(plan.source.id, e.target.value)}/></label>
                    ))}
                  </div>
                )}
                <div className="transfer-preview-actions">
                  <button type="button" className="secondary" onClick={() => setTransferPreview(null)}>မလုပ်တော့ပါ</button>
                  <button type="button" disabled={transferBusy} onClick={() => void confirmTransferImport()}>Backup ယူပြီး Import မည်</button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {(settingsTab === 'report' || settingsTab === 'matches') && (
        <section className={`settings-page settings-page-${settingsTab}`}>
          {settingsTab === 'report' && (
            <article className="card settings">
              <h2>{activeChannel?.name ?? activeBookmaker} Report Settings</h2>
              <p className="muted">ဒိုင်တစ်ခုချင်းစီ၏ commission rule ကို သီးခြားသိမ်းသည်။ View ပြောင်းခြင်းသည် record data ကို မပြောင်းပါ။</p>
              <label>View<select value={store.settings.view} onChange={e => void save({ ...store, settings: { ...store.settings, view: e.target.value as ViewMode } })}><option value="dai">ဒိုင် View</option><option value="player">Player View</option></select></label>
              <label>Commission Rule Mode
                <select value={activeCommission.mode} onChange={e => {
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
                }}>
                  <option value="direct">Direct Rule (Player Win ဖြတ် % / Lose ပြန်ပေး %)</option>
                  <option value="summary">Summary Rule (Gross WIN % / WIN+LOSE Commission %)</option>
                </select>
              </label>
              {activeCommission.mode === 'direct' ? (
                <>
                  <label>Player နိုင်လျှင် ဖြတ်မည့်နှုန်း (%)<input type="number" min="0" max="100" value={activeCommission.playerWinDeduction} onChange={e => updateBookmakerSettings({ playerWinDeduction: percent(Number(e.target.value)) })}/></label>
                  <label>Player ရှုံးလျှင် ပြန်ပေးမည့်နှုန်း (%)<input type="number" min="0" max="100" value={activeCommission.playerLossRebate} onChange={e => updateBookmakerSettings({ playerLossRebate: percent(Number(e.target.value)) })}/></label>
                  <p className="muted">Direct rule: Player Win {activeCommission.playerWinDeduction}% · Player Lose {activeCommission.playerLossRebate}%</p>
                </>
              ) : (
                <>
                  <label>Gross WIN မှ ဖြတ်မည့်နှုန်း (%)<input type="number" min="0" max="100" value={activeCommission.winTaxRate} onChange={e => updateBookmakerSettings({ winTaxRate: percent(Number(e.target.value)) })}/></label>
                  <label>Gross WIN + LOSE ပေါ် Player ကိုပေးမည့် Commission (%)<input type="number" min="0" max="100" value={activeCommission.turnoverCommissionRate} onChange={e => updateBookmakerSettings({ turnoverCommissionRate: percent(Number(e.target.value)) })}/></label>
                  <p className="muted">Summary rule: WIN ကို {activeCommission.winTaxRate}% ဖြတ်ပြီး စုစုပေါင်း settled turnover ပေါ် {activeCommission.turnoverCommissionRate}% ကို Player အား ပြန်ပေးသည်။</p>
                </>
              )}
            </article>
          )}

          {settingsTab === 'matches' && (
            <article className="card bulk-import-card">
              <p className="eyebrow">BULK MATCH SETUP</p>
              <h2>{activeDate} Match များကို JSON ဖြင့်ထည့်ရန်</h2>
              <p className="muted">JSON ၏ left team ကို Body base team အဖြစ်ယူသည်။ <code>nextDay: true</code> သည် accounting date နောက်တစ်နေ့ kickoff ဖြစ်သော်လည်း report ကို {activeDate} ထဲမှာပဲထားမည်။</p>
              <button type="button" className="secondary" onClick={() => setBulkOpen(open => !open)}>{bulkOpen ? 'JSON Import ပိတ်မည်' : '⚡ JSON Import ဖွင့်မည်'}</button>
              <button type="button" disabled={bulkApiBusy || dayMatches.length === 0} onClick={() => void bulkLinkApiMatches()}>{bulkApiBusy ? 'API fixtures ရှာနေသည်…' : 'API မချိတ်ရသေးသော Match အားလုံးချိတ်မည်'}</button>
              {otherChannels.length > 0 && <button type="button" className="secondary" disabled={dayMatches.length === 0} onClick={openCloneModal}>📤 ယနေ့ Match များ Channel များသို့ ကူးမည်</button>}
              <p className="muted">တူညီသော accounting date ရှိ အခြား channel တွင် ချိတ်ပြီးသား match ကို အရင် reference ယူမည်။ မတွေ့မှသာ actual kickoff date အလိုက် API request သုံးပြီး၊ မသိသေးသောပွဲများကို တစ်ပွဲစီရွေးခိုင်းမည်။</p>
              {bulkOpen && (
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
                  onCompleted={() => setBulkOpen(false)}
                />
              )}
            </article>
          )}

          {settingsTab === 'matches' && (
            <article className="card team-card">
              <div className="team-card-heading">
                <h2>{activeChannel?.name ?? activeBookmaker} Team list · Quick Code · Voice</h2>
                <button type="button" className="danger-button" disabled={teams.length === 0 || deletingAllTeams} onClick={() => void deleteAllTeams()}>{deletingAllTeams ? 'ဖျက်နေသည်…' : `Team အားလုံးဖျက်မည် (${teams.length})`}</button>
              </div>
              <p className="muted">မြန်မာအသင်းအမည်နှင့် Quick Entry short code သတ်မှတ်ပါ။ Team name အသံကိုဖမ်းနိုင်ပြီး English voice name သည် မထည့်လည်းရပါသည်။</p>
              <div className="team-share-bar">
                <label>Team များ share မည့် Channel<select value={transferDestination} onChange={e => setTransferDestination(e.target.value)}>{otherChannels.map(channel => <option key={channel.id} value={channel.id}>{channel.name}</option>)}</select></label>
                <button type="button" className="secondary" disabled={teamShareBusy || teams.length === 0 || !transferDestination} onClick={() => void shareTeamsToChannel()}>{teamShareBusy ? 'Team များကူးနေသည်…' : 'Team + Voice များ Share မည်'}</button>
                <small>ရှိပြီးသား Team ကို မထပ်ထည့်ဘဲ voice နှင့် API mapping လိုအပ်တာသာ ဖြည့်ပေးမည်။</small>
              </div>
              <form className="team-form" onSubmit={addTeam}>
                <label>Team name<input value={teamForm.name} onChange={e => setTeamForm({ ...teamForm, name: e.target.value })} placeholder="မန်ချက်စတာ ယူနိုက်တက်"/></label>
                <label>Short code<input value={teamForm.code} onChange={e => setTeamForm({ ...teamForm, code: e.target.value })} placeholder="mu" maxLength={12}/></label>
                <label>English voice name (optional)<input value={teamForm.voiceName} onChange={e => setTeamForm({ ...teamForm, voiceName: e.target.value })} placeholder="Manchester United"/></label>
                <button type="submit">+ Team ထည့်မည်</button>
              </form>
              <div className="team-list-toolbar"><input value={teamSearch} onChange={e => setTeamSearch(e.target.value)} placeholder="🔍 Team name, short code, voice/API name ရှာရန်"/><span>{filteredTeams.length} / {teams.length}</span></div>
              {teams.length === 0 ? <p className="muted">Team မရှိသေးပါ။</p> : filteredTeams.length === 0 ? <p className="muted">“{teamSearch}” နှင့်ကိုက်ညီသော Team မတွေ့ပါ။</p> : (
                <div className="team-list">
                  {filteredTeams.map(team => (
                    <div key={team.id}>
                      <b>{team.name}</b>
                      {editingTeamId === team.id ? (
                        <div className="team-code-edit">
                          <input autoFocus value={editingTeamCode} onChange={e => setEditingTeamCode(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveTeamCode(team); } if (e.key === 'Escape') cancelEditingTeamCode(); }} placeholder="Short code" maxLength={12}/>
                          <input value={editingTeamVoiceName} onChange={e => setEditingTeamVoiceName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void saveTeamCode(team); } if (e.key === 'Escape') cancelEditingTeamCode(); }} placeholder="English name (optional)"/>
                          <button type="button" onClick={() => void saveTeamCode(team)}>သိမ်းမည်</button>
                          <button type="button" className="secondary" onClick={cancelEditingTeamCode}>မလုပ်တော့ပါ</button>
                        </div>
                      ) : (
                        <>
                          <span className="team-voice-name">{team.hasVoiceClip ? '🎙 အသံရှိ' : team.voiceName ? `🔊 ${team.voiceName}` : 'အသံမရှိ'}</span>
                          {team.apiName && <span className="team-api-name">API: {team.apiName}</span>}
                          <code>{team.code}</code>
                          <button type="button" className="link" onClick={() => startEditingTeamCode(team)}>Code/Voice ပြင်</button>
                          <button type="button" className="link danger" onClick={() => void deleteTeam(team)}>ဖျက်</button>
                        </>
                      )}
                      <div className="team-voice-actions">
                        <button type="button" className={recordingTeamId === team.id ? 'recording' : 'secondary'} disabled={Boolean(recordingCommonKey) || Boolean(recordingTeamId && recordingTeamId !== team.id) || voiceClipBusyId === team.id} onClick={() => recordingTeamId === team.id ? stopTeamVoiceRecording() : void startTeamVoiceRecording(team)}>{recordingTeamId === team.id ? '⏹ ရပ်ပြီးသိမ်းမည်' : team.hasVoiceClip ? '🎙 ပြန်ဖမ်းမည်' : '🎙 အသံဖမ်းမည်'}</button>
                        {team.hasVoiceClip && <button type="button" className="secondary" disabled={voiceClipBusyId === team.id || Boolean(recordingTeamId)} onClick={() => void previewTeamVoice(team)}>▶ နားထောင်မည်</button>}
                        {team.hasVoiceClip && <button type="button" className="link danger" disabled={voiceClipBusyId === team.id || Boolean(recordingTeamId)} onClick={() => void removeTeamVoice(team)}>အသံဖျက်</button>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>
          )}
        </section>
      )}
    </>
  );
}
