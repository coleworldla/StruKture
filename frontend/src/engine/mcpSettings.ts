/**
 * Settings over MCP: the OSC & NETWORK and TRANSPORT tabs, read and changed through the setters the Settings rows
 * use, so an open Settings shows the change at once. Every change writes a LOG line ending in (mcp). Stores are
 * imported inside `run`, as in mcpReuse: importing the registry never reads one.
 */
import type { McpTool } from './mcp';
import type { OscDest } from '@/settings/settings';
import type { TransportApp, TransportCmd, TransportPreset } from '@/settings/transportPresets';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const bool = (description: string) => ({ type: 'boolean', description });

function only(a: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of Object.keys(a)) if (!keys.includes(key)) throw new Error(`unknown argument: ${key}`);
}
function isBool(a: Record<string, unknown>, keys: readonly string[]): void {
  for (const k of keys) if (a[k] !== undefined && typeof a[k] !== 'boolean') throw new Error(`${k} must be boolean`);
}
function port(v: unknown, label = 'port'): string {
  if (typeof v !== 'number' && typeof v !== 'string') throw new Error(`${label} must be a number 1–65535`);
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${label} must be a number 1–65535`);
  return String(n);
}
async function host(v: unknown): Promise<string> {
  if (typeof v !== 'string') throw new Error('host must be a string');
  const { hostProblem } = await import('./oscHost');
  const why = hostProblem(v);
  if (why) throw new Error(`host "${v}": ${why}`);
  return v.trim();
}
const name = (v: unknown, label = 'name'): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > 128) throw new Error(`${label} must be a nonempty string`);
  return v.trim();
};
async function settings() { return (await import('@/settings/settings')).useSettings; }
async function note(msg: string): Promise<void> { (await import('@/log/log')).log('info', 'settings', `${msg} (mcp)`); }

async function destRow(d: OscDest, index: number) {
  const { hostProblem } = await import('./oscHost');
  const { destRateHz, useSettings } = await import('@/settings/settings');
  const hz = destRateHz(d), oscMs = useSettings.getState().set.oscMs || 66;
  return { index, name: d.name, on: d.on, host: d.host, port: Number(d.port) || d.port, hostProblem: hostProblem(d.host) || null, allLevel: d.allLevel || '',
    rateHz: hz, effectiveRateHz: hz || Math.round(10000 / oscMs) / 10, timestamp: !!d.timestamp };
}
async function appRow(a: TransportApp) {
  const { hostProblem } = await import('./oscHost');
  return { id: a.id, name: a.name, on: a.on, preset: a.preset, host: a.host, port: Number(a.port) || a.port, hostProblem: hostProblem(a.host) || null, streamPosition: a.streamTime, perSong: !!a.perSong, tcChase: !!a.chase, booleans: a.bools ?? 'int', ...(a.preset === 'lightact' && { sendOver: a.via === 'api' ? 'api' : 'osc', syncLock: a.via === 'api' && !!a.syncLock }), addresses: a.addr };
}

/** A destination by index or by name (case-insensitive); refused when the name is ambiguous. */
function findDest(dests: readonly OscDest[], ref: unknown): number {
  if (typeof ref === 'number') { if (!Number.isInteger(ref) || ref < 0 || ref >= dests.length) throw new Error(`no destination ${ref} — get_settings lists them`); return ref; }
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('destination must be a name or an index from get_settings');
  const hits = dests.flatMap((d, i) => d.name.trim().toLowerCase() === ref.trim().toLowerCase() ? [i] : []);
  if (!hits.length) throw new Error(`no destination named "${ref}" — get_settings lists them; leave destination out to add one`);
  if (hits.length > 1) throw new Error(`${hits.length} destinations are named "${ref}" (indices ${hits.join(', ')}) — pass the index`);
  return hits[0];
}

function findApp(apps: readonly TransportApp[], ref: unknown): TransportApp | undefined {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('app must be a transport app id or name from get_settings');
  const q = ref.trim().toLowerCase();
  return apps.find((a) => a.id === ref) ?? apps.find((a) => a.name.trim().toLowerCase() === q);
}

const PRESETS: TransportPreset[] = ['generic', 'resolume', 'disguise', 'qlab', 'lightact', 'notch', 'custom'];
const CMDS: TransportCmd[] = ['play', 'pause', 'stop', 'seek', 'time', 'bpm', 'song', 'layer'];
const OSC_KEYS = { sendIntervalMs: 'Send interval', publishRealtimeLanes: 'Publish all realtime lanes', mirrorOn: 'Mirror every outgoing message', mirrorHost: 'Mirror host', mirrorPort: 'Mirror port', artnetUniverses: 'Art-Net universes', artnetHost: 'Art-Net host', artnetPort: 'Art-Net port' } as const;

export const SETTINGS_TOOLS: McpTool[] = [
  {
    name: 'get_settings', description: 'Settings › OSC & NETWORK (destinations, send interval, publish realtime lanes, mirror, ART-NET DMX OUT: universes U1 … U<n> — U1 is Art-Net 0:0:0 — host and port for ROUTING\'s DMX routes) and Settings › TRANSPORT (the apps StruKture sends play / stop / time to: on, host, port, preset, STREAM POSITION, PER-SONG, TC CHASE, addresses). These are saved with the project.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const s = (await settings()).getState().set;
      const { artnetPortAddress, artnetPortLabel, artnetTarget, artnetUniverseCount } = await import('./artnet');
      const t = artnetTarget(s);
      const universes = artnetUniverseCount(s);
      return {
        osc: { destinations: await Promise.all(s.dests.map(destRow)), sendIntervalMs: s.oscMs, publishRealtimeLanes: s.natOsc, mirror: { on: s.mirrorOn, host: s.mirrorHost, port: Number(s.mirrorPort) || s.mirrorPort } },
        artnet: { universes, portAddresses: Array.from({ length: universes }, (_, i) => `U${i + 1} = ${artnetPortLabel(artnetPortAddress(i + 1))}`), host: t.host, port: t.port, hostProblem: t.problem || null },
        transport: { apps: await Promise.all((s.transportApps || []).map(appRow)), presets: PRESETS, commands: CMDS },
      };
    },
  },
  {
    name: 'set_setting', description: `Change one Settings › OSC & NETWORK value, as its row does: ${Object.entries(OSC_KEYS).map(([k, v]) => `${k} (${v})`).join(', ')}. sendIntervalMs 16–500; mirrorPort and artnetPort 1–65535; artnetUniverses 1–64 (U1 … U<n> go out while the song has a DMX route). Logged in the LOG. Destinations: set_destination; transport apps: set_transport_app.`,
    inputSchema: obj({ key: { type: 'string', enum: Object.keys(OSC_KEYS) }, value: { description: 'number, boolean or string as the key takes' } }, ['key', 'value']),
    run: async (a) => {
      only(a, ['key', 'value']);
      const store = await settings(); const s = store.getState().set;
      const v = a.value;
      switch (a.key) {
        case 'sendIntervalMs': {
          if (typeof v !== 'number' || !Number.isInteger(v) || v < 16 || v > 500) throw new Error('sendIntervalMs must be a whole number of ms, 16–500');
          if (v !== s.oscMs) { store.getState().update('oscMs', v); await note(`${OSC_KEYS.sendIntervalMs} → ${v} ms`); }
          return { key: a.key, value: v, previous: s.oscMs };
        }
        case 'publishRealtimeLanes': case 'mirrorOn': {
          if (typeof v !== 'boolean') throw new Error(`${a.key} must be boolean`);
          const k = a.key === 'mirrorOn' ? 'mirrorOn' : 'natOsc';
          if (v !== s[k]) { store.getState().update(k, v); await note(`${OSC_KEYS[a.key]} → ${v ? 'on' : 'off'}`); }
          return { key: a.key, value: v, previous: s[k] };
        }
        case 'mirrorHost': {
          const h = v === '' ? '' : await host(v);
          if (h !== s.mirrorHost) { store.getState().update('mirrorHost', h); await note(`${OSC_KEYS.mirrorHost} → ${h || '(none)'}`); }
          return { key: a.key, value: h, previous: s.mirrorHost };
        }
        case 'mirrorPort': {
          const p = port(v, 'mirrorPort');
          if (p !== s.mirrorPort) { store.getState().update('mirrorPort', p); await note(`${OSC_KEYS.mirrorPort} → ${p}`); }
          return { key: a.key, value: Number(p), previous: Number(s.mirrorPort) || s.mirrorPort };
        }
        case 'artnetUniverses': {
          const { ARTNET_MAX_UNIVERSES, artnetUniverseCount } = await import('./artnet');
          if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > ARTNET_MAX_UNIVERSES) throw new Error(`artnetUniverses must be a whole number, 1–${ARTNET_MAX_UNIVERSES}`);
          const was = artnetUniverseCount(s);
          if (v !== was) { store.getState().update('dmxUniverses', v); await note(`${OSC_KEYS.artnetUniverses} → ${v}`); }
          return { key: a.key, value: v, previous: was };
        }
        case 'artnetHost': {
          const h = await host(v);
          if (h !== s.dmxHost) { store.getState().update('dmxHost', h); await note(`${OSC_KEYS.artnetHost} → ${h}`); }
          return { key: a.key, value: h, previous: s.dmxHost };
        }
        case 'artnetPort': {
          const p = port(v, 'artnetPort');
          if (p !== s.dmxPort) { store.getState().update('dmxPort', p); await note(`${OSC_KEYS.artnetPort} → ${p}`); }
          return { key: a.key, value: Number(p), previous: Number(s.dmxPort) || s.dmxPort };
        }
        default: throw new Error(`key must be one of ${Object.keys(OSC_KEYS).join(', ')}`);
      }
    },
  },
  {
    name: 'set_destination', description: 'Add, change or remove one Settings › OSC & NETWORK destination (the targets ROUTING sends to). destination = its name or index from get_settings; leave it out to add a new one (name, host and port needed). remove: true removes it — routes aimed at it then fall back to the first enabled destination. allLevel (ALL LEVEL) = the address level every-song (ALL) routes to it get where a song route has its song: "all" makes /strukture/TD/all/an_bass beside /strukture/TD/strata/an_bass, so both are three levels deep; "" = none (the default, two levels). Setting it moves the automatic addresses of the ALL routes to it (typed ones stay) and says how many. rateHz = how many times a second ROUTING sends to it, 1–120 on its own timer (0 = the send interval, the default). timestamp: true = every send to it is ONE OSC bundle that starts with /strukture/time t beat bar playing tick heard (t = the song second the values are for, the transport position at the send; beat = the keyframe-lane beat; bar = bar index + how far into it; playing 1/0; tick = its own counter; heard = the song second the speakers play at that moment). get_settings reports rateHz, effectiveRateHz and timestamp. Logged in the LOG.',
    inputSchema: obj({ destination: { description: 'name or index; omit to add', anyOf: [{ type: 'string' }, { type: 'number' }] }, name: str('new name'), on: bool('enabled'), host: str('IP or host name'), port: { type: 'number', description: '1–65535' }, remove: bool('remove this destination'), allLevel: str('ALL LEVEL: one address level for every-song routes ("all", "live" …); "" = none'), rateHz: { type: 'number', description: 'its own send rate, 1–120 Hz; 0 = the send interval' }, timestamp: bool('TIME: each send a bundle starting with /strukture/time') }),
    run: async (a) => {
      only(a, ['destination', 'name', 'on', 'host', 'port', 'remove', 'allLevel', 'rateHz', 'timestamp']);
      isBool(a, ['on', 'remove', 'timestamp']);
      if (a.rateHz !== undefined && (typeof a.rateHz !== 'number' || !Number.isFinite(a.rateHz) || a.rateHz < 0 || a.rateHz > 120)) throw new Error('rateHz must be 1–120, or 0 to follow the send interval');
      const store = await settings();
      const dests = store.getState().set.dests;
      if (a.remove === true) {
        if (a.destination === undefined) throw new Error('remove needs destination');
        if (Object.keys(a).some((k) => k !== 'destination' && k !== 'remove')) throw new Error('remove takes destination only');
        const i = findDest(dests, a.destination); const d = dests[i];
        store.getState().removeDest(i);
        const { mappings } = await import('./routing');
        const aimed = mappings().filter((m) => m.kind === 'OSC' && m.target.trim().toLowerCase() === d.name.trim().toLowerCase()).length;
        await note(`destination removed · ${d.name} ${d.host}:${d.port}`);
        return { removed: await destRow(d, i), ...(aimed ? { note: `${aimed} route${aimed === 1 ? '' : 's'} aimed at "${d.name}" now go to the first enabled destination (ROUTING shows them amber)` } : {}) };
      }
      const patch: Partial<OscDest> = {};
      if (a.name !== undefined) patch.name = name(a.name);
      if (a.host !== undefined) patch.host = await host(a.host);
      if (a.port !== undefined) patch.port = port(a.port);
      if (a.on !== undefined) patch.on = a.on as boolean;
      const routing = await import('./routing');
      let level: string | undefined;
      if (a.allLevel !== undefined) {
        const norm = typeof a.allLevel === 'string' ? routing.normalizeAllLevel(a.allLevel) : null;
        if (norm === null) throw new Error('allLevel must be one address level: up to 32 letters, digits, _ or - ("" = none)');
        level = norm;
      }
      let i: number;
      if (a.destination === undefined) {
        if (!patch.name || !patch.host || !patch.port) throw new Error('a new destination needs name, host and port');
        if (dests.some((d) => d.name.trim().toLowerCase() === patch.name!.toLowerCase())) throw new Error(`a destination is already named "${patch.name}" — pass destination to change it`);
        store.getState().addDest();
        i = store.getState().set.dests.length - 1;
        store.getState().updateDest(i, { on: true, ...patch });
      } else {
        i = findDest(dests, a.destination);
        if (!Object.keys(patch).length && level === undefined && a.rateHz === undefined && a.timestamp === undefined) throw new Error('nothing to change — pass name, on, host, port, allLevel, rateHz or timestamp (or remove: true)');
        if (Object.keys(patch).length) store.getState().updateDest(i, patch);
      }
      // ALL LEVEL last: the destination's name and enabled state decide which routes it reaches
      const moved = level !== undefined ? routing.setDestAllLevel(i, level, 'mcp').moved : [];
      if (a.rateHz !== undefined || a.timestamp !== undefined) routing.setDestTiming(i, { ...(a.rateHz !== undefined && { rateHz: a.rateHz as number }), ...(a.timestamp !== undefined && { timestamp: a.timestamp as boolean }) }, 'mcp');
      const d = store.getState().set.dests[i];
      if (Object.keys(patch).length || a.destination === undefined) await note(`destination ${a.destination === undefined ? 'added · ' : ''}${d.name} · ${d.on ? 'on' : 'off'} · ${d.host}:${d.port}`);
      return { destination: await destRow(d, i), ...(a.destination === undefined ? { added: true } : {}), ...(level !== undefined ? { movedRoutes: moved } : {}) };
    },
  },
  {
    name: 'set_transport_app', description: `Change one Settings › TRANSPORT app (where play / stop / seek / time go), as its row does. app = its id or name from get_settings (the TouchDesigner app is off by default). Fields: on, name, host, port, preset (${PRESETS.join(', ')}; resets the addresses), streamPosition (STREAM POSITION: send time every send interval while playing), perSong (PER-SONG), tcChase (TC CHASE: send it nothing, it chases timecode), booleans ("int" or "osc"), sendOver (a LightAct app only: "osc", or "api" = LightAct's own API on this computer: play, pause, stop and seek by timeline, cue triggers by section, with no OSC), syncLock (STRUKTURE SYNC LOCK, with sendOver api only: LightAct starts when the song is heard and is moved back to it when more than 0.1 s apart), addresses ({play: "/address", …}; "" = not sent). create: true adds an app named app when none matches; remove: true removes it. Logged in the LOG.`,
    inputSchema: obj({ app: str('transport app id or name'), create: bool('add an app with this name when none matches'), remove: bool('remove this app'), on: bool('send to this app'), name: str('new name'), host: str('IP or host name'), port: { type: 'number', description: '1–65535' }, preset: { type: 'string', enum: PRESETS }, streamPosition: bool('STREAM POSITION'), perSong: bool('PER-SONG'), tcChase: bool('TC CHASE'), booleans: { type: 'string', enum: ['int', 'osc'] }, sendOver: { type: 'string', enum: ['osc', 'api'] }, syncLock: bool('STRUKTURE SYNC LOCK'), addresses: { type: 'object', description: `{${CMDS.join(', ')}}: an OSC address each, "" = not sent` } }, ['app']),
    run: async (a) => {
      only(a, ['app', 'create', 'remove', 'on', 'name', 'host', 'port', 'preset', 'streamPosition', 'perSong', 'tcChase', 'booleans', 'sendOver', 'syncLock', 'addresses']);
      isBool(a, ['create', 'remove', 'on', 'streamPosition', 'perSong', 'tcChase', 'syncLock']);
      const store = await settings();
      let app = findApp(store.getState().set.transportApps || [], a.app);
      if (a.remove === true) {
        if (Object.keys(a).some((k) => k !== 'app' && k !== 'remove')) throw new Error('remove takes app only');
        if (!app) throw new Error(`no transport app "${String(a.app)}" — get_settings lists them`);
        store.getState().removeTransportApp(app.id);
        await note(`transport app removed · ${app.name}`);
        return { removed: await appRow(app) };
      }
      const patch: Partial<TransportApp> = {};
      if (a.name !== undefined) patch.name = name(a.name);
      if (a.host !== undefined) patch.host = await host(a.host);
      if (a.port !== undefined) patch.port = port(a.port);
      if (a.on !== undefined) patch.on = a.on as boolean;
      if (a.streamPosition !== undefined) patch.streamTime = a.streamPosition as boolean;
      if (a.tcChase !== undefined) patch.chase = a.tcChase as boolean;
      if (a.booleans !== undefined) { if (a.booleans !== 'int' && a.booleans !== 'osc') throw new Error('booleans must be int or osc'); patch.bools = a.booleans; }
      if (a.sendOver !== undefined && a.sendOver !== 'osc' && a.sendOver !== 'api') throw new Error('sendOver must be osc or api');
      if (a.preset !== undefined && !PRESETS.includes(a.preset as TransportPreset)) throw new Error(`preset must be one of ${PRESETS.join(', ')}`);
      let addr: Partial<Record<TransportCmd, string>> | undefined;
      if (a.addresses !== undefined) {
        if (!a.addresses || typeof a.addresses !== 'object' || Array.isArray(a.addresses)) throw new Error('addresses must be an object');
        addr = {};
        for (const [k, v] of Object.entries(a.addresses as Record<string, unknown>)) {
          if (!CMDS.includes(k as TransportCmd)) throw new Error(`addresses: unknown command ${k} — ${CMDS.join(', ')}`);
          if (typeof v !== 'string' || (v !== '' && !v.trim().startsWith('/'))) throw new Error(`addresses.${k} must be an OSC address starting with / (or "" to not send it)`);
          addr[k as TransportCmd] = v.trim();
        }
      }
      // LightAct's API: whether the row can have it depends on the preset and the host it ends up with
      if (a.sendOver !== undefined && (app || a.create === true) && (a.preset ?? app?.preset) !== 'lightact') throw new Error('sendOver is for a LightAct app');
      if (a.sendOver === 'api' && !(await import('./lightactApiStore')).rowIsHere({ host: patch.host ?? app?.host ?? '127.0.0.1' })) throw new Error('sendOver api needs the app\'s host to be this computer: LightAct\'s API answers only on its own');
      if (a.syncLock === true && (app || a.create === true) && ((a.preset ?? app?.preset) !== 'lightact' || (a.sendOver ?? app?.via) !== 'api')) throw new Error('syncLock needs a LightAct app with sendOver api');
      let created = false;
      if (!app) {
        if (a.create !== true) throw new Error(`no transport app "${String(a.app)}" — get_settings lists them; create: true adds one`);
        const named = name(a.app, 'app');                                   // checked before the row exists: a refusal leaves none behind
        store.getState().addTransportApp();
        const made = store.getState().set.transportApps.at(-1)!;
        store.getState().updateTransportApp(made.id, { name: named });
        app = store.getState().set.transportApps.find((x) => x.id === made.id)!;
        created = true;
      } else if (a.create === true) throw new Error(`a transport app "${app.name}" exists already — leave create out to change it`);
      if (!created && a.preset === undefined && a.perSong === undefined && a.sendOver === undefined && a.syncLock === undefined && !addr && !Object.keys(patch).length) throw new Error('nothing to change');
      const id = app.id;
      // the preset replaces the addresses, PER-SONG rewrites LightAct's: both before addresses typed in the same call
      if (a.preset !== undefined) store.getState().setTransportPreset(id, a.preset as TransportPreset);
      if (a.perSong !== undefined) store.getState().setTransportPerSong(id, a.perSong as boolean);
      if (addr || Object.keys(patch).length) store.getState().updateTransportApp(id, { ...patch, ...(addr ? { addr: addr as TransportApp['addr'] } : {}) });
      if (a.sendOver !== undefined) (await import('./lightactApiStore')).chooseVia(id, a.sendOver);
      if (a.syncLock !== undefined) (await import('./lightactSync')).setSyncLock(id, a.syncLock as boolean);
      const now = store.getState().set.transportApps.find((x) => x.id === id)!;
      const said = [now.on ? 'on' : 'off', `${now.host}:${now.port}`, a.preset !== undefined ? `preset ${now.preset}` : '', a.streamPosition !== undefined ? `stream position ${now.streamTime ? 'on' : 'off'}` : '',
        a.tcChase !== undefined ? `TC chase ${now.chase ? 'on' : 'off'}` : '', addr ? `addresses ${Object.entries(addr).map(([k, v]) => `${k} ${v || '(not sent)'}`).join(', ')}` : ''].filter(Boolean);
      (await import('@/log/log')).log('info', 'transport', `${created ? 'transport app added · ' : ''}${now.name} · ${said.join(' · ')} (mcp)`);
      return { app: await appRow(now), ...(created ? { added: true } : {}) };
    },
  },
];
