import type {
  AiReportColumnKey,
  AiReportColumnSpec,
  AiReportSpec,
  Settlement,
  Store,
} from '../../shared/models';
import {
  analyticsBetLabel,
  channelName,
  escapeHtml,
  getChannelSettings,
  marketLabel,
  money,
  viewResult,
} from '../../shared/reportUtils';

export interface RenderedReportCell {
  text: string;
  align?: 'left' | 'right';
  tone?: 'positive' | 'negative';
  bold?: boolean;
}

export interface RenderedReportRow {
  kind: 'data' | 'subtotal' | 'grand_total';
  groupStart?: boolean;
  cells: RenderedReportCell[];
}

export interface ExecutedAiReport {
  title: string;
  subtitle: string;
  headers: AiReportColumnSpec[];
  rows: RenderedReportRow[];
  dataCount: number;
}

const NUMERIC_COLUMNS = new Set<AiReportColumnKey>(['stake', 'win', 'lose', 'com', 'net', 'diff', 'count']);

const signedMoney = (n: number) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${money(n)}`;

const formatCell = (
  text: string,
  key: AiReportColumnKey,
  tone?: 'positive' | 'negative',
  bold = false,
): RenderedReportCell => ({
  text,
  align: NUMERIC_COLUMNS.has(key) ? 'right' : 'left',
  tone,
  bold,
});

function filterSettlements(
  settlements: Settlement[],
  store: Store,
  spec: AiReportSpec,
  activeDate: string,
): Settlement[] {
  const chFilter = (spec.filters.channelNames ?? []).map(s => s.toLowerCase());
  const matchQ = (spec.filters.matchQuery ?? '').toLowerCase();
  const noteQ = (spec.filters.noteQuery ?? '').toLowerCase();

  return settlements.filter(s => {
    if (spec.dateScope === 'active_day' && s.bet.date !== activeDate) return false;
    if (spec.dateScope === 'date_range') {
      const from = spec.dateFrom || activeDate;
      const to = spec.dateTo || activeDate;
      const lo = from <= to ? from : to;
      const hi = from <= to ? to : from;
      if (s.bet.date < lo || s.bet.date > hi) return false;
    }
    if (chFilter.length > 0) {
      const chLabel = channelName(store, s.bet.bookmaker).toLowerCase();
      if (!chFilter.some(f => chLabel.includes(f))) return false;
    }
    if (matchQ) {
      const mText = `${s.match.home} ${s.match.away} ${s.match.apiLeague ?? ''}`.toLowerCase();
      if (!mText.includes(matchQ)) return false;
    }
    if (noteQ && !s.bet.note.toLowerCase().includes(noteQ)) return false;
    if (spec.filters.market === 'body' && s.rule.market !== 'body') return false;
    if (spec.filters.market === 'total' && s.rule.market !== 'total') return false;
    if (spec.filters.minAmount && s.bet.amount < spec.filters.minAmount) return false;
    if (spec.filters.maxAmount && s.bet.amount > spec.filters.maxAmount) return false;

    const isPending = s.label === 'Pending';
    const res = viewResult(s, getChannelSettings(store, s.bet.bookmaker), spec.view);
    if (spec.filters.resultFilter === 'settled' && isPending) return false;
    if (spec.filters.resultFilter === 'pending' && !isPending) return false;
    if (spec.filters.resultFilter === 'win_only' && res.gross <= 0) return false;
    if (spec.filters.resultFilter === 'lose_only' && res.gross >= 0) return false;
    return true;
  });
}

function groupKeyOf(s: Settlement, store: Store, groupBy: AiReportSpec['groupBy']): string {
  if (groupBy === 'channel') return channelName(store, s.bet.bookmaker);
  if (groupBy === 'match') return `${s.match.home} vs ${s.match.away}`;
  if (groupBy === 'note') return s.bet.note.trim() || '— (No Note)';
  if (groupBy === 'market') return s.rule.market === 'body' ? 'BD (Body)' : 'O/U (Total)';
  return 'All';
}

export function executeAiReportSpec(
  spec: AiReportSpec,
  ctx: { settlements: Settlement[]; store: Store; activeDate: string },
): ExecutedAiReport {
  const { store, activeDate } = ctx;
  const filtered = filterSettlements(ctx.settlements, store, spec, activeDate);
  const mult = Number.isFinite(spec.multiplier) && spec.multiplier > 0 ? spec.multiplier : 1;
  const scopeDateText =
    spec.dateScope === 'all_dates'
      ? 'All Dates'
      : spec.dateScope === 'date_range'
        ? `${spec.dateFrom || activeDate} to ${spec.dateTo || activeDate}`
        : activeDate;
  const subtitle =
    spec.subtitle ||
    `${scopeDateText} · ${spec.view === 'dai' ? 'Dai View' : 'Player View'} · Multiplier ×${mult}`;

  /* ---------- Mode 1: Side Exposure (4 rows per match) ---------- */
  if (spec.reportType === 'exposure') {
    const headers: AiReportColumnSpec[] = [
      { key: 'betSide', label: 'Bet / အသင်း' },
      { key: 'stake', label: 'ထိုးငွေ' },
      { key: 'diff', label: 'ပိုငွေ (+)' },
    ];
    const byMatch = new Map<string, { home: string; away: string; time: string; bh: number; ba: number; ou: number; od: number }>();
    for (const s of filtered) {
      const k = `${s.match.date}:${s.match.home.toLowerCase()}__${s.match.away.toLowerCase()}`;
      const bucket = byMatch.get(k) ?? { home: s.match.home, away: s.match.away, time: s.match.time, bh: 0, ba: 0, ou: 0, od: 0 };
      if (s.rule.market === 'body') {
        if (s.bet.selection === 'home') bucket.bh += s.bet.amount;
        else bucket.ba += s.bet.amount;
      } else {
        if (s.bet.selection === 'up') bucket.ou += s.bet.amount;
        else bucket.od += s.bet.amount;
      }
      byMatch.set(k, bucket);
    }
    const rows: RenderedReportRow[] = [];
    const list = [...byMatch.values()];
    list.forEach((m, idx) => {
      const bdDiff = Math.abs(m.bh - m.ba);
      const ouDiff = Math.abs(m.ou - m.od);
      const lines = [
        { label: m.home, amount: m.bh, diff: m.bh > m.ba && bdDiff > 0 ? bdDiff : 0 },
        { label: m.away, amount: m.ba, diff: m.ba > m.bh && bdDiff > 0 ? bdDiff : 0 },
        { label: `${m.home} G+`, amount: m.ou, diff: m.ou > m.od && ouDiff > 0 ? ouDiff : 0 },
        { label: `${m.home} G-`, amount: m.od, diff: m.od > m.ou && ouDiff > 0 ? ouDiff : 0 },
      ];
      lines.forEach((l, lineIdx) => {
        rows.push({
          kind: 'data',
          groupStart: idx > 0 && lineIdx === 0,
          cells: [
            formatCell(l.label, 'betSide', undefined, true),
            formatCell(money(l.amount), 'stake'),
            formatCell(l.diff > 0 ? `(+${money(l.diff)})` : '', 'diff', l.diff > 0 ? 'positive' : undefined),
          ],
        });
      });
    });
    return { title: spec.title, subtitle, headers, rows, dataCount: list.length };
  }

  /* ---------- Mode 2: Summary Aggregation ---------- */
  if (spec.reportType === 'summary') {
    const groupBy = spec.groupBy === 'none' ? 'channel' : spec.groupBy;
    const headers: AiReportColumnSpec[] = spec.columns.length
      ? spec.columns
      : [
          { key: 'group', label: 'Group' },
          { key: 'count', label: 'ပွဲ' },
          { key: 'stake', label: 'ထိုးငွေ' },
          { key: 'win', label: 'WIN' },
          { key: 'lose', label: 'LOSE' },
          { key: 'net', label: `Net (×${mult})` },
        ];
    const buckets = new Map<string, { name: string; count: number; stake: number; win: number; lose: number; com: number }>();
    for (const s of filtered) {
      const name = groupKeyOf(s, store, groupBy);
      const b = buckets.get(name) ?? { name, count: 0, stake: 0, win: 0, lose: 0, com: 0 };
      const res = viewResult(s, getChannelSettings(store, s.bet.bookmaker), spec.view);
      b.count += 1;
      b.stake += s.bet.amount;
      if (res.gross > 0) b.win += res.gross;
      else if (res.gross < 0) b.lose += Math.abs(res.gross);
      b.com += res.adjustment;
      buckets.set(name, b);
    }
    const items = [...buckets.values()].map(b => ({
      ...b,
      net: (b.win - b.lose) * mult,
    }));
    if (spec.sortBy === 'amount_desc') items.sort((a, b) => b.stake - a.stake);
    else if (spec.sortBy === 'amount_asc') items.sort((a, b) => a.stake - b.stake);
    else if (spec.sortBy === 'net_desc') items.sort((a, b) => b.net - a.net);
    else if (spec.sortBy === 'net_asc') items.sort((a, b) => a.net - b.net);
    else if (spec.sortBy === 'group') items.sort((a, b) => a.name.localeCompare(b.name));

    const rows: RenderedReportRow[] = items.map((b, idx) => ({
      kind: 'data',
      cells: headers.map(h => {
        switch (h.key) {
          case 'no': return formatCell(String(idx + 1), 'no');
          case 'group':
          case 'match':
          case 'note':
            return formatCell(b.name, h.key, undefined, true);
          case 'count': return formatCell(`${b.count}`, 'count');
          case 'stake': return formatCell(money(b.stake), 'stake');
          case 'win': return formatCell(b.win ? `+${money(b.win)}` : '0', 'win', b.win ? 'positive' : undefined);
          case 'lose': return formatCell(b.lose ? `-${money(b.lose)}` : '0', 'lose', b.lose ? 'negative' : undefined);
          case 'com': return formatCell(b.com ? signedMoney(b.com) : '0', 'com', b.com > 0 ? 'positive' : b.com < 0 ? 'negative' : undefined);
          case 'net': return formatCell(signedMoney(b.net), 'net', b.net > 0 ? 'positive' : b.net < 0 ? 'negative' : undefined, true);
          default: return formatCell('—', h.key);
        }
      }),
    }));

    if (spec.showGrandTotal && items.length > 0) {
      const gCount = items.reduce((n, b) => n + b.count, 0);
      const gStake = items.reduce((n, b) => n + b.stake, 0);
      const gWin = items.reduce((n, b) => n + b.win, 0);
      const gLose = items.reduce((n, b) => n + b.lose, 0);
      const gCom = items.reduce((n, b) => n + b.com, 0);
      const gNet = (gWin - gLose) * mult;
      rows.push({
        kind: 'grand_total',
        cells: headers.map((h, i) => {
          if (i === 0) return formatCell(`TOTAL (${items.length})`, h.key, undefined, true);
          switch (h.key) {
            case 'count': return formatCell(`${gCount}`, 'count', undefined, true);
            case 'stake': return formatCell(money(gStake), 'stake', undefined, true);
            case 'win': return formatCell(`+${money(gWin)}`, 'win', 'positive', true);
            case 'lose': return formatCell(`-${money(gLose)}`, 'lose', 'negative', true);
            case 'com': return formatCell(signedMoney(gCom), 'com', gCom > 0 ? 'positive' : gCom < 0 ? 'negative' : undefined, true);
            case 'net': return formatCell(signedMoney(gNet), 'net', gNet > 0 ? 'positive' : gNet < 0 ? 'negative' : undefined, true);
            default: return formatCell('', h.key);
          }
        }),
      });
    }
    return { title: spec.title, subtitle, headers, rows, dataCount: items.length };
  }

  /* ---------- Mode 3: Detailed / Grouped Rows ---------- */
  const headers: AiReportColumnSpec[] = spec.columns.length
    ? spec.columns
    : [
        { key: 'group', label: 'Group' },
        { key: 'betSide', label: 'Bet' },
        { key: 'rule', label: 'Rule' },
        { key: 'stake', label: 'ထိုးငွေ' },
        { key: 'win', label: 'WIN' },
        { key: 'lose', label: 'LOSE' },
        { key: 'net', label: `Net (×${mult})` },
      ];

  const sorted = [...filtered];
  if (spec.sortBy === 'amount_desc') sorted.sort((a, b) => b.bet.amount - a.bet.amount);
  else if (spec.sortBy === 'amount_asc') sorted.sort((a, b) => a.bet.amount - b.bet.amount);

  const effectiveGroupBy = spec.groupBy;
  const groups = new Map<string, Settlement[]>();
  for (const s of sorted) {
    const key = effectiveGroupBy === 'none' ? '__ALL__' : groupKeyOf(s, store, effectiveGroupBy);
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  const groupEntries = [...groups.entries()];
  if (spec.sortBy === 'group' && effectiveGroupBy !== 'none') {
    groupEntries.sort((a, b) => a[0].localeCompare(b[0]));
  }

  const rows: RenderedReportRow[] = [];
  let rowNo = 0;
  let grandStake = 0;
  let grandWin = 0;
  let grandLose = 0;
  let grandCom = 0;

  groupEntries.forEach(([groupName, items], gIdx) => {
    let grpStake = 0;
    let grpWin = 0;
    let grpLose = 0;
    let grpCom = 0;

    items.forEach((s, rIdx) => {
      rowNo += 1;
      const res = viewResult(s, getChannelSettings(store, s.bet.bookmaker), spec.view);
      const winVal = res.gross > 0 ? res.gross : 0;
      const loseVal = res.gross < 0 ? Math.abs(res.gross) : 0;
      grpStake += s.bet.amount;
      grpWin += winVal;
      grpLose += loseVal;
      grpCom += res.adjustment;

      const scoreText = s.match.postponed
        ? 'P:P'
        : s.match.homeScore === null
          ? 'Pending'
          : `${s.match.homeScore}:${s.match.awayScore}`;

      rows.push({
        kind: 'data',
        groupStart: effectiveGroupBy !== 'none' && gIdx > 0 && rIdx === 0,
        cells: headers.map(h => {
          switch (h.key) {
            case 'no': return formatCell(String(rowNo), 'no');
            case 'date': return formatCell(s.bet.date, 'date');
            case 'group': return formatCell(channelName(store, s.bet.bookmaker), 'group');
            case 'note': return formatCell(s.bet.note || '—', 'note');
            case 'match': return formatCell(`${s.match.home} vs ${s.match.away}`, 'match');
            case 'betSide': return formatCell(analyticsBetLabel(s), 'betSide', undefined, true);
            case 'rule': return formatCell(`${marketLabel(s.rule)} ${s.rule.code}`, 'rule');
            case 'result': return formatCell(scoreText, 'result');
            case 'stake': return formatCell(money(s.bet.amount), 'stake');
            case 'win': return formatCell(winVal > 0 ? money(winVal) : '', 'win', winVal > 0 ? 'positive' : undefined);
            case 'lose': return formatCell(loseVal > 0 ? `-${money(loseVal)}` : '', 'lose', loseVal > 0 ? 'negative' : undefined);
            case 'com': return formatCell(res.adjustment ? signedMoney(res.adjustment) : '', 'com', res.adjustment > 0 ? 'positive' : res.adjustment < 0 ? 'negative' : undefined);
            case 'net': return formatCell('', 'net');
            case 'status': return formatCell(s.band.outcome === 'refund' ? 'Refund' : res.finalLabel, 'status');
            default: return formatCell('', h.key);
          }
        }),
      });
    });

    grandStake += grpStake;
    grandWin += grpWin;
    grandLose += grpLose;
    grandCom += grpCom;

    if (spec.showSubtotals && effectiveGroupBy !== 'none') {
      const grpNet = (grpWin - grpLose) * mult;
      rows.push({
        kind: 'subtotal',
        cells: headers.map((h, i) => {
          if (i === 0) return formatCell(`${groupName} (${items.length})`, h.key, undefined, true);
          switch (h.key) {
            case 'stake': return formatCell(money(grpStake), 'stake', undefined, true);
            case 'win': return formatCell(grpWin ? `+${money(grpWin)}` : '0', 'win', grpWin ? 'positive' : undefined, true);
            case 'lose': return formatCell(grpLose ? `-${money(grpLose)}` : '0', 'lose', grpLose ? 'negative' : undefined, true);
            case 'com': return formatCell(grpCom ? signedMoney(grpCom) : '', 'com', grpCom > 0 ? 'positive' : grpCom < 0 ? 'negative' : undefined, true);
            case 'net': return formatCell(signedMoney(grpNet), 'net', grpNet > 0 ? 'positive' : grpNet < 0 ? 'negative' : undefined, true);
            default: return formatCell('', h.key);
          }
        }),
      });
    }
  });

  if (spec.showGrandTotal && sorted.length > 0) {
    const grandNet = (grandWin - grandLose) * mult;
    rows.push({
      kind: 'grand_total',
      cells: headers.map((h, i) => {
        if (i === 0) return formatCell(`TOTAL (${sorted.length})`, h.key, undefined, true);
        switch (h.key) {
          case 'stake': return formatCell(money(grandStake), 'stake', undefined, true);
          case 'win': return formatCell(`+${money(grandWin)}`, 'win', 'positive', true);
          case 'lose': return formatCell(`-${money(grandLose)}`, 'lose', 'negative', true);
          case 'com': return formatCell(grandCom ? signedMoney(grandCom) : '', 'com', grandCom > 0 ? 'positive' : grandCom < 0 ? 'negative' : undefined, true);
          case 'net': return formatCell(signedMoney(grandNet), 'net', grandNet > 0 ? 'positive' : grandNet < 0 ? 'negative' : undefined, true);
          default: return formatCell('', h.key);
        }
      }),
    });
  }

  return { title: spec.title, subtitle, headers, rows, dataCount: sorted.length };
}

export function buildAiReportPdfHtml(executed: ExecutedAiReport): string {
  const style = '@page{margin:8mm}body{font-family:Arial,"Noto Sans Myanmar",sans-serif;padding:0;margin:0;color:#13261a}h1{font-size:15px;margin:0 0 3px}p.sub{margin:0 0 10px;font-size:10px;color:#556b59}table{width:auto;max-width:100%;border-collapse:collapse;font-size:10px}td,th{border:1px solid #8da393;padding:4px 6px;text-align:left}th{background:#d6e7b0;white-space:nowrap}.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.positive{color:#137645;font-weight:bold}.negative{color:#b23b36;font-weight:bold}.group-start td{border-top:2px solid #7f9d79}.group-total td{background:#eef5e9;font-weight:bold;border-top:1px solid #9db695;border-bottom:2px solid #7f9d79}.grand-total td{background:#e4eedc;font-weight:bold;border-top:2px solid #6b8b65}';
  const thead = `<tr>${executed.headers.map(h => `<th${NUMERIC_COLUMNS.has(h.key) ? ' class="num"' : ''}>${escapeHtml(h.label)}</th>`).join('')}</tr>`;
  const tbody = executed.rows
    .map(r => {
      const trCls = r.kind === 'grand_total' ? ' class="grand-total"' : r.kind === 'subtotal' ? ' class="group-total"' : r.groupStart ? ' class="group-start"' : '';
      const tds = r.cells
        .map(c => {
          const cls = [c.align === 'right' ? 'num' : '', c.tone || ''].filter(Boolean).join(' ');
          const content = c.bold ? `<b>${escapeHtml(c.text)}</b>` : escapeHtml(c.text);
          return `<td${cls ? ` class="${cls}"` : ''}>${content}</td>`;
        })
        .join('');
      return `<tr${trCls}>${tds}</tr>`;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><style>${style}</style></head><body><h1>${escapeHtml(executed.title)}</h1><p class="sub">${escapeHtml(executed.subtitle)}</p><table><thead>${thead}</thead><tbody>${tbody}</tbody></table></body></html>`;
}
