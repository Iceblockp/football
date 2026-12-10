import type { Bookmaker, BookmakerSettings, Rule, Settlement, Store, ViewMode } from './models';

export interface ViewResult {
  gross: number;
  adjustment: number;
  final: number;
  grossLabel: string;
  adjustmentLabel: string;
  finalLabel: string;
}

export const money = (n: number): string =>
  new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.abs(n));

export const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export const fallbackSummarySettings = (): BookmakerSettings => ({
  mode: 'summary',
  playerWinDeduction: 0,
  playerLossRebate: 0,
  winTaxRate: 5,
  turnoverCommissionRate: 2,
});

export const getChannelSettings = (store: Store, bookmaker: Bookmaker): BookmakerSettings =>
  store.settings.bookmakerSettings[bookmaker] ??
  (bookmaker === 'viber'
    ? { mode: 'direct' as const, playerWinDeduction: 3, playerLossRebate: 2, winTaxRate: 0, turnoverCommissionRate: 0 }
    : fallbackSummarySettings());

export const marketLabel = (rule: Rule): string => (rule.market === 'body' ? 'BD' : 'O/U');

export const analyticsBetLabel = (s: Settlement): string =>
  s.rule.market === 'body'
    ? s.bet.selection === 'home'
      ? s.match.home
      : s.match.away
    : `${s.match.home} ${s.bet.selection === 'up' ? 'G+' : 'G-'}`;

export const channelName = (store: Store, id: Bookmaker): string =>
  store.settings.channels.find(channel => channel.id === id)?.name ?? id;

export const viewResult = (settlement: Settlement, settings: BookmakerSettings, view: ViewMode): ViewResult => {
  if (settlement.label === 'Pending' || settlement.band.outcome === 'refund') {
    return {
      gross: 0,
      adjustment: 0,
      final: 0,
      grossLabel: settlement.label,
      adjustmentLabel: '—',
      finalLabel: settlement.label,
    };
  }
  const playerGross = settlement.signed;
  const playerAdjustment =
    settings.mode === 'summary'
      ? playerGross > 0
        ? (-playerGross * settings.winTaxRate) / 100
        : 0
      : playerGross > 0
        ? (-playerGross * settings.playerWinDeduction) / 100
        : (Math.abs(playerGross) * settings.playerLossRebate) / 100;
  const playerFinal = playerGross + playerAdjustment;
  const gross = view === 'player' ? playerGross : -playerGross;
  const adjustment = view === 'player' ? playerAdjustment : -playerAdjustment;
  const final = view === 'player' ? playerFinal : -playerFinal;
  const winner = view === 'player' ? 'Player' : 'ဒိုင်';
  return {
    gross,
    adjustment,
    final,
    grossLabel: gross > 0 ? `${winner} နိုင်` : `${winner} ရှုံး`,
    adjustmentLabel: adjustment ? 'Commission' : '—',
    finalLabel: final > 0 ? `${winner} နိုင်` : `${winner} ရှုံး`,
  };
};
