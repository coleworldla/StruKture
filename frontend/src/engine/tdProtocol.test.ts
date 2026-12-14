import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tdScenePayloadProblem } from '@/test/tdHost';
import { TD_DEFAULT_PORT, TD_PIN_HEADER, TD_PROTOCOL, type TdChannelPayload, type TdSceneRecord, type TdScenePayload } from './tdProtocol';

// the fixture tl_core's validator is held to (tests run in frontend/)
const fixture = resolve(process.cwd(), '..', 'touchdesigner', 'Struks_TD_kit', 'tests', 'fixtures', 'timeline', 'scene_min.json');

/** What a JSON value of each field must be. The tables are `satisfies Record<keyof …>`: a field added to or taken from
 *  the interfaces without the table (or the other way round) does not compile. */
type Kind = 'string' | 'number' | 'string|null' | 'number|null' | 'array' | 'object' | 'string[]?' | 'object?';
const RECORD = {
  id: 'string', name: 'string', order: 'number', startTc: 'string', startSec: 'number', fps: 'string', rate: 'number', length: 'number|null', sceneComp: 'string',
  target: 'string|null', bakeVersion: 'string', bakedAt: 'string', baker: 'string', worstError: 'number', thumbAt: 'number|null',
} as const satisfies Record<keyof TdSceneRecord, Kind>;
const CHANNEL = { id: 'string', op: 'string', par: 'string', kind: 'string', lane: 'string', keys: 'array', menu: 'string[]?' } as const satisfies Record<keyof TdChannelPayload, Kind>;
const PAYLOAD = { protocol: 'string', scene: 'object', channels: 'array', layout: 'object?', reference: 'object?' } as const satisfies Record<keyof TdScenePayload, Kind>;

function kindOk(v: unknown, k: Kind): boolean {
  switch (k) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'string|null': return v === null || typeof v === 'string';
    case 'number|null': return v === null || (typeof v === 'number' && Number.isFinite(v));
    case 'array': return Array.isArray(v);
    case 'object': return !!v && typeof v === 'object' && !Array.isArray(v);
    case 'string[]?': return v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
    case 'object?': return v === undefined || (!!v && typeof v === 'object' && !Array.isArray(v));
  }
}
/** every field of the table with its kind, and nothing else */
function shapeProblems(o: Record<string, unknown>, table: Record<string, Kind>, where: string): string[] {
  const out: string[] = [];
  for (const [k, kind] of Object.entries(table)) if (!kindOk(o[k], kind) || (!kind.endsWith('?') && !(k in o))) out.push(`${where}.${k} is not ${kind}`);
  for (const k of Object.keys(o)) if (!(k in table)) out.push(`${where}.${k} is not in the contract`);
  return out;
}

describe('Strukture Timeline link contract', () => {
  const raw = JSON.parse(readFileSync(fixture, 'utf8')) as Record<string, unknown>;

  it('scene_min.json is a TdScenePayload of this protocol, field by field', () => {
    expect(TD_PROTOCOL).toBe('strukture.timeline.1');
    expect(TD_DEFAULT_PORT).toBe(47940);
    expect(TD_PIN_HEADER).toBe('X-Strukture-Pin');
    const problems = [
      ...shapeProblems(raw, PAYLOAD, 'payload'),
      ...shapeProblems(raw.scene as Record<string, unknown>, RECORD, 'scene'),
      ...(raw.channels as Record<string, unknown>[]).flatMap((c, i) => shapeProblems(c, CHANNEL, `channels[${i}]`)),
    ];
    expect(problems).toEqual([]);
    expect(tdScenePayloadProblem(raw)).toBeNull();
    const scene = raw as unknown as TdScenePayload;
    expect(scene.protocol).toBe(TD_PROTOCOL);
    expect(scene.scene.rate).toBeGreaterThan(0);
    expect(new Set(scene.channels.map((c) => c.id)).size).toBe(scene.channels.length);
    expect(scene.channels.every((c) => ['float', 'int', 'toggle', 'menu'].includes(c.kind))).toBe(true);
  });

  it('every key has a known function and cubic keys carry both slopes', () => {
    for (const c of (raw as unknown as TdScenePayload).channels) {
      for (const k of c.keys) {
        expect(['constant', 'linear', 'cubic']).toContain(k[2]);
        expect(k.length).toBe(k[2] === 'cubic' ? 5 : 3);
        expect(k.every((x, i) => (i === 2 ? typeof x === 'string' : typeof x === 'number' && Number.isFinite(x)))).toBe(true);
      }
    }
  });

  it('the shape check refuses what tl_core refuses', () => {
    const bad = (patch: (p: TdScenePayload) => void) => { const p = JSON.parse(JSON.stringify(raw)) as TdScenePayload; patch(p); return tdScenePayloadProblem(p); };
    expect(bad((p) => { p.protocol = 'strukture.timeline.0'; })).toMatch(/^protocol/);
    expect(bad((p) => { p.scene.rate = 0; })).toMatch(/rate/);
    expect(bad((p) => { p.channels[0].keys[1] = [2, 0.75, 'cubic', 0.5]; })).toMatch(/slopes/);
    expect(bad((p) => { p.channels[0].keys[1] = [0, 0.75, 'linear']; })).toMatch(/strictly increase/);
    expect(bad((p) => { p.channels[1].id = 'c0'; })).toMatch(/duplicate/);
    expect(bad((p) => { delete p.channels[1].menu; })).toMatch(/menu/);
  });
});
