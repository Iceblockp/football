import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { Band, CustomRuleAlias, Market, Match, Outcome, Rule, Store, Team } from '../../shared/models';
import { BODY_ODDS_PRESETS, TOTAL_ODDS_PRESETS, formatBandSummary, parseMyanmarOdds } from '../../shared/odds';
import {
  action,
  bodyBaseSide,
  countdownLabel,
  defaultRule,
  finalApiStatuses,
  inTimeWindow,
  kickoffLocalDate,
  labels,
  myanmarClock,
  nextDate,
  ruleBaseLabel,
  uid,
} from '../utils/betting';

export function BandFields({ label, value, onChange }: { label: string; value: Band; onChange: (v: Band) => void }) {
  return (
    <div className="band">
      <span>{label}</span>
      <select value={value.outcome} onChange={e => onChange(action(e.target.value as Outcome, value.rate))}>
        {(['win', 'loss', 'refund'] as Outcome[]).map(x => (
          <option value={x} key={x}>{labels[x]}</option>
        ))}
      </select>
      {value.outcome !== 'refund' && (
        <input
          aria-label={`${label} rate`}
          type="number"
          min="0"
          max="100"
          value={value.rate}
          onChange={e => onChange(action(value.outcome, Number(e.target.value)))}
        />
      )}
    </div>
  );
}

