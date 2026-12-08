/**
 * NOTCH PARAMETERS… — pick a block, pick a composition, tick the exposed parameters to make
 * lanes for. A block supplies parameter *definitions* (exact ids, channel counts, ranges, the value
 * stored in the project); it does not supply an animation, so every lane is created empty, playing
 * an explicit constant the user reviews here.
 *
 * What cannot become a curve — a video resource, an export with no usable range — is listed with
 * its reason instead of being left out or turned into a number.
 */
import { useEffect, useMemo, useState } from 'react';
import { chooseComposition, closeNotchBrowser, createFromNotch, defaultChoice, inspectNotchBlock, useLightAct, type ParameterChoice } from '@/engine/lightactStore';
import { activeParameters, findComposition, parameterUsable } from '@/engine/notchProfiles';
import { E, PARAMETER_ARITY } from '@/engine/state';
import { useKeyframes } from '@/engine/keyframes';
import { log } from '@/log/log';

export function NotchBrowserDialog() {
  const s = useLightAct();
  useKeyframes((k) => k.rev);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Record<string, ParameterChoice>>({});
  const composition = s.profile && s.compositionGuid ? findComposition(s.profile, s.compositionGuid) : undefined;
  useEffect(() => { setChosen({}); }, [s.compositionGuid, s.profile?.source.sha256]);
  useEffect(() => {
    if (!s.notchOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeNotchBrowser(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.notchOpen]);
  const taken = useMemo(() => new Set(E.paramGroups.flatMap((g) => g.components.map((c) => c.notchBinding ? `${c.notchBinding.compositionGuid}|${c.notchBinding.propertyUniqueId}` : '')).filter(Boolean)), [s.rev, s.notchOpen]);
  if (!s.notchOpen) return null;

  const needle = q.trim().toLowerCase();
  const params = composition ? activeParameters(composition).filter((p) => !needle || `${p.name} ${p.group} ${p.ownerName} ${p.xmlUniqueId}`.toLowerCase().includes(needle)) : [];
  const picked = Object.values(chosen);
  const toggle = (id: string, on: boolean) => setChosen((c) => { const next = { ...c }; const p = composition?.parameters.find((x) => x.xmlUniqueId === id); if (on && p) next[id] = defaultChoice(p); else delete next[id]; return next; });
  const patch = (id: string, fn: (c: ParameterChoice) => ParameterChoice) => setChosen((c) => (c[id] ? { ...c, [id]: fn(c[id]) } : c));

  return (
    <div className="st-scrim la-scrim" onClick={closeNotchBrowser}>
      <div className="la-modal" onClick={(e) => e.stopPropagation()}>
        <div className="la-head">
          <div className="la-title">NOTCH PARAMETERS</div>
          <div className="la-sub">a block's exposed parameters as named lanes · the block is read, never loaded or run</div>
          <div className="about-close" title="close (Esc)" onClick={closeNotchBrowser}>✕</div>
        </div>

        <div className="la-bar">
          <div className={`cbtn cyan${s.notchBusy ? ' off' : ''}`} onClick={() => { if (!s.notchBusy) void inspectNotchBlock(); }}>{s.notchBusy ? 'READING…' : s.profile ? 'READ ANOTHER BLOCK…' : 'CHOOSE A BLOCK (.dfxdll)…'}</div>
          {s.profile && <div className="la-file" title={`${s.profile.source.path ?? s.profile.source.fileName}\nSHA-256 ${s.profile.source.sha256}\nNotch ${s.profile.source.notchBuild} · read ${s.profile.inspectedAt}`}>{s.profile.source.fileName} · {(s.profile.source.byteSize / 1048576).toFixed(0)} MB · {s.profile.source.sha256.slice(0, 12)}…</div>}
        </div>
        {s.helper && !s.helper.ok && <div className="la-note warn">{s.helper.reason}</div>}
        {s.notchError && <div className="la-note err">{s.notchError}</div>}
        {s.profileDiff && <div className="la-note warn">This is another revision of a block this song already has parameters from: {s.profileDiff.added.length} added · {s.profileDiff.removed.length} removed · {s.profileDiff.changed.length} changed. Lanes bound to the old revision keep their keys; their bindings need a review before the next export.{s.profileDiff.removed.length > 0 && <> Removed: {s.profileDiff.removed.slice(0, 6).map((r) => r.name).join(', ')}{s.profileDiff.removed.length > 6 ? '…' : ''}.</>}</div>}
        {s.profile?.warnings.map((w) => <div key={w} className="la-note warn">{w}</div>)}

        {s.profile && (
          <div className="la-cols">
            <div className="la-comps">
              <div className="la-h">COMPOSITION</div>
              {s.profile.compositions.map((c) => {
                const n = c.parameters.filter(parameterUsable).length;
                return (
                  <div key={c.guid || c.xmlIndex} className={`la-comp${c.guid === s.compositionGuid ? ' on' : ''}${c.guid ? '' : ' off'}`} title={`${c.name}\nGUID ${c.guid || '— none: cannot be bound'}\nindex ${c.xmlIndex} in the block`} onClick={() => { if (c.guid) chooseComposition(c.guid); }}>
                    <span>{c.name || `composition ${c.xmlIndex + 1}`}</span><em>{n}</em>
                  </div>
                );
              })}
            </div>
            <div className="la-params">
              {!composition && <div className="la-empty">Pick the composition this song plays. Parameters are identified by the block's bytes, the composition's GUID and their exact id — a name or a position in the list is never an identity.</div>}
              {composition && (
                <>
                  <div className="la-bar">
                    <input className="rz-q" value={q} placeholder="filter by name, group, node or id…" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
                    <div className="la-count">{params.length} exposed · {params.filter(parameterUsable).length} usable</div>
                  </div>
                  <div className="la-list">
                    {params.map((p) => {
                      const id = p.xmlUniqueId;
                      const usable = parameterUsable(p);
                      const has = taken.has(`${composition.guid}|${id}`);
                      const c = chosen[id];
                      return (
                        <div key={id} className={`la-param${usable ? '' : ' off'}${c ? ' on' : ''}`}>
                          <div className="la-prow" title={`${id}\n${p.provenance}`}>
                            <input type="checkbox" disabled={!usable || has} checked={!!c} onChange={(e) => toggle(id, e.target.checked)} />
                            <div className="la-pname">{p.name}</div>
                            <div className="la-pmeta">{p.group}{p.ownerName && p.ownerName !== p.name ? ` · ${p.ownerName}` : ''} · {p.channels === 1 ? 'float' : `${p.channels} channels`}{p.range.min != null ? ` · ${p.range.rawMin.replace(/\.?0+$/, '')}…${p.range.rawMax.replace(/\.?0+$/, '')}` : ''}</div>
                            {has && <div className="la-tag">HAS A LANE</div>}
                          </div>
                          {!usable && <div className="la-why">{p.unsupportedReason ?? 'not a numeric export'}</div>}
                          {c && (
                            <div className="la-choice">
                              {c.parameter.channels > 1 && (
                                <select value={c.kind} title="four channels are four channels: nothing in the block says they are RGBA" onChange={(e) => patch(id, (x) => ({ ...x, kind: e.target.value as ParameterChoice['kind'] }))}>
                                  {(['vec2', 'vec3', 'vec4', 'color'] as const).filter((k) => PARAMETER_ARITY[k] === c.parameter.channels).map((k) => <option key={k} value={k}>{k}</option>)}
                                </select>
                              )}
                              {c.labels.map((label, i) => (
                                <span key={i} className="la-comp-edit">
                                  {c.parameter.channels > 1 && <input className="la-lbl" value={label} spellCheck={false} title="component label" onChange={(e) => patch(id, (x) => ({ ...x, labels: x.labels.map((l, k) => (k === i ? e.target.value : l)) }))} />}
                                  <input className="la-num" type="number" min={0} max={1} step={0.01} value={c.constants[i]} title={`the lane's explicit constant until it is keyed (0–1 of the exposed range). Stored in the block: ${p.storedValue.raw} — a candidate, not a guaranteed runtime default`} onChange={(e) => patch(id, (x) => ({ ...x, constants: x.constants.map((v, k) => (k === i ? Math.max(0, Math.min(1, Number(e.target.value) || 0)) : v)) }))} />
                                </span>
                              ))}
                              <span className="la-hint">constant until keyed · stored {p.storedValue.raw}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {!params.length && <div className="la-empty">{needle ? 'Nothing matches the filter.' : 'This composition exposes nothing.'}</div>}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
        {!s.profile && !s.notchBusy && <div className="la-empty">Choose the block the show plays. StruKture reads which parameters it exposes and makes a named lane for each one you tick — the animation is yours to key, generate or bake; nothing is invented from the block.</div>}

        <div className="la-foot">
          <div className="la-hint">{E.songId ? `${picked.length} ticked → ${picked.reduce((n, c) => n + c.labels.length, 0)} lane${picked.reduce((n, c) => n + c.labels.length, 0) === 1 ? '' : 's'} in the active song` : 'load a song first: parameters belong to a song'}</div>
          <div className={`cbtn pink${picked.length && composition && s.profile && E.songId ? '' : ' off'}`} onClick={() => {
            if (!picked.length || !composition || !s.profile || !E.songId) return;
            const out = createFromNotch(s.profile, composition, picked);
            if (out.skipped.length) log('warn', 'keyframes', `not created: ${out.skipped.join(' · ')}`);
            if (out.created) { setChosen({}); closeNotchBrowser(); }
          }}>CREATE LANES</div>
        </div>
      </div>
    </div>
  );
}
