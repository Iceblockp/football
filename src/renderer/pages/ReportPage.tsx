import { useMemo, useState } from 'react';
import { BookmakerSettings, Channel, Settlement, Store } from '../../shared/models';
import { channelName, escapeHtml, money, viewResult } from '../../shared/reportUtils';
import { adjustmentRate, channelFileName, computeReportTotals, exportRuleLabel, selectionLabel, sortSettlements } from '../utils/betting';
import { LedgerTable, SummaryPanel } from '../components/LedgerComponents';

interface ReportPageProps {
  store: Store;
  activeBookmaker: string;
  activeChannel: Channel | undefined;
  activeDate: string;
  activeCommission: BookmakerSettings;
  daySettlements: Settlement[];
  flash: (message: string) => void;
}

export function ReportPage({
  store,
  activeBookmaker,
  activeChannel,
  activeDate,
  activeCommission,
  daySettlements,
  flash,
}: ReportPageProps) {
  const [reportSortMode, setReportSortMode] = useState<'latest' | 'ledger'>('latest');

  const reportSettlements = useMemo(
    () => sortSettlements(daySettlements, reportSortMode),
    [daySettlements, reportSortMode],
  );
  const reportTotals = useMemo(
    () => computeReportTotals(daySettlements, activeCommission, store.settings.view),
    [daySettlements, activeCommission, store.settings.view],
  );
  const { betAmount: totalBetAmount, grossWin, grossLoss, winCom, loseCom, netWin, netLoss, columnTotal, commissionEffect, total, commissionRate } = reportTotals;

  const reportSummaryRows = (): [string, string][] => {
    const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '-' : ''}${money(value)}`;
    return [
      ['WIN gross', signed(grossWin)],
      ['WIN Com', signed(winCom)],
      ['WIN final', signed(netWin)],
      ['LOSE gross', signed(grossLoss)],
      ['LOSE Com', signed(loseCom)],
      ['LOSE final', signed(netLoss)],
      ...(commissionRate ? [[`Turnover Com (${commissionRate}%)`, signed(commissionEffect)] as [string, string]] : []),
      ['TOTAL', signed(total)],
    ];
  };

  const reportRows = () => {
    const exportSettlements = sortSettlements(daySettlements, 'ledger');
    const details = exportSettlements.map((s, i) => {
      const result = viewResult(s, activeCommission, store.settings.view);
      return [
        String(i + 1),
        `${s.match.home} vs ${s.match.away}`,
        exportRuleLabel(s),
        selectionLabel(s),
        money(s.bet.amount),
        s.match.postponed ? 'P:P' : s.match.homeScore === null ? '' : `${s.match.homeScore}:${s.match.awayScore}`,
        result.gross > 0 ? String(s.band.rate) : '',
        result.gross < 0 ? String(s.band.rate) : '',
        result.gross > 0 ? money(result.gross) : '',
        result.gross < 0 ? `-${money(result.gross)}` : '',
        result.adjustment ? `${result.adjustment < 0 ? '-' : '+'}${money(result.adjustment)} (${adjustmentRate(result)}%)` : '',
        result.final ? `${result.final < 0 ? '-' : ''}${money(result.final)}` : '',
        s.label === 'Pending' ? 'Pending' : s.band.outcome === 'refund' ? 'Refund' : result.finalLabel,
      ];
    });
    return [
      ['No.', 'Match', 'Rule', 'ရွေးချယ်မှု', 'လောင်းငွေ', 'Result', '% (+)', '% (-)', 'WIN', 'LOSE', 'Com', 'Final', 'Status'],
      ...details,
      ['TOTAL', '', '', '', money(totalBetAmount), '', '', '', money(grossWin), `-${money(grossLoss)}`, `WIN ${winCom < 0 ? '-' : '+'}${money(winCom)} | LOSE ${loseCom < 0 ? '-' : '+'}${money(loseCom)}`, `${columnTotal < 0 ? '-' : ''}${money(columnTotal)}`, 'Final column total'],
    ];
  };

  const csvRows = () => [...reportRows(), [], ['Summary', 'Value'], ...reportSummaryRows()];

  const pdfCell = (value: string, column: number) => {
    const safe = escapeHtml(value);
    const positive = (column === 8 && Boolean(value)) || (column === 10 && value.startsWith('+')) || (column === 11 && Boolean(value) && !value.startsWith('-'));
    const negative = (column === 9 && Boolean(value)) || (column === 10 && value.startsWith('-')) || (column === 11 && value.startsWith('-'));
    return `<td class="${positive ? 'positive' : negative ? 'negative' : ''}">${safe}</td>`;
  };

  const exportPdf = async () => {
    const rows = reportRows();
    const summary = reportSummaryRows();
    const title = `${channelName(store, activeBookmaker)} · ${store.settings.view === 'dai' ? 'Dai View' : 'Player View'}`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;padding:22px;color:#13261a}h1{font-size:20px}h2{font-size:14px;margin:18px 0 6px}table{width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #8da393;padding:5px;text-align:left}th{background:#d6e7b0}.summary{width:320px}.summary td:last-child{text-align:right}.positive{color:#137645;font-weight:bold}.negative{color:#b23b36;font-weight:bold}.legend{font-size:10px;color:#5e715f}</style></head><body><h1>Football Bet POS — ${escapeHtml(title)} (${activeDate})</h1><table><thead><tr>${rows[0].map(x => `<th>${escapeHtml(x)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map(r => `<tr>${r.map((x, index) => pdfCell(x, index)).join('')}</tr>`).join('')}</tbody></table><h2>Summary</h2><table class="summary"><thead><tr><th>Summary</th><th>Value</th></tr></thead><tbody>${summary.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td class="${value.startsWith('+') ? 'positive' : value.startsWith('-') ? 'negative' : ''}">${escapeHtml(value)}</td></tr>`).join('')}</tbody></table><p class="legend">↔ = BD မူရင်းအခြေခံ rule သည် ညာအသင်းဘက်ဖြစ်သည်။</p></body></html>`;
    if (await window.footballPos.data.exportPdf(`football-settlement-${channelFileName(store, activeBookmaker)}-${activeDate}`, html)) {
      flash('PDF export ပြီးပါပြီ။');
    }
  };

  return (
    <section className="card report">
      <div className="report-head">
        <div>
          <p className="eyebrow">{(activeChannel?.name ?? activeBookmaker).toUpperCase()} DAILY SETTLEMENT · {store.settings.view === 'dai' ? 'ဒိုင် View' : 'Player View'}</p>
          <h2>{activeDate} စာရင်း</h2>
        </div>
        <div>
          <button
            className="secondary"
            onClick={async () => {
              if (await window.footballPos.data.exportCsv(csvRows())) flash('Excel CSV export ပြီးပါပြီ။');
            }}
          >
            Excel CSV ထုတ်
          </button>
          <button onClick={() => void exportPdf()}>PDF ထုတ်</button>
        </div>
      </div>
      <LedgerTable
        rows={reportSettlements}
        settings={activeCommission}
        view={store.settings.view}
        totals={reportTotals}
        sortable
        sortMode={reportSortMode}
        onSortModeChange={setReportSortMode}
      />
      <SummaryPanel totals={reportTotals} />
    </section>
  );
}
