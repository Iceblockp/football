import { useMemo, useState } from 'react';
import type { Bookmaker, Channel, Match, Store, Team } from '../../shared/models';
import { parseMyanmarOdds } from '../../shared/odds';
import {
  ensureTeamsInChannel,
  findSameMatchInChannel,
  kickoffIso,
  nextDate,
  normalizeTeamName,
  ruleFromCode,
  uid,
  type BulkMatchRow,
  type BulkPreview,
} from '../utils/betting';

interface BulkImportBoxProps {
  store: Store;
  activeBookmaker: Bookmaker;
  activeDate: string;
  enabledChannels: Channel[];
  teams: Team[];
  allTeams: Team[];
  matches: Match[];
  save: (next: Store) => Promise<void>;
  flash: (message: string) => void;
  onCompleted?: () => void;
}

export function BulkImportBox({
  store,
  activeBookmaker,
  activeDate,
  enabledChannels,
  teams,
  allTeams,
  matches,
  save,
  flash,
  onCompleted,
}: BulkImportBoxProps) {
  const [bulkJson, setBulkJson] = useState('');
  const [bulkPreview, setBulkPreview] = useState<BulkPreview | null>(null);
  const [bulkError, setBulkError] = useState('');
  const [bulkTargetChannels, setBulkTargetChannels] = useState<string[] | null>(null);

  const effectiveBulkTargets = useMemo(
    () => (bulkTargetChannels ?? [activeBookmaker]).filter(id => enabledChannels.some(c => c.id === id)),
    [bulkTargetChannels, activeBookmaker, enabledChannels],
  );

  const bulkDuplicateCodes = useMemo(() => {
    if (!bulkPreview) return new Set<string>();
    const counts = new Map<string, number>();
    teams.forEach(team => {
      const c = team.code.trim().toLowerCase().replace(/\s+/g, '');
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    });
    Object.values(bulkPreview.missingCodes).forEach(code => {
      const c = code.trim().toLowerCase().replace(/\s+/g, '');
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    });
    const dupes = new Set<string>();
    for (const [code, count] of counts.entries()) {
      if (count > 1) dupes.add(code);
    }
    return dupes;
  }, [bulkPreview, teams]);

  const parseBulkMatches = () => {
    setBulkError('');
    setBulkPreview(null);
    try {
      const input: unknown = JSON.parse(bulkJson);
      if (!Array.isArray(input) || input.length === 0) throw new Error('JSON သည် match object များပါသော array ဖြစ်ရမည်။');
      if (input.length > 100) throw new Error('တစ်ကြိမ်လျှင် match 100 ပွဲအထိသာ ထည့်နိုင်ပါသည်။');
      const rows: BulkMatchRow[] = input.map((value, index) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Row ${index + 1}: object မဟုတ်ပါ။`);
        const item = value as Record<string, unknown>;
        if (typeof item.nextDay !== 'boolean') throw new Error(`Row ${index + 1}: nextDay ကို true သို့မဟုတ် false ထည့်ပါ။`);
        if (typeof item.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) throw new Error(`Row ${index + 1}: time ကို HH:mm ဖြင့်ထည့်ပါ။`);
        if (!Array.isArray(item.teams) || item.teams.length !== 2 || item.teams.some(team => typeof team !== 'string' || !team.trim())) throw new Error(`Row ${index + 1}: teams တွင် အသင်းနှစ်သင်း အတိအကျလိုအပ်ပါသည်။`);
        const left = String(item.teams[0]).trim();
        const right = String(item.teams[1]).trim();
        if (left === right) throw new Error(`Row ${index + 1}: ဘယ်/ညာအသင်း တူနေပါသည်။`);
        const bd = typeof item.bd === 'string' && item.bd.trim() ? item.bd.trim().toUpperCase() : undefined;
        const ou = typeof item.ou === 'string' && item.ou.trim() ? item.ou.trim().toUpperCase() : undefined;
        if (!bd && !ou) throw new Error(`Row ${index + 1}: bd သို့မဟုတ် ou အနည်းဆုံးတစ်ခု လိုအပ်ပါသည်။`);
        if (bd && !parseMyanmarOdds(bd, store.settings.customRuleAliases)) throw new Error(`Row ${index + 1}: BD rule “${bd}” ကို နားမလည်ပါ။`);
        if (ou && !parseMyanmarOdds(ou, store.settings.customRuleAliases)) throw new Error(`Row ${index + 1}: O/U rule “${ou}” ကို နားမလည်ပါ။`);
        return { nextDay: item.nextDay, time: item.time, teams: [left, right], bd, ou };
      });
      const rowKeys = new Set<string>();
      rows.forEach((row, index) => {
        const key = `${row.nextDay}:${row.time}:${row.teams[0]}:${row.teams[1]}`.toLowerCase();
        if (rowKeys.has(key)) throw new Error(`Row ${index + 1}: JSON ထဲတွင် match ထပ်နေပါသည်။`);
        rowKeys.add(key);
      });
      const missingCodes: Record<string, string> = {};
      [...new Set(rows.flatMap(row => row.teams))]
        .filter(name => !teams.some(team => normalizeTeamName(team.name) === normalizeTeamName(name)))
        .forEach(name => {
          const fromOther = allTeams.find(team => normalizeTeamName(team.name) === normalizeTeamName(name));
          missingCodes[name] = fromOther?.code ?? '';
        });
      setBulkTargetChannels(current => current ?? [activeBookmaker]);
      setBulkPreview({ rows, missingCodes });
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : 'JSON ကိုဖတ်မရပါ။');
    }
  };

  const saveBulkMatches = async () => {
    if (!bulkPreview) return;
    if (!effectiveBulkTargets.length) return setBulkError('ထည့်သွင်းမည့် Channel အနည်းဆုံး ၁ ခု ရွေးချယ်ပါ။');
    const entries = Object.entries(bulkPreview.missingCodes);
    const normalizedCodes = entries.map(([name, code]) => [name, code.trim().toLowerCase().replace(/\s+/g, '')] as const);
    const invalid = normalizedCodes.find(([, code]) => !/^[a-z0-9]+$/.test(code));
    if (invalid) return setBulkError(`${invalid[0]} အတွက် English letter/number short code ထည့်ပါ။`);
    const codeMap = new Map<string, string[]>();
    teams.forEach(team => {
      const code = team.code.trim().toLowerCase().replace(/\s+/g, '');
      if (!codeMap.has(code)) codeMap.set(code, []);
      codeMap.get(code)!.push(`${team.name} (ရှိပြီးသား)`);
    });
    normalizedCodes.forEach(([name, code]) => {
      if (!codeMap.has(code)) codeMap.set(code, []);
      codeMap.get(code)!.push(name);
    });
    const duplicateEntries: string[] = [];
    for (const [code, names] of codeMap.entries()) {
      if (names.length > 1 && normalizedCodes.some(([, c]) => c === code)) {
        duplicateEntries.push(`“${code}” (${names.join(', ')})`);
      }
    }
    if (duplicateEntries.length > 0) return setBulkError(`Short code ထပ်နေပါသည်: ${duplicateEntries.join(' · ')}။ မတူသော code များသုံးပါ။`);

    const activeNewTeams: Team[] = normalizedCodes.map(([name, code]) => {
      const donor = allTeams.find(team => normalizeTeamName(team.name) === normalizeTeamName(name));
      return {
        id: uid(),
        bookmaker: activeBookmaker,
        name,
        code,
        ...(donor?.voiceName ? { voiceName: donor.voiceName } : {}),
        ...(donor?.apiTeamId ? { apiTeamId: donor.apiTeamId } : {}),
        ...(donor?.apiName ? { apiName: donor.apiName } : {}),
      };
    });
    const referencedNames = new Set(bulkPreview.rows.flatMap(row => row.teams.map(normalizeTeamName)));
    const sourcePool = [...teams, ...activeNewTeams].filter(team => referencedNames.has(normalizeTeamName(team.name)));

    let workingTeams = [...allTeams];
    let workingMatches = [...matches];
    let totalCreatedMatches = 0;
    let totalNewTeams = 0;
    let skippedExisting = 0;

    for (const destId of effectiveBulkTargets) {
      let nameMap = new Map<string, string>();
      if (destId === activeBookmaker) {
        if (activeNewTeams.length) {
          for (const nt of activeNewTeams) {
            const donor = allTeams.find(team => team.hasVoiceClip && normalizeTeamName(team.name) === normalizeTeamName(nt.name));
            if (donor && await window.footballPos.teamVoice.copy(donor.id, nt.id)) nt.hasVoiceClip = true;
          }
          workingTeams = [...workingTeams, ...activeNewTeams];
          totalNewTeams += activeNewTeams.length;
        }
      } else {
        const res = await ensureTeamsInChannel(workingTeams, sourcePool, destId);
        workingTeams = res.nextTeams;
        nameMap = res.nameMap;
        totalNewTeams += res.created;
      }

      const destDayMatches = workingMatches.filter(m => m.date === activeDate && m.bookmaker === destId);
      for (const row of bulkPreview.rows) {
        const homeName = nameMap.get(normalizeTeamName(row.teams[0])) ?? row.teams[0];
        const awayName = nameMap.get(normalizeTeamName(row.teams[1])) ?? row.teams[1];
        const kickoff = kickoffIso(activeDate, row.time, row.nextDay);
        const alreadyExists = Boolean(findSameMatchInChannel(destDayMatches, homeName, awayName));
        if (alreadyExists) {
          skippedExisting += 1;
          continue;
        }
        const created: Match = {
          id: uid(),
          date: activeDate,
          bookmaker: destId,
          time: row.time,
          home: homeName,
          away: awayName,
          homeScore: null,
          awayScore: null,
          postponed: false,
          kickoffAt: kickoff,
          rules: [...(row.bd ? [ruleFromCode('body', row.bd, store.settings.customRuleAliases)] : []), ...(row.ou ? [ruleFromCode('total', row.ou, store.settings.customRuleAliases)] : [])],
        };
        workingMatches.push(created);
        destDayMatches.push(created);
        totalCreatedMatches += 1;
      }
    }

    if (totalCreatedMatches === 0 && totalNewTeams === 0) {
      return setBulkError('ရွေးထားသော Channel များတွင် ဤ Match များ အားလုံး ရှိပြီးသားဖြစ်သည်။');
    }
    await save({ ...store, teams: workingTeams, matches: workingMatches });
    setBulkPreview(null);
    setBulkJson('');
    setBulkError('');
    onCompleted?.();
    flash(`Channel ${effectiveBulkTargets.length} ခုသို့ Match ${totalCreatedMatches} ပွဲ${totalNewTeams ? ` · Team အသစ် ${totalNewTeams} သင်း` : ''}${skippedExisting ? ` (ရှိပြီးသား ${skippedExisting} ပွဲ ကျော်ခဲ့သည်)` : ''} ထည့်ပြီးပါပြီ။`);
  };

  return (
    <div className="bulk-import-box">
      <textarea value={bulkJson} onChange={e => { setBulkJson(e.target.value); setBulkPreview(null); setBulkError(''); }} spellCheck={false} placeholder={'[\n  {\n    "nextDay": true,\n    "time": "01:45",\n    "teams": ["လိုင်ယွန်", "ပဲလေ့စ်"],\n    "bd": "D",\n    "ou": "3D"\n  }\n]'}/>
      <div className="bulk-actions">
        <button type="button" className="secondary" onClick={() => { setBulkJson('[\n  {\n    "nextDay": true,\n    "time": "01:45",\n    "teams": ["လိုင်ယွန်", "ပဲလေ့စ်"],\n    "bd": "D",\n    "ou": "3D"\n  },\n  {\n    "nextDay": true,\n    "time": "01:45",\n    "teams": ["လေဗာကူဆင်", "လက်ပေါ့နန်"],\n    "bd": "1-50",\n    "ou": "4+90"\n  }\n]'); setBulkPreview(null); setBulkError(''); }}>နမူနာထည့်မည်</button>
        <button type="button" onClick={parseBulkMatches}>JSON စစ်မည်</button>
      </div>
      {bulkError && <div className="bulk-error">{bulkError}</div>}
      {bulkPreview && (
        <div className="bulk-preview">
          <div className="bulk-summary"><b>✓ Match {bulkPreview.rows.length} ပွဲ မှန်ကန်သည်</b><span>Team အသစ် {Object.keys(bulkPreview.missingCodes).length} သင်း</span></div>
          {Object.keys(bulkPreview.missingCodes).length > 0 && (
            <div className="bulk-team-codes">
              <b>Team အသစ်များအတွက် Quick Entry short code ဖြည့်ပါ</b>
              {Object.keys(bulkPreview.missingCodes).map(name => {
                const rawCode = bulkPreview.missingCodes[name] ?? '';
                const normCode = rawCode.trim().toLowerCase().replace(/\s+/g, '');
                const isDupe = normCode !== '' && bulkDuplicateCodes.has(normCode);
                return (
                  <label key={name} className={isDupe ? 'duplicate-team-code' : undefined}>
                    <span>{name}</span>
                    <input
                      value={rawCode}
                      maxLength={12}
                      placeholder="ဥပမာ ly"
                      onChange={e => {
                        setBulkError('');
                        setBulkPreview(current => current ? { ...current, missingCodes: { ...current.missingCodes, [name]: e.target.value } } : null);
                      }}
                    />
                  </label>
                );
              })}
            </div>
          )}
          <div className="bulk-match-preview">
            {bulkPreview.rows.map((row, index) => (
              <div key={`${row.time}-${index}`}>
                <span>{row.nextDay ? nextDate(activeDate) : activeDate} · {row.time}</span>
                <b>{row.teams[0]} <em>vs</em> {row.teams[1]}</b>
                <small>{row.bd ? `BD ${row.bd}` : ''}{row.bd && row.ou ? ' · ' : ''}{row.ou ? `O/U ${row.ou}` : ''}</small>
              </div>
            ))}
          </div>
          <div className="viber-channel-selector" style={{ marginTop: '12px' }}>
            <div className="analytics-filter-head" style={{ marginBottom: '6px' }}>
              <span className="viber-channel-selector-title" style={{ margin: 0 }}>
                ထည့်သွင်းမည့် Channel များ ({effectiveBulkTargets.length}/{enabledChannels.length})
              </span>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button type="button" className="link" onClick={() => { setBulkTargetChannels([activeBookmaker]); setBulkError(''); }}>လက်ရှိ Channel တစ်ခုတည်း</button>
                <button type="button" className="link" onClick={() => { setBulkTargetChannels(enabledChannels.map(channel => channel.id)); setBulkError(''); }}>Channel အားလုံးရွေးမည်</button>
              </div>
            </div>
            <div className="viber-channel-chips">
              {enabledChannels.map(channel => {
                const checked = effectiveBulkTargets.includes(channel.id);
                return (
                  <label key={channel.id} className={`viber-channel-chip ${checked ? 'active' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={e => {
                        const next = e.target.checked
                          ? [...new Set([...effectiveBulkTargets, channel.id])]
                          : effectiveBulkTargets.filter(id => id !== channel.id);
                        setBulkTargetChannels(next);
                        setBulkError('');
                      }}
                    />
                    <span>{channel.name}</span>
                  </label>
                );
              })}
            </div>
            <small className="viber-channel-hint">
              ရွေးထားသော Channel အားလုံးထဲသို့ Match နှင့် Team အသစ်များ တစ်ခါတည်း ထည့်ပေးမည်။ (ရှိပြီးသား Match/Team များကို မထပ်ပါ)
            </small>
          </div>
          <button type="button" onClick={() => void saveBulkMatches()}>အားလုံးသိမ်းမည်</button>
        </div>
      )}
    </div>
  );
}
