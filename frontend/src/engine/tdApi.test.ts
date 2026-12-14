import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installTdHost, type FakeTd } from '@/test/tdHost';
import { TD_MAX_BODY, TdApiError, chunkSceneText, tdDeleteScene, tdGrabThumb, tdPostScene, tdPreview, tdSendTimes, tdStatus, tdThumb, tdVerify, type TdEndpoint } from './tdApi';
import { TD_PIN_HEADER, TD_PROTOCOL, type TdScenePayload } from './tdProtocol';

const EP: TdEndpoint = { host: '127.0.0.1', port: 47940, pin: '' };
let td: FakeTd;

function payload(id: string, keys = 4, name = 'Night Signal'): TdScenePayload {
  return {
    protocol: TD_PROTOCOL,
    scene: { id, name, order: 1, startTc: '01:10:00:00', startSec: 4200, fps: '30', rate: 60, length: 222, sceneComp: '/project1/scenes/night_signal', target: null,
      bakeVersion: 'v1', bakedAt: '2026-12-13T12:41:00Z', baker: 'strukture.td-bake.1', worstError: 0, thumbAt: null },
    channels: [{ id: 'c1', op: '/project1/scenes/night_signal', par: 'Hue', kind: 'float', lane: 'Hue “glow” ✨', keys: Array.from({ length: keys }, (_, i) => [i * 0.5, (i % 7) / 7, 'linear'] as [number, number, 'linear']) }],
  };
}

beforeEach(() => { td = installTdHost(); });
afterEach(() => { td.uninstall(); });

