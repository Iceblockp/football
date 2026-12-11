import { Fragment, useEffect, useMemo, useState } from 'react';
import { Channel, Match, SavedAiReportPreset, Settlement, Store, ViewMode } from '../../shared/models';
import { channelName, escapeHtml, getChannelSettings, marketLabel, money, viewResult } from '../../shared/reportUtils';
import { buildMatchKeyResolver, computeReportTotals, mergeReportTotals, today } from '../utils/betting';
import { AiCustomReportModal } from '../ai/AiModals';

interface AnalyticsPageProps {
  store: Store;
  activeDate: string;
  channels: Channel[];
  enabledChannels: Channel[];
  matches: Match[];
  settlements: Settlement[];
  save: (next: Store) => Promise<void>;
  flash: (message: string) => void;
}

export function AnalyticsPage({
  store,
  activeDate,
  channels,
  enabledChannels,
  matches,
  settlements,
  save,
  flash,
}: AnalyticsPageProps) {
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
  const [analyticsMultiplier, setAnalyticsMultiplier] = useState<string>(
    () => store.settings.analyticsMultiplier || '1',
  );
  const [analyticsMatchView, setAnalyticsMatchView] = useState<'summary' | 'exposure'>('summary');
  const [aiReportModalOpen, setAiReportModalOpen] = useState(false);

  useEffect(() => {
    if (store.settings.analyticsMultiplier !== undefined) {
      setAnalyticsMultiplier(store.settings.analyticsMultiplier || '1');
    }
  }, [store.settings.analyticsMultiplier]);

  const effectiveAnalyticsView = analyticsView ?? store.settings.view;

  const saveAiReportPreset = async (preset: SavedAiReportPreset) => {
    const prev = store.settings.aiReportPresets ?? [];
    const next = [preset, ...prev.filter(p => p.id !== preset.id)].slice(0, 20);
    await save({ ...store, settings: { ...store.settings, aiReportPresets: next } });
    flash(`Preset “${preset.name}” သိမ်းပြီးပါပြီ။`);
  };

  const deleteAiReportPreset = async (id: string) => {
    const next = (store.settings.aiReportPresets ?? []).filter(p => p.id !== id);
    await save({ ...store, settings: { ...store.settings, aiReportPresets: next } });
  };

  const analyticsData = useMemo(() => {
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
  }, [store, matches, settlements, channels, enabledChannels, analyticsChannelFilter, analyticsDateMode, analyticsFrom, analyticsTo, activeDate, analyticsMatchKey, effectiveAnalyticsView]);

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

  const detailRow = analyticsDetailMatchKey ? matchRows.find(r => r.key === analyticsDetailMatchKey) : null;

  return (
    <>
      <section className="analytics-page">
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
      </section>

      {detailRow && (() => {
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
        return (
          <div className="confirm-overlay" role="dialog" aria-modal="true" onClick={() => setAnalyticsDetailMatchKey(null)}>
            <div className="confirm-modal match-exposure-modal" onClick={e => e.stopPropagation()}>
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
            </div>
          </div>
        );
      })()}

      <AiCustomReportModal
        open={aiReportModalOpen}
        onClose={() => setAiReportModalOpen(false)}
        store={store}
        settlements={settlements}
        activeDate={activeDate}
        defaultView={effectiveAnalyticsView}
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
    </>
  );
}
