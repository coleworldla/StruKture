/**
 * SHOW CHECK [0.39.0] — is the show ready? The verdict, then every finding by area, the worst area first: how bad it is,
 * what goes wrong on stage, the songs, routes or engines it is about and a button to its fix; below, what is being
 * confirmed, what could not be checked and what was acknowledged for tonight. It shows the report the runner published
 * (engine/showCheck.ts) and changes nothing itself: a fix button runs its own action (engine/showCheckActions.ts), on a click.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { AREA_ORDER, orderShowItems, useShowCheck, type ShowArea, type ShowFix, type ShowItem, type ShowNotChecked, type ShowReport, type ShowSeverity, type ShowSubject } from '@/engine/showCheckStore';
import { useTransport } from '@/engine/clock';
import { useProject } from '@/engine/projectStore';
import { openShowCheckGuide } from '@/engine/showCheckGuide';
import './ShowCheck.css';

const SEV_WORD: Record<ShowSeverity, string> = { problem: 'PROBLEM', warning: 'WARNING', info: 'NOTE' };
const SEV_NAME: Record<ShowSeverity, string> = { problem: 'problem', warning: 'warning', info: 'note' };
const TONE = { OK: 'ok', 'NEEDS ATTENTION': 'warn', 'NOT READY': 'bad' } as const;
/** subject chips shown before +N MORE */
const SUBJECTS_SHOWN = 6;
/** opening the panel runs the slower reads too when the last such run is older than this */
const DEEP_AGE_MS = 60_000;
/** areas a show uses only when it was set up for them: all off + an empty set list = a fresh project */
const BEYOND_PLAYBACK: ReadonlySet<ShowArea> = new Set<ShowArea>(['TIMECODE', 'OUTPUTS', 'DECKS & LIVE', 'INTEGRATIONS']);
/** what a subject id's kind (`kind:key`, the kinds the checks give) is called, for +N MORE */
const KIND_NOUN: Record<string, string> = { song: 'song', route: 'route', engine: 'engine', app: 'transport app', port: 'port', osc: 'receiver', net: 'destination', target: 'route target', uses: 'reader', drive: 'drive', 'tc-out': 'timecode output' };

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const clock = (ms: number, seconds = false) => new Date(ms).toTimeString().slice(0, seconds ? 8 : 5);

/** A fix button: its action, which then brings its view forward — or only its view. */
function pressFix(fix: ShowFix, title: string): void {
  if (fix.act) void import('@/engine/showCheckActions').then((m) => m.runShowFix(fix, title));
  else if (fix.show) {
    const show = fix.show;
    void import('@/engine/mcpView').then((m) => m.showInApp(show));
  }
}

/** A subject chip's fix: its own, else its song in SET LIST or its route in ROUTING; null = a label only. */
function subjectFix(s: ShowSubject): ShowFix | null {
  if (s.fix) return s.fix;
  if (s.songId) return { label: 'OPEN IN SET LIST', help: `Open ${s.label} in SET LIST with its ⋯ menu.`, show: { setList: s.songId } };
  if (s.routeId) return { label: 'SHOW ROUTE', help: 'Flash this route in ROUTING; a route of another song shows when that song is active.', show: { route: s.routeId } };
  return null;
}

function subjectsNoun(list: readonly ShowSubject[]): string {
  const kinds = new Set(list.map((s) => s.id.split(':')[0]));
  const one = kinds.size === 1 ? KIND_NOUN[[...kinds][0]] : undefined;
  return one ? ` ${list.length === 1 ? one : `${one}s`}` : '';
}

/** The time, again every second: BEING CONFIRMED counts down while it is open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Why a fix does nothing now: held on a STANDBY (BACKUP [0.43.0], X20 — it runs on the LIVE computer), or waiting for a stop */
function fixWaits(fix: ShowFix, playing: boolean): string | undefined {
  if (fix.standby) return fix.help;
  return fix.disabledWhilePlaying && playing ? fix.disabledWhilePlaying : undefined;
}

