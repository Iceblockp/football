import { useEffect, useRef, useState } from 'react';
import type {
  AiConfigSource,
  AiConfigView,
  AiMediaPart,
  AiReportSpec,
  ApiFixture,
  Channel,
  Match,
  SavedAiReportPreset,
  Settlement,
  Store,
  Team,
  ViewMode,
} from '../../shared/models';
import { parseMyanmarOdds } from '../../shared/odds';
import { money } from '../../shared/reportUtils';
import {
  extractBetsWithAi,
  extractMatchesWithAi,
  fileToAiMedia,
  generateReportSpecWithAi,
  learnBetHints,
  mapFixturesWithAi,
  type AiApiFixtureMatchSuggestion,
  type AiExtractedBetDraft,
  type AiExtractedMatchDraft,
} from './geminiHelpers';
import { buildAiReportPdfHtml, executeAiReportSpec } from './reportEngine';
import { cleanShortCode, isValidShortCode, normalizeTeamName } from '../utils/betting';

/* ---------------- Shared Helpers ---------------- */

async function extractImagesFromClipboard(e: React.ClipboardEvent): Promise<{ media: AiMediaPart; preview: string }[]> {
  const items = Array.from(e.clipboardData?.items ?? []);
  const results: { media: AiMediaPart; preview: string }[] = [];
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        const media = await fileToAiMedia(file, item.type);
        results.push({ media, preview: `data:${media.mimeType};base64,${media.data}` });
      }
    }
  }
  return results;
}

async function extractImagesFromFileList(files: FileList | null): Promise<{ media: AiMediaPart; preview: string }[]> {
  if (!files) return [];
  const results: { media: AiMediaPart; preview: string }[] = [];
  for (const file of Array.from(files).slice(0, 4)) {
    if (file.type.startsWith('image/')) {
      const media = await fileToAiMedia(file, file.type);
      results.push({ media, preview: `data:${media.mimeType};base64,${media.data}` });
    }
  }
  return results;
}

/* ---------------- Settings Card: Gemini AI Config ---------------- */

export function AiSettingsCard({
  config,
  hasServerUrl,
  onSyncServer,
  onSaveConfig,
  onTest,
}: {
  config: AiConfigView | null;
  hasServerUrl: boolean;
  onSyncServer: () => Promise<void>;
  onSaveConfig: (input: { source: AiConfigSource; customApiKey?: string; customProxyUrl?: string; clearCustomKey?: boolean }) => Promise<void>;
  onTest: () => Promise<{ ok: boolean; message: string }>;
}) {
  const [customKey, setCustomKey] = useState('');
  const [customProxy, setCustomProxy] = useState(config?.customProxyUrl ?? '');
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    setCustomProxy(config?.customProxyUrl ?? '');
  }, [config?.customProxyUrl]);

  const source: AiConfigSource = config?.source ?? 'server';

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatusMsg('');
    try {
      await fn();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'လုပ်ဆောင်မှု မအောင်မြင်ပါ။');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card ai-settings-card">
      <p className="eyebrow">GEMINI AI DIRECT CONNECTION</p>
      <h2>🤖 Gemini AI Configuration (Key &amp; Proxy)</h2>
      <p className="muted">
        AI ခေါ်ဆိုမှုများသည် Admin Server ကို ဖြတ်မည်မဟုတ်ဘဲ Gemini / Proxy Server သို့ တိုက်ရိုက်ချိတ်ဆက်မည်။ Admin API မှ Key နှင့် Proxy URL ကိုသာ Auto ဖြည့်ပေးသည်။
      </p>

      <div className="theme-toggle" role="group" aria-label="Gemini AI source" style={{ marginBottom: '12px' }}>
        <button
          type="button"
          className={source === 'server' ? 'selected' : ''}
          disabled={busy}
          onClick={() => void runAction(() => onSaveConfig({ source: 'server' }))}
        >
          ☁️ Admin Server Config (Default)
        </button>
        <button
          type="button"
          className={source === 'custom' ? 'selected' : ''}
          disabled={busy}
          onClick={() => void runAction(() => onSaveConfig({ source: 'custom' }))}
        >
          🔑 Own Gemini Key &amp; Proxy
        </button>
      </div>

      {source === 'server' ? (
        <div className="ai-config-summary">
          <div>
            <small>Server Gemini Key</small>
            <b>{config?.hasServerKey ? config.maskedKey : 'မရရှိသေးပါ'}</b>
          </div>
          <div>
            <small>Proxy Server URL</small>
            <b>{config?.serverProxyUrl || 'Direct Google API'}</b>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <button
              type="button"
              disabled={busy || !hasServerUrl}
              onClick={() => void runAction(async () => {
                await onSyncServer();
                setStatusMsg('✓ Admin Server မှ Gemini Key & Proxy URL ကို Sync လုပ်ပြီးပါပြီ။');
              })}
            >
              {busy ? 'Syncing…' : '🔄 Server မှ Config ဆွဲယူမည်'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void runAction(async () => {
                const res = await onTest();
                setStatusMsg(res.message);
              })}
            >
              ⚡ Connection စမ်းမည်
            </button>
          </div>
        </div>
      ) : (
        <div className="ai-custom-config">
          <label>
            Own Gemini API Key {config?.hasCustomKey ? `(လက်ရှိ: ${config.maskedKey})` : ''}
            <input
              type="password"
              autoComplete="off"
              value={customKey}
              onChange={e => {
                setCustomKey(e.target.value);
                if (e.target.value.trim()) setClearKey(false);
              }}
              placeholder={config?.hasCustomKey ? 'အသစ်ပြောင်းလိုမှ ထည့်ပါ' : 'AIzaSy...'}
            />
          </label>
          {config?.hasCustomKey && (
            <label className="check" style={{ margin: '4px 0' }}>
              <input type="checkbox" checked={clearKey} onChange={e => setClearKey(e.target.checked)} />
              သိမ်းထားသော Own Key ကို ဖျက်မည်
            </label>
          )}
          <label>
            Gemini Proxy Server URL (မြန်မာ IP ကျော်ရန်)
            <input
              value={customProxy}
              onChange={e => setCustomProxy(e.target.value)}
              placeholder="https://your-gemini-proxy.workers.dev"
            />
          </label>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(async () => {
                await onSaveConfig({
                  source: 'custom',
                  customApiKey: customKey,
                  customProxyUrl: customProxy,
                  clearCustomKey: clearKey,
                });
                setCustomKey('');
                setClearKey(false);
                setStatusMsg('✓ Own Gemini Config သိမ်းပြီးပါပြီ။');
              })}
            >
              💾 သိမ်းမည်
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void runAction(async () => {
                const res = await onTest();
                setStatusMsg(res.message);
              })}
            >
              ⚡ Connection စမ်းမည်
            </button>
          </div>
        </div>
      )}

      {statusMsg && <p className="muted" style={{ marginTop: '10px', marginBottom: 0 }}>{statusMsg}</p>}
    </section>
  );
}

