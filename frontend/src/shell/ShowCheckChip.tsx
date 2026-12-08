import { useRef } from 'react';
import { useShowCheck, type ShowChip, type ShowVerdict } from '@/engine/showCheckStore';

/**
 * SHOW CHECK's verdict in the top bar [0.39.0]: SHOW · OK / NEEDS ATTENTION · n / NOT READY · n, CHECKING… before the first
 * run of a show, nothing without one. Its own component and its one subscription — the chip object, which the runner replaces
 * only when what it shows changes: a re-check that finds the same re-renders nothing, and a verdict change re-renders this
 * chip, never the bar (whose commits repaint canvases). Clicking it opens the SHOW CHECK panel and checks again.
 */

const RANK: Record<ShowVerdict, number> = { OK: 0, 'NEEDS ATTENTION': 1, 'NOT READY': 2 };
const TONE: Record<ShowVerdict, string> = { OK: 'ok', 'NEEDS ATTENTION': 'warn', 'NOT READY': 'bad' };

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function chipText(c: ShowChip): string {
  if (c.verdict === 'NOT READY') return `SHOW · NOT READY · ${c.problems}`;
  if (c.verdict === 'NEEDS ATTENTION') return `SHOW · NEEDS ATTENTION · ${c.warnings}`;
  return c.verdict === 'OK' ? 'SHOW · OK' : 'SHOW · CHECKING…';
}

/** "1 problem, 2 warnings" — what counts toward the verdict */
const counted = (c: ShowChip) => [c.problems > 0 && count(c.problems, 'problem'), c.warnings > 0 && count(c.warnings, 'warning')].filter(Boolean).join(', ');

/** The hover help, from the chip object alone (no time, so it is never stale). */
function chipHelp(c: ShowChip): string {
  if (!c.verdict) return 'SHOW CHECK is looking at the show for the first time. Click: open SHOW CHECK.';
  const extra = [c.notChecked > 0 && `; ${count(c.notChecked, 'check')} could not run`,
    c.acknowledged > 0 && `; ${count(c.acknowledged, 'warning')} acknowledged for tonight`].filter(Boolean).join('');
  if (c.verdict === 'OK') return `SHOW · OK — nothing that this show uses needs you. StruKture checks again every 30 s and after every fix${extra}. Click: open SHOW CHECK.`;
  const more = c.problems + c.warnings - c.top.length;
  const titles = `${c.top.join(' · ')}${more > 0 ? ` · and ${more} more` : ''}`;
  if (c.verdict === 'NEEDS ATTENTION') return `NEEDS ATTENTION — ${counted(c)}: ${titles}. The show runs, but something may not go out the way you built it${extra}. Click: open SHOW CHECK — each finding has its fix.`;
  return `NOT READY — ${counted(c)}: ${titles}. Something goes wrong on stage if you start now${extra}. Click: open SHOW CHECK — each finding has its fix one click away.`;
}

function chipAria(c: ShowChip): string {
  if (!c.verdict) return 'Show check: checking — open SHOW CHECK';
  return `Show check: ${c.verdict}${c.verdict === 'OK' ? '' : `, ${counted(c)}`} — open SHOW CHECK`;
}

function openShowCheck(): void {
  void import('@/engine/mcpView').then((m) => m.showInApp({ panel: 'showcheck' }));
  void import('@/engine/showCheck').then((m) => m.runShowCheck({ reason: 'chip' }));
}

export function ShowCheckChip() {
  const chip = useShowCheck((s) => s.chip);
  // the dot pulses once when the verdict gets worse (a new key restarts its animation, as .mcpdot); CHECKING… for a new
  // show forgets the last verdict, so the first one of a show does not pulse
  const seen = useRef<{ chip: ShowChip | null; verdict: ShowVerdict | null; pulses: number }>({ chip: null, verdict: null, pulses: 0 });
  const s = seen.current;
  if (chip && chip !== s.chip) {
    if (chip.verdict && s.verdict && RANK[chip.verdict] > RANK[s.verdict]) s.pulses++;
    s.chip = chip;
    s.verdict = chip.verdict;
  }
  if (!chip) return null;
  const tone = chip.verdict ? TONE[chip.verdict] : 'idle';
  return (
    <>
      <button type="button" className={`scchip ${tone}`} data-help-title="SHOW CHECK" data-help={chipHelp(chip)} aria-label={chipAria(chip)} onClick={openShowCheck}>
        <span key={s.pulses} className={`scdot${s.pulses ? ' pulse' : ''}`} />
        {chip.verdict === 'NEEDS ATTENTION'
          // "NEEDS" drops out on a narrow window (shell.css), so the chip leaves the layout tabs their room; the hover help,
          // the aria-label and the panel keep the full words
          ? <>SHOW · <span className="scchip-long">NEEDS </span>ATTENTION · {chip.warnings}</>
          : chipText(chip)}
      </button>
      <span className="scchip-live" aria-live="polite">{chip.verdict ? `Show check: ${chip.verdict}` : ''}</span>
    </>
  );
}