export function RuleEditor({
  rule,
  onChange,
  home = 'ဘယ်အသင်း',
  away = 'ညာအသင်း',
  customAliases,
  onSaveAlias,
}: {
  rule: Rule;
  onChange: (r: Rule) => void;
  home?: string;
  away?: string;
  customAliases?: Record<string, CustomRuleAlias>;
  onSaveAlias?: (code: string, alias: CustomRuleAlias) => Promise<void> | void;
}) {
  const [showCustom, setShowCustom] = useState(false);
  const presets = rule.market === 'body' ? BODY_ODDS_PRESETS : TOTAL_ODDS_PRESETS;
  const parsedFromCode = parseMyanmarOdds(rule.code, customAliases);
  const isUnknownCode = Boolean(rule.code.trim()) && !parsedFromCode;
  const needsCustomConfirm = isUnknownCode && !rule.customConfirmed;

  const handleMarketChange = (market: Market) => {
    onChange({ ...defaultRule(market), id: rule.id, provisional: rule.provisional });
  };

  const handlePresetSelect = (code: string) => {
    if (!code) return;
    const parsed = parseMyanmarOdds(code, customAliases);
    if (parsed) {
      onChange({
        ...rule,
        code,
        line: parsed.line,
        below: parsed.below,
        equal: parsed.equal,
        above: parsed.above,
        customConfirmed: false,
      });
    }
  };

  const handleCodeChange = (newCode: string) => {
    const parsed = parseMyanmarOdds(newCode, customAliases);
    if (parsed) {
      onChange({
        ...rule,
        code: newCode,
        line: parsed.line,
        below: parsed.below,
        equal: parsed.equal,
        above: parsed.above,
        customConfirmed: false,
      });
    } else {
      onChange({ ...rule, code: newCode, customConfirmed: false });
      setShowCustom(true);
    }
  };

  return (
    <div className="rule-editor">
      <div className="rule-top">
        <label>
          Market
          <select value={rule.market} onChange={e => handleMarketChange(e.target.value as Market)}>
            <option value="body">Body</option>
            <option value="total">O/U</option>
          </select>
        </label>
        <label>
          Quick Preset
          <select value={presets.some(p => p.code === rule.code) ? rule.code : ''} onChange={e => handlePresetSelect(e.target.value)}>
            <option value="">-- Preset ရွေးပါ --</option>
            {presets.map(p => (
              <option value={p.code} key={p.code}>{p.label}</option>
            ))}
          </select>
        </label>
        <label>
          Rule Code
          <input value={rule.code} onChange={e => handleCodeChange(e.target.value)} placeholder="ဥပမာ 1+80, 2-60, =-50, 0.5" />
        </label>
        <label>
          Line
          <input
            type="number"
            step="0.25"
            value={rule.line}
            onChange={e => onChange({ ...rule, line: Number(e.target.value), customConfirmed: false })}
          />
        </label>
        {rule.market === 'body' && (
          <label>
            BD အခြေခံအသင်း
            <select value={bodyBaseSide(rule)} onChange={e => onChange({ ...rule, bodyBaseSide: e.target.value as 'home' | 'away' })}>
              <option value="home">{home || 'ဘယ်အသင်း'} (ဘယ်)</option>
              <option value="away">{away || 'ညာအသင်း'} (ညာ)</option>
            </select>
          </label>
        )}
      </div>

      {isUnknownCode && (
        <div className={`rule-unknown-alert ${rule.customConfirmed ? 'confirmed' : ''}`}>
          <div>
            <b>{rule.customConfirmed ? `✓ Custom Rule “${rule.code}” အတည်ပြုပြီး` : `⚠️ “${rule.code}” ကို Auto-Calculate မသိရှိပါ`}</b>
            <small>
              {rule.customConfirmed
                ? `Line ${rule.line} · အောက် ${formatBandSummary(rule.below)} · တိတိ ${formatBandSummary(rule.equal)} · အထက် ${formatBandSummary(rule.above)}`
                : 'မှားယွင်းတွက်ချက်မှု မဖြစ်စေရန် အောက်ပါ Line နှင့် အောက်/တိတိ/အထက် နှုန်းထားများကို စစ်ဆေးပြီး အတည်ပြုပါ။'}
            </small>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {!rule.customConfirmed && (
              <button type="button" onClick={() => onChange({ ...rule, customConfirmed: true })}>
                ✓ ဤ Line/နှုန်းထား အတည်ပြုသည်
              </button>
            )}
            {onSaveAlias && rule.code.trim() && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  onChange({ ...rule, customConfirmed: true });
                  void onSaveAlias(rule.code.trim().toUpperCase(), {
                    line: Number(rule.line) || 0,
                    below: rule.below,
                    equal: rule.equal,
                    above: rule.above,
                  });
                }}
              >
                💾 “{rule.code.trim()}” မှတ်ထားမည်
              </button>
            )}
          </div>
        </div>
      )}

      <div className="rule-summary-badge">
        <label className="badge-pill">
          Status:{' '}
          <select value={rule.provisional ? 'temporary' : 'confirmed'} onChange={e => onChange({ ...rule, provisional: e.target.value === 'temporary' })}>
            <option value="confirmed">အတည် rule</option>
            <option value="temporary">ယာယီ default</option>
          </select>
        </label>
        <span className="badge-pill">Line: <b>{rule.line}</b></span>
        {rule.market === 'body' && <span className="badge-pill">အခြေခံ: <b>{bodyBaseSide(rule) === 'home' ? home || 'ဘယ်အသင်း' : away || 'ညာအသင်း'}</b></span>}
        <span className="badge-pill">အောက်: <b>{formatBandSummary(rule.below)}</b></span>
        <span className="badge-pill">တိတိ: <b>{formatBandSummary(rule.equal)}</b></span>
        <span className="badge-pill">အထက်: <b>{formatBandSummary(rule.above)}</b></span>
      </div>

      <button type="button" className="link rule-customize-btn" onClick={() => setShowCustom(prev => !prev)}>
        {(showCustom || needsCustomConfirm) ? '▲ အချိုးများကို ပြန်ဝှက်ရန်' : '⚙️ အချိုးများကို အသေးစိတ် စိတ်ကြိုက်ပြင်ရန် (Custom Bands)'}
      </button>

      {(showCustom || needsCustomConfirm) && (
        <div className="bands">
          <BandFields label="Line အောက်" value={rule.below} onChange={below => onChange({ ...rule, below, customConfirmed: false })} />
          <BandFields label="Line တိတိ" value={rule.equal} onChange={equal => onChange({ ...rule, equal, customConfirmed: false })} />
          <BandFields label="Line အထက်" value={rule.above} onChange={above => onChange({ ...rule, above, customConfirmed: false })} />
        </div>
      )}
    </div>
  );
}