function FixButton({ fix, title, primary }: { fix: ShowFix; title: string; primary?: boolean }) {
  const playing = useTransport((s) => s.playing);
  const why = fixWaits(fix, playing);
  return (
    <button type="button" className={`cbtn sc-btn${primary ? ' cyan' : ''}`} data-help-title={fix.label} data-help={fix.help}
      aria-label={`${fix.label} — ${title}`} aria-disabled={why ? true : undefined} data-help-disabled={why}
      onClick={() => { if (!why) pressFix(fix, title); }}>{fix.label}</button>
  );
}

function SubjectChip({ s }: { s: ShowSubject }) {
  const playing = useTransport((st) => st.playing);
  const fix = subjectFix(s);
  if (!fix) return <span className="sc-subj static">{s.label}</span>;
  const why = fixWaits(fix, playing);
  return (
    <button type="button" className="sc-subj" data-help-title={s.label} data-help={fix.help} aria-label={`${fix.label} — ${s.label}`}
      aria-disabled={why ? true : undefined} data-help-disabled={why}
      onClick={() => { if (!why) pressFix(fix, s.label); }}>{s.label}</button>
  );
}

function Subjects({ list }: { list: readonly ShowSubject[] }) {
  const [all, setAll] = useState(false);
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, SUBJECTS_SHOWN);
  const rest = list.slice(shown.length);
  return (
    <div className="sc-subjects">
      {shown.map((s) => <SubjectChip key={s.id} s={s} />)}
      {rest.length > 0 && (
        <button type="button" className="sc-subj more" data-help-title={`+${rest.length} MORE`}
          data-help={`Show the other ${rest.length}${subjectsNoun(rest)} this finding is about.`} onClick={() => setAll(true)}>+{rest.length} MORE</button>
      )}
    </div>
  );
}

function Item({ item, now }: { item: ShowItem; now?: number }) {
  const pending = item.state === 'checking';
  const when = pending && item.confirmAt != null
    ? `checking again in ${Math.max(1, Math.ceil((item.confirmAt - (now ?? Date.now())) / 1000))} s`
    : `since ${clock(item.since)}`;
  const ack = () => void import('@/engine/showCheck').then((m) => m.acknowledgeShowItem(item.key));
  const undo = () => void import('@/engine/showCheck').then((m) => m.unacknowledgeShowItem(item.key));
  return (
    <li className={`sc-item sev-${item.severity}${pending || item.state === 'acknowledged' ? ` ${item.state}` : ''}`}>
      <div className="sc-ihead">
        <span className={`sc-sev ${item.severity}`}>{SEV_WORD[item.severity]}</span>
        <span className="sc-title">{item.title}</span>
        <span className="sc-since">{when}</span>
      </div>
      <div className="sc-detail">{item.detail}</div>
      {/* its check could not run this pass (also under NOT CHECKED): what it counted still counts, as it was last seen */}
      {item.stale && <div className="sc-stale">Not checked again this time — {item.stale}. It counts as last seen until a check sees it gone.</div>}
      <Subjects list={item.subjects} />
      <div className="sc-actions">
        {item.fix && <FixButton fix={item.fix} title={item.title} primary />}
        {item.also && <FixButton fix={item.also} title={item.title} />}
        {item.state === 'counted' && item.severity === 'warning' && (
          <button type="button" className="cbtn sc-btn" aria-label={`ACKNOWLEDGE — ${item.title}`} data-help-title="ACKNOWLEDGE"
            data-help={`Leave “${item.title}” for tonight: it stops counting toward the verdict until it changes (another song, route or port) or StruKture restarts. It stays listed under ACKNOWLEDGED, where UNDO brings it back. Never saved with the show.`}
            onClick={ack}>ACKNOWLEDGE</button>
        )}
        {item.state === 'acknowledged' && (
          <button type="button" className="cbtn sc-btn" aria-label={`UNDO — ${item.title}`} data-help-title="UNDO"
            data-help={`Count “${item.title}” toward the verdict again.`} onClick={undo}>UNDO</button>
        )}
      </div>
    </li>
  );
}

