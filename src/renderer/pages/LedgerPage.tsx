import { useCallback, useEffect, useState } from 'react';
import type {
  Bet,
  Bookmaker,
  BookmakerSettings,
  Channel,
  Market,
  Match,
  Rule,
  Selection,
  Settlement,
  Store,
  Team,
} from '../../shared/models';
import { money } from '../../shared/reportUtils';
import { AiBetImportModal } from '../ai/AiModals';
import type { AiExtractedBetDraft } from '../ai/geminiHelpers';
import { LedgerTable, QuickBetBox } from '../components/LedgerComponents';
import {
  bodyBaseSide,
  parseQuickEntry,
  ruleBaseLabel,
  sortBets,
  uid,
  type QuickRequest,
} from '../utils/betting';

interface LedgerPageProps {
  store: Store;
  activeBookmaker: Bookmaker;
  activeChannel: Channel | undefined;
  activeDate: string;
  activeCommission: BookmakerSettings;
  matches: Match[];
  dayMatches: Match[];
  bets: Bet[];
  dayBets: Bet[];
  daySettlements: Settlement[];
  teams: Team[];
  save: (next: Store) => Promise<void>;
  flash: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  speakBetConfirmation: (match: Match, rule: Rule, selection: Selection, amount: number, quickEntryTeam?: string) => Promise<void>;
}

interface BetFormDraft {
  matchId: string;
  ruleId: string;
  selection: Selection;
  note: string;
  amount: string;
  lateReceivedAt: string;
  lateReason: string;
}

const emptyBetDraft = (): BetFormDraft => ({
  matchId: '',
  ruleId: '',
  selection: 'home',
  note: '',
  amount: '',
  lateReceivedAt: '',
  lateReason: '',
});

