/**
 * The route menu [0.42.0] (D10): right-click a live value that is a ROUTING source — a REALTIME lane or dot, a KEYFRAMES
 * or SIGNAL NOTES lane (from their own menus), an ESSENTIA meter, a DECK VIEWER deck, a LIVE ANALYSIS band, ROUTING's own
 * readout — and make an OSC, MIDI CC, MIDI NOTE or DMX route from it, at the address + ROUTE would give it (engine/
 * routeFrom); the new route flashes in ROUTING. It names the routes that already read the source (a click flashes one),
 * and on ROUTING's readout it offers OVERRIDE / RELEASE OVERRIDE first. Several sources (a deck's seven, ON·BEAT and
 * PHASE·BEAT) show as chips. Over every panel, floating ones too (the KEYFRAMES dialog's layer); a click outside, a right
 * press outside (the right-click then lands on what is under it) or Esc (useKeyboard) closes it.
 */
import { closeRouteMenu, useRouteMenu } from './routeMenuStore';
import { Chip, Item } from './kfMenuParts';
import { wsSize } from './wsRef';
import { addRouteFrom, routeFromPlan, ROUTE_FROM_KINDS, type RouteFromKind } from '@/engine/routeFrom';
import { frameIndex, mappings, routeActive, routeLive, routesReading, useRouting, type Mapping, type RouteSource } from '@/engine/routing';
import { releaseRouteOverride, routeOverrideOf, setRouteOverride, useRouteOverrides } from '@/engine/gateRuntime';
import { showInApp } from '@/engine/mcpView';
// (the playhead, or a running FILLER's place in its loop [0.58.0]: an OVERRIDE starts at the OUT the row shows)
import { engineNow as now } from '@/engine/fillers';
import { log } from '@/log/log';
import './routeMenu.css';

const WIDTH = 300;
/** the ALREADY ROUTED rows shown (the caption counts them all) */
const READING_ROWS = 4;
const ICON: Record<RouteFromKind, string> = { 'OSC': '→', 'MIDI CC': '♪', 'MIDI NOTE': '♪', 'DMX': '▤' };

/** The chips' labels: what tells the sources apart — LOW, MID … for one deck's seven, the whole name otherwise. */
function chipLabels(sources: readonly RouteSource[]): string[] {
  const head = (n: string) => { const i = n.lastIndexOf('·'); return i > 0 ? n.slice(0, i) : null; };
  const first = head(sources[0]?.name ?? '');
  const shared = first !== null && sources.every((s) => head(s.name) === first);
  return sources.map((s) => (shared ? s.name.slice(first!.length + 1) : s.name));
}

/** An ALREADY ROUTED row: where the route goes, and whether it plays now. */
function readingText(m: Mapping): string {
  return `${m.addr}${m.kind === 'OSC' ? ` (${m.target})` : ''}${routeActive(m) ? '' : ' (another song)'}${m.on ? '' : ' · off'}`;
}

/** ROUTING's readout: OVERRIDE the row at the OUT it shows (before BLACKOUT — N8), or release its OVERRIDE. */
function OverrideItem({ m }: { m: Mapping }) {
  if (routeOverrideOf(m.id) !== null) {
    return <Item icon="✕" name="RELEASE OVERRIDE" fg="#ffc94d" help="Release the OVERRIDE: the route follows its source again."
      onClick={() => { releaseRouteOverride(m.id, 'by hand'); closeRouteMenu(); }} />;
  }
  const why = !m.on ? 'Switch the route on to OVERRIDE it.' : !routeActive(m) ? 'This route plays with another song — OVERRIDE works on the active song\'s routes.' : '';
  return <Item icon="◉" name="OVERRIDE" fg="#ffc94d" off={!!why} title={why || undefined}
    help="OVERRIDE this route at the OUT it shows now — never saved; released by double-click, ✕ RELEASE, PANIC."
    onClick={() => {
      const t = now();
      const r = setRouteOverride(m.id, routeLive(m, t, frameIndex(t)).beforeOverride ?? 0);
      if (!r.ok) log('warn', 'routing', `${m.src} · OVERRIDE refused — ${r.error}`);
      closeRouteMenu();
    }} />;
}

export function RouteFromValueMenu() {
  const menu = useRouteMenu((s) => s.menu);
  // the addresses, ALREADY ROUTED and OVERRIDE follow the routes while it is open
  useRouting((s) => s.rev);
  useRouteOverrides((s) => s.rev);
  if (!menu) return null;
  const src = menu.sources[menu.pick] ?? menu.sources[0];
  if (!src) return null;
  const close = closeRouteMenu;
  const reading = routesReading(src.v);
  const row = menu.routeId ? mappings().find((m) => m.id === menu.routeId) : undefined;
  const plans = ROUTE_FROM_KINDS.map((kind) => ({ kind, plan: routeFromPlan(src, kind, menu.from) }));
  const labels = menu.sources.length > 1 ? chipLabels(menu.sources) : [];
  // clamped to the workspace as LaneMenu is: its rows' height estimated, not measured
  const rows = 1 + (labels.length ? 1.6 : 0) + (reading.length ? 1 + Math.min(READING_ROWS, reading.length) : 0) + (row ? 1 : 0) + ROUTE_FROM_KINDS.length;
  const ws = wsSize();
  return (
    <>
      <div className="scrim kfscrim" onClick={close} onPointerDown={(e) => { if (e.button === 2) close(); }} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="menu ntmenu kfmenu rtmenu" data-help-context="ROUTE MENU" onContextMenu={(e) => e.preventDefault()}
        style={{ left: Math.max(0, Math.min(menu.x, ws.w - WIDTH - 8)), top: Math.max(0, Math.min(menu.y, ws.h - rows * 27 - 24)), width: WIDTH }}>
        <div className="cap" style={{ color: src.color }}>{`ROUTE · ${src.name} · from ${menu.from}`}</div>
        {labels.length > 0 && (
          <div className="kfm-row rtm-srcs"><div className="kfm-chips">
            {menu.sources.map((s, i) => (
              <Chip key={s.v} on={i === menu.pick} title={s.name} help={`Make the route from ${s.name}.`}
                onClick={() => useRouteMenu.setState({ menu: { ...menu, pick: i } })}>{labels[i]}</Chip>
            ))}
          </div></div>
        )}
        {reading.length > 0 && (
          <>
            <div className="rtm-sec">{`ALREADY ROUTED · ${reading.length}`}</div>
            {reading.slice(0, READING_ROWS).map((m) => (
              <Item key={m.id} icon="↗" name={readingText(m)} fg="#8a90a0" help="Open ROUTING and flash this route."
                onClick={() => { void showInApp({ route: m.id }); close(); }} />
            ))}
            {reading.length > READING_ROWS && <div className="rtm-more">{`… and ${reading.length - READING_ROWS} more in ROUTING`}</div>}
          </>
        )}
        {row && <><div className="kfm-sep" /><OverrideItem m={row} /></>}
        <div className="kfm-sep" />
        {plans.map(({ kind, plan }) => (
          <Item key={kind} icon={ICON[kind]} name={plan.text} fg={kind === 'OSC' ? '#7dd8ff' : kind === 'DMX' ? '#6ee7b7' : '#b48cff'} help={plan.help}
            onClick={() => { addRouteFrom(src, kind, menu.from); close(); }} />
        ))}
      </div>
    </>
  );
}