/** The counted findings and the notes, by area: areas with a problem first, then warnings only, then notes only. */
function Areas({ items }: { items: readonly ShowItem[] }) {
  const groups: { area: ShowArea; list: ShowItem[] }[] = [];
  for (const i of orderShowItems(items)) {
    if (groups[groups.length - 1]?.area !== i.area) groups.push({ area: i.area, list: [] });
    groups[groups.length - 1].list.push(i);
  }
  return (
    <>
      {groups.map((g) => {
        const tally = (['problem', 'warning', 'info'] as const).map((sev) => [sev, g.list.filter((i) => i.severity === sev).length] as const)
          .filter(([, n]) => n > 0).map(([sev, n]) => count(n, SEV_NAME[sev]));
        return (
          <section key={g.area} className="sc-area" aria-label={g.area}>
            <h3>{[g.area, ...tally].join(' · ')}</h3>
            <ul className="sc-list">{g.list.map((i) => <Item key={i.key} item={i} />)}</ul>
          </section>
        );
      })}
    </>
  );
}

/** A collapsed section: its toggle and, opened, its list. */
function Fold({ label, n, help, children }: { label: string; n: number; help: string; children: () => ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!n) return null;
  return (
    <section className="sc-fold" aria-label={label}>
      <button type="button" className="sc-foldbtn" aria-expanded={open} data-help-title={`${label} (${n})`} data-help={help} onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} {label} ({n})
      </button>
      {open && children()}
    </section>
  );
}

function PendingList({ items }: { items: readonly ShowItem[] }) {
  const now = useNow();
  return <ul className="sc-list">{orderShowItems(items).map((i) => <Item key={i.key} item={i} now={now} />)}</ul>;
}

function NotCheckedList({ list }: { list: readonly ShowNotChecked[] }) {
  const sorted = [...list].sort((a, b) => AREA_ORDER.indexOf(a.area) - AREA_ORDER.indexOf(b.area));
  return (
    <ul className="sc-list">
      {sorted.map((n) => (
        <li key={n.id} className="sc-nc">
          <span className="sc-tag">{n.area}</span>
          <span className="sc-nctext"><b>{n.title}</b> — {n.why}</span>
          {n.fix && <FixButton fix={n.fix} title={n.title} />}
        </li>
      ))}
    </ul>
  );
}

function Banner({ report }: { report: ShowReport }) {
  const counted = report.items.filter((i) => i.state === 'counted');
  const problems = counted.filter((i) => i.severity === 'problem').length;
  const warnings = counted.filter((i) => i.severity === 'warning').length;
  const v = report.verdict;
  const line = v === 'NOT READY' ? `${count(problems, 'problem')} — the show will not run as built. Fix these first.`
    : v === 'NEEDS ATTENTION' ? `${count(warnings, 'warning')} — the show runs, but something may not go out the way you built it.`
      : 'Nothing that is in use needs you.';
  return (
    <div className={`sc-verdict ${TONE[v]}`} role="status">
      <div className="sc-vmain"><span className="sc-vword">{v}</span><span className="sc-vline">{line}</span></div>
      <div className="sc-vhost">
        {report.app}{report.platform ? ` · ${report.platform}` : ''}
        {report.browser && <div>browser page — timecode ports, network, decks and MCP are checked in the desktop app</div>}
      </div>
    </div>
  );
}