export function TeamSelect({ label, value, teams, onChange }: { label: string; value: string; teams: Team[]; onChange: (value: string) => void }) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  useEffect(() => setQuery(value), [value]);
  const matches = teams.filter(team => `${team.name} ${team.code}`.toLowerCase().includes(query.toLowerCase()));
  const choose = (team: Team) => { setQuery(team.name); onChange(team.name); setOpen(false); };
  return (
    <label>
      {label}
      <div className="team-picker">
        <input
          value={query}
          placeholder="🔍 Team name / code ရှာရန်"
          onFocus={() => setOpen(true)}
          onChange={e => { setQuery(e.target.value); onChange(''); setOpen(true); }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
        />
        {open && (
          <div className="team-options">
            {matches.length
              ? matches.map(team => (
                  <button type="button" key={team.id} onMouseDown={e => e.preventDefault()} onClick={() => choose(team)}>
                    <b>{team.name}</b>
                    <code>{team.code}</code>
                  </button>
                ))
              : <span>ကိုက်ညီသော Team မရှိပါ</span>}
          </div>
        )}
      </div>
    </label>
  );
}

export function MatchCard({
  match,
  onSave,
  onEdit,
  onDelete,
  onCommitRuleChange,
  onLinkApiFixture,
  onToggleApiSides,
  customAliases,
  onSaveAlias,
}: {
  match: Match;
  onSave: (m: Match, h: string, a: string, p: boolean) => void;
  onEdit: (m: Match) => void;
  onDelete: (m: Match) => Promise<void>;
  onCommitRuleChange: (m: Match, drafts: Rule[]) => Promise<boolean>;
  onLinkApiFixture: (m: Match) => Promise<void>;
  onToggleApiSides: (m: Match) => Promise<void>;
  customAliases?: Record<string, CustomRuleAlias>;
  onSaveAlias?: (code: string, alias: CustomRuleAlias) => Promise<void>;
}) {
  const [h, setH] = useState(match.homeScore?.toString() ?? '');
  const [a, setA] = useState(match.awayScore?.toString() ?? '');
  const [p, setP] = useState(match.postponed);
  const [drafts, setDrafts] = useState<Rule[] | null>(null);
  useEffect(() => {
    setH(match.homeScore?.toString() ?? '');
    setA(match.awayScore?.toString() ?? '');
    setP(match.postponed);
  }, [match.homeScore, match.awayScore, match.postponed]);
  const compact = { padding: '5px 8px', margin: '0 3px 0 0', fontSize: '11px' };
  const group = { display: 'flex', alignItems: 'center', gap: '3px' };
  const startChange = (markets: Market[]) =>
    setDrafts(
      markets.map(market => {
        const current = match.rules.find(rule => rule.market === market && rule.status !== 'closed');
        return current
          ? { ...structuredClone(current), id: uid(), status: 'active' as const, effectiveAt: new Date().toISOString(), closedAt: undefined }
          : defaultRule(market);
      }),
    );
  const describe = (band: Band) =>
    band.outcome === 'refund' ? 'Refund' : `${band.rate}% ${band.outcome === 'win' ? 'Win' : 'Loss'}`;
  const kickoffDate = kickoffLocalDate(match.kickoffAt);
  const mappedApiHome = match.apiSidesReversed ? match.apiAway : match.apiHome;
  const mappedApiAway = match.apiSidesReversed ? match.apiHome : match.apiAway;
  return (
    <div className="match compact-match-card">
      <div className="compact-match-info">
        <div className="compact-match-top">
          <span className="compact-match-time">{match.time}</span>
          <b className="compact-match-teams">{match.home} <em>vs</em> {match.away}</b>
          {kickoffDate && kickoffDate !== match.date && <span className="compact-nextday-badge">↳ {kickoffDate.slice(5)} မနက်</span>}
          {match.apiFixtureId ? (
            <span className="compact-api-badge" data-final={finalApiStatuses.has(match.apiStatus ?? '') ? 'true' : 'false'}>
              ✓ #{match.apiFixtureId} · {match.apiStatus || 'NS'} · {match.home}←{mappedApiHome || '?'} | {match.away}←{mappedApiAway || '?'}
            </span>
          ) : (
            <span className="compact-api-missing">⚠ API မချိတ်ရသေး</span>
          )}
        </div>
        <div className="compact-rules-row">
          {match.rules.map(r => (
            <div
              key={r.id}
              className={`compact-rule-chip ${r.status === 'closed' ? 'closed' : r.provisional ? 'provisional' : 'active'}`}
              title={`အောက် ${describe(r.below)} · တိတိ ${describe(r.equal)} · အထက် ${describe(r.above)}`}
            >
              <b>{r.market === 'body' ? 'BD' : 'O/U'} {r.code}</b>
              {r.market === 'body' && <span>({ruleBaseLabel(match, r)})</span>}
              {r.status === 'closed' ? <em>[ပိတ်]</em> : r.provisional ? <em>[ယာယီ]</em> : null}
              <small>အောက် {describe(r.below)} · တိတိ {describe(r.equal)} · အထက် {describe(r.above)}</small>
            </div>
          ))}
        </div>
      </div>
      <div className="result compact-match-controls">
        <div className="match-action-row" style={group}>
          <span style={{ fontSize: '11px', color: '#607565', fontWeight: 700 }}>RESULT</span>
          <input type="number" min="0" disabled={p} value={h} onChange={e => setH(e.target.value)} />
          <span>:</span>
          <input type="number" min="0" disabled={p} value={a} onChange={e => setA(e.target.value)} />
          <label className="check"><input type="checkbox" checked={p} onChange={e => setP(e.target.checked)} />P:P</label>
          <button style={compact} onClick={() => onSave(match, h, a, p)}>သိမ်း</button>
        </div>
        <div className="match-action-row" style={group}>
          <button style={compact} className="secondary" onClick={() => void onLinkApiFixture(match)}>
            {match.apiFixtureId ? '🔗 API ပြောင်း' : '🔗 API ချိတ်'}
          </button>
          {match.apiFixtureId && (
            <button style={compact} className="secondary" title="API ဘယ်/ညာ ပြောင်းပြီး Channel အားလုံးသို့ Sync လုပ်မည်" onClick={() => void onToggleApiSides(match)}>
              🔄 ဘက်ပြောင်း
            </button>
          )}
          <span className="match-action-sep">|</span>
          <span style={{ fontSize: '11px', color: '#607565', fontWeight: 700 }}>ကြေး:</span>
          <button style={compact} className="secondary" onClick={() => startChange(['body'])}>BD</button>
          <button style={compact} className="secondary" onClick={() => startChange(['total'])}>O/U</button>
          <button style={compact} className="secondary" onClick={() => startChange(['body', 'total'])}>Both</button>
          <span className="match-action-sep">|</span>
          <button style={compact} className="secondary" onClick={() => onEdit(match)}>ပြင်</button>
          <button style={{ ...compact, background: '#a13c35', color: '#fff' }} onClick={() => void onDelete(match)}>ဖျက်</button>
        </div>
      </div>
      {drafts && (
        <div style={{ flexBasis: '100%', background: '#f5f8f0', border: '1px solid #bdd6ad', borderRadius: '8px', padding: '10px', marginTop: '4px' }}>
          <b style={{ fontSize: '12px' }}>Rule အသစ် — ပိတ်မည့်အကြေးကို confirm မလုပ်မီ ပြင်ပါ</b>
          {drafts.map(rule => (
            <RuleEditor
              key={rule.id}
              rule={rule}
              home={match.home}
              away={match.away}
              customAliases={customAliases}
              onSaveAlias={onSaveAlias}
              onChange={next => setDrafts(current => current?.map(x => x.id === rule.id ? next : x) ?? null)}
            />
          ))}
          <button style={compact} className="secondary" onClick={() => setDrafts(null)}>Cancel</button>
          <button style={compact} onClick={async () => { if (await onCommitRuleChange(match, drafts)) setDrafts(null); }}>Confirm &amp; ဖွင့်</button>
        </div>
      )}
    </div>
  );
}

