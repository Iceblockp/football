import { memo, useMemo, useState } from 'react';
import type { BookmakerSettings, Match, Settlement, Team, ViewMode } from '../../shared/models';
import { money, viewResult } from '../../shared/reportUtils';
import {
  adjustmentRate,
  baseRuleReference,
  isOppositeSelection,
  selectionLabel,
  sourceRuleLabel,
  usedRuleLabel,
  type QuickRequest,
  type ReportTotals,
} from '../utils/betting';

export function SummaryPanel({ totals }: { totals: ReportTotals }) {
  const rows: [string, number][] = [
    ['WIN gross', totals.grossWin],
    ['WIN Com', totals.winCom],
    ['WIN final', totals.netWin],
    ['LOSE gross', totals.grossLoss],
    ['LOSE Com', totals.loseCom],
    ['LOSE final', totals.netLoss],
    ...(totals.commissionRate ? [[`${totals.commissionLabel} (${totals.commissionRate}%)`, totals.commissionEffect] as [string, number]] : []),
    ['TOTAL', totals.total],
  ];
  return (
    <div className="summary-panel">
      <b>Summary</b>
      <table>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <td>{label}</td>
              <td className={value > 0 ? 'win' : value < 0 ? 'loss' : ''}>
                {value > 0 ? '+' : value < 0 ? '-' : ''}{money(value)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const QuickBetBox = memo(function QuickBetBox({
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

export const LedgerTable = memo(function LedgerTable({
  rows,
  settings,
  view,
  totals,
  onInsertAfter,
  onEditBet,
  onDeleteBet,
  sortable = false,
  sortMode: controlledSortMode,
  onSortModeChange,
}: {
  rows: Settlement[];
  settings: BookmakerSettings;
  view: ViewMode;
  totals?: ReportTotals;
  onInsertAfter?: (settlement: Settlement) => void;
  onEditBet?: (settlement: Settlement) => void;
  onDeleteBet?: (settlement: Settlement) => void;
  sortable?: boolean;
  sortMode?: 'latest' | 'ledger';
  onSortModeChange?: (mode: 'latest' | 'ledger') => void;
}) {
  const [filterText, setFilterText] = useState('');
  const [localSortMode, setLocalSortMode] = useState<'latest' | 'ledger'>('latest');
  const [expandedBaseBetIds, setExpandedBaseBetIds] = useState<Set<string>>(() => new Set());
  const sortMode = controlledSortMode ?? localSortMode;
  const editable = !(window as Window & { footballPosReportMode?: boolean }).footballPosReportMode;
  const rowNumberByBetId = useMemo(() => new Map(rows.map((r, i) => [r.bet.id, i + 1])), [rows]);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      s =>
        s.bet.note.toLowerCase().includes(q) ||
        s.match.home.toLowerCase().includes(q) ||
        s.match.away.toLowerCase().includes(q) ||
        s.rule.code.toLowerCase().includes(q) ||
        selectionLabel(s).toLowerCase().includes(q) ||
        s.label.toLowerCase().includes(q),
    );
  }, [rows, filterText]);

  const displayRows = useMemo(
    () =>
      sortMode === 'latest'
        ? [...filtered].sort(
            (a, b) => (b.bet.placedAt ?? '').localeCompare(a.bet.placedAt ?? '') || b.bet.id.localeCompare(a.bet.id),
          )
        : filtered,
    [filtered, sortMode],
  );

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
        {sortable && (
          <select
            className="ledger-sort"
            value={sortMode}
            onChange={e => {
              const next = e.target.value as 'latest' | 'ledger';
              onSortModeChange ? onSortModeChange(next) : setLocalSortMode(next);
            }}
          >
            <option value="latest">နောက်ဆုံးသွင်းထားတာ အပေါ်</option>
            <option value="ledger">No. အစဉ်အတိုင်း</option>
          </select>
        )}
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
            displayRows.map(s => {
              const result = viewResult(s, settings, view);
              const comRate = adjustmentRate(result);
              const hasBaseReference = isOppositeSelection(s.bet, s.rule);
              const baseExpanded = expandedBaseBetIds.has(s.bet.id);
              return (
                <tr key={s.bet.id}>
                  <td>{rowNumberByBetId.get(s.bet.id) ?? 0}</td>
                  <td>{s.bet.note || '—'}</td>
                  <td>
                    <b>{s.match.home}</b> vs <b>{s.match.away}</b>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '5px', alignItems: 'center' }}>
                      <span style={{ background: '#edf5e8', color: '#164e2d', border: '1px solid #c9dec2', borderRadius: '4px', padding: '2px 5px', fontSize: '11px', fontWeight: 700 }}>
                        {selectionLabel(s)}
                      </span>
                      <span style={{ background: '#f4f6f2', color: '#34513b', border: '1px solid #d9e2d5', borderRadius: '4px', padding: '2px 5px', fontSize: '11px', fontWeight: 700 }}>
                        {usedRuleLabel(s)}
                      </span>
                      {hasBaseReference && (
                        <button
                          type="button"
                          title={`ဒိုင်မူရင်း: ${sourceRuleLabel(s)}`}
                          onClick={() =>
                            setExpandedBaseBetIds(current => {
                              const next = new Set(current);
                              baseExpanded ? next.delete(s.bet.id) : next.add(s.bet.id);
                              return next;
                            })
                          }
                          style={{ background: '#fff8e8', color: '#75551e', border: '1px solid #e6c46e', borderRadius: '4px', padding: '2px 5px', fontSize: '11px', margin: 0 }}
                        >
                          Base {baseExpanded ? '▾' : '▸'}
                        </button>
                      )}
                    </div>
                    {hasBaseReference && baseExpanded && <small style={{ color: '#75551e' }}>Base: {baseRuleReference(s)}</small>}
                  </td>
                  <td>{money(s.bet.amount)}</td>
                  <td>{s.match.postponed ? 'P:P' : s.match.homeScore === null ? '—' : `${s.match.homeScore}:${s.match.awayScore}`}</td>
                  <td>{result.gross > 0 ? s.band.rate : ''}</td>
                  <td>{result.gross < 0 ? s.band.rate : ''}</td>
                  <td className={result.gross > 0 ? 'win' : ''} style={result.gross > 0 ? { color: '#137645', fontWeight: 700 } : undefined}>
                    {result.gross > 0 ? money(result.gross) : ''}
                  </td>
                  <td className={result.gross < 0 ? 'loss' : ''} style={result.gross < 0 ? { color: '#b23b36', fontWeight: 700 } : undefined}>
                    {result.gross < 0 ? `-${money(result.gross)}` : ''}
                  </td>
                  <td className={result.adjustment > 0 ? 'win' : result.adjustment < 0 ? 'loss' : ''}>
                    {result.adjustment ? <>{result.adjustment > 0 ? '+' : '-'}{money(result.adjustment)} <small>({comRate}%)</small></> : ''}
                  </td>
                  <td className={result.final > 0 ? 'win' : result.final < 0 ? 'loss' : ''}>
                    {result.final ? `${result.final < 0 ? '-' : ''}${money(result.final)}` : '—'}
                  </td>
                  <td>{s.label === 'Pending' ? 'Pending' : s.band.outcome === 'refund' ? 'Refund' : result.finalLabel}</td>
                  {editable && (
                    <td>
                      {onInsertAfter && (
                        <button className="table-action" title="ဤ record ၏နောက်တွင် အသစ်ထည့်ရန်" onClick={() => onInsertAfter(s)}>
                          အောက်ထည့်
                        </button>
                      )}
                      {onEditBet && <button className="table-action" onClick={() => onEditBet(s)}>ပြင်</button>}
                      {onDeleteBet && <button className="table-action delete" onClick={() => void onDeleteBet(s)}>ဖျက်</button>}
                    </td>
                  )}
                </tr>
              );
            })
          )}
        </tbody>
        {totals && (
          <tfoot>
            <tr className="table-total-row">
              <td colSpan={3}>TOTAL</td>
              <td>{money(totals.betAmount)}</td>
              <td colSpan={3} />
              <td className="win">{money(totals.grossWin)}</td>
              <td className="loss">-{money(totals.grossLoss)}</td>
              <td className="com-total">
                <span className={totals.winCom < 0 ? 'loss' : 'win'}>WIN {totals.winCom < 0 ? '-' : '+'}{money(totals.winCom)}</span>
                <span className={totals.loseCom < 0 ? 'loss' : 'win'}>LOSE {totals.loseCom < 0 ? '-' : '+'}{money(totals.loseCom)}</span>
              </td>
              <td className={totals.columnTotal > 0 ? 'win' : totals.columnTotal < 0 ? 'loss' : ''}>
                {totals.columnTotal < 0 ? '-' : ''}{money(totals.columnTotal)}
              </td>
              <td>Final column total</td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
});
