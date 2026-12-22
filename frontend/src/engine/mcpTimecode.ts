/**
 * TIMECODE OUT over MCP [0.38.0]: what StruKture sends as the show's clock (LTC, MTC, Art-Net timecode) and every
 * setting of Settings › TIMECODE › TIMECODE OUT, read and changed the way its rows do (each change is in the LOG);
 * with FOLLOW THE MODEL the TIMECODE panel opens on a change, and on a model's first read only [0.41.0].
 */
import type { McpTool } from './mcp';
import { FPS_OPTIONS, fpsRational } from '@/time/smpte';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string, e?: readonly string[]) => (e ? { type: 'string', description, enum: e } : { type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

const KEYS = ['fps', 'hold', 'leadMs', 'generator', 'ltcOn', 'ltcSource', 'ltcDevice', 'ltcChannel', 'ltcLevelDb', 'ltcSide', 'mtcOutput', 'artnetOn', 'artnetHost', 'artnetPort'] as const;

export const TIMECODE_TOOLS: McpTool[] = [
  {
    name: 'timecode_out',
    description: 'TIMECODE OUT — StruKture as the show clock for LightAct, consoles and media servers: LTC (audio; generated from the show clock for a song without a timecode side), MTC (MIDI) and Art-Net timecode, each the song position plus its TC offset at the project frame rate. With no arguments: the settings, what is sending now (timecode, state, messages sent, errors) and the audio outputs / MIDI ports to pick from. Any argument changes that setting as its Settings › TIMECODE row does: fps (the project frame rate), hold (true = keep sending the stopped frame while the transport stands, false = silent), leadMs (0–250), generator (true switches on a Generator engine — MTC and Art-Net go out from the first one switched on; false switches them off), ltcOn, ltcSource (auto | file | generate), ltcDevice (an audio output id or name, "default"; on a Mac "StruKture TC Out", StruKture\'s own virtual cable), ltcChannel ("both" or "1"…"8"), ltcLevelDb (−30…0), ltcSide (auto | left | right: the file\'s timecode side), mtcOutput ("StruKture MTC" = StruKture\'s own port, on Windows the loopMIDI port of that name; a MIDI port name; "None" = off), artnetOn, artnetHost, artnetPort. The result\'s health is each output\'s IN SYNC and 100 % SPEED; to poll them use get_timecode_health, a read. fpsRational is that frame rate as a fraction ([30000, 1001] for 29.97, [24000, 1001] for 23.976 — what the outputs run at; the panel\'s readout rounds it) and df says drop-frame. With no arguments it is a read: it changes nothing and moves nothing on screen.',
    inputSchema: obj({
      fps: str('project frame rate', FPS_OPTIONS), hold: bool('HOLD (true) or SILENT (false) while the transport stands'), leadMs: num('lead over the music as heard, 0–250 ms'),
      generator: bool('a Generator engine on (true; a free engine becomes one, an input keeps its own) / every Generator off (false)'),
      ltcOn: bool('LTC out'), ltcSource: str('LTC source', ['auto', 'file', 'generate']), ltcDevice: str('audio output id or name'), ltcChannel: str('"both" or an output channel "1"…"8"'),
      ltcLevelDb: num('generated LTC level, dBFS peak (−30…0)'), ltcSide: str('the file\'s timecode side', ['auto', 'left', 'right']),
      mtcOutput: str('"StruKture MTC", a MIDI output port name, or "None" = off'), artnetOn: bool('Art-Net timecode out'), artnetHost: str('IPv4 address to send to'), artnetPort: num('UDP port, 6454'),
    }),
    run: async (a) => {
      for (const k of Object.keys(a)) if (!(KEYS as readonly string[]).includes(k)) throw new Error(`unknown argument: ${k}`);
      const { useSettings } = await import('@/settings/settings');
      const tc = await import('./timecode');
      const { timecodeOutputState, useTransport } = await import('./clock');
      const { useAudioOutput, refreshOutputDevices, normalizeSink } = await import('./audioOutput');
      const { useDevices, refreshDevices } = await import('@/settings/devices');
      const nl = await import('./nativeLtc');
      // every argument is checked before the first one is applied: a refused call leaves the show clock as it was [0.64.0]
      type Set = ReturnType<typeof useSettings.getState>['set'];
      const apply: (() => void)[] = [];
      const up = <K extends keyof Set>(key: K, v: Set[K], label: string) => { apply.push(() => { if (useSettings.getState().set[key] !== v) useSettings.getState().update(key, v, label); }); };
      if (a.fps !== undefined) { if (!(FPS_OPTIONS as readonly string[]).includes(String(a.fps))) throw new Error(`fps must be one of ${FPS_OPTIONS.join(', ')}`); up('fps', String(a.fps) as Set['fps'], 'Frame rate'); }
      if (a.hold !== undefined) up('tcHold', !!a.hold, 'When the transport stops: HOLD');
      if (a.leadMs !== undefined) { const v = Number(a.leadMs); if (!(v >= 0 && v <= 250)) throw new Error('leadMs runs 0–250'); up('tcOutLeadMs', Math.round(v), 'Timecode lead'); }
      if (a.ltcOn !== undefined) up('tcOutOn', !!a.ltcOn, 'LTC out');
      if (a.ltcSource !== undefined) { if (!['auto', 'file', 'generate'].includes(String(a.ltcSource))) throw new Error('ltcSource is auto, file or generate'); up('tcOutSource', String(a.ltcSource) as 'auto', 'LTC source'); }
      if (a.ltcDevice !== undefined && nl.nativeLtcMode()) {
        // a Mac: StruKture's audio engine plays the LTC, into an output named here ("default" = the default output)
        const outs = nl.useNativeLtc.getState().devices.length ? nl.useNativeLtc.getState().devices : await nl.refreshNativeLtcDevices();
        const want = String(a.ltcDevice);
        const d = /^(default|)$/i.test(want) ? { name: '' } : outs.find((x) => x.name.toLowerCase() === want.toLowerCase());
        if (!d) throw new Error(`no audio output "${want}" · ${outs.map((x) => x.name).join(' · ')}${nl.nativeTcOut(outs) ? '' : ` · ${nl.TC_OUT_NAME} is not installed (Settings › TIMECODE › LTC OUT › INSTALL)`}`);
        up('tcOutNative', d.name, 'LTC device');
      } else if (a.ltcDevice !== undefined) {
        const devices = useAudioOutput.getState().devices.length > 1 ? useAudioOutput.getState().devices : await refreshOutputDevices();
        const want = String(a.ltcDevice);
        const d = devices.find((x) => x.id === normalizeSink(want)) ?? devices.find((x) => x.name.toLowerCase() === want.toLowerCase());
        if (!d) throw new Error(`no audio output "${want}" · ${devices.map((x) => x.name).join(' · ')}`);
        up('tcOutDev', d.id, 'LTC device');
      }
      if (a.ltcChannel !== undefined) { const v = String(a.ltcChannel); if (!/^(both|[1-8])$/.test(v)) throw new Error('ltcChannel is "both" or "1"…"8"'); up('tcOutCh', v, 'LTC channel'); }
      if (a.ltcLevelDb !== undefined) { const v = Number(a.ltcLevelDb); if (!(v >= -30 && v <= 0)) throw new Error('ltcLevelDb runs −30…0'); up('tcOutLevelDb', Math.round(v), 'LTC level'); }
      if (a.ltcSide !== undefined) { if (!['auto', 'left', 'right'].includes(String(a.ltcSide))) throw new Error('ltcSide is auto, left or right'); up('tcOutSide', String(a.ltcSide) as 'auto', 'Timecode side'); }
      if (a.mtcOutput !== undefined) {
        await refreshDevices(true);
        let v = String(a.mtcOutput);
        if (v.toLowerCase() === tc.OWN_MTC_NAME.toLowerCase()) v = tc.OWN_MTC_PORT;
        if (v !== 'None' && v !== tc.OWN_MTC_PORT && !useDevices.getState().mtcOut.some((p) => p.name === v)) throw new Error(`no MIDI output "${v}" · StruKture MTC · ${useDevices.getState().mtcOut.map((p) => p.name).join(' · ') || 'none on this machine (a virtual cable: loopMIDI)'}`);
        up('mtcOut', v, 'MTC output');
      }
      if (a.artnetOn !== undefined) up('anTcOut', !!a.artnetOn, 'Art-Net timecode out');
      if (a.artnetHost !== undefined) { const v = String(a.artnetHost).trim(); if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(v)) throw new Error('artnetHost is an IPv4 address'); up('anHost', v, 'Art-Net timecode host'); }
      if (a.artnetPort !== undefined) { const v = Math.round(Number(a.artnetPort)); if (!(v >= 1 && v <= 65535)) throw new Error('artnetPort runs 1–65535'); up('anPort', String(v), 'Art-Net timecode port'); }
      // a Generator never takes an input's engine away: with every slot in use there is none to give it
      const engines = tc.useTimecode.getState().engines.slice(0, tc.TC_ENGINE_COUNT);
      if (a.generator && engines.every((en) => en.on) && tc.outputEngineIndex(engines) < 0) throw new Error('generator: every engine is in use, none is a Generator · remove an input in the TIMECODE panel first');
      for (const f of apply) f();
      if (a.generator !== undefined) {
        if (a.generator) tc.ensureShowClock();
        else tc.useTimecode.getState().engines.forEach((en, i) => { if (en.on && en.src === 'Generator') tc.updateEngine(i, { on: false }); });
        await tc.syncNative();
      }
      const set = useSettings.getState().set;
      const out = tc.useTimecode.getState().out;
      const ts = timecodeOutputState();
      return {
        // the rate as an exact fraction [0.41.0] (a Level Sequence, the lanes feed and a media server take this, not 29.97)
        fps: set.fps, ...(({ fpsRational: r, df }) => ({ fpsRational: r, df }))(fpsRational(set.fps)), hold: set.tcHold !== false, leadMs: set.tcOutLeadMs, playing: useTransport.getState().playing,
        generatorEngine: tc.outputEngineIndex() >= 0 ? `ENG ${tc.outputEngineIndex() + 1}` : null, timecode: out?.timecode ?? null,
        ltc: nl.nativeLtcMode()
          ? { on: set.tcOutOn, engine: 'native', source: 'generate', device: set.tcOutNative || 'default', channel: set.tcOutCh, levelDb: set.tcOutLevelDb, state: nl.useNativeLtc.getState().status?.state ?? null, error: nl.useNativeLtc.getState().status?.error || null, tcOutInstalled: !!nl.nativeTcOut() }
          : { on: set.tcOutOn, source: set.tcOutSource, device: set.tcOutDev, channel: set.tcOutCh, levelDb: set.tcOutLevelDb, side: set.tcOutSide, mode: ts.mode, generator: ts.generator, holding: ts.holding, error: ts.error || null },
        mtc: { output: tc.mtcOutName(set.mtcOut), ...(out?.mtc ?? {}) },
        artnet: { on: set.anTcOut, host: set.anHost, port: set.anPort, ...(out?.artnet ?? {}) },
        audioOutputs: nl.nativeLtcMode() ? [{ id: 'default', name: 'Default output' }, ...nl.useNativeLtc.getState().devices.map((d) => ({ id: d.name, name: d.name }))] : useAudioOutput.getState().devices.map((d) => ({ id: d.id, name: d.name })),
        midiOutputs: tc.mtcOutOptions(useDevices.getState().mtcOut, set.mtcOut).filter((o) => o.v !== 'None' && !/\(not found now\)$/.test(o.name)).map((o) => (o.v === tc.OWN_MTC_PORT ? tc.OWN_MTC_NAME : o.v)),
        // the TIMECODE OUT dots of each output [0.40.0]
        health: (await import('./tcHealth')).tcHealthOut().outputs,
      };
    },
  },
  {
    // TIMECODE OUT dots [0.40.0]: a read of what the sampler last judged — no sampling of its own (X28)
    name: 'get_timecode_health',
    description: 'TIMECODE OUT health — what the TIMECODE panel\'s OUT line dots show, per output (LTC, MTC, ART-NET). IN SYNC: does StruKture send the music\'s position (the song as heard, plus the Timecode lead and TC offset) within 40 ms — or why not: starting, locating, steps every N s at a TEMPO or DJ pitch off ×1.00, DECK SYNC re-seeks, re-aligned, skipped ahead, not running, nothing sent, device gone, engine slow, holds another frame. It sees StruKture\'s side only: whether the receiver gets it, or reads it at the same frame rate and offset, it cannot tell — unless an input engine locked on StruKture\'s own output reads it back (measured: "input"; never one TC FOLLOW or Auto-play chases, which reads the house clock, and never past StruKture\'s own error when that is further off). 100 % SPEED: does the music, and so the timecode, run at ×1.00. state: ok (green) · wait (amber, settles by itself) · steps (amber while the speed is off or DECK SYNC re-seeks) · bad (red) · idle (nothing goes out, by design) · off (switched off, or no Generator). errMs = the output minus the music, ms (+ = ahead). Read-only and passive — poll it while the show plays (with the window minimised a read judges one sample, and an output past 40 ms in it reads bad); timecode_out changes the outputs.',
    inputSchema: obj({}),
    run: async (a) => {
      const extra = Object.keys(a)[0];
      if (extra !== undefined) throw new Error(`unknown argument: ${extra}`);
      const h = await import('./tcHealth');
      return h.tcHealthOut();
    },
  },
];