export function AutomationStatusBanner({
  automationSettings,
  automationBusy,
  apiKeyConfigured,
  nextAutomationCheckAt,
}: {
  automationSettings?: Store['settings']['automation'];
  automationBusy: boolean;
  apiKeyConfigured: boolean;
  nextAutomationCheckAt: number | null;
}) {
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    if (!automationSettings?.enabled || !apiKeyConfigured) return;
    const id = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [automationSettings?.enabled, apiKeyConfigured]);
  const windowActive = automationSettings
    ? inTimeWindow(myanmarClock(new Date(clock)), automationSettings.windowStart, automationSettings.windowEnd)
    : false;
  const secondsLeft = nextAutomationCheckAt ? Math.max(0, Math.ceil((nextAutomationCheckAt - clock) / 1_000)) : 0;
  const status = automationBusy
    ? 'Result စစ်ဆေးနေသည်…'
    : !automationSettings?.enabled
      ? 'Automation ပိတ်ထားသည်။'
      : !apiKeyConfigured
        ? 'Shared Server URL သို့မဟုတ် API key မချိတ်ရသေးသောကြောင့် automation မစနိုင်ပါ။'
        : windowActive
          ? `နောက်တစ်ကြိမ် အလိုအလျောက်စစ်ရန် ${countdownLabel(secondsLeft)}`
          : `စစ်ဆေးချိန်ပြင်ပ · Scheduler နိုးရန် ${countdownLabel(secondsLeft)} · API request မသုံးပါ`;
  return (
    <div className={`automation-status ${windowActive ? 'active' : ''}`}>
      <span className="automation-dot" />
      <div>
        <b>{status}</b>
        {automationSettings?.enabled && (
          <small>
            Computer/display awake · Myanmar time window {automationSettings.windowStart}–{automationSettings.windowEnd} · {automationSettings.pollMinutes} မိနစ်ခြား
          </small>
        )}
      </div>
    </div>
  );
}

