/**
 * TOUCHDESIGNER PROJECT — the .toe a StruKture project opens in TouchDesigner: remembered with the project (its
 * settings), CHOOSE… through the host's file picker, OPEN IN TOUCHDESIGNER through the host's tdOpenProject (which finds
 * TouchDesigner), nothing started when the connected component already answers from that project, AUTO CONNECT after a
 * start; touchdesigner_open does the same over MCP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, logEntries } from '@/log/log';
import { defaultSettings, mergeSavedSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { handleMcpRequest, isReadCall } from './mcp';
import { installTdHost } from '@/test/tdHost';
import type { TdStatus } from './tdProtocol';
import { chooseTdProject, disconnectTd, openTdProject, setTdProject, setTdSettings, tdProjectPath, useTouchDesigner } from './tdStore';

// the host: off as in a browser unless a test turns it on; its calls are recorded and answered as set
const fn = vi.hoisted(() => ({
  native: { v: false }, hasOpen: { v: true }, calls: [] as unknown[][],
  answers: {} as Record<string, unknown>,
}));
vi.mock('@/bridge/juce', async (orig) => {
  const real = await orig<typeof import('@/bridge/juce')>();
  return {
    ...real,
    isNative: () => fn.native.v,
    hasNativeFunction: (name: string) => fn.native.v && (name !== 'tdOpenProject' || fn.hasOpen.v),
    invoke: (async (name: string, args: unknown[] = []) => {
      if (!fn.native.v) return real.invoke(name, args);
      fn.calls.push([name, ...args]);
      return fn.answers[name];
    }) as typeof real.invoke,
  };
});

const TOE = 'D:\\Shows\\Northline Tour\\Night Signal.toe';
const EXE = 'C:\\Program Files\\Derivative\\TouchDesigner\\bin\\TouchDesigner.exe';
const lines = () => logEntries().filter((e) => e.src === 'touchdesigner').map((e) => `${e.level}: ${e.msg}`);
const status = (project: string): TdStatus => ({
  ok: true, protocol: 'strukture-timeline/1', component: 'Strukture Timeline 1.0', td: '2025.33230', project, projectSaved: true, name: 'strukture_timeline', rate: 60,
  clock: { source: 'timecode', state: 'LOCKED', held: false, tc: null, fps: '30', seconds: null, dropouts: 0 }, active: null, next: null, scenes: [], overridden: [], status: '',
} as unknown as TdStatus);
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, text: r.content[0].text, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

beforeEach(() => {
  clearLog();
  useSettings.setState({ set: { ...defaultSettings() } });
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpFollow: false });
  setTdSettings({ host: '127.0.0.1', port: 47940, pin: '', autoConnect: false });
  useTouchDesigner.setState({ connected: false, status: null, error: '', busy: null, opening: null });
});
afterEach(() => {
  disconnectTd();
  fn.native.v = false; fn.hasOpen.v = true; fn.calls.length = 0; fn.answers = {};
});

describe('TOUCHDESIGNER PROJECT', () => {
  it('is kept with the StruKture project (its settings), a .toe or nothing', () => {
    expect(tdProjectPath()).toBe('');
    setTdProject(`  ${TOE} `);
    expect(useSettings.getState().set.tdProject).toBe(TOE);
    expect(tdProjectPath()).toBe(TOE);
    expect(() => setTdProject('D:\\Shows\\Northline Tour\\Night Signal.tox')).toThrow('a TouchDesigner project is a .toe file');
    expect(() => setTdProject('Night Signal.toe')).toThrow('give the .toe\'s full path');
    setTdProject('');
    expect(tdProjectPath()).toBe('');
    expect(lines()).toEqual([`info: TOUCHDESIGNER PROJECT — ${TOE}`, 'info: TOUCHDESIGNER PROJECT — none']);
    // a project saved without one opens without one — never the last project's
    setTdProject(TOE);
    const { tdProject: _none, ...older } = defaultSettings();
    void _none;
    expect(mergeSavedSettings(useSettings.getState().set, older).tdProject).toBe('');
    useSettings.getState().replace({ ...useSettings.getState().set, tdProject: undefined as unknown as string });
    expect(tdProjectPath()).toBe('');
  });

  it('CHOOSE… asks the host for a .toe and remembers it', async () => {
    fn.native.v = true;
    setTdProject(TOE);
    fn.answers.pickFile = 'D:\\Shows\\Northline Tour\\Glass Harbor.toe';
    expect(await chooseTdProject()).toBe('D:\\Shows\\Northline Tour\\Glass Harbor.toe');
    expect(fn.calls).toEqual([['pickFile', 'TouchDesigner project', '*.toe', 'D:\\Shows\\Northline Tour']]);
    expect(tdProjectPath()).toBe('D:\\Shows\\Northline Tour\\Glass Harbor.toe');
    // cancelled: nothing changes
    fn.answers.pickFile = '';
    expect(await chooseTdProject()).toBe('');
    expect(tdProjectPath()).toBe('D:\\Shows\\Northline Tour\\Glass Harbor.toe');
  });

  it('OPEN IN TOUCHDESIGNER starts TouchDesigner with the project through the host, then waits for the component (AUTO CONNECT)', async () => {
    fn.native.v = true;
    setTdProject(TOE);
    fn.answers.tdOpenProject = { ok: true, program: EXE, project: TOE };
    const r = await openTdProject();
    expect(r).toEqual({ path: TOE, opened: true, alreadyOpen: false, program: EXE });
    expect(fn.calls).toEqual([['tdOpenProject', TOE]]);
    expect(useTouchDesigner.getState()).toMatchObject({ opening: TOE, autoConnect: true, error: '' });
    expect(lines()).toContain(`info: OPEN — TouchDesigner starts with ${TOE} (${EXE}); StruKture connects once the Strukture Timeline component answers`);
    // TouchDesigner comes up with the component: the poll connects and the wait is over
    const host = installTdHost();
    try {
      for (let i = 0; i < 40 && !useTouchDesigner.getState().connected; i++) await new Promise((res) => setTimeout(res, 50));
      expect(useTouchDesigner.getState()).toMatchObject({ connected: true, opening: null });
    } finally { host.uninstall(); }
  });

  it('a path given opens and becomes the remembered one; the host\'s refusal is said as it is', async () => {
    fn.native.v = true;
    fn.answers.tdOpenProject = { ok: false, code: 'NOT_INSTALLED', error: 'TouchDesigner is not installed on this computer' };
    await expect(openTdProject(TOE)).rejects.toThrow('TouchDesigner is not installed on this computer');
    expect(tdProjectPath()).toBe('');
    expect(useTouchDesigner.getState().opening).toBeNull();
    expect(lines()).toContain('warn: OPEN — TouchDesigner is not installed on this computer');
    fn.answers.tdOpenProject = { ok: true, program: EXE };
    await openTdProject(TOE);
    expect(tdProjectPath()).toBe(TOE);
  });

  it('says so, and starts nothing, when the connected component already answers from that project', async () => {
    fn.native.v = true;
    setTdProject(TOE);
    useTouchDesigner.setState({ connected: true, status: status('Night Signal.12.toe') });
    const r = await openTdProject();
    expect(r).toEqual({ path: TOE, opened: false, alreadyOpen: true });
    expect(fn.calls).toEqual([]);
    expect(lines()).toContain('info: OPEN — Night Signal.toe is already open in TouchDesigner (the Strukture Timeline component answers from Night Signal.12.toe): nothing started');
    // another project open there: this one starts
    useTouchDesigner.setState({ status: status('Glass Harbor.toe') });
    fn.answers.tdOpenProject = { ok: true, program: EXE };
    expect((await openTdProject()).opened).toBe(true);
  });

  it('refuses without a project, outside the desktop app, and on a host too old to start TouchDesigner', async () => {
    await expect(openTdProject()).rejects.toThrow('no TouchDesigner project — CHOOSE… one in ⚙ CONNECTION (or give its path)');
    await expect(openTdProject('Night Signal.toe')).rejects.toThrow('give the .toe\'s full path');
    await expect(openTdProject(TOE)).rejects.toThrow('opening TouchDesigner works in the StruKture desktop app');
    fn.native.v = true;
    fn.hasOpen.v = false;
    await expect(openTdProject(TOE)).rejects.toThrow(/older build/);
    expect(fn.calls).toEqual([]);
  });
});

describe('touchdesigner_open', () => {
  it('opens the remembered project, or the one given, as OPEN IN TOUCHDESIGNER does; it is not a read', async () => {
    expect(isReadCall('touchdesigner_open', {})).toBe(false);
    fn.native.v = true;
    expect((await call('touchdesigner_open')).text).toBe('no TouchDesigner project — CHOOSE… one in ⚙ CONNECTION (or give its path)');
    fn.answers.tdOpenProject = { ok: true, program: EXE };
    const r = await call('touchdesigner_open', { path: TOE });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ path: TOE, opened: true, alreadyOpen: false, program: EXE, connected: false });
    expect(r.value.hint).toMatch(/GET COMPONENT/);
    expect(tdProjectPath()).toBe(TOE);
    useTouchDesigner.setState({ connected: true, status: status('Night Signal.toe') });
    const again = await call('touchdesigner_open');
    expect(again.value).toMatchObject({ path: TOE, opened: false, alreadyOpen: true, connected: true });
    expect((await call('touchdesigner_open', { path: 3 })).text).toBe('path: the absolute path of a TouchDesigner project (.toe)');
    expect((await call('touchdesigner_open', { file: TOE })).isError).toBe(true);
    expect(logEntries().some((e) => e.src === 'mcp' && e.msg.startsWith('touchdesigner_open'))).toBe(true);
  });
});