/** OK: a calm line, and what SHOW CHECK looked at, area by area. */
function OkBlock({ report }: { report: ShowReport }) {
  const fresh = report.items.some((i) => i.id === 'set-list-empty') && report.checked.every((c) => !BEYOND_PLAYBACK.has(c.area) || c.what === null);
  return (
    <div className="sc-ok">
      <div className="sc-okhead">✓ Nothing that is in use needs you</div>
      {fresh && <div className="sc-fresh">Nothing is in use yet beyond playback — add songs to the SET LIST.</div>}
      {report.checked.length > 0 && (
        <div className="sc-checked">
          <div className="sc-checkedh">Checked:</div>
          <ul>
            {report.checked.map((c) => (
              <li key={c.area} className={c.what === null ? 'off' : undefined}><span>{c.area}</span>{c.what ?? 'not in use'}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The panel's caption: when it last looked. */
export function ShowCheckCaption() {
  const started = useProject((s) => s.started);
  const report = useShowCheck((s) => s.report);
  const running = useShowCheck((s) => s.running);
  if (!started) return <>open a project to check it</>;
  if (running || !report) return <>checking…</>;
  return <>checked {clock(report.checkedAt, true)} · every 30 s</>;
}

/** CHECK NOW and GUIDE in the panel's header. */
export function ShowCheckExtras() {
  const started = useProject((s) => s.started);
  const running = useShowCheck((s) => s.running);
  const checkNow = () => {
    if (!running) void import('@/engine/showCheck').then((m) => m.runShowCheck({ reason: 'check-now', deep: true, operator: true }));
  };
  return (
    <>
      {started && (
        <button type="button" className="cbtn sc-hbtn" aria-disabled={running || undefined} aria-busy={running || undefined} data-help-title="CHECK NOW"
          data-help="Run every check now instead of waiting for the next pass (every 30 s), including the slower reads — song files on disk while stopped, the output device names, the song library and the ESSENTIA analyses. It only reads; nothing in the show changes."
          data-help-disabled={running ? 'SHOW CHECK is running — it takes a few seconds.' : undefined} onClick={checkNow}>{running ? 'CHECKING…' : 'CHECK NOW'}</button>
      )}
      <button type="button" className="cbtn sc-hbtn" data-help-title="GUIDE"
        data-help="Open the USER GUIDE at SHOW CHECK: what each verdict means, what the checks look at and what they cannot see." onClick={openShowCheckGuide}>GUIDE</button>
    </>
  );
}

export function ShowCheckPanel() {
  const started = useProject((s) => s.started);
  const report = useShowCheck((s) => s.report);
  useEffect(() => {
    // opened: the slower reads too, when the last deep run is more than a minute old (focus stays where it is)
    void import('@/engine/showCheck').then((m) => {
      if (useProject.getState().started && Date.now() - m.lastDeepRunAt() > DEEP_AGE_MS) void m.runShowCheck({ reason: 'panel', deep: true, operator: true });
    });
  }, []);

  if (!started) return <div className="sc-body"><div className="sc-empty">Open or create a show — SHOW CHECK looks at it then.</div></div>;
  if (!report) {
    return (
      <div className="sc-body">
        <div className="sc-verdict idle" role="status">
          <div className="sc-vmain"><span className="sc-vword">CHECKING…</span><span className="sc-vline">SHOW CHECK is looking at the show — the first pass takes a few seconds.</span></div>
        </div>
      </div>
    );
  }
  const listed = report.items.filter((i) => i.state === 'counted' || i.state === 'note');
  const pending = report.items.filter((i) => i.state === 'checking');
  const acked = report.items.filter((i) => i.state === 'acknowledged');
  const nc = report.notChecked.length;
  return (
    <div className="sc-body">
      <Banner report={report} />
      {report.verdict === 'OK' && <OkBlock report={report} />}
      <Areas items={listed} />
      <Fold label="BEING CONFIRMED" n={pending.length}
        help={`Show the ${count(pending.length, 'finding')} SHOW CHECK has just seen and is confirming — things that settle by themselves, like joining the DJ network. ${pending.length === 1 ? 'It does' : 'They do'} not count yet.`}>
        {() => <PendingList items={pending} />}
      </Fold>
      <Fold label="NOT CHECKED" n={nc}
        help={`Show the ${count(nc, 'check')} that ${nc === 1 ? 'applies' : 'apply'} to this show but could not run now, and why. ${nc === 1 ? 'It never counts' : 'They never count'} as OK.`}>
        {() => <NotCheckedList list={report.notChecked} />}
      </Fold>
      <Fold label="ACKNOWLEDGED" n={acked.length} help={`Show the ${count(acked.length, 'warning')} acknowledged for tonight.`}>
        {() => <ul className="sc-list">{orderShowItems(acked).map((i) => <Item key={i.key} item={i} />)}</ul>}
      </Fold>
      <div className="sc-foot">
        {count(report.passed, 'check')} passed · {report.notApplicable} {report.notApplicable === 1 ? 'does' : 'do'} not apply to this show · SHOW CHECK only reads — it never changes the show; the buttons do only what they say.
      </div>
    </div>
  );
}
