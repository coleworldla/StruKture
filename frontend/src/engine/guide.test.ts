import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { guideWords, parseGuide, searchGuide } from './guide';

// (the tests run in frontend/)
const repo = resolve(process.cwd(), '..');
// the product plan stays private: its lines are checked only in a checkout that has it
const PLAN = resolve(repo, 'docs', 'DESKTOP_APP_PLAN.md');
const HAS_PLAN = existsSync(PLAN);
const planLine = (release: string) => new RegExp(`${release.replace(/\./g, '\\.')} \\(Windows only[^\\n]*`).exec(readFileSync(PLAN, 'utf8'))?.[0] ?? '';
const markdown = readFileSync(resolve(repo, 'docs', 'USER_GUIDE.md'), 'utf8');
const sections = parseGuide(markdown);
const top = (q: string) => searchGuide(sections, q, 3).map((r) => r.section.title);

describe('the user guide shipped with the app', () => {
  it('every heading gets the anchor the HTML build gives it, in the same order', () => {
    // the real build, in node (the test runner will not load a script from outside frontend/)
    const url = pathToFileURL(resolve(repo, 'scripts', 'build-user-guide.mjs')).href;
    const code = `const { buildUserGuide } = await import(${JSON.stringify(url)}); const g = await buildUserGuide(${JSON.stringify(repo)});`
      + ` process.stdout.write(JSON.stringify({ heads: g.headings.map((h) => [h.id, h.depth]), ids: [...g.html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]) }));`;
    const built = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', maxBuffer: 64 << 20 })) as { heads: [string, number][]; ids: string[] };
    expect(sections.map((s) => [s.id, s.depth])).toEqual(built.heads);
    const ids = new Set(built.ids);
    for (const s of sections) expect(ids.has(s.id)).toBe(true);
  }, 60_000);

  it('the timecode setup checklist is where Settings › TIMECODE and the TIMECODE panel open it [0.38.1]', async () => {
    const { TC_SETUP_GUIDE } = await import('./timecode');
    const s = sections.find((x) => x.id === TC_SETUP_GUIDE);
    expect(s).toBeTruthy();
    for (const must of ['loopMIDI', 'StruKture MTC', 'VB-CABLE', 'Strukture TC In', 'INSTALL STRUKTURE TC OUT', 'Parse LTC', 'MIDI Receiver', 'Art-Net', 'When it does not work'])
      expect(s!.text).toContain(must);
  });

  it('SHOW CHECK’s section is where its GUIDE button opens the guide [0.39.0]', async () => {
    const { SHOW_CHECK_GUIDE } = await import('@/engine/showCheckGuide');
    const s = sections.find((x) => x.id === SHOW_CHECK_GUIDE);
    expect(s).toBeTruthy();
    for (const must of ['SHOW CHECK', 'PROBLEM', 'WARNING', 'NOTE', 'ACKNOWLEDGE', 'NOT CHECKED', 'CHECK NOW', 'get_show_check'])
      expect(s!.text).toContain(must);
  });

  it('FILLER slots\' section is where a filler\'s ⋯ › ? GUIDE opens the guide, and it says what the keys do while a filler runs [0.58.0]', async () => {
    const { FILLER_GUIDE } = await import('@/engine/fillerGuide');
    const s = sections.find((x) => x.id === FILLER_GUIDE);
    expect([s?.title, s?.depth, s?.chapterId]).toEqual(['FILLER slots — punt when a track has no visuals [0.58.0]', 3, '3-set-list']);
    for (const must of ['+ FILLER', 'DEFAULT', 'FILLER FALLBACK', 'FILLER CUES', '↩ SONG', '? GUIDE', 'start_filler', 'While a filler runs', 'KEYBOARD SHORTCUTS', '**FILLERS**'])
      expect([must, s!.text.includes(must)]).toEqual([must, true]);
    // the behaviour contract, as the guide says it
    const runs = /\*\*While a filler runs\*\*[\s\S]*?\n\n\*\*KEYBOARD SHORTCUTS\*\*/.exec(s!.text)?.[0] ?? '';
    for (const must of ['**PLAY**', 'is refused with a LOG line, also after PANIC', 'after PANIC, a click on the filler starts it again',
      '**The playhead does not move.**', 'has no playhead to move', 'DECK SYNC, TC FOLLOW and BACKUP still move the transport',
      '**Loop points**', 'a filler loops its own LOOP bars (its ⋯); loop points belong to songs',
      '**Cues** — **M** (a cue at the playhead), CUE SHEET\'s **+ MARK**', 'CUE CALLER calls the songs\' cues',
      '**Page Up / Page Down** in KEYFRAMES, with Shift too, move only the view', 'MOVE LIBRARY\'s **PLAYHEAD** act at the filler\'s place in its loop',
      '**BPM / BEAT GRID** is unavailable', '**DECK SYNC FOLLOW** then holds: it starts and brings back nothing until the followed deck plays another track, or you start a song or a filler',
      '**TC FOLLOW**: a filler you start by hand holds it until the incoming timecode reaches another song', '**✕ REMOVE** in its ⋯ forgets its learned MIDI button too'])
      expect([must, runs.includes(must)]).toEqual([must, true]);
    // a typed cue hands an app to the filler: no pause or stop of the whole app from the song at a punt, PER-SONG's
    // song-change stop included — only a stop aimed at the song's own target (transportOut.ts handedTo / songOwnStop)
    expect(s!.text).toContain('at the punt it gets no pause or stop of the whole app from the song — a PER-SONG app\'s song-change stop included');
    expect(s!.text).toContain('only a stop aimed at the song\'s own target (a `{song}` stop, or one typed for that song) still goes first');
    expect(s!.text).toContain('LightAct is never handed: its pause and stop name the song\'s timeline');
    // PLAY is refused on a filler PANIC stopped, so it never ends DECK SYNC FOLLOW's hold (0.58.0 review)
    expect(s!.text).not.toContain('press PLAY');
    expect(s!.text).toContain('gets up to a second and a half first, so a set-list track whose title is still on its way does not start the filler');
    expect(s!.text).not.toContain('CUE CALLER says a filler has no cues');
    // chapter 13 has the FILLERS rows, the settings reference FILLER CUES, the glossary FILLER, SHOW CHECK's table its three checks
    const keys = sections.find((x) => x.id === '13-keyboard-shortcuts')!.text;
    for (const row of ['| Click a filler |', '| Right-click a filler or PERFORM\'s ↩ SONG |', '| Space · ▶ with a filler active |', '| PANIC while a filler runs |'])
      expect([row, keys.includes(row)]).toEqual([row, true]);
    expect(keys).toContain('| Escape | Cancel a MIDI learn first');
    expect(sections.find((x) => x.title === 'TRANSPORT' && x.chapterTitle === 'Settings reference')!.text).toContain('**FILLER CUES** [0.58.0]');
    expect(markdown).toMatch(/^\| FILLER \| A set-list entry that is not a song \[0\.58\.0\]/m);
    const area = (name: string) => new RegExp(`^\\| ${name} \\|[^\\n]*`, 'm').exec(markdown)?.[0] ?? '';
    expect(area('SONGS')).toContain('a filler that would change nothing');
    expect(area('ROUTING')).toContain('a filler\'s routes gated on the song\'s beat grid');
    expect(area('DECKS & LIVE')).toContain('FOLLOW with FILLER FALLBACK on and no filler in the set list');
  });

  it('the MCP paragraphs stand apart, and the Contents list every chapter but the one that holds it [0.58.0 review]', () => {
    // FILLER slots over MCP is a paragraph of its own (it ran into BACKUP's, with a stray --dev fragment at its end)
    expect(markdown).toContain('See [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430).\n\n**FILLER slots over MCP** [0.58.0]:');
    expect(markdown).not.toContain('`--dev --repo <checkout>` adds repository tools');
    const contents = sections.find((x) => x.title === 'Contents')!.own;
    for (const ch of sections.filter((x) => x.depth === 2 && x.id !== 'find-the-workflow-you-need'))
      expect([ch.id, contents.includes(`](#${ch.id})`)]).toEqual([ch.id, true]);
  });

  it('ADOPT CUES, the REAPER round trip, the TIMECODE OUT dots and their MCP tools are in the guide [0.40.0]', () => {
    for (const must of ['ADOPT CUES', 'REAPER round trip', 'IN SYNC', '100 % SPEED', 'steps every', 'get_timecode_health', 'get_decks', 'adopt_cues', 'get_reaper_file', 'import_reaper', 'export_reaper'])
      expect([must, markdown.includes(must)]).toEqual([must, true]);
    const reaper = sections.find((s) => s.id === 'reaper-round-trip--markers-and-regions-in-and-out');
    expect(reaper).toBeTruthy();
    for (const must of ['.rpp', 'Region/Marker Manager', 'Measures.Beats', 'FROM REAPER', 'TO REAPER', 'Export for REAPER', '.rpp.bak', 'M9001'])
      expect([must, reaper!.text.includes(must)]).toEqual([must, true]);
    const dots = sections.find((s) => s.id === 'the-out-lines-dots--in-sync-and-100--speed');
    expect(dots).toBeTruthy();
    for (const must of ['IN SYNC', '100 % SPEED', 'in step', 'locating', 'steps every', 'DECK SYNC re-seeks', "StruKture's side only", 'get_timecode_health'])
      expect([must, dots!.text.includes(must)]).toEqual([must, true]);
  });

  it('IMPORT FROM ABLETON LIVE, its parts and its MCP tools are in the guide [0.53.0]', async () => {
    const s = sections.find((x) => x.id === 'ableton-live-sets--a-songs-tempo-sections-cues-notes-and-automation-0530');
    expect(s).toBeTruthy();
    for (const must of ['Import from Ableton Live…', 'IMPORT FROM ABLETON LIVE', 'THE SONG STARTS AT', 'TEMPO', 'SECTIONS', 'CUES', 'TC OFFSET', 'SIGNAL NOTES', 'KEYFRAMES LANES', 'LIVE·<track>·<note>', 'LIVE SET', '01:00:00:00', 'TC OFFSET field', '⇣ FROM ABLETON LIVE…', 'THE SET\'S SONGS', 'MAIN MIX', 'IMPORT N SONGS', 'Live Sets/<set>', 'import_live_set', 'get_ableton_set', 'import_ableton', '30–300 BPM'])
      expect([must, s!.text.includes(must)]).toEqual([must, true]);
    // the names the guide gives are the ones the import makes
    const { LIVE_LANE_PREFIX, LANE_PER_KEY_MAX, DEFAULT_TC_START } = await import('./abletonPlan');
    const { LIVE_GROUP } = await import('./abletonImport');
    expect([LIVE_LANE_PREFIX, LANE_PER_KEY_MAX, DEFAULT_TC_START, LIVE_GROUP]).toEqual(['LIVE·', 12, '01:00:00:00', 'LIVE SET']);
    for (const must of ['get_ableton_set', 'import_ableton']) expect([must, markdown.includes(must)]).toEqual([must, true]);
  });

  it('the guide says what ADOPT CUES holds as the code holds it: a cue renamed, or given a department or notes [0.40.0 review, 39]', async () => {
    const { cueOwnedByUser } = await import('./cueOrigin');
    const adopted = { id: 'a', t: 61, name: 'A · Drop', dept: 'general', notes: '', src: { kind: 'rb' as const, key: 'hot:A', ms: 61000, name: 'A · Drop', dept: 'general' } };
    // what the planner holds (cueOwnedByUser): each of the three, and the guide names each
    expect([cueOwnedByUser({ ...adopted, name: 'Drop LX' }), cueOwnedByUser({ ...adopted, dept: 'pyro' }), cueOwnedByUser({ ...adopted, notes: 'go' })]).toEqual([true, true, true]);
    const held = /A cue you ([^.]*?) that rekordbox moved by more than half a second, or renamed, is \*\*held\*\*/.exec(markdown);
    expect(held?.[1]).toBe('renamed or gave a department or notes');
  });

  it('machine health is a section of SHOW CHECK, where its findings\' GUIDE button opens the guide [0.40.0]', async () => {
    const { MACHINE_GUIDE } = await import('./showChecks/machine');
    const { SHOW_CHECK_GUIDE } = await import('@/engine/showCheckGuide');
    const s = sections.find((x) => x.id === MACHINE_GUIDE);
    expect(s).toBeTruthy();
    expect(sections.find((x) => x.id === SHOW_CHECK_GUIDE)!.text).toContain(s!.title);
    for (const must of ['disk', 'CPU', 'paused', 'NOT CHECKED', 'get_show_check', 'machine', 'WARNING', 'PROBLEM'])
      expect([must, s!.text.includes(must)]).toEqual([must, true]);
  });

  it('UNREAL BRIDGE: APPLIED reads — for up to about 1.5 s after a jump, said as it is so nobody takes it for a fault [0.41.0]', () => {
    const setup = sections.find((s) => s.title.startsWith('Set up the bridge with Unreal'));
    expect(setup).toBeTruthy();
    const step = /\*\*TEST LIVE\.\*\*[^\n]*/.exec(setup!.text)?.[0] ?? '';
    for (const must of ['After a play, a seek, a loop wrap or a song change APPLIED reads — for up to about 1.5 seconds', 'Unreal reports once a second', 'within half a second of the jump is not judged', 'That is not a fault.'])
      expect([must, step.includes(must)]).toEqual([must, true]);
    expect(step).not.toContain('for a second right after a play');
  });

  it('UNREAL BRIDGE: "Install StruKture Link in Unreal" comes before the setup steps and says how to install the plugin StruKture carries [0.41.1]', () => {
    const bridge = sections.find((s) => s.title.startsWith('UNREAL BRIDGE — '))!;
    const install = sections.find((s) => s.title === 'Install StruKture Link in Unreal');
    expect(install).toBeTruthy();
    expect([install!.id, install!.depth, install!.parentId]).toEqual(['install-strukture-link-in-unreal', 4, bridge.id]);
    const setupAt = sections.findIndex((s) => s.title.startsWith('Set up the bridge with Unreal'));
    expect(sections.indexOf(install!)).toBe(setupAt - 1);
    for (const must of ['Unreal Engine **5.8.3** from the Epic Games Launcher', 'Helpers\\unreal\\StruKtureLink', 'Settings › UNREAL BRIDGE › 📁 REVEAL TEST KIT', '<YourProject>\\Plugins\\StruKtureLink\\StruKtureLink.uplugin',
      '**Edit › Plugins**, search *StruKture Link*', '**Tools › StruKture Link** opens its tab', '**StruKture TEST LIVE** toggle', '`LogStruKtureLink: StruKture Link subsystem initialized.`',
      'Engine\\Plugins\\Marketplace\\StruKtureLink', 'missing or built with a different engine version', 'Tools\\build.ps1', 'Visual Studio 2022',
      'StruKture link lost — holding', 'StruKture computers heard', '**Release control**', '`%LOCALAPPDATA%\\StruKtureLink\\Bridge.ini`', 'its last 4 characters',
      '`StruKtureLink.StruKtureLinkToolset`', 'Tools › Session Frontend › Automation', '<YourProject>\\Saved\\Crashes', 'Mobility', 'Sequencer'])
      expect([must, install!.text.includes(must)]).toEqual([must, true]);
    // the guide's way in: the workflow table, the setup steps, the test kit, the settings reference
    expect(markdown.match(/\]\(#install-strukture-link-in-unreal\)/g)!.length).toBeGreaterThanOrEqual(5);
    const pair = /\*\*Pair\.\*\*[^\n]*/.exec(sections[setupAt].text)?.[0] ?? '';
    for (const must of ['**Tools › StruKture Link**', 'under **Token** press **Paste**, then Ctrl+V and Enter', '`auto`', '`host:47930`', '**Pick**', '**StruKture computers heard**', 'press **Connect**'])
      expect([must, pair.includes(must)]).toEqual([must, true]);
    expect(pair).not.toContain('StruKture Link › Connect');
    const same = /\*\*On the same computer:\*\*[^\n]*/.exec(sections[setupAt].text)?.[0] ?? '';
    expect(same).toContain('`unreal-bridge.json`');
    expect(same).toContain('there is nothing to paste');
    const kit = sections.find((s) => s.title === 'Check the Unreal computer before the plugin')!;
    expect(kit.own).toContain('the **StruKtureLink** plugin folder and its **INSTALL.md**');
    const trouble = sections.find((s) => s.title === 'If Unreal does not connect')!;
    for (const must of ['**StruKture link lost — holding**', '**StruKture computers heard** is empty', '**Release control**', 'built with a different engine version', '`Tools\\build.ps1`', 'Saved\\Crashes'])
      expect([must, trouble.text.includes(must)]).toEqual([must, true]);
  });

  it('the intro names the app\'s own version — scripts/release.ps1 sets both on every release (Cole, 2026-11-12)', () => {
    const cmake = readFileSync(resolve(repo, 'cpp', 'juce_app', 'CMakeLists.txt'), 'utf8');
    const app = /set\(STRUKTURE_APP_VERSION "([0-9.]+)"/.exec(cmake)?.[1];
    const intro = markdown.split('\n').find((l) => l.startsWith('This guide covers the desktop app through StruKture '));
    expect(app).toMatch(/^\d+\.\d+\.\d+$/);
    expect(intro?.match(/through StruKture (\d+\.\d+\.\d+)/)?.[1]).toBe(app);
    // the script replaces the first "through StruKture x.y.z" only: it must be the intro's
    expect([...markdown.matchAll(/through StruKture \d+\.\d+\.\d+/g)]).toHaveLength(1);
  });

  it('the plugin the guide installs is the one the build bundles: the zip CMake pins by SHA-256, its version and engine [0.41.1]', async () => {
    const { createHash } = await import('node:crypto');
    const cmake = readFileSync(resolve(repo, 'cpp', 'juce_app', 'CMakeLists.txt'), 'utf8');
    // a docs-only update of a plugin version carries -docs after its version (0.2.0-docs from 0.41.3)
    const zip = /set\(STRUKTURE_UNREAL_PLUGIN_ZIP\s+"\$\{CMAKE_SOURCE_DIR\}\/\.\.\/(unreal\/StruKtureLink_([0-9.]+)(?:-docs)?_UE([0-9.]+)_Win64\.zip)"\)/.exec(cmake);
    expect(zip).toBeTruthy();
    const pinned = /set\(STRUKTURE_UNREAL_PLUGIN_SHA256\s+"([0-9a-f]{64})"\)/.exec(cmake)?.[1];
    expect(createHash('sha256').update(readFileSync(resolve(repo, zip![1]))).digest('hex')).toBe(pinned);
    const install = sections.find((s) => s.title === 'Install StruKture Link in Unreal')!;
    expect(install.text).toContain(`StruKture Link ${zip![2]}`);
    expect(install.text).toContain(`Unreal Engine **${zip![3]}**`);
    // the zip holds the plugin where ExtractUnrealPlugin.cmake looks for it (a zip's directory keeps each name as it is)
    const names = readFileSync(resolve(repo, zip![1])).toString('latin1');
    for (const entry of ['StruKtureLink/StruKtureLink.uplugin', 'StruKtureLink/Binaries/Win64/UnrealEditor-StruKtureLink.dll', 'StruKtureLink/Tools/build.ps1'])
      expect([entry, names.includes(entry)]).toEqual([entry, true]);
    // a new install brings the folder fresh, so a newer plugin keeps none of an older one's files
    expect(readFileSync(resolve(repo, 'installer', 'windows', 'StruKture.iss'), 'utf8')).toContain('Type: filesandordirs; Name: "{app}\\Helpers\\unreal\\StruKtureLink"');
  });

  it('the guide carries StruKture Link 0.2.0\'s own notes — Sequencer, the rebuild, the tests, the renderer crash — and 0.2.0 is the plugin the build bundles [0.41.1]', () => {
    // a newer plugin: read its INSTALL.md and RELEASE_NOTES.md against these notes, then move the version here
    const cmake = readFileSync(resolve(repo, 'cpp', 'juce_app', 'CMakeLists.txt'), 'utf8');
    expect(/unreal\/StruKtureLink_([0-9.]+)(?:-docs)?_UE5\.8\.3_Win64\.zip/.exec(cmake)?.[1]).toBe('0.2.0');
    expect(readFileSync(resolve(repo, 'AGENTS.md'), 'utf8')).toContain('`unreal/StruKtureLink_0.2.0-docs_UE5.8.3_Win64.zip`');
    const install = sections.find((s) => s.title === 'Install StruKture Link in Unreal')!;
    for (const must of ['StruKture Link 0.2.0', '`RELEASE_NOTES.md`',
      'while a Level Sequence is open in Sequencer, the plugin applies nothing, even if you turn **Follow** on',
      'Until then StruKture\'s **RE-READ** is refused and the plugin\'s own TEST LIVE (**Apply values**) does not start', 'right after a restart',
      'Other plugins in the same `Plugins` folder are switched off in that host project', 'move it out of `Plugins` while you build',
      '(147 tests)', 'never pairs with StruKture\'s UNREAL BRIDGE', '`StruKtureLink.Gateway.Live`', 'read-only, but the calls show in StruKture\'s LOG',
      'switch its MCP server off, while the tests run during a show', '`FVirtualShadowMapArray::BeginMarkPages`', 'also with TEST LIVE off'])
      expect([must, install.text.includes(must)]).toEqual([must, true]);
    for (const gone of ['101 tests', 'a baked sequence is open in Sequencer', 'still being looked at'])
      expect([gone, install.text.includes(gone)]).toEqual([gone, false]);
    const trouble = sections.find((s) => s.title === 'If Unreal does not connect')!;
    const crash = /\| Unreal crashes in its renderer[^\n]*/.exec(trouble.text)?.[0] ?? '';
    for (const must of ['`FVirtualShadowMapArray::BeginMarkPages`', 'also with TEST LIVE off', 'StruKture Link is not in the crash', 'Update the GPU driver', '`r.Shadow.Virtual.Enable 0`',
      '**Edit › Project Settings › Engine › Rendering › Direct Lighting** set **Shadow Map Method** to **Shadow Maps**', 'a paused show no longer keeps Unreal redrawing at full speed'])
      expect([must, crash.includes(must)]).toEqual([must, true]);
    expect(trouble.text).toContain('A Level Sequence open in Sequencer stops it applying, even with Follow on');
    expect(sections.find((s) => s.title === 'CREATE LANES from Unreal\'s level')!.text).toContain('RE-READ also needs Sequencer closed');
    expect(markdown).not.toContain('no baked sequence open in Sequencer');
  });

  it('the guide claims no full agreement with the bundled docs: it names the routed-computer rule they still get wrong [0.41.3]', () => {
    // StruKture Link 0.2.0's docs update still says a typed address always works, also across routers
    const where = /\*\*Where it is:\*\*[^\n]*/.exec(markdown)?.[0] ?? '';
    expect(where).toContain('corrected docs [0.41.3]');
    expect(where).toContain('**Allow routed computers**');
    expect(where).not.toMatch(/agree with this guide/);
  });

  it('the Unreal side says what StruKture Link\'s fact-check in Unreal 5.8.3 found, not what the plugin\'s own INSTALL.md got wrong [0.41.2]', () => {
    // 5.8 lists Shadow Map Method under Engine › Rendering › Direct Lighting — there is no Rendering › Shadows path to it
    expect(markdown).not.toMatch(/Rendering › Shadows/);
    const shadowMap = markdown.split('\n').filter((l) => l.includes('Shadow Map Method'));
    expect(shadowMap.length).toBeGreaterThan(0);
    for (const line of shadowMap) expect(line).toContain('**Edit › Project Settings › Engine › Rendering › Direct Lighting**');
    // Unreal asks before it reopens the assets that were open when it closed — it never reopens them unasked
    const reopen = markdown.split(/(?<=[.!?])\s+|\n/).filter((s) => /\breopen/i.test(s) && /Unreal/.test(s));
    expect(reopen.length).toBeGreaterThan(0);
    for (const s of reopen) expect([s, /\basks\b/.test(s)]).toEqual([s, true]);
    expect(markdown).not.toMatch(/Unreal reopens the assets/);
    // Edit › Plugins lists the engine's MCP plugin as Unreal MCP
    const install = sections.find((s) => s.title === 'Install StruKture Link in Unreal')!;
    expect(markdown).not.toMatch(/\*Model Context Protocol\* plugin/);
    for (const must of ['**Unreal MCP**', '**Built-In › Other**', '`ModelContextProtocol.StartServer`', '`http://127.0.0.1:8000/mcp`', '**Toolset Registry**',
      'under **Project › Animation**', 'no restart needed', '**Built-In › Animation**', 'a link icon to the right of the Play controls', '**Edit › Project Settings › Plugins › StruKture Link**',
      '**Stationary**', 'The file holds it in plain text'])
      expect([must, install.text.includes(must)]).toEqual([must, true]);
    for (const gone of ['Restart if Unreal asks you to', '**CREATE LANES** and StruKture\'s **RE-READ** wait for Sequencer'])
      expect([gone, install.text.includes(gone)]).toEqual([gone, false]);
    // StruKture Link listens for the beacon only with Address on auto and a token set — both "heard is empty" rows say so
    const heard = markdown.split('\n').filter((l) => l.startsWith('| StruKture Link\'s **StruKture computers heard** is empty'));
    expect(heard.length).toBe(2);
    for (const row of heard) for (const must of ['`auto`', 'a token set', '*not listening while paired with this computer\'s StruKture*']) expect([must, row.includes(must)]).toEqual([must, true]);
    // a token read from StruKture's discovery file follows a NEW TOKEN; only a pasted one needs pasting again
    expect(markdown).not.toMatch(/NEW TOKEN every Unreal needs the new one/);
    // the baked audio is named after the song (<Song>_Audio, <Song>_<crc>_Audio when the name holds another file's sound), and RE-READ flags a Static actor's properties and a Stationary actor's transform (its light's intensity animates)
    expect(markdown).toContain('`/Game/StruKture/Audio/<Song>_Audio`');
    expect(markdown).not.toContain('by its fingerprint, in `/Game/StruKture/Audio`');
    expect(sections.find((s) => s.title === 'CREATE LANES from Unreal\'s level')!.text).toContain('**STATIONARY** on a Stationary actor\'s Location, Rotation and Scale');
  });

  it('set_tempo while playing: the guide and MCP_SETUP name the one TEMPO line, never a stop and a play [0.41.0]', () => {
    const setup = readFileSync(resolve(repo, 'docs', 'MCP_SETUP.md'), 'utf8');
    const ue = /\*\*Unreal over MCP\*\*[^\n]*/.exec(markdown)?.[0] ?? '';
    for (const text of [ue, /\| `set_mood` \/ `set_tempo`[^\n]*/.exec(setup)?.[0] ?? '']) {
      expect(text).toContain('`TEMPO 110 % @ 0:50.20`');
      expect(text).toMatch(/no stop or play line/);
    }
  });

  it('BEAT GATES, LIVE OVERRIDE and making a route from a live value are in ROUTING\'s chapter, as 0.42.0 built them [0.42.0]', () => {
    const at = (id: string) => sections.find((s) => s.id === id);
    const gates = at('beat-gates-0420'), override = at('live-override-0420'), from = at('make-a-route-from-a-live-value-0420');
    expect([gates?.title, override?.title, from?.title]).toEqual(['BEAT GATES [0.42.0]', 'LIVE OVERRIDE [0.42.0]', 'Make a route from a live value [0.42.0]']);
    for (const s of [gates!, override!, from!]) expect([s.id, s.chapterId]).toEqual([s.id, '10-outputs-routing-osc-midi-transport-timecode']);
    const all = `${gates!.text}\n${override!.text}\n${from!.text}`;
    for (const must of ['GATE', 'LENGTH', 'REPEAT', 'STARTING ON', 'AS DRAWN', 'SEND', 'STREAM', 'EDGES', 'ON·BEAT', 'ON·SECTION', 'MIDI NOTE', 'OVERRIDE', '`set_route_override`'])
      expect([must, all.includes(must)]).toEqual([must, true]);
    for (const must of [
      // X7: the live pulses open on their rise, on the song's grid — closed while the song is stopped
      '**ESS·ONSET**', '**RT·onset**', 'each time they rise past half', 'with the song stopped they stay closed',
      // X9: a value of 0 is silence; X20: where a new GATE starts, as newGateDraft does
      'A value of 0 plays nothing', 'A new GATE starts on EDGES for a source that fires on its own', 'on STREAM for any other source',
      // the bakers play lanes ungated (R11), 4/4, render time
      'LIGHTACT BRIDGE, NOTCH BRIDGE, UNREAL BRIDGE and RESOLUME TIMELINE LIVE play the lane ungated', 'KEYFRAMES › GENERATOR › RHYTHM', 'in 4/4', 'about 50 ms ahead of the speakers'])
      expect([must, gates!.text.includes(must)]).toEqual([must, true]);
    // D9: the override is never a "pin" or a "hold"
    expect(override!.text).not.toMatch(/\bpin|\bhold/i);
    // the workflow table, the shortcuts and the sources lead there
    for (const link of ['](#beat-gates-0420)', '](#live-override-0420)']) expect([link, markdown.includes(link)]).toEqual([link, true]);
    const keys = sections.find((s) => s.id === '13-keyboard-shortcuts')!.text;
    for (const row of ['| Esc · Enter in GATE |', '| Double-click (or Enter on) a route\'s live value |', '| Right-click a live value |']) expect([row, keys.includes(row)]).toEqual([row, true]);
    expect(markdown).toContain('| **ON·BEAT, ON·BAR, ON·PHRASE, ON·SECTION** [0.42.0] |');
    // (the intro names the app's own version: the release script keeps it there, and its own test checks it)
    expect(markdown).toMatch(/This guide covers the desktop app through StruKture \d+\.\d+\.\d+ /);
    // get_guide's topics (the MCP helper names "beat gates")
    expect(top('beat gates')[0]).toBe('BEAT GATES [0.42.0]');
    expect(top('live override')[0]).toBe('LIVE OVERRIDE [0.42.0]');
  });

  it('machine health counts the gate openings a pause sent late — never closings, as gateEdges counts them [0.42.0 review, 15]', () => {
    const row = /^\| beat gates \[0\.42\.0\] \|[^\n]*/m.exec(markdown)?.[0] ?? '';
    expect(row).toContain('one opening of a [GATE](#beat-gates-0420) sent late after a pause of 100 ms or more, or one opening skipped');
    const gates = sections.find((s) => s.id === 'beat-gates-0420')!;
    expect(gates.text).toContain('machine health counts the openings a pause sent late or skipped');
    const health = [row, ...gates.text.split(/(?<=[.!?])\s+/).filter((s) => /machine health/.test(s))];
    for (const text of health) expect(text).not.toMatch(/clos/);
  });

  it('a frame\'s gate edges go to a TIME destination as one /strukture/time bundle, and its tick counts that bundle [0.42.0 review, 16]', () => {
    // sendGateEdges sends every OSC edge of a frame in one sendRoutePackets call: one bundle and one tick per TIME destination
    const gates = sections.find((s) => s.id === 'beat-gates-0420')!;
    expect(gates.text).toContain('To a destination with **TIME** on, the openings and closings of a frame go out as one `/strukture/time` bundle of their own, apart from the stream, and its `tick` counts that bundle.');
    expect(gates.text).not.toContain('each opening and closing is a `/strukture/time` bundle of its own');
  });

  it('MIDI NOTE from the kind select: channel 10 from an OSC or DMX route, a MIDI CC route keeps its channel — as the guide says [0.42.0 review, 12]', async () => {
    const { mappings, setMappings, setRouteKind } = await import('./routing');
    const route = (id: string, kind: 'OSC' | 'MIDI' | 'DMX', addr: string) => ({ id, src: 'AN·KICK', curve: 'kick', color: '#fff', target: 'TouchDesigner', addr, kind, on: true, songId: null });
    setMappings([route('o', 'OSC', '/o'), route('c', 'MIDI', 'MIDI CC 74 · ch 1')]);
    try {
      setRouteKind('o', 'MIDI NOTE');
      setRouteKind('c', 'MIDI NOTE');
      expect(mappings().map((m) => m.addr)).toEqual(['MIDI NOTE 36 · ch 10', 'MIDI NOTE 36 · ch 1']);
    } finally { setMappings([]); }
    const note = /\*\*MIDI NOTE\.\*\*[^\n]*/.exec(markdown)?.[0] ?? '';
    expect(note).toContain('an OSC or DMX route\'s address becomes `MIDI NOTE 36 · ch 10`, a MIDI CC route\'s keeps its channel — `MIDI NOTE 36 · ch 1` from `MIDI CC 74 · ch 1` — so check the channel your instrument listens on');
    expect(note).not.toContain('the address reads `MIDI NOTE 36 · ch 10`)');
  });

  it.skipIf(!HAS_PLAN)('the 0.42.0 plan line: only an EDGES or MIDI NOTE route sends its 0 / note-off when it is switched off, removed, moved or edited (X23), and a STREAM or DMX route sends on only after an edit [0.42.0 review, 13]', () => {
    const line = planLine('0.42.0');
    expect(line).toContain('page unload and a MIDI output change, and an EDGES or MIDI NOTE route\'s also when it is switched off, removed, moved or edited (an edited STREAM or DMX route carries its new value at the next send; one switched off, removed or moved sends nothing more, so its receiver keeps the last value — a DMX channel until a universe another DMX route still sends sets it to 0);');
    expect(line).not.toContain('and when a route is switched off, removed, moved or edited');
    // only an edit leaves a STREAM / DMX route sending [0.42.0 review 2, S4]
    expect(line).not.toContain('(a STREAM or DMX route then carries its new value at the next send)');
  });

  it('the SHOTZ BRIDGE has its section after the UNREAL BRIDGE\'s and the DISGUISE BRIDGE\'s, the anchor Settings › SHOTZ BRIDGE names, every control of the tab, the LOG lines and no address of a real network [0.51.0]', async () => {
    const section = sections.find((s) => s.id === 'shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510');
    expect([section?.title, section?.depth]).toEqual(['SHOTZ BRIDGE — SHOTZ follows the playhead and cuts cameras [0.51.0]', 3]);
    const { SHOTZ_BRIDGE_GUIDE_ANCHOR } = await import('@/settings/shotzBridgeSettings');
    expect(SHOTZ_BRIDGE_GUIDE_ANCHOR).toBe(section!.id);
    // the bridges of the UNREAL BRIDGE's chapter in release order: UNREAL [0.41.0], DISGUISE [0.50.0], SHOTZ; no chapter renumbered
    const unreal = sections.find((s) => s.id === 'unreal-bridge--unreal-engine-follows-your-lanes-over-the-network-0410')!;
    const disguise = sections.find((s) => s.id === 'disguise-bridge--disguise-designer-follows-your-lanes-and-takes-them-as-its-own-keys-0500')!;
    const threes = sections.filter((s) => s.depth === 3 && s.chapterId === unreal.chapterId).map((s) => s.id);
    expect(threes.indexOf(disguise.id)).toBe(threes.indexOf(unreal.id) + 1);
    expect(threes.indexOf(section!.id)).toBe(threes.indexOf(disguise.id) + 1);
    expect(section!.chapterId).toBe(unreal.chapterId);
    const text = markdown.slice(markdown.indexOf('### SHOTZ BRIDGE — SHOTZ follows the playhead'), markdown.indexOf('## 11. Client files with timecode'));
    for (const must of ['SHOTZ bridge', 'Network', 'THIS COMPUTER ONLY', 'ALL ADAPTERS', 'Port', '47970', '47979', 'Allow routed computers', '⧉ COPY TOKEN', '👁 SHOW TOKEN', '↻ NEW TOKEN',
      'Set token', '⊘ CLEAR LOCKOUTS', 'Status', 'Reach it at', 'Status in', '📁 REVEAL TEST KIT', '↻ REFRESH NETWORKS', 'FEEDER', 'TEST CLIENT', 'TAKE FEED',
      'shotz-bridge.json', 'shotz_bridge_fake.py', '--check', '--pair', 'SHOTZ_BRIDGE_PROTOCOL.md', 'port in use', 'Public', 'With BACKUP',
      '`SHOTZ BRIDGE on — this computer only (127.0.0.1:47970)`', 'refused <address>: wrong token. Copy the token from Settings › SHOTZ BRIDGE into SHOTZ.'])
      expect([must, text.includes(must)]).toEqual([must, true]);
    // this computer's own address only
    expect([...text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)].map((m) => m[0]).filter((a) => a !== '127.0.0.1')).toEqual([]);
    // the Settings reference has the tab, after the BLENDER BRIDGE's; BACKUP's chapter points here
    const ref = sections.find((s) => s.title === 'SHOTZ BRIDGE' && s.chapterTitle === 'Settings reference');
    expect(ref?.own).toContain(`[SHOTZ BRIDGE](#${section!.id})`);
    expect(sections.indexOf(ref!)).toBe(sections.findIndex((s) => s.title === 'BLENDER BRIDGE' && s.chapterTitle === 'Settings reference') + 1);
    const copied = sections.find((s) => s.title === 'What is copied, and what is not')!;
    expect(copied.own).toContain(`The SHOTZ BRIDGE is not taken over either: switch it on on both computers with the same token, and SHOTZ follows the LIVE one — see [SHOTZ BRIDGE](#${section!.id}) [0.51.0].`);
  });

  it('the BLENDER BRIDGE has its section beside the other bridges, says what the add-on and the panel say, and the build zips exactly the add-on\'s own files [0.72.0]', () => {
    const section = sections.find((s) => s.id === 'blender-bridge--blender-follows-your-lanes-0720');
    expect([section?.title, section?.depth]).toEqual(['BLENDER BRIDGE — Blender follows your lanes [0.72.0]', 3]);
    expect(section!.chapterId).toBe(sections.find((s) => s.title.startsWith('UNREAL BRIDGE — '))!.chapterId);
    const text = markdown.slice(markdown.indexOf('### BLENDER BRIDGE — Blender follows your lanes'), markdown.indexOf('## 11. Client files with timecode'));
    for (const must of ['📁 REVEAL ADD-ON', 'StruKture_Link_Blender.zip', 'Install from Disk…', 'SWITCH ON', 'Bridge token', 'TAKE OVER', 'READ SCENE', 'NEW LANES', 'REPLACE', 'KEEP', 'INCLUDE AUDIO', 'StruKture audio', 'BLENDER_BRIDGE_PROTOCOL.md'])
      expect([must, text.includes(must)]).toEqual([must, true]);
    // what the guide quotes from Blender is what the add-on says
    const read = (...p: string[]) => readFileSync(resolve(repo, ...p), 'utf8');
    const addon = ['ui.py', 'bake.py', 'runtime.py', 'scene.py'].map((f) => read('blender', 'strukture_link', f)).join('\n').replaceAll('\\u2026', '…');
    for (const label of ['New StruKture lane…', 'Link to a StruKture lane…', 'Unlink from StruKture', 'LINK TO SELECTED', 'Another Blender drives the panel', 'NOT CONNECTED', 'StruKture on another computer', 'StruKture audio'])
      expect([label, text.includes(label), addon.includes(label)]).toEqual([label, true, true]);
    // the oldest Blender and the versions the add-on names agree
    const manifest = read('blender', 'strukture_link', 'blender_manifest.toml');
    expect(manifest).toContain('blender_version_min = "5.2.0"');
    expect(text).toContain('You need Blender **5.2** or newer');
    expect(/^version = "([^"]+)"/m.exec(manifest)![1]).toBe(/^PLUGIN = "([^"]+)"/m.exec(read('blender', 'strukture_link', 'link.py'))![1]);
    // CMake names every file of the add-on, and no other
    const listed = /set\(STRUKTURE_BLENDER_ADDON_FILES\s+([^)]+)\)/.exec(read('cpp', 'juce_app', 'CMakeLists.txt'))![1].trim().split(/\s+/).sort();
    expect(listed).toEqual(readdirSync(resolve(repo, 'blender', 'strukture_link'), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort());
    expect([...text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)].map((m) => m[0]).filter((a) => a !== '127.0.0.1')).toEqual([]);
    const ref = sections.find((s) => s.title === 'BLENDER BRIDGE' && s.chapterTitle === 'Settings reference');
    expect(ref?.own).toContain(`[BLENDER BRIDGE](#${section!.id})`);
  });

  it('WEB REMOTE has its chapter after BACKUP, the anchor Settings › WEB REMOTE names, every control of the tab and no address of a real network [0.44.0]', async () => {
    const chapter = sections.find((s) => s.id === 'web-remote--a-phone-shows-and-runs-the-show-0440');
    expect([chapter?.title, chapter?.depth]).toEqual(['WEB REMOTE — a phone shows and runs the show [0.44.0]', 2]);
    const { WEB_REMOTE_GUIDE_ANCHOR } = await import('@/settings/webRemoteSettings');
    expect(WEB_REMOTE_GUIDE_ANCHOR).toBe(chapter!.id);
    const chapters = sections.filter((s) => s.depth === 2).map((s) => s.id);
    expect(chapters.indexOf(chapter!.id)).toBe(chapters.indexOf('backup-strukture--a-second-computer-takes-over-0430') + 1);
    expect(chapters.indexOf('guided-workflows')).toBe(chapters.indexOf(chapter!.id) + 1);
    const text = markdown.slice(markdown.indexOf('## WEB REMOTE — a phone shows and runs the show [0.44.0]'), markdown.indexOf('## Guided workflows'));
    for (const must of ['Web remote', 'Network', 'Port', 'Phones may', 'VIEW ONLY', 'CONTROL', 'Allow routed phones', '👁 SHOW PIN', '↻ NEW PIN', '✕ FORGET PHONES',
      'Phone alerts', 'Alert server', '⚄ MAKE TOPIC', 'Access token', '🔔 SEND TEST', 'SHOW CHECK turns NOT READY', 'BACKUP changes hands', 'Timecode input lost', 'Timecode out of sync',
      '— WEB REMOTE · '])
      expect([must, text.includes(must)]).toEqual([must, true]);
    expect(text).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  });

  it('BACKUP STRUKTURE has its chapter, with the sentences the spec pins and the controls Settings › BACKUP shows [0.43.0]', async () => {
    const chapter = sections.find((s) => s.id === 'backup-strukture--a-second-computer-takes-over-0430');
    expect([chapter?.title, chapter?.depth]).toEqual(['BACKUP STRUKTURE — a second computer takes over [0.43.0]', 2]);
    // where Settings › BACKUP's → USER GUIDE › BACKUP opens it
    const { BACKUP_GUIDE_ANCHOR } = await import('@/settings/backupSettings');
    expect(BACKUP_GUIDE_ANCHOR).toBe(chapter!.id);
    // between the Resolume chapter and Guided workflows; no chapter renumbered
    const chapters = sections.filter((s) => s.depth === 2).map((s) => s.id);
    expect(chapters.indexOf(chapter!.id)).toBe(chapters.indexOf('resolume-arena-browser-and-timeline') + 1);
    // WEB REMOTE [0.44.0] comes between it and Guided workflows
    expect(chapters.indexOf('web-remote--a-phone-shows-and-runs-the-show-0440')).toBe(chapters.indexOf(chapter!.id) + 1);
    const sub = (title: string) => { const s = sections.find((x) => x.chapterId === chapter!.id && x.title === title); expect([title, !!s]).toEqual([title, true]); return s!.text; };
    const pinned: [string, string[]][] = [
      ['What it does', ['Two computers run the same show. The LIVE one sends it; the STANDBY one follows in silence and takes over when the LIVE one goes quiet for about 3 seconds. It never hands the show back by itself.']],
      ['What is copied, and what is not', ['while it stands by it writes nothing into one that already exists: what it lacks goes into `<home>\\Backup`.', 'While BACKUP is on, the BACKUP plays the MAIN\'s beat grid of every song.',
        'the NOTCH BRIDGE (it serves Notch on this computer), a paired Unreal or Blender (StruKture Link reconnects to the address it knows), MCP clients, NETWORK VIEWER bookmarks, and anything that sends OSC to this computer\'s address (AudioSlice, LightAct\'s OSC IN). Send those to both computers, or to a broadcast address.']],
      ['RECLAIM and TAKE OVER', ['On the MAIN, once it is STANDBY and in step, RECLAIM hands the show back at an agreed instant 0.3 seconds later — no output goes out twice and none is missed. Between songs is cleanest.']],
      ['Sound, LTC and MIDI on cables', ['With STANDBY AUDIO SILENT and StruKture carrying the music, a takeover leaves about 3 seconds of silence. For no gap, set STANDBY AUDIO LIVE on both and feed both into a hardware A/B switch.',
        'LTC on a sound card, the music and MIDI over USB cannot be silenced by software on a computer that lost only its network — run them through a hardware A/B switch, or from one computer only.',
        'MIDI notes the dead computer left sounding on its own port cannot be released from the other.']],
      ['DMX and Art-Net nodes', ['An Art-Net node that hears two computers merges them. On HTP (most nodes\' default) a stopped computer\'s last frame stays as a floor for about 10 seconds. At a hand-over the computer that stands down sends the same DMX for 11 seconds and then one zero frame. For a backup rig set the nodes to LTP, or to one source.']],
      ['DECK SYNC and the CDJs', ['Only the LIVE computer talks to the players. After a takeover it joins them as a player (about 4 seconds) with a PLAYER № it picks itself; meanwhile it runs on from where the other computer was, FOLLOW holds the song where it is and DECK· gates wait.']],
      ['Timecode across a takeover', ['Do not let the BACKUP chase the MAIN\'s own timecode: when the MAIN stops, that clock stops with it. A FOLLOW engine that followed the MAIN\'s own Art-Net timecode stops following at a takeover.']],
      ['Two LIVE, firewall and networks', ['A cable straight between the two computers, on a second network port, is a second path: give both ends of the direct cable a fixed address in a small private range of its own, different from the show network. The BACKUP then takes over only if both paths go quiet — or if the MAIN tells it over the cable that it lost the show network.']],
      ['Pairing and the token', ['The token never travels on the network: each computer proves it holds it.']],
    ];
    for (const [title, musts] of pinned) { const text = sub(title); for (const must of musts) expect([title, must, text.includes(must)]).toEqual([title, must, true]); }
    // X16's stated limit, X27 (freewheel beyond the gap), X28 (a NOTE sounding at a hand-over ends there)
    expect(sub('When the LIVE computer goes quiet')).toContain('its MIDI and its music go on until StruKture responds again');
    expect(sub('When the LIVE computer goes quiet')).toContain('set what reads StruKture\'s timecode to freewheel, and Art-Net nodes to keep their last frame, for longer than that');
    expect(sub('RECLAIM and TAKE OVER')).toContain('A MIDI NOTE sounding at the instant ends there.');
    // every SHOW CHECK BACKUP finding has its row in the troubleshooting table
    const { BACKUP_CHECKS } = await import('./showChecks/backup');
    const trouble = sub('BACKUP troubleshooting');
    for (const d of BACKUP_CHECKS) expect([d.id, trouble.includes(`| **${d.title}** |`)]).toEqual([d.id, true]);
    // the controls, as Settings › BACKUP and the chip name them
    for (const must of ['TAKE OVER', 'RECLAIM', 'STANDBY AUDIO', 'SET TOKEN', '↻ NEW TOKEN', 'get_backup_status', 'STANDBY · ARMED', 'NOT LIVE · TAKE OVER?', 'ALL WIRED NETWORKS', 'TAKE OVER ANYWAY', 'STANDBY · '])
      expect([must, markdown.includes(must)]).toEqual([must, true]);
    // the workflow table and the chapter-12 paragraph lead there
    expect(markdown).toContain('| Keep the show going if this computer fails | [BACKUP STRUKTURE](#backup-strukture--a-second-computer-takes-over-0430) |');
    expect(markdown).toContain('**BACKUP over MCP** [0.43.0]: `get_backup_status` reads the pair; a model can never TAKE OVER, RECLAIM, switch BACKUP on or read the token, and on a STANDBY every write is refused');
    // (the intro names the app's own version: the release script keeps it there, and its own test checks it)
    expect(markdown).toMatch(/This guide covers the desktop app through StruKture \d+\.\d+\.\d+ /);
    expect(markdown).toContain('The tabs cover eleven areas.');
    expect(top('backup')[0]).toBe(chapter!.title);
    // no machine names or addresses beyond the token example
    expect(chapter!.text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  });

  it.skipIf(!HAS_PLAN)('the 0.43.0 plan line: the DMX overlap and the BACKUP area of SHOW CHECK [0.43.0]', () => {
    const line = planLine('0.43.0');
    expect(line).toContain('an 11 s DMX overlap (one zero frame instead after a forced TAKE OVER)');
    expect(line).toContain('SHOW CHECK gains the BACKUP area (14 checks, 92 in all)');
  });
  it('BACKUP: a MAIN that starts alone is held in every case the boot rows hold it, and is told to press RECLAIM, its own button [0.43.0 review, 54, 55]', () => {
    const restarting = /\*\*Restarting\.\*\*[^\n]*/.exec(markdown)?.[0] ?? '';
    // decideBoot (BackupLiveness.cpp): handed over (byeArmed), was STANDBY, an unclean exit with the BACKUP armed, the BACKUP's term
    for (const must of ['unless it handed the show over when it last quit', 'was STANDBY then', 'stopped unexpectedly while the BACKUP was armed', 'the BACKUP held the last term', 'press **RECLAIM**'])
      expect([must, restarting.includes(must)]).toEqual([must, true]);
    expect(restarting).not.toMatch(/press TAKE OVER/);
    const row = /^\| \*\*NOT LIVE · TAKE OVER\?\*\* \|[^\n]*/m.exec(markdown)?.[0] ?? '';
    expect(row).toContain('RECLAIM');
  });

  it('BACKUP: the guide says what the review decided — sending is running, an unpaired BACKUP stands by, one term keeps the MAIN, File › New takes nothing over, a routed pair, Public [0.43.0 review, 1, 6, 16, 21, 27, 52]', () => {
    const chapter = sections.find((s) => s.id === 'backup-strukture--a-second-computer-takes-over-0430')!.text;
    const has = (text: string, musts: string[]) => { for (const must of musts) expect([must, text.includes(must)]).toEqual([must, true]); };
    // [1] = [10], [6] = [11]: sending is a RUNNING output (or the page's own playing, MIDI, music); a BACKUP not paired never goes LIVE that way
    has(/\*\*Switching BACKUP on mid-show\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['on the computer that is sending the show keeps it LIVE: nothing is held',
      'playing, its music or MIDI going out, or OSC, DMX or timecode sent in the last 2 seconds', 'an output only set up, and idle, does not count',
      'A computer set to BACKUP that is not paired yet never goes LIVE this way: it stands by, not armed, until it is paired.']);
    has(/4\. \*\*On the other computer:\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['Until the two are paired it stands by, its outputs held, whatever it was sending.']);
    // [27] = [48]: at one term the MAIN stays LIVE and the BACKUP stands down — never both
    has(/^\| \*\*TWO LIVE\*\* \|[^\n]*/m.exec(chapter)?.[0] ?? '', ['the one with the older term stands down as soon as the two hear each other — at the same term, the BACKUP']);
    has(/\*\*Two LIVE\.\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['at the same term the MAIN stays LIVE and the BACKUP stands down']);
    // [52]: only a LIVE page that reloads with no show is a lost show; File › New and another show are the operator's
    expect(chapter).not.toContain('**closed its show**');
    has(chapter, ['**lost its show** while it played — its window reloaded with no show open — 3 seconds later. File › New or opening another show on the LIVE computer is your own choice: the STANDBY never takes over for it',
      'except when the LIVE computer opens another show or starts a new one']);
    // [16]: a routed pair heartbeats through the router too
    has(/\*\*Allow routed computers\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['on, also through a router — the heartbeat then goes through it too, to the address the two paired on']);
    // [21]: Public vetoes only while nothing comes through it; allowing StruKture on public networks is a fix
    expect(chapter).not.toContain('which blocks what the MAIN sends');
    expect(chapter).not.toContain('A network Windows calls Public blocks the heartbeat silently');
    has(chapter, ['*Windows moved its network to Public, and nothing from the MAIN has come through it since*',
      'On a network Windows calls Public, a firewall that does not allow StruKture there blocks the heartbeat silently',
      'or make the show networks Private (Windows Settings › Network & internet › the adapter › Network profile type); else the pair cannot hear each other on them, and SHOW CHECK says so.']);
    // [21] round 2: SHOW CHECK and Listening warn only while the heartbeat does not come through; [S4] and only while the
    // other computer comes through another path - heard on none, not paired names Public as a possible cause; allowed on
    // public networks, Public blocks nothing (rig checks 4 and 7 say what happens then); [S2] a lone MAIN goes LIVE there
    has(chapter, ['While the other computer still comes through another path (a direct cable), **Settings › BACKUP › Listening** and SHOW CHECK name the Public network',
      'The LOG says it once whenever a Public network\'s path carries nothing for 10 seconds, also when the other computer is simply switched off.',
      'When nothing of the other computer comes through at all, SHOW CHECK reads *not paired* and names a Public network on this computer as a possible cause.',
      'With StruKture allowed there, a Public network blocks nothing: the heartbeat comes through, nothing warns, and a takeover works as on any other network.',
      'A MAIN that starts alone goes LIVE on a Public network as on any other: a Public network never holds it by itself']);
    expect(chapter).not.toContain('once a heartbeat has come through a Public network');
    has(/^4\. \*\*Set the STANDBY's network to Public\.\*\*[^\n]*/m.exec(chapter)?.[0] ?? '', ['the heartbeat keeps coming: nothing warns, and pulling the MAIN\'s power still makes the STANDBY take over']);
    has(/^7\. \*\*Restart the MAIN while the BACKUP is LIVE\*\*[^\n]*/m.exec(chapter)?.[0] ?? '', ['and StruKture not allowed on public networks there: it hears nothing and comes back **NOT LIVE · TAKE OVER?**',
      'With StruKture allowed on public networks it hears the BACKUP and comes back STANDBY, as before.']);
    has(/^\| \*\*BACKUP cannot hear the other computer on this network\*\* \|[^\n]*/m.exec(chapter)?.[0] ?? '', ['Windows calls the network Public and the heartbeat does not come through it while it comes through another path']);
    // [S2] (decideBoot, N-C): a Public network alone never holds a lone MAIN; N-B: a MAIN that ran the show in the BACKUP's
    // term starts LIVE alone in it; [S3] a switch-on counts only once the BACKUP's first word settled it
    const restarting = /\*\*Restarting\.\*\*[^\n]*/.exec(chapter)?.[0] ?? '';
    has(restarting, ['hears nothing (the BACKUP off, or not heard) goes LIVE after 5 seconds — on a network Windows calls Public too — unless',
      'or the BACKUP held the last term and this computer did not run the show in it (a switch-on while sending counts once the BACKUP has answered and stood by — not one that stood down for the BACKUP, or never heard it): then the BACKUP may have the show, so it stays held and asks first',
      'a network Windows calls Public, or the link down, keeps the two from hearing each other']);
    expect(restarting).not.toContain('It asks first too while its network is one Windows calls Public');
    expect(restarting).not.toContain('a Public network no longer holds it');
    expect(restarting).not.toContain('one Windows calls Public (StruKture allowed there or not)');
    expect(chapter).not.toContain('only a MAIN that starts on it and hears nothing asks first');
    // N-A: a switch-on that meets the LIVE computer stands down; two switch-ons keep the MAIN, whatever their terms
    const switching = /\*\*Switching BACKUP on mid-show\*\*[^\n]*/.exec(chapter)?.[0] ?? '';
    has(switching, ['If the other computer runs the show already, this one stands down to STANDBY as soon as it hears it',
      'should both be switched on mid-show while sending, the MAIN stays LIVE and the BACKUP stands down']);
    expect(switching).not.toContain('at the same term');
  });

  it.skipIf(!HAS_PLAN)('the 0.43.0 plan line says what the review decided: a reloaded page, and a switch-on mid-show [0.43.0 review, 21, 52]', () => {
    const plan = planLine('0.43.0');
    expect(plan).not.toContain('its show closed');
    for (const must of ['its page reloaded with no show open', 'switched on mid-show, a computer that is sending stays LIVE unless it meets the computer that runs the show, which it then follows (a BACKUP not yet paired stands by)'])
      expect([must, plan.includes(must)]).toEqual([must, true]);
  });

  it('BACKUP: a restarted MAIN opens the show mid-song, Public is named by its own path only, and the direct cable gets a range of its own [0.43.0 review, R3-P5, S5]', async () => {
    const chapter = sections.find((s) => s.id === 'backup-strukture--a-second-computer-takes-over-0430')!.text;
    const has = (text: string, musts: string[]) => { for (const must of musts) expect([must, text.includes(must)]).toEqual([must, true]); };
    // R3-P1: the LIVE computer serves a song's Notch partition one every 500 ms while it plays — never withholds it
    const { NOTCH_SERVE_MS } = await import('./backupMirror');
    expect(NOTCH_SERVE_MS).toBe(500);
    has(/\*\*Restarting\.\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['opens the show by itself — mid-song too: the BACKUP sends it the whole show while it plays, each song\'s NOTCH BRIDGE profiles one every half second — follows, and arms after 10 seconds in step']);
    has(/^7\. \*\*Restart the MAIN while the BACKUP is LIVE\*\*[^\n]*/m.exec(chapter)?.[0] ?? '', [', mid-song: it comes back held, opens the show by itself while the BACKUP plays', '**STANDBY · ARMED** 10 seconds after it is in step']);
    // R3-P4 (publicBlocking): a Public network is named by its own path only; R3-N3: the LOG too, only while it blocks;
    // S4: only while the other computer comes through another path; the LOG says it whenever its path carries nothing
    has(/- \*\*Firewall and Public networks\.\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['**Settings › BACKUP › Listening** and SHOW CHECK name the Public network whose own path to it is quiet, or never carried a heartbeat — a quiet path on another network says nothing of it, and a network that carries no path between the two is not named']);
    // a link-local direct cable can also be taken for the show network when the show's devices use self-given addresses
    has(/- \*\*A second path\.\*\*[^\n]*/.exec(chapter)?.[0] ?? '', ['then pulling the direct cable reads as the MAIN losing its network. A fixed range of its own for the direct cable avoids both.']);
    const rig4 = /^4\. \*\*Set the STANDBY's network to Public\.\*\*[^\n]*/m.exec(chapter)?.[0] ?? '';
    has(rig4, ['the STANDBY does not take over (veto: SHOW CHECK and the LOG say Windows moved its network to Public)',
      'With a direct cable that still passes the heartbeat, SHOW CHECK, **Settings › BACKUP › Listening** and the LOG name the show network as Public, and never the cable.']);
    has(/^\| \*\*BACKUP is on but this computer is not paired\*\* \|[^\n]*/m.exec(chapter)?.[0] ?? '', ['a firewall that lets nothing of the other computer through', 'the finding names it when this computer has one']);
    // S1/S5: show adapters go by subnet alone - the direct cable gets fixed addresses in a range of its own; one that
    // shares the show network's subnet keeps a pulled show cable from being seen (TAKE OVER by hand). No concrete
    // addresses, and no DJ Link JOIN / ADAPTER rule any more
    const secondPath = /- \*\*A second path\.\*\*[^\n]*/.exec(chapter)?.[0] ?? '';
    has(secondPath, ['give both ends of the direct cable a fixed address in a small private range of its own, different from the show network',
      'a pulled show cable is then not seen as lost, so the BACKUP does not take over by itself — press TAKE OVER on it.']);
    for (const gone of ['JOIN off', 'ADAPTER on AUTO', '169.254', 'no address set (Windows gives it one by itself), is a second path'])
      expect([gone, secondPath.includes(gone)]).toEqual([gone, false]);
    expect(chapter).not.toContain('a MAIN that only listens there (DJ Link) is not seen');
  });

  it('BACKUP: NEW TOKEN refused on the LIVE computer names a way that works — the STANDBY\'s own NEW TOKEN, or BACKUP off here [0.43.0 review, 53]', () => {
    const token = /- \*\*↻ NEW TOKEN\*\*[^\n]*/.exec(markdown)?.[0] ?? '';
    expect(token).toContain('It is refused while this computer is LIVE and the STANDBY is armed: make the new token on the STANDBY instead (it lets this pair go), or switch BACKUP off here first.');
    expect(markdown).not.toContain('switch BACKUP off on the other computer first');
  });

  it('BACKUP: song folders are never renamed, moved, merged or duplicated; a STANDBY writes nothing into one; LIVE and stopped, its records and caches update as usual [0.43.0 review, 40]', () => {
    const copied = sections.find((s) => s.title === 'What is copied, and what is not')!.text;
    expect(copied).not.toContain('A song folder that already exists on the BACKUP is never changed');
    for (const must of ['Song folders on the BACKUP are never renamed, moved, merged or duplicated, and while it stands by it writes nothing into one that already exists',
      'Once it has taken over and its transport has been stopped for 2 seconds, it updates its song records and audio caches in its own folders as any LIVE computer does.'])
      expect([must, copied.includes(must)]).toEqual([must, true]);
  });

  it('BACKUP: a LightAct preset keeps this computer\'s own .la when the LIVE computer\'s file is not here — never "the paths are never copied" (G7) [0.43.0 review, 37]', () => {
    const copied = sections.find((s) => s.title === 'What is copied, and what is not')!.text;
    expect(copied).not.toContain('the LightAct project paths are never copied over');
    expect(copied).toContain('A LightAct preset takes the LIVE computer\'s .la path when that file is on this computer too, and keeps the .la this computer had for it when it is not.');
  });
  it('BACKUP: another release or build copies and arms with a warning; only other data formats copy nothing — as wire::compare decides (D12) [0.43.0 review, 56]', async () => {
    const chapter = sections.find((s) => s.id === 'backup-strukture--a-second-computer-takes-over-0430')!;
    for (const gone of ['a different release copies nothing', '**Different versions:** nothing is copied', 'Another release (nothing is copied, never armed)'])
      expect([gone, chapter.text.includes(gone)]).toEqual([gone, false]);
    const formats = 'the show file, the analysis cache, the routing evaluator, the lanes feed or the BACKUP protocol';
    const need = /\*\*Two computers with the same StruKture\*\*[^\n]*/.exec(chapter.text)?.[0] ?? '';
    for (const must of ['Another release or build copies the show and arms, with a warning', formats, 'copies nothing and never takes over by itself'])
      expect([must, need.includes(must)]).toEqual([must, true]);
    const wont = /- \*\*Different data formats:\*\*[^\n]*/.exec(chapter.text)?.[0] ?? '';
    expect(wont).toContain('another release or build with the same formats copies and arms, with a warning');
    const row = /^\| \*\*The two computers run different StruKture versions\*\* \|[^\n]*/m.exec(chapter.text)?.[0] ?? '';
    expect(row).toContain('Other data formats (nothing is copied, never armed), or another release or build with the same formats (copied and armed, with a warning)');
    // get_backup_status says the same
    const { BACKUP_TOOLS } = await import('./mcpBackup');
    expect(BACKUP_TOOLS.find((t) => t.name === 'get_backup_status')!.description).toContain('versions: same, warn (another release or build with the same data formats: copied and armed, with a warning) or refused (other data formats: nothing copied, never takes over)');
  });

  it('the Settings reference keeps its PLUGINS section after BACKUP: AudioSlice\'s setup is under PLUGINS, whole [0.43.0 review, 19]', () => {
    const backup = sections.find((s) => s.title === 'BACKUP' && s.depth === 3)!;
    const plugins = sections.find((s) => s.title === 'PLUGINS' && s.depth === 3);
    expect(plugins).toBeTruthy();
    expect(plugins!.chapterId).toBe(backup.chapterId);
    expect(sections.indexOf(plugins!)).toBe(sections.indexOf(backup) + 1);
    // [0.52.0] the SHOTZ plugin is the second integration; AudioSlice's setup still opens the section
    expect(plugins!.own).toMatch(/^### PLUGINS\n\nThe external analyzer integrations are \*\*AudioSlice\*\* and the \*\*SHOTZ plugin\*\* \[0\.52\.0\]\. Run AudioSlice separately/);
    expect(backup.own).not.toContain('AudioSlice');
    expect(markdown).not.toMatch(/^ is \*\*AudioSlice\*\*/m);
  });

  it('every link to a section of the guide lands on a heading', () => {
    const ids = new Set(sections.map((s) => s.id));
    const links = [...markdown.matchAll(/\]\(#([^)\s]+)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(20);
    expect(links.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('a section holds its own text and its sub-sections; a chapter knows its sections', () => {
    const resolume = sections.find((s) => s.id === 'resolume-arena-browser-and-timeline')!;
    expect(resolume.depth).toBe(2);
    const sub = sections.filter((s) => s.chapterId === resolume.id && s.depth === 3);
    expect(sub.length).toBeGreaterThan(3);
    for (const s of sub) expect(resolume.text).toContain(s.title);
    expect(resolume.own.length).toBeLessThan(resolume.text.length);
  });

  it('finds the section for what someone asks — the question’s little words left out', () => {
    expect(guideWords('How do I set up the Resolume timeline panel?')).toEqual(['resolume', 'timeline']);
    for (const r of searchGuide(sections, 'resolume live', 3)) expect(`${r.section.title} ${r.section.chapterTitle}`).toMatch(/resolume/i);
    expect(searchGuide(sections, 'MIDI to notes', 1)[0].section.own).toContain('MIDI → NOTES');
    expect(top('deck sync network').join(' ')).toMatch(/DECK SYNC/);
    expect(searchGuide(sections, 'the and of')).toEqual([]);
  });
});

describe('manimgx in the guide [0.58.0]', () => {
  it('MOVE LIBRARY’s manimgx section and the Open-source notices carry their anchors, every link to them resolves, and the MIT notice ships in full', () => {
    const ids = new Set(sections.map((s) => s.id));
    for (const anchor of ['move-library--manimgx-eases-timing-curves-and-animations-0580', 'open-source-notices', 'essentia--essentias-audio-features-0350']) {
      expect(ids.has(anchor), anchor).toBe(true);
      expect(markdown.includes(`](#${anchor})`), anchor).toBe(true);
    }
    const manimgx = sections.find((s) => s.id === 'move-library--manimgx-eases-timing-curves-and-animations-0580')!;
    for (const must of ['EASES', 'TIMING CURVES', 'ANIMATIONS', 'easeOutBounce', 'exact', 'within 0.01%', 'INVERT', 'get_moves']) expect(manimgx.text, must).toContain(must);
    const notices = sections.find((s) => s.id === 'open-source-notices')!;
    for (const must of ['Copyright (c) 2026 Academa, Inc.', 'Copyright (c) 2024 the Manim Community Developers', 'Copyright (c) 2018 3Blue1Brown LLC', 'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.', 'THE SOFTWARE IS PROVIDED "AS IS"'])
      expect(notices.text, must).toContain(must);
  });
});

describe('the third-party notices follow what the build takes', () => {
  // docs/THIRD_PARTY_NOTICES.md and the guide's Open-source notices (which ship in the app) name every part at the version
  // the build pins. A new runtime package or crate, or a moved pin, fails here until both say so.
  const file = readFileSync(resolve(repo, 'docs', 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const guide = sections.find((s) => s.id === 'open-source-notices')!.text;
  const pin = (path: string, re: RegExp) => {
    const m = re.exec(readFileSync(resolve(repo, path), 'utf8'));
    expect(m, `${path} ${re}`).toBeTruthy();
    return m![1];
  };

  it('JUCE, Ableton Link, Essentia and libsamplerate at the versions CMake fetches', () => {
    const juce = pin('cpp/juce_app/CMakeLists.txt', /set\(STRUKTURE_JUCE_TAG "([^"]+)"/);
    const link = pin('cpp/juce_app/CMakeLists.txt', /set\(STRUKTURE_ABLETON_LINK_TAG "Link-([^"]+)"/);
    const essentia = pin('cpp/third_party/essentia/CMakeLists.txt', /set\(STRUKTURE_ESSENTIA_COMMIT "([0-9a-f]{40})"\)/);
    const samplerate = pin('cpp/third_party/essentia/CMakeLists.txt', /libsamplerate\/releases\/download\/([0-9.]+)\//);
    for (const must of [`JUCE ${juce}`, `Ableton Link ${link}`, `libsamplerate ${samplerate}`]) {
      expect(file, must).toContain(must);
      expect(guide, must).toContain(must);
    }
    expect(file).toContain(essentia);
  });

  it('every runtime package of the interface and every crate the Rust core links, at its locked version', () => {
    const pkg = JSON.parse(readFileSync(resolve(repo, 'frontend', 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    const lock = JSON.parse(readFileSync(resolve(repo, 'frontend', 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> };
    // how each is named: [in docs/THIRD_PARTY_NOTICES.md, in the guide]
    const named: Record<string, [string, string]> = {
      react: ['React', 'React'], 'react-dom': ['React DOM', 'React DOM'], scheduler: ['scheduler', 'scheduler'], zustand: ['zustand', 'zustand'],
      '@fontsource/manrope': ['`@fontsource/manrope`', 'Fontsource'], '@fontsource/red-hat-mono': ['`@fontsource/red-hat-mono`', 'Fontsource'],
    };
    for (const name of [...Object.keys(pkg.dependencies), 'scheduler']) {
      expect(Object.keys(named), `${name} is new: give it its notice in docs/THIRD_PARTY_NOTICES.md and the guide, then name it here`).toContain(name);
      const version = lock.packages[`node_modules/${name}`].version;
      expect(file, `${name} ${version}`).toContain(`${named[name][0]} ${version}`);
      expect(guide, `${name} ${version}`).toContain(`${named[name][1]} ${version}`);
    }
    // the crates strukture-ffi links, through strukture-core; the proc macros run only while building
    const crates = new Map<string, { version: string; deps: string[] }>();
    for (const block of readFileSync(resolve(repo, 'rust', 'Cargo.lock'), 'utf8').split('[[package]]').slice(1)) {
      const name = /^name = "([^"]+)"/m.exec(block)![1];
      crates.set(name, { version: /^version = "([^"]+)"/m.exec(block)![1], deps: [...block.matchAll(/^ "([^" ]+)/gm)].map((m) => m[1]) });
    }
    const buildOnly = ['serde_derive', 'syn', 'quote', 'proc-macro2', 'unicode-ident'];
    const linked = new Set<string>();
    const walk = (n: string) => { if (linked.has(n) || buildOnly.includes(n)) return; linked.add(n); crates.get(n)!.deps.forEach(walk); };
    walk('strukture-ffi');
    linked.delete('strukture-ffi'); linked.delete('strukture-core');
    expect([...linked].sort()).toEqual(['itoa', 'memchr', 'serde', 'serde_core', 'serde_json', 'zmij']);
    for (const name of linked) {
      expect(file, name).toContain(`**${name}** ${crates.get(name)!.version}`);
      expect(guide, name).toContain(name);
      expect(guide, `${name} ${crates.get(name)!.version}`).toContain(crates.get(name)!.version);
    }
    for (const name of buildOnly) expect(file, name).toContain(`\`${name}\``);
  });

  it('the guide carries each holder\'s notice, the vendored files\' own lines among them, and no "not yet the full list"', () => {
    const lightact = /^Copyright \(c\) .+$/m.exec(readFileSync(resolve(repo, 'scripts', 'lightact', 'lightact_adapter', 'LICENSE'), 'utf8'))![0];
    for (const must of [lightact, 'Copyright (c) Raw Material Software Limited', 'Xiph.Org Foundation', 'Xiph.org Foundation', 'based in part on the work of the Independent JPEG Group',
      'The PNG Reference Library Authors', 'Jean-loup Gailly and Mark Adler', 'Behdad Esfahbod', 'Muhammad Tayyab Akram', 'Copyright (C) Microsoft Corporation', 'Ableton AG',
      'Christopher M. Kohlhoff', 'Universitat Pompeu Fabra', 'Mark Borgerding', 'Richard J. Wagner', 'Stephen L. Moshier', 'John Burkardt', 'Erik de Castro Lopo',
      'Meta Platforms, Inc. and affiliates', 'Paul Henschel', 'VoidZero Inc. and Vite contributors', 'The Manrope Project Authors', 'The Red Hat Project Authors',
      'Carl Kittelberger', 'The Rust Project Developers', 'Apache License Version 2.0', 'SIL OPEN FONT LICENSE Version 1.1', 'Boost Software License - Version 1.0'])
      expect(guide, must).toContain(must);
    const tdfam = /^Copyright .+$/m.exec(readFileSync(resolve(repo, 'touchdesigner', 'Struks_TD_kit', 'kit', 'tdfam', 'NOTICE'), 'utf8'))![0];
    expect(file).toContain(tdfam);
    expect(file).not.toMatch(/not yet the full list/i);
    expect(guide).not.toMatch(/still to be listed/i);
  });

  it('the installer puts the notices beside StruKture.exe, as the guide says', () => {
    const iss = readFileSync(resolve(repo, 'installer', 'windows', 'StruKture.iss'), 'utf8');
    expect(iss).toContain('Source: "..\\..\\docs\\THIRD_PARTY_NOTICES.md"; DestDir: "{app}"; DestName: "THIRD_PARTY_NOTICES.txt"');
    expect(guide).toContain('beside StruKture.exe as THIRD_PARTY_NOTICES.txt');
  });
});

describe('the licences follow the design', () => {
  const read = (p: string) => readFileSync(resolve(repo, p), 'utf8');
  it('the app is AGPL-3.0 and the plugin folders are MIT', () => {
    expect(read('LICENSE')).toMatch(/GNU AFFERO GENERAL PUBLIC LICENSE[\s\S]*Version 3, 19 November 2007/);
    for (const d of ['unreal', 'blender', 'touchdesigner', 'notch', 'disguise', 'rust', 'cpp/src']) {
      const t = read(`${d}/LICENSE`);
      expect(t.startsWith('MIT License')).toBe(true);
      expect(t).toContain('Copyright (c) 2026 Cole Emery');
    }
    expect(read('rust/Cargo.toml')).toMatch(/license = "MIT"/);
    expect(JSON.parse(read('frontend/package.json')).license).toBe('AGPL-3.0-or-later');
    const zip = readFileSync(resolve(repo, 'unreal/StruKtureLink_0.2.0-docs_UE5.8.3_Win64.zip')).toString('latin1');
    expect(zip).toContain('StruKtureLink/LICENSE');
    const n = read('docs/THIRD_PARTY_NOTICES.md');
    expect(n).toContain('StruKture takes JUCE under the AGPLv3');
    expect(n).not.toMatch(/not recorded yet|under Ableton's licence for StruKture/);
    expect(read('installer/windows/StruKture.iss')).toMatch(/Source: "\.\.\\\.\.\\LICENSE"; DestDir: "\{app\}"; DestName: "LICENSE\.txt"/);
  });
});