export function LedgerPage({
  store,
  activeBookmaker,
  activeChannel,
  activeDate,
  activeCommission,
  matches,
  dayMatches,
  bets,
  dayBets,
  daySettlements,
  teams,
  save,
  flash,
  askConfirm,
  speakBetConfirmation,
}: LedgerPageProps) {
  const [betForm, setBetForm] = useState<BetFormDraft>(emptyBetDraft);
  const [editBetDraft, setEditBetDraft] = useState<(BetFormDraft & { betId: string }) | null>(null);
  const [editMatchSearch, setEditMatchSearch] = useState('');
  const [insertAfterBetId, setInsertAfterBetId] = useState<string | null>(null);
  const [matchSearch, setMatchSearch] = useState('');
  const [quickEntryMode, setQuickEntryMode] = useState<'bet' | 'manual'>('bet');
  const [quickCandidates, setQuickCandidates] = useState<{ request: QuickRequest; matches: Match[] } | null>(null);
  const [aiBetModalOpen, setAiBetModalOpen] = useState(false);

  const resetBetForm = useCallback(() => {
    setInsertAfterBetId(null);
    setBetForm(emptyBetDraft());
  }, []);

  useEffect(() => {
    resetBetForm();
    setEditBetDraft(null);
    setEditMatchSearch('');
    setQuickCandidates(null);
  }, [activeBookmaker, activeDate, resetBetForm]);

  useEffect(() => {
    const match = dayMatches.find(item => item.id === betForm.matchId);
    const active = match?.rules.find(rule => rule.status !== 'closed');
    if (match && active && !match.rules.some(rule => rule.id === betForm.ruleId)) {
      setBetForm(current => ({
        ...current,
        ruleId: active.id,
        selection: active.market === 'total' ? 'up' : bodyBaseSide(active),
      }));
    }
  }, [betForm.matchId, betForm.ruleId, dayMatches]);

  const persistBetEntry = async (draft: BetFormDraft, existingBetId?: string): Promise<boolean> => {
    const previousBet = existingBetId ? bets.find(bet => bet.id === existingBetId) : undefined;
    const targetMatch = dayMatches.find(x => x.id === draft.matchId) ?? matches.find(x => x.id === draft.matchId);
    const targetRule = targetMatch?.rules.find(x => x.id === draft.ruleId)
      ?? (previousBet?.ruleId === draft.ruleId ? previousBet.ruleSnapshot : undefined);
    if (!targetMatch || !targetRule || Number(draft.amount) <= 0) {
      flash('Match, rule နှင့် လောင်းငွေကိုရွေးပါ။');
      return false;
    }
    let lateEntry = false;
    let lateReason = '';
    let placedAt = previousBet?.placedAt || new Date().toISOString();
    if (targetRule.status === 'closed') {
      if (!draft.lateReceivedAt) {
        flash('Late entry အတွက် လက်ခံရရှိချိန် (Received time) ထည့်ပါ။');
        return false;
      }
      const received = new Date(draft.lateReceivedAt);
      if (Number.isNaN(received.valueOf()) || (targetRule.closedAt && received > new Date(targetRule.closedAt))) {
        flash('Received time သည် rule ပိတ်ချိန်မတိုင်မီ ဖြစ်ရမည်။');
        return false;
      }
      if (!draft.lateReason.trim()) {
        flash('Late entry ဖြစ်ရသည့် အကြောင်းရင်း ထည့်ပါ။');
        return false;
      }
      lateEntry = true;
      lateReason = draft.lateReason.trim();
      placedAt = received.toISOString();
    }
    const isEditing = Boolean(existingBetId);
    const existingDayBets = sortBets(bets.filter(bet => bet.date === targetMatch.date && bet.bookmaker === targetMatch.bookmaker && bet.id !== existingBetId));
    const insertAt = !isEditing && insertAfterBetId
      ? Math.max(0, existingDayBets.findIndex(bet => bet.id === insertAfterBetId) + 1)
      : existingDayBets.length;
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
    const reorderedDayBets = isEditing
      ? []
      : existingDayBets.map((bet, index) => ({ ...bet, sortOrder: index >= insertAt ? index + 1 : index }));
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

  const commitAiBets = async (drafts: AiExtractedBetDraft[], nextHints: NonNullable<Store['settings']['aiBetHints']>) => {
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

  const saveQuickBet = async (request: QuickRequest, match: Match) => {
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
    const bet: Bet = {
      id: uid(),
      date: activeDate,
      bookmaker: activeBookmaker,
      matchId: match.id,
      ruleId: rule.id,
      selection,
      note: '',
      amount: request.amount,
      sortOrder: insertAt,
      ruleSnapshot: structuredClone(rule),
      placedAt: new Date().toISOString(),
      lateEntry: false,
      lateReason: '',
    };
    const saving = save({ ...store, bets: [...bets.filter(item => item.date !== activeDate || item.bookmaker !== activeBookmaker), ...shifted, bet] });
    void speakBetConfirmation(match, rule, selection, request.amount, request.team.name);
    setQuickCandidates(null);
    setInsertAfterBetId(null);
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

  const handleLedgerInsertAfter = useCallback((s: Settlement) => {
    resetBetForm();
    setInsertAfterBetId(s.bet.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    flash(`No. ${daySettlements.findIndex(row => row.bet.id === s.bet.id) + 1} နောက်တွင် record အသစ်ထည့်ပါမည်။`);
  }, [daySettlements, flash, resetBetForm]);

  const handleEditBet = useCallback((s: Settlement) => {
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
  }, []);

  const handleDeleteBet = useCallback(async (s: Settlement) => {
    if (!await askConfirm(`ထိုးငွေ ${money(s.bet.amount)} Ks record ကိုဖျက်မလား?`)) return;
    const remainingDay = sortBets(bets.filter(x => x.date === s.bet.date && x.bookmaker === s.bet.bookmaker && x.id !== s.bet.id))
      .map((bet, index) => ({ ...bet, sortOrder: index }));
    await save({ ...store, bets: [...bets.filter(x => x.date !== s.bet.date || x.bookmaker !== s.bet.bookmaker), ...remainingDay] });
    if (editBetDraft?.betId === s.bet.id) {
      setEditBetDraft(null);
      setEditMatchSearch('');
    }
    if (insertAfterBetId === s.bet.id) setInsertAfterBetId(null);
    flash('လောင်းမှတ်တမ်း ဖျက်ပြီးပါပြီ။');
  }, [askConfirm, bets, editBetDraft?.betId, flash, insertAfterBetId, save, store]);

  const renderBetFields = (
    draft: BetFormDraft,
    updateDraft: (patch: Partial<BetFormDraft>) => void,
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

  return (
    <>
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
              {insertAfterBetId && (
                <div className="late-entry-box">
                  <b>↳ ရွေးထားသော record ၏နောက်တွင် ထည့်မည်</b>
                  <button type="button" className="link" style={{ float: 'right' }} onClick={() => setInsertAfterBetId(null)}>မထည့်တော့ပါ</button>
                  <small style={{ display: 'block', marginTop: '3px' }}>သိမ်းပြီးလျှင် နောက်က No. များ အလိုအလျောက်ရွှေ့မည်။</small>
                </div>
              )}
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
          <LedgerTable
            rows={daySettlements}
            settings={activeCommission}
            view={store.settings.view}
            onInsertAfter={handleLedgerInsertAfter}
            onEditBet={handleEditBet}
            onDeleteBet={handleDeleteBet}
            sortable
          />
        </article>
      </section>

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
    </>
  );
}
