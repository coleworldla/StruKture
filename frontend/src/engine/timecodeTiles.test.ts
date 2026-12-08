import { beforeEach, describe, expect, it } from 'vitest';
import { addInputEngine, DEFAULT_ENGINES, ensureShowClock, inputSlotFor, inputTiles, outClockText, outputEngineIndex, removeInputEngine, TC_INPUT_SRCS, tcSrcName, useTimecode, type TcEngine } from './timecode';
import { defaultSettings, useSettings } from '@/settings/settings';
import { settingsRows, tcSettingsSection, type TcSection } from '@/settings/settings';

/** The TIMECODE panel's tiles [0.59.0]: inputs that exist only while they are used, and a show clock that is made sure of. */
const engines = () => useTimecode.getState().engines;
const off = (list: TcEngine[]) => list.map((en) => ({ ...en, on: false }));

beforeEach(() => {
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useSettings.setState({ set: defaultSettings() });
});

describe('+ ADD INPUT', () => {
  it('a source takes the switched-off slot a project already keeps for it', () => {
    expect(inputSlotFor('MTC (MIDI device)')).toBe(1);
    expect(inputSlotFor('LTC (audio in)')).toBe(2);
    expect(inputSlotFor('Art-Net')).toBe(3);
    expect(inputSlotFor('StageLinQ')).toBe(5);
  });

  it('with no slot of its own: an Off / External CHOP slot first, then any switched-off slot — never a Generator', () => {
    const list: TcEngine[] = [
      { on: false, src: 'Generator', rate: '30' }, { on: true, src: 'MTC', rate: '30' }, { on: false, src: 'Art-Net', rate: '25' }, { on: false, src: 'External CHOP', rate: '30' },
      { on: true, src: 'Pro DJ Link', rate: '30' }, { on: true, src: 'StageLinQ', rate: '30' }, { on: true, src: 'Art-Net', rate: '25' }, { on: true, src: 'MTC', rate: '30' },
    ];
    expect(inputSlotFor('LTC (audio in)', list)).toBe(3);
    list[3] = { ...list[3], on: true };
    expect(inputSlotFor('LTC (audio in)', list)).toBe(2);
    list[2] = { ...list[2], on: true };
    // only the Generator is off: it is not an input's to take
    expect(inputSlotFor('LTC (audio in)', list)).toBe(-1);
  });

  it('adds an input switched on and not chasing, keeping the slot\'s stored source and frame rate', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === 2 ? { ...en, follow: true } : en)) });
    expect(addInputEngine('LTC (audio in)')).toBe(2);
    expect(engines()[2]).toEqual({ on: true, src: 'LTC', rate: '25', follow: false });
    expect(inputTiles().map(({ i }) => i)).toEqual([2]);
    // each source once: asking again answers with the slot that reads it
    expect(addInputEngine('LTC (audio in)')).toBe(2);
    expect(inputTiles()).toHaveLength(1);
  });

  it('a source with no slot of its own turns a spare slot into it', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => (en.src === 'Pro DJ Link' ? { ...en, src: 'Off' } : en)) });
    expect(addInputEngine('Pro DJ Link')).toBe(4);
    expect(engines()[4]).toMatchObject({ on: true, src: 'Pro DJ Link' });
  });

  it('every slot in use: nothing is added', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => ({ ...en, on: true, src: en.src === 'Generator' ? 'Generator' : 'MTC' })) });
    expect(addInputEngine('Art-Net')).toBe(-1);
    expect(engines().filter((en) => en.src === 'Art-Net')).toHaveLength(0);
  });

  it('✕ switches the engine off and stops its chase, keeping its source and rate', () => {
    addInputEngine('Art-Net');
    useTimecode.setState({ engines: engines().map((en, i) => (i === 3 ? { ...en, follow: true } : en)) });
    removeInputEngine(3);
    expect(engines()[3]).toEqual({ on: false, src: 'Art-Net', rate: '25', follow: false });
    expect(inputTiles()).toEqual([]);
  });

  it('the tiles are the switched-on slots that are neither a Generator nor Off (an old External CHOP still shows)', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => ({ ...en, on: true })) });
    expect(inputTiles().map(({ en }) => tcSrcName(en.src))).toEqual(['MTC (MIDI device)', 'LTC (audio in)', 'Art-Net', 'Pro DJ Link', 'StageLinQ', 'External CHOP']);
    expect(TC_INPUT_SRCS).not.toContain('External CHOP');
  });
});

describe('the show clock', () => {
  it('running already: nothing changes', () => {
    const before = engines();
    expect(ensureShowClock()).toBe(0);
    expect(engines()).toBe(before);
  });

  it('a Generator that is switched off comes back on', () => {
    useTimecode.setState({ engines: off(DEFAULT_ENGINES()) });
    expect(ensureShowClock()).toBe(0);
    expect(outputEngineIndex()).toBe(0);
    expect(engines().filter((en) => en.on)).toHaveLength(1);
  });

  it('no Generator slot: the first switched-off slot becomes one', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en, i) => (i === 0 ? { on: true, src: 'MTC', rate: '30' } : en)) });
    expect(ensureShowClock()).toBe(1);
    expect(engines()[1]).toMatchObject({ on: true, src: 'Generator' });
    expect(engines()[0]).toMatchObject({ on: true, src: 'MTC' });
  });

  it('every slot switched on and none a Generator: -1, nothing touched', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => ({ ...en, on: true, src: 'MTC' })) });
    const before = engines();
    expect(ensureShowClock()).toBe(-1);
    expect(engines()).toBe(before);
  });
});

describe('what the outputs carry, as text', () => {
  it('stopped at the song\'s start: 00:00:00:00 at the project frame rate, with the drop-frame separator at 29.97 DF', () => {
    expect(outClockText()).toBe('00:00:00:00');
    useSettings.setState({ set: { ...defaultSettings(), fps: '29.97 DF' } });
    expect(outClockText()).toBe('00:00:00;00');
  });
});

describe('Settings › TIMECODE, by the part a tile opens', () => {
  const part = (id: TcSection, notes = false) => tcSettingsSection(settingsRows('tc', useSettings.getState()), id, notes);
  const labels = (id: TcSection) => part(id).map((r) => ('label' in r ? r.label : ''));

  it('every part has its controls (a head renamed in settings.ts would empty its tile\'s drawer)', () => {
    expect(labels('clock')).toEqual(expect.arrayContaining(['Frame rate', 'When the transport stops', 'Timecode lead', 'Sending now']));
    expect(labels('ltc')).toEqual(expect.arrayContaining(['LTC out', 'LTC source', 'LTC device', 'LTC channel', 'LTC level']));
    expect(labels('mtc')).toEqual(['MTC output', 'MTC out']);
    expect(labels('artnet')).toEqual(['Art-Net timecode out', 'Send to', 'Output host', 'Output port', 'Art-Net out']);
    expect(labels('follow')).toEqual(expect.arrayContaining(['Auto-play songs from incoming timecode', 'Chasing now']));
    expect(labels('mtcIn')).toEqual(['MTC input']);
    expect(labels('artnetIn')).toEqual(['Input port', 'Accept broadcasts']);
    expect(labels('ltcIn')).toEqual(['LTC input channel', 'LTC']);
  });

  it('a part ends at the next head, and leaves the long notes out unless asked', () => {
    expect(part('mtc').some((r) => r.kind === 'head' || r.kind === 'note')).toBe(false);
    expect(part('mtc', true).filter((r) => r.kind === 'note')).toHaveLength(1);
    expect(labels('mtc')).not.toContain('Send to');
  });
});