export function FixtureRangeControls({
  baseDate,
  search,
  onSearchChange,
  searchPlaceholder,
  autoFocus,
  leagues,
  league,
  onLeagueChange,
  loading,
  onRefresh,
  rangeMode,
  onRangeModeChange,
  customDate,
  onCustomDateChange,
  upcomingOnly,
  onUpcomingOnlyChange,
  summaryNode,
}: {
  baseDate: string;
  search: string;
  onSearchChange: (v: string) => void;
  searchPlaceholder: string;
  autoFocus?: boolean;
  leagues: string[];
  league: string;
  onLeagueChange: (v: string) => void;
  loading: boolean;
  onRefresh: () => void;
  rangeMode: 'night_window' | 'active_day' | 'tomorrow' | 'custom';
  onRangeModeChange: (mode: 'night_window' | 'active_day' | 'tomorrow' | 'custom') => void;
  customDate: string;
  onCustomDateChange: (d: string) => void;
  upcomingOnly: boolean;
  onUpcomingOnlyChange: (v: boolean) => void;
  summaryNode: ReactNode;
}) {
  return (
    <>
      <div className="api-modal-toolbar">
        <input
          autoFocus={autoFocus}
          value={search}
          onChange={e => onSearchChange(e.target.value)}
          placeholder={searchPlaceholder}
        />
        <select value={league} onChange={e => onLeagueChange(e.target.value)}>
          <option value="ALL">All Leagues ({leagues.length})</option>
          {leagues.map(lg => <option key={lg} value={lg}>{lg}</option>)}
        </select>
        <button type="button" className="secondary" disabled={loading} onClick={onRefresh}>
          {loading ? 'Loading…' : '🔄 Refresh'}
        </button>
      </div>
      <div className="api-import-meta-row">
        <div className="api-range-pills" role="group" aria-label="Match date window">
          {(
            [
              ['night_window', `🌙 ယနေ့+မနက် (${baseDate.slice(5)} → ${nextDate(baseDate).slice(5)} 12:00)`],
              ['active_day', `📅 ${baseDate}`],
              ['tomorrow', `☀️ မနက်ဖြန် (${nextDate(baseDate)})`],
              ['custom', '🗓 Date ရွေးမည်'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              className={`btn-swap-order ${rangeMode === mode ? 'active-range' : ''}`}
              onClick={() => onRangeModeChange(mode)}
            >
              {label}
            </button>
          ))}
          {rangeMode === 'custom' && (
            <input
              type="date"
              style={{ width: 'auto', padding: '4px 8px', fontSize: '12px' }}
              value={customDate}
              onChange={e => onCustomDateChange(e.target.value)}
            />
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <label className="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={upcomingOnly} onChange={e => onUpcomingOnlyChange(e.target.checked)}/>
            မပြီးသေးသောပွဲများသာ
          </label>
          <small className="muted">{summaryNode}</small>
        </div>
      </div>
    </>
  );
}
