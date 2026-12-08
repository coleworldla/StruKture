/**
 * RESOLUME panel — Resolume Arena's webserver read as a list of OSC addresses.
 *
 * Arena 7 exposes its composition over a REST API (Preferences › Webserver, port
 * 8080 by default): `GET /api/v1/composition` is the whole tree — layers, clips,
 * columns, decks, effects, dashboard — with every parameter as an object that
 * carries `valuetype`, `value`, `min` / `max` or `options`. Resolume's OSC
 * addresses follow the same tree (`/composition/layers/1/video/opacity`), so
 * each parameter's REST path is its OSC address; the only differences are the
 * triggers the JSON does not list as parameters (clip connect / select, layer
 * clear / select, column connect), added here. Arena's own Shortcuts › Edit OSC
 * › "Output All OSC Messages" is the reference when an address is in doubt.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { log } from '@/log/log';

export interface ResolumeParam {
  /** OSC address, e.g. /composition/layers/1/video/opacity */
  address: string;
  /** where it lives, e.g. Layer 1 › Clip 3 (name) */
  label: string;
  /** Resolume's valuetype (ParamRange, ParamBoolean, ParamChoice, ParamTrigger, ParamString, ParamColor, ParamEvent …) or 'trigger' for the added ones */
  type: string;
  value?: unknown;
  min?: number;
  max?: number;
  options?: string[];
  /** not in the JSON as a parameter; a known OSC trigger on that object */
  synthetic?: boolean;
}

export interface ResolumeComposition {
  name: string;
  host: string;
  port: number;
  fetchedAt: number;
  layers: number;
  clips: number;
  params: ResolumeParam[];
}

const slug = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nameOf = (node: Record<string, unknown>): string => {
  const n = node.name;
  if (isObj(n) && typeof n.value === 'string') return n.value;
  return typeof n === 'string' ? n : '';
};

/** What to send for a parameter type (the panel's hint column). */
export function oscValueHint(p: ResolumeParam): string {
  switch (p.type) {
    case 'ParamRange': return p.min != null && p.max != null && (p.min !== 0 || p.max !== 1) ? `float ${p.min}–${p.max}` : 'float 0–1';
    case 'ParamBoolean': return 'int 0 / 1';
    case 'ParamChoice': return p.options?.length ? `int 0–${p.options.length - 1} or the name (${p.options.slice(0, 3).join(' · ')}${p.options.length > 3 ? ' …' : ''})` : 'int index or name';
    case 'ParamTrigger': case 'ParamEvent': case 'trigger': return 'int 1';
    case 'ParamString': case 'ParamText': return 'string';
    case 'ParamColor': return 'floats r g b a (0–1)';
    case 'ParamNumber': return 'number';
    default: return p.type || '';
  }
}

/**
 * Walk a composition JSON into OSC addresses. Arrays index from 1 like Resolume's
 * addresses do; effects are addressed by name (`/video/effects/exposure/…`).
 */
export function walkComposition(root: unknown): ResolumeParam[] {
  const out: ResolumeParam[] = [];
  const seen = new Set<string>();
  const push = (p: ResolumeParam) => { if (!seen.has(p.address)) { seen.add(p.address); out.push(p); } };
  const walk = (node: unknown, segs: string[], crumbs: string[]): void => {
    if (Array.isArray(node)) {
      const parent = segs[segs.length - 1];
      node.forEach((child, i) => {
        const childName = isObj(child) ? nameOf(child) : '';
        const seg = parent === 'effects' && childName ? slug(childName) : String(i + 1);
        const crumb = parent === 'layers' ? `Layer ${i + 1}${childName ? ` · ${childName}` : ''}`
          : parent === 'clips' ? `Clip ${i + 1}${childName ? ` · ${childName}` : ''}`
          : parent === 'columns' ? `Column ${i + 1}${childName ? ` · ${childName}` : ''}`
          : parent === 'decks' ? `Deck ${i + 1}${childName ? ` · ${childName}` : ''}`
          : parent === 'effects' ? `FX ${childName || i + 1}`
          : `${parent} ${i + 1}`;
        const path = [...segs, seg];
        const trail = [...crumbs, crumb];
        // triggers Resolume answers on the object itself, not listed as parameters
        if (parent === 'clips') { push({ address: '/' + [...path, 'connect'].join('/'), label: trail.join(' › '), type: 'trigger', synthetic: true }); push({ address: '/' + [...path, 'select'].join('/'), label: trail.join(' › '), type: 'trigger', synthetic: true }); }
        if (parent === 'layers') { push({ address: '/' + [...path, 'select'].join('/'), label: trail.join(' › '), type: 'trigger', synthetic: true }); push({ address: '/' + [...path, 'clear'].join('/'), label: trail.join(' › '), type: 'trigger', synthetic: true }); }
        if (parent === 'columns') push({ address: '/' + [...path, 'connect'].join('/'), label: trail.join(' › '), type: 'trigger', synthetic: true });
        walk(child, path, trail);
      });
      return;
    }
    if (!isObj(node)) return;
    if (typeof node.valuetype === 'string') {
      const address = '/' + segs.join('/');
      push({
        address, label: crumbs.join(' › '), type: node.valuetype, value: node.value,
        min: typeof node.min === 'number' ? node.min : undefined, max: typeof node.max === 'number' ? node.max : undefined,
        options: Array.isArray(node.options) ? node.options.map(String) : undefined,
      });
      return;
    }
    for (const key of Object.keys(node)) {
      if (key === 'id') continue;
      walk(node[key], [...segs, key], crumbs);
    }
  };
  walk(root, ['composition'], ['Composition']);
  return out;
}