/* ---------------- Flow B: AI Match & Rule Import Modal ---------------- */

export function AiMatchImportModal({
  open,
  onClose,
  activeDate,
  activeBookmaker,
  channels,
  teams,
  allTeams = [],
  customAliases,
  onCommitMatches,
}: {
  open: boolean;
  onClose: () => void;
  activeDate: string;
  activeBookmaker: string;
  channels: Channel[];
  teams: Team[];
  allTeams?: Team[];
  customAliases?: Store['settings']['customRuleAliases'];
  onCommitMatches: (drafts: AiExtractedMatchDraft[], targetChannelIds: string[]) => Promise<void>;
}) {
  const [step, setStep] = useState<'input' | 'review'>('input');
  const [text, setText] = useState('');
  const [media, setMedia] = useState<AiMediaPart[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [defaultBd, setDefaultBd] = useState('1+80');
  const [defaultOu, setDefaultOu] = useState('2-60');
  const [drafts, setDrafts] = useState<AiExtractedMatchDraft[]>([]);
  const [targets, setTargets] = useState<string[]>([activeBookmaker]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modelUsed, setModelUsed] = useState('');

  useEffect(() => {
    if (open) {
      setTargets(prev => (prev.length ? prev : [activeBookmaker]));
      setError('');
    }
  }, [open, activeBookmaker]);

  if (!open) return null;

  const handlePaste = async (e: React.ClipboardEvent) => {
    const pasted = await extractImagesFromClipboard(e);
    if (pasted.length > 0) {
      e.preventDefault();
      setMedia(prev => [...prev, ...pasted.map(p => p.media)].slice(0, 4));
      setPreviews(prev => [...prev, ...pasted.map(p => p.preview)].slice(0, 4));
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = await extractImagesFromFileList(e.target.files);
    if (picked.length > 0) {
      setMedia(prev => [...prev, ...picked.map(p => p.media)].slice(0, 4));
      setPreviews(prev => [...prev, ...picked.map(p => p.preview)].slice(0, 4));
    }
    e.target.value = '';
  };

  const runExtract = async () => {
    if (!text.trim() && media.length === 0) {
      return setError('Viber/Messenger စာသား Paste ချပါ သို့မဟုတ် ကြေးဇယားပုံ ထည့်ပါ။');
    }
    setBusy(true);
    setError('');
    try {
      const res = await extractMatchesWithAi({
        text,
        media,
        teams,
        allTeams,
        defaultBdCode: defaultBd.trim().toUpperCase(),
        defaultOuCode: defaultOu.trim().toUpperCase(),
      });
      if (!res.drafts.length) {
        return setError('Match နှင့် ကြေးစာရင်း ရှာမတွေ့ပါ။ စာသား သို့မဟုတ် ပုံကို ပြန်စစ်ပါ။');
      }
      setDrafts(res.drafts);
      setModelUsed(res.modelUsed);
      setStep('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI ဖြင့် Match ဖတ်မရပါ။');
    } finally {
      setBusy(false);
    }
  };

  const existingTeamByNorm = new Map<string, Team>();
  const existingTeamByCode = new Map<string, Team>();
  for (const t of teams) {
    existingTeamByNorm.set(normalizeTeamName(t.name), t);
    existingTeamByCode.set(t.code.toLowerCase(), t);
  }

  const newTeamCodeOwners = new Map<string, Map<string, string>>();
  for (const d of drafts) {
    if (!d.selected) continue;
    for (const [teamName, rawCode] of [[d.home, d.homeCode], [d.away, d.awayCode]] as const) {
      const cleanName = teamName.trim();
      const norm = normalizeTeamName(cleanName);
      if (!norm || existingTeamByNorm.has(norm)) continue;
      const code = cleanShortCode(rawCode);
      if (!code) continue;
      const owners = newTeamCodeOwners.get(code) ?? new Map<string, string>();
      if (!owners.has(norm)) owners.set(norm, cleanName);
      newTeamCodeOwners.set(code, owners);
    }
  }

  const isCodeProblem = (selected: boolean, teamName: string, rawCode: string): boolean => {
    if (!selected) return false;
    const norm = normalizeTeamName(teamName.trim());
    if (!norm || existingTeamByNorm.has(norm)) return false;
    const code = cleanShortCode(rawCode);
    if (!code || !isValidShortCode(code)) return true;
    if (existingTeamByCode.has(code)) return true;
    return (newTeamCodeOwners.get(code)?.size ?? 0) > 1;
  };

  const updateNewTeamCode = (targetName: string, nextValue: string, idx: number, field: 'homeCode' | 'awayCode') => {
    const cleaned = cleanShortCode(nextValue);
    const targetNorm = normalizeTeamName(targetName.trim());
    setDrafts(curr =>
      curr.map((item, i) => {
        const nextItem = i === idx ? { ...item, [field]: cleaned } : { ...item };
        if (targetNorm) {
          if (normalizeTeamName(nextItem.home.trim()) === targetNorm && !existingTeamByNorm.has(targetNorm)) {
            nextItem.homeCode = cleaned;
          }
          if (normalizeTeamName(nextItem.away.trim()) === targetNorm && !existingTeamByNorm.has(targetNorm)) {
            nextItem.awayCode = cleaned;
          }
        }
        return nextItem;
      }),
    );
  };

  const handleCommit = async () => {
    const chosen = drafts.filter(d => d.selected);
    if (!chosen.length) return setError('ထည့်သွင်းမည့် Match အနည်းဆုံး ၁ ပွဲ ရွေးပါ။');
    if (!targets.length) return setError('ထည့်သွင်းမည့် Channel အနည်းဆုံး ၁ ခု ရွေးပါ။');
    const batchNewCodes = new Map<string, { norm: string; displayName: string }>();
    for (const d of chosen) {
      if (!d.home.trim() || !d.away.trim()) return setError('Team name မပြည့်စုံသော Row ရှိနေပါသည်။');
      if (normalizeTeamName(d.home.trim()) === normalizeTeamName(d.away.trim())) {
        return setError(`${d.home} vs ${d.away}: တူညီသော Team ၂ ခု ဖြစ်နေပါသည်။`);
      }
      for (const [sideName, rawCode] of [[d.home, d.homeCode], [d.away, d.awayCode]] as const) {
        const cleanName = sideName.trim();
        const norm = normalizeTeamName(cleanName);
        if (existingTeamByNorm.has(norm)) continue;
        const code = cleanShortCode(rawCode);
        if (!code || !isValidShortCode(code)) {
          return setError(`${cleanName}: Short code ကို a-z, 0-9 ဖြင့်သာ ထည့်ပါ (ဥပမာ ars)။`);
        }
        const existingOwner = existingTeamByCode.get(code);
        if (existingOwner) {
          return setError(`“${cleanName}” ၏ Short code “${code}” သည် ရှိပြီးသား “${existingOwner.name}” နှင့် တူနေပါသည်။`);
        }
        const batchOwner = batchNewCodes.get(code);
        if (batchOwner && batchOwner.norm !== norm) {
          return setError(`Short code “${code}” သည် “${batchOwner.displayName}” နှင့် “${cleanName}” တွင် ထပ်နေပါသည်။`);
        }
        batchNewCodes.set(code, { norm, displayName: cleanName });
      }
      if (d.bdCode.trim() && !parseMyanmarOdds(d.bdCode.trim(), customAliases)) {
        return setError(`${d.home} vs ${d.away}: BD rule “${d.bdCode}” ကို Auto-Calculate မသိပါ။`);
      }
      if (d.ouCode.trim() && !parseMyanmarOdds(d.ouCode.trim(), customAliases)) {
        return setError(`${d.home} vs ${d.away}: O/U rule “${d.ouCode}” ကို Auto-Calculate မသိပါ။`);
      }
      if (!d.bdCode.trim() && !d.ouCode.trim()) {
        return setError(`${d.home} vs ${d.away}: BD သို့မဟုတ် O/U အနည်းဆုံး ၁ ခု ထည့်ပါ။`);
      }
    }
    setBusy(true);
    setError('');
    try {
      await onCommitMatches(chosen, targets);
      setText('');
      setMedia([]);
      setPreviews([]);
      setDrafts([]);
      setStep('input');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Match များ သိမ်းရာတွင် အမှားရှိနေသည်။');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="confirm-modal api-fixture-modal" onClick={e => e.stopPropagation()} onPaste={e => void handlePaste(e)}>
        <div className="match-exposure-head">
          <div>
            <p className="eyebrow">AI MATCH &amp; RULE IMPORT · {activeDate}</p>
            <h3>{step === 'input' ? '🤖 Viber / Screenshot မှ Match & ကြေးဖတ်ရန်' : `🤖 ဖတ်ရရှိသော Match များ စစ်ဆေးရန် (${drafts.length} ပွဲ)`}</h3>
          </div>
          <button type="button" className="secondary" onClick={onClose}>✕ ပိတ်မည်</button>
        </div>

        {step === 'input' ? (
          <div className="ai-modal-stack">
            <label>
              Viber / Messenger ကြေးစာရင်း Paste ချပါ (ပုံကို Ctrl/Cmd+V ဖြင့်လည်း တိုက်ရိုက် Paste ချနိုင်သည်)
              <textarea
                rows={5}
                value={text}
                onChange={e => { setText(e.target.value); setError(''); }}
                placeholder={'ဥပမာ:\n20:30 ဘိုင်ယန် vs ဆလားဗီးယား 1+80 / 3-20\n01:45 အာဆင်နယ် vs မန်စီးတီး +20 / 2-60'}
              />
            </label>

            <div className="ai-upload-row">
              <label className="secondary ai-file-btn">
                🖼️ Screenshot / ပုံရွေးရန် (Max 4)
                <input type="file" accept="image/*" multiple hidden onChange={e => void handleFileChange(e)} />
              </label>
              <div className="ai-default-inputs">
                <label>Fallback BD<input value={defaultBd} onChange={e => setDefaultBd(e.target.value)} placeholder="1+80" /></label>
                <label>Fallback O/U<input value={defaultOu} onChange={e => setDefaultOu(e.target.value)} placeholder="2-60" /></label>
              </div>
            </div>

            {previews.length > 0 && (
              <div className="ai-thumb-strip">
                {previews.map((src, i) => (
                  <div className="ai-thumb" key={i}>
                    <img src={src} alt={`upload-${i}`} />
                    <button type="button" onClick={() => { setMedia(m => m.filter((_, idx) => idx !== i)); setPreviews(p => p.filter((_, idx) => idx !== i)); }}>✕</button>
                  </div>
                ))}
              </div>
            )}

            {error && <div className="bulk-error">{error}</div>}
            <div className="form-actions">
              <button type="button" className="secondary" onClick={onClose}>မလုပ်တော့ပါ</button>
              <button type="button" disabled={busy} onClick={() => void runExtract()}>
                {busy ? '🤖 Gemini ဖတ်နေသည်…' : '🤖 AI ဖြင့် Match များဖတ်မည်'}
              </button>
            </div>
          </div>
        ) : (
          <div className="ai-modal-stack">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <small className="muted">Model: {modelUsed} · Team အသစ်များအတွက် Short code ထည့်/ပြင်နိုင်ပြီး Default ယာယီ Unchecked ဖြစ်သည်။</small>
              <button
                type="button"
                className="secondary"
                style={{ margin: 0, padding: '4px 10px', fontSize: '12px' }}
                onClick={() => {
                  const anyUnchecked = drafts.some(d => !d.provisional);
                  setDrafts(curr => curr.map(item => ({ ...item, provisional: anyUnchecked })));
                }}
              >
                All ယာယီ / အတည် ပြောင်း
              </button>
            </div>
            <div className="table-wrap api-modal-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>ရွေး</th>
                    <th>Time</th>
                    <th>Home (ဘယ်) vs Away (ညာ) &amp; Short Code</th>
                    <th>Swap</th>
                    <th>BD Rule</th>
                    <th>O/U Rule</th>
                    <th>BD အခြေခံ</th>
                    <th>ယာယီ</th>
                  </tr>
                </thead>
                <tbody>
                  {drafts.map((d, idx) => {
                    const bdOk = !d.bdCode.trim() || Boolean(parseMyanmarOdds(d.bdCode.trim(), customAliases));
                    const ouOk = !d.ouCode.trim() || Boolean(parseMyanmarOdds(d.ouCode.trim(), customAliases));
                    const existingHome = existingTeamByNorm.get(normalizeTeamName(d.home.trim()));
                    const existingAway = existingTeamByNorm.get(normalizeTeamName(d.away.trim()));
                    const homeCodeErr = isCodeProblem(d.selected, d.home, d.homeCode);
                    const awayCodeErr = isCodeProblem(d.selected, d.away, d.awayCode);
                    return (
                      <tr key={d.id}>
                        <td>
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={d.selected}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, selected: e.target.checked } : item))}
                          />
                        </td>
                        <td>
                          <input
                            style={{ width: '64px', padding: '5px' }}
                            value={d.time}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, time: e.target.value } : item))}
                          />
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                            <div className="inline-team-cell">
                              <input
                                style={{ minWidth: '100px', padding: '5px' }}
                                value={d.home}
                                onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, home: e.target.value } : item))}
                              />
                              <div className="inline-team-code-row">
                                {existingHome ? (
                                  <span className="inline-team-code-locked" title="ရှိပြီးသား Short Code">{existingHome.code}</span>
                                ) : (
                                  <input
                                    className={`inline-team-code-input ${homeCodeErr ? 'ai-invalid-input' : ''}`}
                                    maxLength={12}
                                    placeholder="code"
                                    value={d.homeCode}
                                    onChange={e => updateNewTeamCode(d.home, e.target.value, idx, 'homeCode')}
                                  />
                                )}
                              </div>
                            </div>
                            <span style={{ paddingTop: '6px', fontSize: '12px' }}>vs</span>
                            <div className="inline-team-cell">
                              <input
                                style={{ minWidth: '100px', padding: '5px' }}
                                value={d.away}
                                onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, away: e.target.value } : item))}
                              />
                              <div className="inline-team-code-row">
                                {existingAway ? (
                                  <span className="inline-team-code-locked" title="ရှိပြီးသား Short Code">{existingAway.code}</span>
                                ) : (
                                  <input
                                    className={`inline-team-code-input ${awayCodeErr ? 'ai-invalid-input' : ''}`}
                                    maxLength={12}
                                    placeholder="code"
                                    value={d.awayCode}
                                    onChange={e => updateNewTeamCode(d.away, e.target.value, idx, 'awayCode')}
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            style={{ padding: '4px 7px', margin: 0, fontSize: '11px' }}
                            onClick={() =>
                              setDrafts(curr =>
                                curr.map((item, i) =>
                                  i === idx
                                    ? { ...item, home: item.away, away: item.home, homeCode: item.awayCode, awayCode: item.homeCode }
                                    : item,
                                ),
                              )
                            }
                          >
                            ⇄
                          </button>
                        </td>
                        <td>
                          <input
                            className={!bdOk ? 'ai-invalid-input' : ''}
                            style={{ width: '72px', padding: '5px' }}
                            value={d.bdCode}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, bdCode: e.target.value.toUpperCase() } : item))}
                          />
                        </td>
                        <td>
                          <input
                            className={!ouOk ? 'ai-invalid-input' : ''}
                            style={{ width: '72px', padding: '5px' }}
                            value={d.ouCode}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, ouCode: e.target.value.toUpperCase() } : item))}
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            style={{ padding: '4px 7px', margin: 0, fontSize: '11px' }}
                            onClick={() => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, bodyBaseSide: item.bodyBaseSide === 'home' ? 'away' : 'home' } : item))}
                          >
                            {d.bodyBaseSide === 'home' ? 'ဘယ်' : 'ညာ'}
                          </button>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={Boolean(d.provisional)}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, provisional: e.target.checked } : item))}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="viber-channel-selector">
              <div className="analytics-filter-head" style={{ marginBottom: '6px' }}>
                <span className="viber-channel-selector-title" style={{ margin: 0 }}>ထည့်မည့် Channel များ ({targets.length}/{channels.length})</span>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button type="button" className="link" onClick={() => setTargets([activeBookmaker])}>လက်ရှိ Channel</button>
                  <button type="button" className="link" onClick={() => setTargets(channels.map(c => c.id))}>Channel အားလုံး</button>
                </div>
              </div>
              <div className="viber-channel-chips">
                {channels.map(ch => {
                  const checked = targets.includes(ch.id);
                  return (
                    <label key={ch.id} className={`viber-channel-chip ${checked ? 'active' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={e => setTargets(curr => e.target.checked ? [...new Set([...curr, ch.id])] : curr.filter(id => id !== ch.id))} />
                      <span>{ch.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {error && <div className="bulk-error">{error}</div>}
            <div className="form-actions">
              <button type="button" className="secondary" onClick={() => setStep('input')}>← ပြန်ပြင်မည်</button>
              <button type="button" disabled={busy} onClick={() => void handleCommit()}>
                {busy ? 'သိမ်းနေသည်…' : `✓ ရွေးထားသော Match (${drafts.filter(d => d.selected).length} ပွဲ) ထည့်မည်`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Flow A: AI Smart Bet Import Modal ---------------- */

export function AiBetImportModal({
  open,
  onClose,
  activeDate,
  channelName,
  dayMatches,
  teams,
  hints,
  insertAfterBetId,
  onCommitBets,
}: {
  open: boolean;
  onClose: () => void;
  activeDate: string;
  channelName: string;
  dayMatches: Match[];
  teams: Team[];
  hints: Store['settings']['aiBetHints'];
  insertAfterBetId: string | null;
  onCommitBets: (drafts: AiExtractedBetDraft[], nextHints: NonNullable<Store['settings']['aiBetHints']>) => Promise<void>;
}) {
  const [mode, setMode] = useState<'text' | 'image' | 'voice'>('text');
  const [text, setText] = useState('');
  const [media, setMedia] = useState<AiMediaPart[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [transcript, setTranscript] = useState('');
  const [drafts, setDrafts] = useState<AiExtractedBetDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modelUsed, setModelUsed] = useState('');

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const stopRecordingCleanup = () => {
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    setRecording(false);
  };

  useEffect(() => {
    if (!open) stopRecordingCleanup();
  }, [open]);

  if (!open) return null;

  const startVoice = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = e => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        if (chunksRef.current.length > 0) {
          setAudioBlob(new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' }));
        }
        stream.getTracks().forEach(t => t.stop());
      };
      recorderRef.current = rec;
      rec.start();
      setAudioBlob(null);
      setRecordSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => setRecordSeconds(s => s + 1), 1000);
    } catch {
      setError('Microphone ဖွင့်၍မရပါ။ System Microphone permission စစ်ဆေးပါ။');
    }
  };

  const stopVoice = () => {
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecording(false);
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const pasted = await extractImagesFromClipboard(e);
    if (pasted.length > 0) {
      e.preventDefault();
      setMode('image');
      setMedia(prev => [...prev, ...pasted.map(p => p.media)].slice(0, 4));
      setPreviews(prev => [...prev, ...pasted.map(p => p.preview)].slice(0, 4));
    }
  };

  const runExtract = async () => {
    if (dayMatches.length === 0) return setError(`${activeDate} အတွက် Match မရှိသေးပါ။ Match အရင်ထည့်ပါ။`);
    setError('');
    setBusy(true);
    try {
      let sendMedia: AiMediaPart[] | undefined;
      if (mode === 'image' && media.length > 0) sendMedia = media;
      else if (mode === 'voice' && audioBlob) sendMedia = [await fileToAiMedia(audioBlob, audioBlob.type || 'audio/webm')];
      else if (!text.trim() && media.length === 0 && !audioBlob) {
        setBusy(false);
        return setError('Chat စာသား၊ ပုံ သို့မဟုတ် အသံဖိုင် အရင်ထည့်ပါ။');
      }

      const res = await extractBetsWithAi({
        text: mode === 'text' ? text : undefined,
        media: sendMedia,
        dayMatches,
        teams,
        hints: hints ?? [],
      });
      setTranscript(res.transcript);
      setDrafts(res.drafts);
      setModelUsed(res.modelUsed);
      if (res.drafts.length === 0) {
        setError('လောင်းမှတ်တမ်း ရှာမတွေ့ပါ။ စာသား/အသံ ပြန်စစ်ပါ။');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI ဖြင့် Bet ဖတ်မရပါ။');
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    const chosen = drafts.filter(d => d.selected);
    if (!chosen.length) return setError('သိမ်းမည့် Bet အနည်းဆုံး ၁ ခု ရွေးပါ။');
    for (const d of chosen) {
      if (!d.matchId || Number(d.amount) <= 0) {
        return setError('Match နှင့် ထိုးငွေ မပြည့်စုံသော Row ရှိနေပါသည်။');
      }
    }
    setBusy(true);
    setError('');
    try {
      const nextHints = learnBetHints(chosen, dayMatches, hints ?? []);
      await onCommitBets(chosen, nextHints);
      setText('');
      setMedia([]);
      setPreviews([]);
      setAudioBlob(null);
      setDrafts([]);
      setTranscript('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bet များ သိမ်းမရပါ။');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="confirm-modal api-fixture-modal" onClick={e => e.stopPropagation()} onPaste={e => void handlePaste(e)}>
        <div className="match-exposure-head">
          <div>
            <p className="eyebrow">AI SMART BET ENTRY · {activeDate} · {channelName}</p>
            <h3>🤖 Chat / Screenshot / Voice မှ Bet များ ဖတ်သွင်းရန်</h3>
          </div>
          <button type="button" className="secondary" onClick={onClose}>✕ ပိတ်မည်</button>
        </div>

        <div className="quick-mode-tabs" style={{ marginBottom: '10px', width: 'fit-content' }}>
          <button type="button" className={mode === 'text' ? 'selected' : ''} onClick={() => setMode('text')}>📝 Chat Paste</button>
          <button type="button" className={mode === 'image' ? 'selected' : ''} onClick={() => setMode('image')}>🖼️ Screenshot / ပုံ</button>
          <button type="button" className={mode === 'voice' ? 'selected' : ''} onClick={() => setMode('voice')}>🎙️ Voice</button>
        </div>

        {mode === 'text' && (
          <textarea
            rows={4}
            value={text}
            onChange={e => { setText(e.target.value); setError(''); }}
            placeholder={'Viber / Messenger မှ Bet စာသားများ Paste ချပါ...\nဥပမာ:\nဦးအောင်:\nဘိုင်ယန် 5w\nအာဆင်နယ်+ 20000 ဂိုးအောက် 1သောင်း'}
          />
        )}

        {mode === 'image' && (
          <div className="ai-modal-stack">
            <label className="secondary ai-file-btn">
              🖼️ ဓာတ်ပုံ / Screenshot ရွေးရန် (သို့ Ctrl/Cmd+V Paste ချပါ)
              <input
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={async e => {
                  const picked = await extractImagesFromFileList(e.target.files);
                  if (picked.length) {
                    setMedia(prev => [...prev, ...picked.map(p => p.media)].slice(0, 4));
                    setPreviews(prev => [...prev, ...picked.map(p => p.preview)].slice(0, 4));
                  }
                  e.target.value = '';
                }}
              />
            </label>
            {previews.length > 0 && (
              <div className="ai-thumb-strip">
                {previews.map((src, i) => (
                  <div className="ai-thumb" key={i}>
                    <img src={src} alt={`bet-img-${i}`} />
                    <button type="button" onClick={() => { setMedia(m => m.filter((_, idx) => idx !== i)); setPreviews(p => p.filter((_, idx) => idx !== i)); }}>✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {mode === 'voice' && (
          <div className="ai-voice-box">
            {!recording ? (
              <button type="button" onClick={() => void startVoice()}>🎙️ အသံစသွင်းမည်</button>
            ) : (
              <button type="button" className="danger" onClick={stopVoice}>⏹ ရပ်မည် ({recordSeconds}s)</button>
            )}
            {audioBlob && !recording && <span className="badge-pill">✓ အသံဖိုင် အဆင်သင့် ({Math.round(audioBlob.size / 1024)} KB)</span>}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '10px', gap: '8px' }}>
          <small className="muted" style={{ margin: 0 }}>
            {insertAfterBetId ? '↳ ရွေးထားသော No. နောက်သို့ Insert ထည့်မည်' : `Today Matches: ${dayMatches.length} ပွဲ`}
          </small>
          <button type="button" disabled={busy || recording} onClick={() => void runExtract()}>
            {busy ? '🤖 ဖတ်နေသည်…' : '🤖 AI ဖြင့် Bet များဖတ်မည်'}
          </button>
        </div>

        {transcript && (
          <div className="ai-transcript-box">
            <b>🎙️ Voice Transcript:</b> {transcript}
          </div>
        )}

        {drafts.length > 0 && (
          <>
            <div className="table-wrap api-modal-table-wrap" style={{ marginTop: '10px' }}>
              <table>
                <thead>
                  <tr>
                    <th>ရွေး</th>
                    <th>Match</th>
                    <th>Market / Side</th>
                    <th>ထိုးငွေ (Ks)</th>
                    <th>မှတ်ချက် (Note)</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {drafts.map((d, idx) => {
                    const match = dayMatches.find(m => m.id === d.matchId);
                    return (
                      <tr key={d.id} className={d.uncertain ? 'ai-uncertain-row' : ''}>
                        <td>
                          <input
                            type="checkbox"
                            style={{ width: 'auto' }}
                            checked={d.selected}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, selected: e.target.checked } : item))}
                          />
                        </td>
                        <td>
                          <select
                            style={{ minWidth: '175px', padding: '5px', fontSize: '12px' }}
                            value={d.matchId}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, matchId: e.target.value } : item))}
                          >
                            {dayMatches.map(m => (
                              <option key={m.id} value={m.id}>{m.time} · {m.home} vs {m.away}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '4px' }}>
                            <select
                              style={{ width: '74px', padding: '5px', fontSize: '12px' }}
                              value={d.market}
                              onChange={e => {
                                const mkt = e.target.value === 'total' ? 'total' : 'body';
                                setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, market: mkt, selection: mkt === 'total' ? 'up' : 'home' } : item));
                              }}
                            >
                              <option value="body">BD</option>
                              <option value="total">O/U</option>
                            </select>
                            <select
                              style={{ width: '115px', padding: '5px', fontSize: '12px' }}
                              value={d.selection}
                              onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, selection: e.target.value as AiExtractedBetDraft['selection'] } : item))}
                            >
                              {d.market === 'body' ? (
                                <>
                                  <option value="home">{match?.home ?? 'Home'}</option>
                                  <option value="away">{match?.away ?? 'Away'}</option>
                                </>
                              ) : (
                                <>
                                  <option value="up">Over (Up)</option>
                                  <option value="down">Under (Down)</option>
                                </>
                              )}
                            </select>
                          </div>
                        </td>
                        <td>
                          <input
                            type="number"
                            min={1}
                            style={{ width: '95px', padding: '5px' }}
                            value={d.amount}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, amount: e.target.value } : item))}
                          />
                        </td>
                        <td>
                          <input
                            style={{ width: '120px', padding: '5px' }}
                            value={d.note}
                            onChange={e => setDrafts(curr => curr.map((item, i) => i === idx ? { ...item, note: e.target.value } : item))}
                          />
                        </td>
                        <td><small>{d.sourceText || '—'}</small></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="form-actions" style={{ marginTop: '10px' }}>
              <small className="muted" style={{ alignSelf: 'center', margin: 0 }}>
                {modelUsed} · စုစုပေါင်း: {money(drafts.filter(d => d.selected).reduce((n, d) => n + (Number(d.amount) || 0), 0))} Ks
              </small>
              <button type="button" className="secondary" onClick={() => setDrafts([])}>✕ ရှင်းမည်</button>
              <button type="button" disabled={busy} onClick={() => void handleCommit()}>
                {busy ? 'သိမ်းနေသည်…' : `✓ ရွေးထားသော Bet (${drafts.filter(d => d.selected).length} ခု) သိမ်းမည်`}
              </button>
            </div>
          </>
        )}
        {error && <div className="bulk-error" style={{ marginTop: '8px' }}>{error}</div>}
      </div>
    </div>
  );
}

/* ---------------- Flow C: AI Team Auto-Mapper Modal ---------------- */

export function AiAutoMapModal({
  open,
  onClose,
  activeDate,
  unlinkedMatches,
  loadFixturesForDates,
  hasOtherChannels,
  onApplySuggestions,
}: {
  open: boolean;
  onClose: () => void;
  activeDate: string;
  unlinkedMatches: Match[];
  loadFixturesForDates: () => Promise<ApiFixture[]>;
  hasOtherChannels: boolean;
  onApplySuggestions: (items: { match: Match; fixture: ApiFixture; reversed: boolean }[], applyAllChannels: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [applyAllChannels, setApplyAllChannels] = useState(true);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<(AiApiFixtureMatchSuggestion & { selected: boolean; match: Match; fixture: ApiFixture })[]>([]);
  const [modelUsed, setModelUsed] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setRows([]);
    if (!unlinkedMatches.length) return;
    let cancelled = false;
    (async () => {
      setBusy(true);
      try {
        const fixtures = await loadFixturesForDates();
        const res = await mapFixturesWithAi({ unlinkedMatches, fixtures });
        if (cancelled) return;
        const mapped = res.suggestions
          .map(s => {
            const match = unlinkedMatches.find(m => m.id === s.matchId);
            const fixture = fixtures.find(f => f.id === s.apiFixtureId);
            return match && fixture ? { ...s, selected: true, match, fixture } : null;
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        setRows(mapped);
        setModelUsed(res.modelUsed);
        if (!mapped.length) {
          setError('AI ဖြင့် ကိုက်ညီသော API Match မတွေ့ပါ။ Manual 🔗 API ချိတ် ဖြင့် ရွေးချယ်ပါ။');
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'AI Auto-Map မအောင်မြင်ပါ။');
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open]);

  if (!open) return null;

  const handleConfirm = async () => {
    const chosen = rows.filter(r => r.selected);
    if (!chosen.length) return setError('အတည်ပြုမည့် Match အနည်းဆုံး ၁ ပွဲ ရွေးပါ။');
    setBusy(true);
    try {
      await onApplySuggestions(chosen.map(c => ({ match: c.match, fixture: c.fixture, reversed: c.reversed })), applyAllChannels);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'API Link သိမ်းမရပါ။');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="confirm-modal api-fixture-modal" onClick={e => e.stopPropagation()}>
        <div className="match-exposure-head">
          <div>
            <p className="eyebrow">AI API TEAM AUTO-MAPPER · {activeDate}</p>
            <h3>🤖 မြန်မာအသင်းအမည် ↔ API Match တွဲဖက်ချိတ်ဆက်ရန်</h3>
          </div>
          <button type="button" className="secondary" onClick={onClose}>✕ ပိတ်မည်</button>
        </div>

        {hasOtherChannels && (
          <label className="check api-modal-sync-check">
            <input type="checkbox" checked={applyAllChannels} onChange={e => setApplyAllChannels(e.target.checked)} />
            တူညီသော Match ရှိသည့် Channel အားလုံးသို့ပါ API Link နှင့် Team mapping မှတ်သားမည်
          </label>
        )}

        {busy && rows.length === 0 ? (
          <div className="empty">🤖 Gemini ဖြင့် Unlinked {unlinkedMatches.length} ပွဲကို API Fixtures များနှင့် နှိုင်းယှဉ်နေသည်…</div>
        ) : (
          <div className="table-wrap api-modal-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ရွေး</th>
                  <th>Local Match</th>
                  <th>API Fixture</th>
                  <th>Side</th>
                  <th>AI မှတ်ချက်</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  <tr key={r.matchId}>
                    <td>
                      <input
                        type="checkbox"
                        style={{ width: 'auto' }}
                        checked={r.selected}
                        onChange={e => setRows(curr => curr.map((item, i) => i === idx ? { ...item, selected: e.target.checked } : item))}
                      />
                    </td>
                    <td><b>{r.match.home} vs {r.match.away}</b><small>{r.match.time}</small></td>
                    <td><b>{r.fixture.home} vs {r.fixture.away}</b><small>{r.fixture.league}</small></td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        style={{ margin: 0, padding: '4px 7px', fontSize: '11px' }}
                        onClick={() => setRows(curr => curr.map((item, i) => i === idx ? { ...item, reversed: !item.reversed } : item))}
                      >
                        {r.reversed ? '⇄ ဘယ်/ညာ ပြောင်း' : 'API အစဉ်အတိုင်း'}
                      </button>
                    </td>
                    <td><small>{r.reason} ({r.confidence})</small></td>
                  </tr>
                ))}
                {!busy && rows.length === 0 && (
                  <tr><td colSpan={5} className="empty">AI Auto-Map suggestion မရှိပါ။</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {error && <div className="bulk-error" style={{ marginTop: '8px' }}>{error}</div>}
        <div className="form-actions" style={{ marginTop: '10px' }}>
          <small className="muted" style={{ alignSelf: 'center', margin: 0 }}>{modelUsed ? `Model: ${modelUsed}` : ''}</small>
          <button type="button" className="secondary" onClick={onClose}>မလုပ်တော့ပါ</button>
          <button type="button" disabled={busy || rows.filter(r => r.selected).length === 0} onClick={() => void handleConfirm()}>
            ✓ ရွေးထားသော Link ({rows.filter(r => r.selected).length} ပွဲ) အတည်ပြုမည်
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Flow D: AI Custom PDF Report Builder Modal ---------------- */

const REPORT_EXAMPLE_PROMPTS = [
  { label: 'Channel WIN/LOSE/Net ×0.95', prompt: 'Channel တစ်ခုချင်းစီရဲ့ WIN, LOSE နဲ့ Net (×0.95) စုစုပေါင်းကို ဇယားကျစ်ကျစ်လျစ်လျစ် ထုတ်ပေးပါ' },
  { label: 'Group အလိုက် Subtotal + Detail', prompt: 'Channel အလိုက် Bet မှတ်တမ်းများကို Group စီပြီး Group တစ်ခုဆုံးတိုင်း Total Row နဲ့ Net × 0.95 ပါထည့်ပေးပါ' },
  { label: 'Match Side Exposure 4-Row', prompt: 'Match တစ်ပွဲချင်းစီရဲ့ ဘယ်/ညာ/G+/G- ထိုးငွေနဲ့ ပိုငွေ 4 row ဇယား ထုတ်ပေးပါ' },
  { label: '50,000+ Bets Note Summary', prompt: 'ထိုးငွေ 50,000 နှင့်အထက် မှတ်တမ်းများကို မှတ်ချက် (Note) အလိုက် စုစည်းပြီး ထိုးငွေများရာမှ ငယ်ရာစီပေးပါ' },
];

export function AiCustomReportModal({
  open,
  onClose,
  store,
  settlements,
  activeDate,
  defaultView,
  defaultMultiplier,
  channels,
  presets,
  onSavePreset,
  onDeletePreset,
  onExportPdf,
}: {
  open: boolean;
  onClose: () => void;
  store: Store;
  settlements: Settlement[];
  activeDate: string;
  defaultView: ViewMode;
  defaultMultiplier: number;
  channels: Channel[];
  presets: SavedAiReportPreset[];
  onSavePreset: (preset: SavedAiReportPreset) => Promise<void>;
  onDeletePreset: (id: string) => Promise<void>;
  onExportPdf: (title: string, html: string) => Promise<void>;
}) {
  const [prompt, setPrompt] = useState('');
  const [spec, setSpec] = useState<AiReportSpec | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modelUsed, setModelUsed] = useState('');

  if (!open) return null;

  const matchLabels = [...new Set(settlements.filter(s => s.bet.date === activeDate).map(s => `${s.match.home} vs ${s.match.away}`))];

  const generateQuery = async (overridePrompt?: string) => {
    const q = (overridePrompt ?? prompt).trim();
    if (!q) return setError('လိုချင်သော PDF Table ပုံစံကို ရေးထည့်ပါ။');
    if (overridePrompt) setPrompt(overridePrompt);
    setBusy(true);
    setError('');
    try {
      const res = await generateReportSpecWithAi({
        prompt: q,
        activeDate,
        defaultView,
        defaultMultiplier,
        channels,
        matchLabels,
      });
      setSpec(res.spec);
      setModelUsed(res.modelUsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI Report Query ထုတ်၍မရပါ။');
    } finally {
      setBusy(false);
    }
  };

  const executed = spec ? executeAiReportSpec(spec, { settlements, store, activeDate }) : null;

  return (
    <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="confirm-modal api-fixture-modal" onClick={e => e.stopPropagation()}>
        <div className="match-exposure-head">
          <div>
            <p className="eyebrow">AI CUSTOM PDF REPORT BUILDER</p>
            <h3>🤖 လိုချင်သော Table ပုံစံအတိုင်း PDF ထုတ်ရန်</h3>
          </div>
          <button type="button" className="secondary" onClick={onClose}>✕ ပိတ်မည်</button>
        </div>

        <p className="muted" style={{ marginBottom: '8px' }}>
          AI သည် Report Query Structure ကိုသာ ထုတ်ပေးပြီး ငွေကြေးတွက်ချက်မှုအားလုံးကို Software Engine မှ ၁၀၀% တိကျစွာ တွက်ချက်ပေးပါသည်။
        </p>

        <div className="ai-preset-chips">
          {REPORT_EXAMPLE_PROMPTS.map(ex => (
            <button key={ex.label} type="button" className="stake-chip" onClick={() => void generateQuery(ex.prompt)}>
              ✨ {ex.label}
            </button>
          ))}
        </div>

        {presets.length > 0 && (
          <div className="ai-saved-presets">
            <small>Saved Presets (AI ထပ်မခေါ်ဘဲ တန်းသုံးနိုင်):</small>
            <div>
              {presets.map(p => (
                <span className="ai-preset-pill" key={p.id}>
                  <button type="button" className="link" onClick={() => { setSpec(p.spec); setPrompt(p.prompt); setModelUsed('Saved Preset'); }}>
                    📄 {p.name}
                  </button>
                  <button type="button" className="link danger" onClick={() => void onDeletePreset(p.id)}>×</button>
                </span>
              ))}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: '8px', marginTop: '8px', alignItems: 'flex-start' }}>
          <textarea
            rows={2}
            style={{ flex: 1 }}
            value={prompt}
            onChange={e => { setPrompt(e.target.value); setError(''); }}
            placeholder="ဥပမာ: Channel အားလုံးရဲ့ 50,000 အထက် Bet တွေကို Group စီပြီး Net × 0.95 နဲ့ ထုတ်ပေး..."
          />
          <button type="button" disabled={busy} style={{ margin: 0, whiteSpace: 'nowrap' }} onClick={() => void generateQuery()}>
            {busy ? 'Generating…' : '🤖 Query ထုတ်မည်'}
          </button>
        </div>

        {error && <div className="bulk-error" style={{ marginTop: '8px' }}>{error}</div>}

        {spec && executed && (
          <div className="ai-report-preview-box">
            <div className="ai-report-tweaker">
              <input
                value={spec.title}
                onChange={e => setSpec({ ...spec, title: e.target.value })}
                aria-label="Report title"
              />
              <select
                value={spec.view}
                onChange={e => setSpec({ ...spec, view: e.target.value as ViewMode })}
              >
                <option value="dai">ဒိုင် View</option>
                <option value="player">Player View</option>
              </select>
              <select
                value={spec.dateScope}
                onChange={e => setSpec({ ...spec, dateScope: e.target.value as AiReportSpec['dateScope'] })}
              >
                <option value="active_day">{activeDate}</option>
                <option value="all_dates">All Dates</option>
              </select>
              <input
                type="number"
                step="0.01"
                style={{ width: '78px' }}
                value={spec.multiplier}
                onChange={e => setSpec({ ...spec, multiplier: Number(e.target.value) || 1 })}
                title="Multiplier"
              />
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" checked={spec.showSubtotals} onChange={e => setSpec({ ...spec, showSubtotals: e.target.checked })} />
                Subtotals
              </label>
            </div>

            <small className="muted" style={{ display: 'block', margin: '6px 0' }}>
              <b>{executed.title}</b> · {executed.subtitle} · {executed.dataCount} records ({modelUsed})
            </small>

            <div className="table-wrap api-modal-table-wrap" style={{ maxHeight: '300px' }}>
              <table>
                <thead>
                  <tr>
                    {executed.headers.map((h, i) => (
                      <th key={`${h.key}-${i}`} style={{ textAlign: h.key === 'stake' || h.key === 'win' || h.key === 'lose' || h.key === 'net' || h.key === 'com' || h.key === 'diff' || h.key === 'count' ? 'right' : 'left' }}>
                        {h.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {executed.rows.length === 0 ? (
                    <tr><td colSpan={executed.headers.length} className="empty">ကိုက်ညီသော စာရင်းမရှိပါ။</td></tr>
                  ) : (
                    executed.rows.map((r, rIdx) => (
                      <tr
                        key={rIdx}
                        className={r.kind === 'grand_total' ? 'table-total-row' : r.kind === 'subtotal' ? 'analytics-group-total-row' : ''}
                      >
                        {r.cells.map((c, cIdx) => (
                          <td
                            key={cIdx}
                            className={c.tone === 'positive' ? 'win' : c.tone === 'negative' ? 'loss' : ''}
                            style={{ textAlign: c.align ?? 'left', fontWeight: c.bold ? 700 : undefined }}
                          >
                            {c.text}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="form-actions" style={{ marginTop: '10px' }}>
              <button
                type="button"
                className="secondary"
                onClick={() => void onSavePreset({
                  id: crypto.randomUUID(),
                  name: spec.title.slice(0, 32),
                  prompt,
                  spec,
                  createdAt: new Date().toISOString(),
                })}
              >
                💾 Preset သိမ်းမည်
              </button>
              <button
                type="button"
                disabled={executed.rows.length === 0}
                onClick={() => void onExportPdf(`ai-${spec.title.replace(/\s+/g, '-')}-${activeDate}`, buildAiReportPdfHtml(executed))}
              >
                📄 Mobile PDF ထုတ်မည်
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
