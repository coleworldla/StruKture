/**
 * Canvases in the skin [0.36.0]: every colour a 2D canvas is handed — fillStyle, strokeStyle, a gradient's stops — is
 * mapped to the skin as it is set, so the drawers (TIMELINE, SIGNAL NOTES, KEYFRAMES, WAVEFORM, DECK VIEWER …) keep
 * writing their DARK colours and draw in any skin; text (fillText / strokeText) is drawn by the skin's text rule. In DARK
 * nothing is mapped. Shadows keep their colour (dark in every skin), and pixels written straight into image data (a
 * spectrogram) are left as they are.
 */
import { skinColour, skinNow } from './skin';

let patched = false;

type Slot = 'fill' | 'stroke';
/** the colour each context was last handed, as written (DARK), and what the context reported back for it */
const handed = new WeakMap<object, Partial<Record<Slot, { written: string; got: unknown }>>>();

interface Accessor { get: (ctx: object) => unknown; set: (ctx: object, v: unknown) => void }

function patchStyle(proto: object, prop: 'fillStyle' | 'strokeStyle'): Accessor | null {
  const d = Object.getOwnPropertyDescriptor(proto, prop);
  if (!d?.set || !d.get) return null;
  const { get, set } = d;
  const slot: Slot = prop === 'fillStyle' ? 'fill' : 'stroke';
  Object.defineProperty(proto, prop, {
    configurable: true,
    enumerable: d.enumerable,
    get,
    set(this: object, v: unknown) {
      if (typeof v === 'string' && skinNow() !== 'dark') {
        set.call(this, skinColour(v));
        let h = handed.get(this);
        if (!h) { h = {}; handed.set(this, h); }
        h[slot] = { written: v, got: get.call(this) };
      } else {
        set.call(this, v);
        const h = handed.get(this);
        if (h) delete h[slot];
      }
    },
  });
  return { get: (ctx) => get.call(ctx), set: (ctx, v) => set.call(ctx, v) };
}

function patchText(proto: Record<string, unknown>, method: 'fillText' | 'strokeText', slot: Slot, style: Accessor): void {
  const draw = proto[method] as ((...a: unknown[]) => void) | undefined;
  if (typeof draw !== 'function') return;
  proto[method] = function drawText(this: object, ...args: unknown[]) {
    const h = handed.get(this)?.[slot];
    // nothing handed since, and still the colour in force (a restore() or a resized canvas changes it behind our back)
    if (!h || skinNow() === 'dark' || style.get(this) !== h.got) { draw.apply(this, args); return; }
    const asText = skinColour(h.written, skinNow(), 'text');
    if (asText === skinColour(h.written)) { draw.apply(this, args); return; }
    const was = style.get(this);
    style.set(this, asText);
    try { draw.apply(this, args); } finally { style.set(this, was); }
  };
}

/** Map every canvas colour to the skin from now on (once, at startup). */
export function installCanvasSkin(): void {
  if (patched) return;
  patched = true;
  const protos: Record<string, unknown>[] = [];
  if (typeof CanvasRenderingContext2D !== 'undefined') protos.push(CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>);
  if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') protos.push(OffscreenCanvasRenderingContext2D.prototype as unknown as Record<string, unknown>);
  for (const p of protos) {
    const fill = patchStyle(p, 'fillStyle'), stroke = patchStyle(p, 'strokeStyle');
    if (fill) patchText(p, 'fillText', 'fill', fill);
    if (stroke) patchText(p, 'strokeText', 'stroke', stroke);
  }
  if (typeof CanvasGradient !== 'undefined') {
    const add = CanvasGradient.prototype.addColorStop;
    CanvasGradient.prototype.addColorStop = function addColorStop(offset: number, colour: string) {
      add.call(this, offset, skinNow() !== 'dark' ? skinColour(colour) : colour);
    };
  }
}