export function countIn(root: unknown, key: 'layers' | 'clips'): number {
  let n = 0;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!isObj(node)) return;
    for (const k of Object.keys(node)) { if (k === key && Array.isArray(node[k])) n += (node[k] as unknown[]).length; visit(node[k]); }
  };
  visit(root);
  return n;
}

interface ResolumeState { host: string; port: string; busy: boolean; error: string; comp: ResolumeComposition | null; rev: number }
export const useResolume = create<ResolumeState>(() => ({ host: '', port: '8080', busy: false, error: '', comp: null, rev: 0 }));

/** The Resolume destination's host from Settings › OSC & NETWORK (the webserver lives on the same machine). */
export function resolumeHostFromSettings(): string {
  const d = useSettings.getState().set.dests.find((x) => /resolume/i.test(x.name));
  return d?.host || '';
}

export function setResolumeTarget(patch: { host?: string; port?: string }): void {
  useResolume.setState((s) => ({ ...s, ...patch, rev: s.rev + 1 }));
}

async function getText(url: string): Promise<{ status: number; text: string; error?: string }> {
  if (isNative()) {
    const r = await invoke<{ ok?: boolean; status?: number; body?: string; error?: string } | null>('httpRequest', [{ method: 'GET', url, timeoutMs: 10000 }]);
    return { status: Number(r?.status) || 0, text: typeof r?.body === 'string' ? r.body : '', error: r?.error };
  }
  // the dev page: a browser fetch with the same 10 s bound the native request has
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10000);
  try { const res = await fetch(url, { signal: ctl.signal }); return { status: res.status, text: await res.text() }; }
  catch (e) { return { status: 0, text: '', error: ctl.signal.aborted ? 'no answer in 10 s' : (e as Error).message }; }
  finally { clearTimeout(t); }
}

/** FETCH: read the composition and turn it into addresses. */
export async function fetchResolumeComposition(): Promise<ResolumeComposition | null> {
  const s = useResolume.getState();
  const host = (s.host || resolumeHostFromSettings()).trim();
  const port = Number(s.port) || 8080;
  if (!host) { useResolume.setState((st) => ({ ...st, error: 'no host — enter the Resolume machine (or set a Resolume destination in Settings › OSC & NETWORK)', rev: st.rev + 1 })); return null; }
  useResolume.setState((st) => ({ ...st, busy: true, error: '', rev: st.rev + 1 }));
  const url = `http://${host}:${port}/api/v1/composition`;
  const t0 = performance.now();
  const r = await getText(url);
  if (!r.status) {
    const error = `Resolume's webserver did not answer at ${host}:${port} — Arena › Preferences › Webserver: enable it and check the port${r.error ? ` (${r.error})` : ''}`;
    useResolume.setState((st) => ({ ...st, busy: false, error, rev: st.rev + 1 }));
    log('warn', 'routing', error);
    return null;
  }
  if (r.status !== 200) {
    const error = `Resolume answered ${r.status} for ${url}`;
    useResolume.setState((st) => ({ ...st, busy: false, error, rev: st.rev + 1 }));
    log('warn', 'routing', error);
    return null;
  }
  let json: unknown;
  try { json = JSON.parse(r.text); } catch { const error = 'Resolume sent something that is not JSON'; useResolume.setState((st) => ({ ...st, busy: false, error, rev: st.rev + 1 })); return null; }
  const params = walkComposition(json);
  const comp: ResolumeComposition = { name: isObj(json) ? nameOf(json) : '', host, port, fetchedAt: Date.now(), layers: countIn(json, 'layers'), clips: countIn(json, 'clips'), params };
  useResolume.setState((st) => ({ ...st, busy: false, comp, error: '', rev: st.rev + 1 }));
  log('info', 'routing', `Resolume ${comp.name ? `"${comp.name}" ` : ''}read from ${host}:${port} · ${comp.layers} layers · ${comp.clips} clips · ${params.length} addresses (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return comp;
}

/** Copy text in the app (the WebView) or on the dev page. */
export async function copyText(text: string): Promise<boolean> {
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(text); return true; } } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}
