/**
 * LTC level meter — one bar per capture input the decoder listens to, the input
 * that carries timecode highlighted, a FAINT / OK verdict, and the incoming
 * value. Rendered in the TIMECODE panel and the SET TRACKER header so the feed
 * level is visible where the show is run.
 */
import { useLtcStatus } from '@/engine/ltcStatus';

const FAINT = 0.05;
const GOOD = 0.2;

function verdict(level: number): { text: string; fg: string } {
  if (level <= 0.001) return { text: 'NO SIGNAL', fg: '#575d6d' };
  if (level < FAINT) return { text: 'FAINT', fg: '#f36f7c' };
  if (level < GOOD) return { text: 'LOW', fg: '#ffc94d' };
  if (level > 0.98) return { text: 'HOT', fg: '#ffc94d' };
  return { text: 'OK', fg: '#6ee7b7' };
}

export function LtcMeter({ compact = false }: { compact?: boolean }) {
  const ltc = useLtcStatus((s) => s.ltc);
  if (!ltc.state) return null;
  const levels = ltc.channelLevels.length ? ltc.channelLevels : [ltc.level];
  const winner = ltc.autoChannel ? ltc.channel - 1 : 0;
  const v = verdict(ltc.level);
  return (
    <div className={`ltcm${compact ? ' compact' : ''}`} title="LTC feed level per capture input — aim for 20–50 %; FAINT means dropouts and false stops">
      <div className="ltcm-lbl">LTC LEVEL</div>
      <div className="ltcm-bars">
        {levels.map((l, i) => {
          const on = i === winner && ltc.channel > 0;
          const c = l < FAINT ? '#f36f7c' : l < GOOD ? '#ffc94d' : '#6ee7b7';
          return (
            <div key={i} className={`ltcm-in${on ? ' on' : ''}`}>
              <div className="ltcm-num">{levels.length > 1 ? i + 1 : ltc.channel || 1}</div>
              <div className="ltcm-bar"><div style={{ width: `${Math.round(Math.min(1, l) * 100)}%`, background: c }} /></div>
              <div className="ltcm-pct" style={{ color: c }}>{Math.round(l * 100)}%</div>
            </div>
          );
        })}
      </div>
      <div className="ltcm-verdict" style={{ color: v.fg }}>{v.text}{ltc.state === 'online' && ltc.timecode ? ` · ${ltc.timecode}` : ltc.state === 'stopped' ? ' · STOPPED' : ''}</div>
    </div>
  );
}
