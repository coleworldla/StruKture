/** Canvases in the skin [0.36.0]: a colour handed to a 2D context is mapped as it is set; DARK maps nothing. */
import { afterEach, describe, expect, it } from 'vitest';
import { resetSkinForTest, skinColour } from './skin';

// jsdom has no canvas: a context and a gradient with the same accessors stand in
class FakeContext {
  #fill: unknown = '#000000'; #stroke: unknown = '#000000';
  drawn: unknown[] = [];
  get fillStyle() { return this.#fill; } set fillStyle(v) { this.#fill = v; }
  get strokeStyle() { return this.#stroke; } set strokeStyle(v) { this.#stroke = v; }
  fillText() { this.drawn.push(this.#fill); }
  restoreTo(v: unknown) { this.#fill = v; }                                          // what restore() does behind the setter
}
class FakeGradient { stops: [number, string][] = []; addColorStop(o: number, c: string) { this.stops.push([o, c]); } }
const g = globalThis as Record<string, unknown>;
g.CanvasRenderingContext2D = FakeContext;
g.CanvasGradient = FakeGradient;
const { installCanvasSkin } = await import('./canvasSkin');
installCanvasSkin();

afterEach(() => resetSkinForTest('dark'));

describe('a canvas in the skin', () => {
  it('draws DARK\'s colours as they are', () => {
    const c = new FakeContext();
    c.fillStyle = '#0b0c0f';
    c.strokeStyle = 'rgba(255,255,255,.1)';
    expect([c.fillStyle, c.strokeStyle]).toEqual(['#0b0c0f', 'rgba(255,255,255,.1)']);
  });

  it('maps each colour it is handed in another skin — fills, strokes and a gradient\'s stops; a pattern passes', () => {
    resetSkinForTest('light');
    const c = new FakeContext();
    c.fillStyle = '#0b0c0f';
    c.strokeStyle = '#e8eaf0';
    expect([c.fillStyle, c.strokeStyle]).toEqual([skinColour('#0b0c0f', 'light'), skinColour('#e8eaf0', 'light')]);
    const pattern = {};
    c.fillStyle = pattern;
    expect(c.fillStyle).toBe(pattern);
    const grad = new FakeGradient();
    grad.addColorStop(0, '#ff4d8f');
    expect(grad.stops).toEqual([[0, skinColour('#ff4d8f', 'light')]]);
  });

  it('writes text by the text rule — dark text on a lit pill stays dark — and gives the fill back after', () => {
    resetSkinForTest('midday');
    const c = new FakeContext();
    c.fillStyle = '#0b0c0f';
    c.fillText();
    expect(c.drawn).toEqual(['#0b0c0f']);
    expect(c.fillStyle).toBe(skinColour('#0b0c0f', 'midday'));
    c.fillStyle = '#6ee7b7';
    c.fillText();
    expect(c.drawn[1]).toBe(skinColour('#6ee7b7', 'midday', 'text'));
    c.restoreTo('#123456');                                                           // the colour in force changed under it
    c.fillText();
    expect(c.drawn[2]).toBe('#123456');
  });
});
