import { describe, expect, it, vi } from 'vitest';
import type { KfPoint } from './state';

/*
 * 0.24.0 — boot order. The selection hooks are registered by shell/undoSelection at its load (a call into
 * engine/notes, a member of the import cycle) and stored in a `var`: whatever order the bundle evaluates the modules in
 * — the built bundle's differs from the dev server's — nothing is read before it exists. Here the editor (drawKf) is
 * loaded first, then notes, then the Edit commands that bring the hooks in: undo and redo carry the selection, and
 * nothing throws.
 *
 * What this cannot catch: under vitest a read of ANOTHER module's binding before that module has run gives undefined
 * instead of throwing (the module runner hands out an uninitialised export as undefined — `export const B = A + 1` in a
 * cycle reads NaN here and throws a ReferenceError only in the browser). So this test only catches a hook assigned
 * before its OWN module's body has run (a `let` or `const` in the TDZ). Reads across modules at load are gated by the
 * cycle scan run before every release (cycle_reads.cjs, the release gate): no new [call] / [read] rule, no new BAD.
 */
describe('undo and redo with the selection, whatever the module order', () => {
  it('drawKf, then notes, then editCommands: the hooks are in, and Ctrl+Z / Ctrl+Y select the keys again', async () => {
    vi.resetModules();
    const drawKf = await import('@/engine/drawKf');
    const notes = await import('@/engine/notes');
    const edit = await import('@/shell/editCommands');
    const state = await import('@/engine/state');
    const { useApp } = await import('@/store/app');
    const { E } = state;
    state.setActiveSong('boot-order');
    E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#f0f', smooth: false, keys: [[4, 0.2, 'linear'], [8, 0.8, 'linear'], [12, 0.4, 'linear']] as KfPoint[] }];
    state.songDataFor('boot-order').kfTracks = E.kfTracks;
    E.paramGroups = []; state.songDataFor('boot-order').paramGroups = [];
    useApp.setState({ kfSel: 'dim', kfSelAuto: false, kfMenu: null });
    const lane = () => E.kfTracks[0];
    drawKf.selectKeys([lane().keys[0], lane().keys[1]]);
    notes.pushUndo({ label: 'lifted 2 keys' });
    lane().keys[0][1] = 0.5; lane().keys[1][1] = 0.5;
    expect(() => edit.editUndo()).not.toThrow();
    expect(lane().keys.map((k) => k[1])).toEqual([0.2, 0.8, 0.4]);
    expect([...drawKf.kfUi.multi]).toEqual([lane().keys[0], lane().keys[1]]);
    expect(notes.redoDepth()).toBe(1);
    expect(() => edit.editRedo()).not.toThrow();
    expect(lane().keys.map((k) => k[1])).toEqual([0.5, 0.5, 0.4]);
    expect([...drawKf.kfUi.multi]).toEqual([lane().keys[0], lane().keys[1]]);
    expect(notes.undoDepth()).toBe(1);
  });

  it('notes first and the hooks after the first step: a step taken before the hooks carries no selection and undoes as before', async () => {
    vi.resetModules();
    const notes = await import('@/engine/notes');
    const state = await import('@/engine/state');
    const { E } = state;
    state.setActiveSong('boot-order-2');
    E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#f0f', smooth: false, keys: [[4, 0.2, 'linear']] as KfPoint[] }];
    state.songDataFor('boot-order-2').kfTracks = E.kfTracks;
    E.paramGroups = []; state.songDataFor('boot-order-2').paramGroups = [];
    notes.pushUndo();                                                // no hooks yet (engine only)
    E.kfTracks[0].keys[0][1] = 0.9;
    const drawKf = await import('@/engine/drawKf');
    await import('@/shell/editCommands');                            // the hooks come in now
    expect(notes.undo()).toBe(true);
    expect(E.kfTracks[0].keys[0][1]).toBe(0.2);
    expect(drawKf.kfUi.multi.size).toBe(0);
    expect(notes.redo()).toBe(true);                                 // the redo was taken with the hooks: it carries theirs
    expect(E.kfTracks[0].keys[0][1]).toBe(0.9);
  });
});