describe('tdApi — the Strukture Timeline link', () => {
  it('tdStatus returns the parsed status', async () => {
    const s = await tdStatus(EP);
    expect(s.protocol).toBe(TD_PROTOCOL);
    expect(s.rate).toBe(60);
    expect(s.clock.state).toBe('LOST');
    expect(td.requests[0].url).toBe('http://127.0.0.1:47940/strukture/v1/status');
    expect(td.requests[0].headers).toBeUndefined();
  });

  it('sends the PIN header when set, to this computer too', async () => {
    td.pin = '4711';
    await tdStatus({ ...EP, pin: '4711' });
    expect(td.requests[0].headers?.[TD_PIN_HEADER]).toBe('4711');
  });

  it('a PIN refusal from TouchDesigner on this computer says to enter its PIN', async () => {
    td.pin = '4711';
    const e = await tdStatus(EP).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TdApiError);
    expect((e as TdApiError).code).toBe('PIN');
    expect((e as TdApiError).message).toBe('TouchDesigner listens on all adapters: enter its PIN');
  });

  it('an {ok:false} answer throws TdApiError with its code', async () => {
    td.failNext('status', 'BUSY', 0, 'a thumbnail is being made; try again');
    const e = await tdStatus(EP).catch((x: unknown) => x) as TdApiError;
    expect(e).toBeInstanceOf(TdApiError);
    expect(e.code).toBe('BUSY');
    expect(e.status).toBe(409);
    expect(e.message).toBe('a thumbnail is being made; try again');
  });

  it('an unreachable host throws UNREACHABLE', async () => {
    td.down();
    const e = await tdStatus(EP).catch((x: unknown) => x) as TdApiError;
    expect(e.code).toBe('UNREACHABLE');
    expect(e.message).toMatch(/^TouchDesigner at 127\.0\.0\.1:47940 did not answer \(connection refused\)/);
  });

  it('an error status without JSON still carries the code of its status', async () => {
    td.uninstall();
    const { setTdHttp } = await import('./tdApi');
    setTdHttp(async () => ({ ok: false, status: 404, body: '' }));
    const e = await tdStatus(EP).catch((x: unknown) => x) as TdApiError;
    expect(e.code).toBe('NOT_FOUND');
    setTdHttp(async () => ({ ok: true, status: 200, body: '<html>' }));
    expect((await tdStatus(EP).catch((x: unknown) => x) as TdApiError).code).toBe('HTTP');
    setTdHttp(async () => ({ ok: false, status: 0, body: '', held: 'standby', error: 'this computer is STANDBY' }));
    expect((await tdStatus(EP).catch((x: unknown) => x) as TdApiError).code).toBe('REFUSED');
    setTdHttp(null);
  });

  it('tdPostScene sends a small scene in one request', async () => {
    const r = await tdPostScene(EP, payload('night-signal'));
    expect(r).toEqual({ id: 'night-signal', channels: 1, keys: 4 });
    expect(td.requests.filter((q) => q.url.endsWith('/scene'))).toHaveLength(1);
    expect(td.scenes.get('night-signal')?.channels[0].keys).toHaveLength(4);
  });

  it('tdPostScene splits a large payload', async () => {
    const p = payload('night-signal', 300);
    const r = await tdPostScene(EP, p, 2000);
    const posts = td.requests.filter((q) => q.url.endsWith('/scene'));
    expect(posts.length).toBeGreaterThanOrEqual(2);
    const ids = new Set(posts.map((q) => (JSON.parse(q.body!) as { upload: { id: string } }).upload.id));
    expect(ids.size).toBe(1);
    for (const q of posts) expect(new TextEncoder().encode(q.body!).length).toBeLessThanOrEqual(2000);
    expect(r).toEqual({ id: 'night-signal', channels: 1, keys: 300 });
    expect(td.scenes.get('night-signal')).toEqual(p);
  });

  it('chunks never split a surrogate pair and stay under the limit with escapes', () => {
    const text = JSON.stringify({ name: '"\\'.repeat(200) + '🎛'.repeat(300) + 'é'.repeat(300) });
    const parts = chunkSceneText(text, 600, 'u1');
    expect(parts.map((p) => p.text).join('')).toBe(text);
    for (const p of parts) {
      expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(600);
      const last = p.text.charCodeAt(p.text.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(parts[0].upload).toEqual({ id: 'u1', part: 0, parts: parts.length });
    expect(TD_MAX_BODY).toBe(1048576);
  });

  it('an upload that fails halfway leaves the old scene', async () => {
    const old = payload('night-signal', 4, 'Night Signal (old)');
    await tdPostScene(EP, old);
    td.failNext('scene', 'INTERNAL', 1);
    const e = await tdPostScene(EP, payload('night-signal', 300), 2000).catch((x: unknown) => x) as TdApiError;
    expect(e).toBeInstanceOf(TdApiError);
    expect(e.code).toBe('INTERNAL');
    expect(td.scenes.get('night-signal')).toEqual(old);
  });

  it('a request TouchDesigner forbids (wrong Host or Origin) keeps its own code and reason, not the PIN one', async () => {
    td.failNext('scene', 'FORBIDDEN', 0, 'this page may not drive the component');
    const e = await tdPostScene(EP, payload('night-signal')).catch((x: unknown) => x) as TdApiError;
    expect(e.code).toBe('FORBIDDEN');
    expect(e.status).toBe(403);
    expect(e.message).toContain('this page may not drive the component');
  });

  it('a scene at another rate is refused with TouchDesigner’s reason', async () => {
    td.rate = 50;
    const e = await tdPostScene(EP, payload('night-signal')).catch((x: unknown) => x) as TdApiError;
    expect(e.code).toBe('REFUSED');
    expect(e.message).toBe('TouchDesigner runs at 50 fps; bake again');
  });

  it('verify, times, delete, thumbnails and preview', async () => {
    await tdPostScene(EP, payload('night-signal'));
    const v = await tdVerify(EP, 'night-signal', [0, 0.25, 0.5]);
    expect(v.c1.map((x) => +x.toFixed(6))).toEqual([0, +(Math.fround(1 / 14)).toFixed(6), +(Math.fround(1 / 7)).toFixed(6)]);
    expect(await tdSendTimes(EP, [{ id: 'night-signal', order: 2, startTc: '01:20:00:00', startSec: 4800, fps: '30', length: 222 }, { id: 'gone', order: 3, startTc: '', startSec: 0, fps: '30', length: null }]))
      .toEqual({ updated: ['night-signal'], unknown: ['gone'] });
    expect(td.scenes.get('night-signal')?.scene.startTc).toBe('01:20:00:00');
    td.clock = { ...td.clock, state: 'LOCKED', held: false };
    expect((await tdGrabThumb(EP, 'night-signal', 5).catch((x: unknown) => x) as TdApiError).code).toBe('REFUSED');
    td.clock = { ...td.clock, held: true };
    td.thumbDelayMs = 0;
    await tdGrabThumb(EP, 'night-signal', 5);
    await new Promise((r) => setTimeout(r, 5));
    expect(await tdThumb(EP, 'night-signal')).toEqual({ at: 5, dataUrl: 'data:image/jpeg;base64,Zm9vYmFy' });
    await tdPreview(EP, 'night-signal', 2, true);
    expect(td.preview).toEqual({ id: 'night-signal', at: 2, play: true });
    await tdPreview(EP, null);
    expect(td.preview).toBeNull();
    await tdDeleteScene(EP, 'night-signal');
    expect(td.scenes.size).toBe(0);
    expect(await tdThumb(EP, 'night-signal')).toBeNull();
  });

  it('verify plays a scene over the range TouchDesigner gives it: late through one that is not a whole number of frames', async () => {
    // a ramp whose value is its own frame: 6225 at frame 6225 (103.75 s, exact in float32) when the range is whole
    const ramp = (id: string, length: number): TdScenePayload => {
      const p = payload(id);
      return { ...p, scene: { ...p.scene, length }, channels: [{ ...p.channels[0], keys: [[0, 0, 'linear'], [180, 10800, 'linear']] }] };
    };
    await tdPostScene(EP, ramp('whole', 232.5));           // range 242.5 s = 14550 frames
    await tdPostScene(EP, ramp('stretched', 190.129875));  // range 200.129875 s = 12007.7925 frames
    const [whole] = (await tdVerify(EP, 'whole', [103.75])).c1;
    const [late] = (await tdVerify(EP, 'stretched', [103.75])).c1;
    expect(whole).toBe(6225);
    // live, TouchDesigner played frame position 6226 of that range 0.108 frames late
    expect(6225 - late).toBeCloseTo(0.108, 2);
  });
});
