/**
 * MATCH TIMECODE [0.72.0] — under a LightAct row in Settings › TRANSPORT, ▾ TIMECODE: each song's TC offset beside the
 * Start TC of its timeline in the project LightAct has open, and one button each way (engine/lightactTimecode.ts).
 */
import { useEffect, useState } from 'react';
import { useTransport } from '@/engine/clock';
import { useLightactApi } from '@/engine/lightactApiStore';
import { lightactToSetList, readIsCurrent, readTimecodes, setListToLightact, timecodeBlocked, timecodeRows, toLightact, toSetList, useLightactTimecode, type TimecodeStep } from '@/engine/lightactTimecode';
import { useLightAct } from '@/engine/lightactStore';
import { useApp } from '@/store/app';
import { useSettings } from './settings';
import type { TransportApp } from './transportPresets';

const STEPS: [TimecodeStep, string][] = [['saving', 'LIGHTACT SAVES A COPY'], ['reading', 'READ IT'], ['writing', 'WRITE THE START TCS'], ['opening', 'LIGHTACT OPENS IT']];
const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

export function LightactTimecode({ app }: { app: TransportApp }) {
  const { step, said, read } = useLightactTimecode();
  const open = useLightactApi((s) => s.project?.path), project = useLightactApi((s) => s.project?.name) || 'its project';
  const songs = useApp((s) => s.songs), fps = useSettings((s) => s.set.fps);
  useLightactApi((s) => s.state);
  useTransport((t) => t.playing);
  useLightAct((s) => s.send.step);
  useLightAct((s) => s.job?.state);
  const [sends, setSends] = useState(false);
  const writes = sends || step === 'writing' || step === 'opening';
  const [ask, setAsk] = useState<'lightact' | 'setlist' | null>(null);
  // (the question was about the project that was open then)
  useEffect(() => setAsk(null), [open]);
  const rows = readIsCurrent(read, open) ? timecodeRows(read, songs, fps) : [];
  const there = toLightact(rows).length, here = toSetList(rows).length, why = timecodeBlocked();
  const off = why ? { 'aria-disabled': true, 'data-help-disabled': why } : {};
  const at = STEPS.findIndex(([s]) => s === step);
  const yes = () => { setAsk(null); if (ask === 'lightact') { setSends(true); void setListToLightact(app).finally(() => setSends(false)); } else lightactToSetList(); };
  return (
    <div className="st-tapp-sub la-tc">
      {rows.length > 0 && <div className="la-tc-head"><span>SONG</span><span>SET LIST</span><span /><span>LIGHTACT</span></div>}
      {rows.map((r) => (
        <div key={r.songId} className={`la-tc-row ${r.state}`}>
          <span title={r.song}>{r.song}</span><span>{r.setList || 'none'}</span><span>{r.state === 'same' ? '=' : r.state === 'differs' ? '≠' : '–'}</span><span>{r.lightact || 'none'}</span><span>{r.why}</span>
        </div>
      ))}
      {step ? (
        <div className="la-send">{STEPS.slice(0, writes ? 4 : 2).map(([s, label], i) => <span key={s} className={`la-step${i < at ? ' done' : i === at ? ' on' : ''}`}>{i < at ? '✓' : i + 1} {label}</span>)}</div>
      ) : ask ? (
        <div className="la-send warn">
          <span>{ask === 'lightact'
            ? `LightAct saves a copy of ${project} as it is now, ${n(there, 'Start TC')} from the set list go${there === 1 ? 'es' : ''} into it, and LightAct opens it. Its picture stops for a few seconds. Change nothing in LightAct until it is done. Your show file stays as it is.`
            : `${n(here, 'TC offset')} of the set list become${here === 1 ? 's' : ''} LightAct's Start TC. The old ones are in the LOG.`}</span>
          <div className="st-act" data-help-title="Yes" data-help={ask === 'lightact' ? 'Do it: LightAct opens a new project with the set list\'s timecode.' : 'Do it: the set list takes LightAct\'s timecode.'} onClick={yes}>YES, DO IT</div>
          <div className="st-act" data-help-title="No" data-help="Leave both as they are." onClick={() => setAsk(null)}>NO</div>
        </div>
      ) : (
        <>
          {said && <div className={`la-send ${said.ok ? 'ok' : 'err'}`}><span>{said.text}</span></div>}
          {rows.length > 0 && !there && !here && <div className="desc">{rows.some((r) => r.state === 'same') ? 'The set list and LightAct have the same timecode.' : 'There is no timecode to match.'}</div>}
          <div className="la-tc-acts">
            {there > 0 && <div className="st-act" data-help-title="Set list to LightAct" {...off} onClick={() => !why && setAsk('lightact')}
              data-help={`Gives ${n(there, 'timeline')} in LightAct the TC offset of its song as Start TC. It goes into a copy of the project, which LightAct then opens; the show file, the order of the timelines and everything on them stay as they are. Asks once more before it starts.`}>SET LIST → LIGHTACT · {there}</div>}
            {here > 0 && <div className="st-act" data-help-title="LightAct to set list" {...off} onClick={() => !why && setAsk('setlist')}
              data-help={`Gives ${n(here, 'song')} of the set list the Start TC of its timeline as TC offset. Nothing changes in LightAct. A song whose timeline has no Start TC keeps its own. Asks once more before it starts.`}>LIGHTACT → SET LIST · {here}</div>}
            <div className="st-act" data-help-title="Read again" {...off} onClick={() => { if (!why) void readTimecodes(app); }}
              data-help="Reads the Start TCs of the project LightAct has open once more, what you have not saved there too. LightAct saves a copy for it, which is deleted again.">{rows.length ? 'READ AGAIN' : 'READ LIGHTACT'}</div>
          </div>
        </>
      )}
    </div>
  );
}
