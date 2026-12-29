/**
 * SEND TO OPEN LIGHTACT [0.70.0] — the footer's button for lightactSend.ts, and the strip above the footer: what a second
 * click will do, the four steps while it runs, how it ended.
 */
import { useEffect, useState } from 'react';
import { holdLightactApi, useLightactApi } from '@/engine/lightactApiStore';
import { sendBlocked, sendToLightAct } from '@/engine/lightactSend';
import { useLightAct, type SendStep } from '@/engine/lightactStore';
import { useTransport } from '@/engine/clock';

const ARM_MS = 12_000;
const STEPS: [SendStep, string][] = [['saving', 'LIGHTACT SAVES A COPY'], ['reading', 'READ IT'], ['exporting', 'EXPORT THE SONGS'], ['opening', 'LIGHTACT OPENS IT']];

export function LightActSend({ running, songs }: { running: boolean; songs: number }) {
  const { step, said } = useLightAct((s) => s.send);
  const project = useLightactApi((s) => s.project);
  useLightactApi((s) => s.state);
  useTransport((t) => t.playing);
  const [armed, setArmed] = useState(false);
  useEffect(() => holdLightactApi(), []);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(t);
  }, [armed]);
  const why = sendBlocked();
  const sure = armed && !why && !running && !step;
  const many = `${songs} song${songs === 1 ? '' : 's'}`;
  const at = STEPS.findIndex(([s]) => s === step);
  const click = () => {
    if (!why && !sure) { useLightAct.setState({ send: { step: null, said: null } }); setArmed(true); return; }
    setArmed(false);
    void sendToLightAct();                          // with a reason against it, it says that and sends nothing
  };
  return (
    <>
      {step ? (
        <div className="la-send">{STEPS.map(([s, label], i) => <span key={s} className={`la-step${i < at ? ' done' : i === at ? ' on' : ''}`}>{i < at ? '✓' : i + 1} {label}</span>)}</div>
      ) : sure ? (
        <div className="la-send warn">LightAct saves a copy of {project?.name || 'its project'} as it is now, {many} go{songs === 1 ? 'es' : ''} into the copy, and LightAct opens it. Its picture stops for a few seconds. Change nothing in LightAct until it is done. Your show file stays as it is.</div>
      ) : said ? (
        <div className={`la-send ${said.ok ? 'ok' : 'err'}`}><span>{said.text}</span><span className="rt-del" data-help-title="Close" data-help="Hide this message." onClick={() => useLightAct.setState({ send: { step: null, said: null } })}>✕</span></div>
      ) : null}
      {!running && !step && (
        <div className={`cbtn la-sendbtn ${sure ? 'armed' : 'cyan'}${why ? ' off' : ''}`} aria-disabled={why ? true : undefined} data-help-title="Send to open LightAct" data-help-disabled={why || undefined}
          data-help={`Puts ${many} into the project LightAct has open on this computer, and LightAct opens the result: no file to open by hand. It works on a copy, with what you have not saved in LightAct too; the show file stays as it is. Asks once more before it starts.`}
          onClick={click}>{sure ? 'SEND NOW' : 'SEND TO OPEN LIGHTACT'}</div>
      )}
    </>
  );
}
