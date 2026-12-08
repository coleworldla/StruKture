/** DOM-only help resolution. Explicit copy wins; old title descriptions remain useful. */
export interface HoverHelpContent {
  title: string;
  context: string;
  description: string;
  shortcut?: string;
  disabled: boolean;
  disabledReason?: string;
}

// The app predates native buttons in many places. Keep this list semantic and scoped;
// a cursor:pointer fallback below covers local controls without inspecting React internals.
export const HELP_CONTROL_SELECTOR = [
  'button', 'a[href]', 'summary', '[role="button"]', '[role="tab"]', '[role="menuitem"]',
  '[role="menuitemradio"]', '[role="menuitemcheckbox"]', '[role="switch"]', '[role="checkbox"]',
  'input[type="button"]', 'input[type="submit"]', 'input[type="reset"]', 'input[type="checkbox"]', 'input[type="radio"]',
  '[data-help]', '[data-help-title]', '.cbtn', '.ibtn', '.topbtn', '.pinkbtn', '.gear', '.logo',
  '.transport .play', '.transport .loop', '.transport .tout', '.tabs .tab', '.addmenu-item', '.errpill',
  '.menu .item', '.kfm-chip', '.kfm-chips .item', '.kfmenu .item', '.song .row', '.song .more', '.song .act', '.song .cbit',
  '.addsong', '.drawer .x', '.st-hd .x', '.about-close', '.st-tab', '.st-reset', '.st-act', '.st-action > div',
  '.seg > div', '.toggle', '.mini-toggle', '.st-dest .del', '.log-chip', '.toast .esc',
  '.kf-snap', '.kf-gbtn', '.kf-solo', '.kf-pick', '.kf-add', '.kf-cost', '.kf-gtoggle',
  '.rt-pick', '.rt-auto', '.rt-argt', '.rt-scope', '.rt-del', '.rt-gate-chip', '.rt-response-readout', '.rt-ovr-x', '.rz-btn', '.rz-chip', '.pf-btn', '.pf-cue',
  '.an-mitem', '.an-remove', '.cl-tile', '.cl-chip', '.cl-grip', '.sn-zfit',
  '.gn-tile', '.gn-chip', '.gn-head', '.gn-more', '.gn-pcell', '.gn-fav',
  '.cl-srcrow', '.cl-evbtn', '.cl-midibtn', '.cl-save', '.cl-beh', '.cl-ease',
  '.sn-zbtn', '.sn-mag', '.sn-larrow', '.sn-fbtn', '.ncard-x', '.rt-arm',
  '.sec-btn', '.sec-num', '.sec-sw', '.sec-swatch', '.sec-mitem', '.lx-song', '.la-picktrack', '.kfm-swatch', '.kf-insp-g',
].join(',');

const FIELD = 'input:not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]),textarea,select,[contenteditable="true"],[contenteditable=""]';
const plain = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
// leading icons and symbols (+ ↻ ▭ ⌫ ✎ ⧉ ✕ …) are decoration, not the name: strip any run before the first letter, digit or
// quote — but × and − stay, they belong to a value ("×1.00", "−12 dB") or are the whole label of a zoom-out button
const cleanLabel = (s: string): string => plain(s.replace(/^[^\p{L}\p{N}"'“‘(×−]+/u, '').replace(/[▾▸]$/u, ''));
const upper = (s: string): string => cleanLabel(s).toUpperCase();
const asElement = (target: EventTarget | null): Element | null => target instanceof Element ? target : target instanceof Node ? target.parentElement : null;

/** Nearest real action, including a disabled one; never borrow a row's action for a text field. */
export function findHelpControl(target: EventTarget | null): HTMLElement | null {
  const el = asElement(target);
  if (!el || el.closest('[data-hover-help-card],[data-help="off"],[inert],[aria-hidden="true"]')) return null;
  const field = el.closest(FIELD);
  if (field && !field.hasAttribute('data-help')) return null;
  const action = el.closest<HTMLElement>(HELP_CONTROL_SELECTOR);
  if (action) return action;
  // Inherited pointer cursors should identify the outer action, not its text span/SVG.
  let candidate: HTMLElement | null = null;
  for (let node: Element | null = el; node && node !== document.body; node = node.parentElement) {
    if (node.matches('.scrim,[class$="-scrim"],canvas,.phdr,[role="dialog"]')) break;
    if (getComputedStyle(node).cursor === 'pointer') { if (node instanceof HTMLElement) candidate = node; }
    else if (candidate) break;
  }
  return candidate;
}

function contextFor(control: HTMLElement): string {
  const explicit = control.closest<HTMLElement>('[data-help-context]')?.dataset.helpContext;
  if (explicit) return plain(explicit);
  const dialog = control.closest('[role="dialog"]');
  const dialogName = plain(dialog?.getAttribute('aria-label') || dialog?.querySelector('h1,h2,h3')?.textContent);
  if (dialogName) return dialogName;
  const panel = control.closest('.panel,[data-panel-key]');
  const panelName = plain(panel?.querySelector('.ptitle')?.textContent || panel?.getAttribute('data-panel-key')).toUpperCase();
  if (panelName) return panelName;
  if (control.closest('.transport')) return 'TRANSPORT';
  if (control.closest('.drawer')) return 'SET LIST';
  if (control.closest('.settings,.st-modal,.st-body,.st-scrim')) return 'SETTINGS';
  return 'StruKture';
}

/**
 * The help a control's own row already shows: the row's label and its visible description (a Settings row,
 * a destination or transport-app row, an engine row). Used when the control itself carries no help, so a
 * switch reads "Notch — sends play / stop …" instead of a sentence that fits every switch.
 */
function rowHelp(control: HTMLElement): { label: string; desc: string } | null {
  const row = control.closest('.st-row,.st-dest,.st-tapp,[data-help-row]');
  if (!row || row === control) return null;
  const label = plain(row.getAttribute('data-help-row') || row.querySelector('.lbl,.st-lbl,.st-label')?.textContent
    || (row.querySelector('input.st-text,input[type="text"]') as HTMLInputElement | null)?.value);
  const desc = plain(row.querySelector('.desc,.st-desc')?.textContent);
  return label || desc ? { label, desc } : null;
}

type Entry = { title?: string; description: string; shortcut?: string };
function catalog(control: HTMLElement, label: string, context: string, nativeTitle: string): Entry | undefined {
  const key = upper(label), ctx = context.toUpperCase();
  if (control.matches('.transport .play')) return { title: control.classList.contains('on') ? 'Pause' : 'Play', description: control.classList.contains('on') ? 'Pause playback at the current position. Press again to resume from here.' : 'Start playback from the current playhead position.', shortcut: 'Space' };
  if (control.matches('.transport .loop')) return { title: 'Loop playback', description: 'Repeat playback between the In and Out points. Set both points before enabling the loop.', shortcut: 'I / O · L' };
  if (control.matches('.gear')) return { title: 'Settings', description: 'Open audio, OSC, transport, timecode, MIDI and project settings.' };
  if (control.matches('.logo')) return { title: 'About StruKture', description: 'View the app version and build, release notes and user guide.' };
  if (control.matches('.ibtn.close,.about-close,.drawer .x,.st-hd .x')) return { title: 'Close', description: 'Close this panel or dialog.' };
  if (control.matches('.ibtn') && /maximi[sz]e/i.test(nativeTitle)) return { title: 'Maximise panel', description: 'Expand this panel to fill the workspace. Use Restore to return to the previous layout.' };
  if (control.matches('.ibtn') && /restore/i.test(nativeTitle)) return { title: 'Restore panel', description: 'Return this panel to its previous size and position in the workspace.' };
  // a FILLER's row and ⋯ [0.58.0] carry their own help; this is what they read if it is ever missing
  if (control.matches('.song.filler .more')) return { title: 'Filler settings', description: 'Open this filler’s settings — its name, loop, BPM, DEFAULT, MOODS and TRANSPORT cue, ▶ START or ↩ SONG, DUPLICATE, REMOVE and its USER GUIDE section.' };
  if (control.matches('.song.filler .row')) return { title: 'Filler', description: 'A set-list entry that is not a song. A click starts it now (punt): the song stops and the filler’s routes and loops send on the live beat; a click on the running filler does nothing.' };
  if (control.matches('.song .more')) return { title: 'Song actions', description: 'Open this song’s actions — stems, analysis, MIDI, cues, the REAPER and Ableton imports, its TC offset, relinking and removal from the set.' };
  if (control.matches('.song .row')) return { title: 'Activate song', description: 'Load this song’s analysis, lanes and routes into the workspace.' };
  if (control.matches('.addmenu-item')) return { description: 'Open this panel in the workspace. An existing panel is brought into view.' };
  if (control.matches('.tabs .tab')) return { description: 'Switch the workspace to this panel layout. Right-click to save or manage layouts.' };
  if (control.matches('.st-tab')) return { description: 'Show this settings category. Its controls appear in the settings pane.' };
  if (control.matches('.gn-tile,.gn-head')) return { title: control.matches('.gn-head') ? 'Choose generator' : plain(control.querySelector('.gn-tname')?.textContent), description: 'Select a generator to inspect its controls and preview its keys before applying.' };
  if (control.matches('.gn-cats .gn-chip')) return { description: `Show ${key === 'ALL' ? 'all generators' : `generators in the ${label} category`}. Selecting a category does not apply keys.` };
  if (control.matches('.gn-chip')) {
    const setting = plain(control.closest('.gn-row')?.querySelector('.gn-lbl')?.textContent);
    return { description: `Choose ${label || 'this option'}${setting ? ` for ${setting}` : ''} in the generator preview. Apply when the preview is ready to write to the lane.` };
  }
  if (control.matches('.gn-pcell')) return { title: 'Pattern step', description: 'Cycle this rhythm step between a hit, a held note and a rest. The generator preview follows the pattern.' };
  if (control.matches('.gn-more')) return { title: 'Generator options', description: 'Show or hide the additional controls for this generator.' };
  if (control.matches('.reuse-entry')) return { description: 'Select this saved entry to inspect its details and preview how it will be used.' };
  if (control.matches('.rt-pick')) return { title: 'Route source', description: 'Choose the analysis, keyframe, realtime or other source this route reads.' };
  if (control.matches('.rt-auto')) return { title: 'Automatic address', description: 'Name this route’s address from its destination, source and song, and let future source changes rename it.' };
  if (control.matches('.rt-del')) return { title: 'Remove route', description: 'Remove this route from the project. Its source lane remains in the song.' };
  if (control.matches('.mini-toggle') && control.closest('.rt-row')) return { title: 'Route on / off', description: 'Enable or disable this route’s output while keeping its source, address and response settings.' };
  if (control.matches('.toggle,.mini-toggle,[role="switch"],input[type="checkbox"]')) {
    const row = rowHelp(control);
    if (row?.label) return { title: `${row.label} on / off`, description: row.desc ? `Switch ${row.label} on or off — ${row.desc}` : `Switch ${row.label} on or off. The switch shows its current state.` };
    return { description: 'Turn this option on or off. The current state is shown by the switch or check mark.' };
  }
  if (control.matches('.kf-solo')) return { title: 'Expand lane', description: 'Show this lane at full height, or return to all lanes when it is already expanded.' };
  if (control.matches('.kf-cost')) return { title: 'Export cost', description: 'Preview how this lane will be baked for LightAct and inspect its native key count and error.' };
  if (key === 'APPLY' && ctx.includes('GENERATOR')) return { description: 'Write the previewed generator output into the selected lane using the chosen range and blend. This creates one undo step.' };
  if (key === 'APPLY' && ctx.includes('RESPONSE')) return { description: 'Commit this draft response to the route. It changes live output without changing authored keyframes or LightAct baked curves.' };
  if (key === 'APPLY' && ctx.includes('GATE')) return { description: 'Commit this GATE to the route — one undo step. It changes ROUTING\'s OSC, MIDI and DMX only; baked lanes and exports play ungated.' };
  const entries: Record<string, Entry> = {
    'PANEL': { title: 'Add panel', description: 'Choose another panel to open in the workspace.' },
    'SET LIST': { description: 'Open the set list to add, order and load the show’s songs — and its fillers, the looks to punt with: a click on a filler starts it.' },
    'SETTINGS': { description: 'Open the app’s audio, output, device and project settings.' },
    'HELP': { description: 'Open the searchable keyboard shortcut reference.', shortcut: 'F1' },
    'USER GUIDE': { description: 'Open the user guide of this version in the USER GUIDE panel — every workflow and feature, offline, with its own search. ONLINE in the panel opens the newest guide on GitHub.' },
    'RELEASE NOTES': { description: 'Read what changed in recent StruKture releases.' },
    'UNDO': { description: 'Reverse the last eligible edit. A scoped multi-song action is undone as one step.', shortcut: 'Ctrl+Z' },
    'REDO': { description: 'Apply the edit you last undid, while its affected work has not changed.', shortcut: 'Ctrl+Shift+Z / Ctrl+Y' },
    'SAVE': { description: 'Save the current project and its latest changes.', shortcut: 'Ctrl+S' },
    'SAVE AS': { description: 'Save the project to a new location.', shortcut: 'Ctrl+Shift+S' },
    'NEW PROJECT': { description: 'Create a new project for a show.', shortcut: 'Ctrl+N' },
    'OPEN PROJECT': { description: 'Choose an existing StruKture project to open.', shortcut: 'Ctrl+O' },
    'CANCEL': { description: 'Abandon this pending operation or draft and return to the previous view.' },
    'CLOSE': { description: 'Close this panel or dialog.' },
    'BACK': { description: 'Return to the previous view without applying this operation.' },
    'APPLY': { description: 'Apply the choices currently shown in this panel or dialog.' },
    'PREVIEW': { description: 'Inspect the proposed result and any warnings before committing the change.' },
    'COMPARE': { description: 'Compare the saved snapshot with the current song and show the proposed changes without restoring them yet.' },
    'COPY': { description: 'Copy the selected content to the clipboard so it can be pasted elsewhere.' },
    'COPY ALL': { description: 'Copy all entries in the current list to the clipboard.' },
    'PASTE': { description: 'Insert the copied content at the current destination.' },
    'CUT': { description: 'Copy the selected content to the clipboard, then remove it from its current location.' },
    'DELETE': { description: 'Remove the selected item from this collection.' },
    'REMOVE': { description: 'Remove this item from the current selection or configuration.' },
    'RENAME': { description: 'Save the new name typed for the selected item.' },
    'REFRESH': { description: 'Read the current source again and update the information shown here.' },
    'SAVE MOVE': { description: 'Capture the chosen keyframe range, selected keys or parameter in the selected library.' },
    'PLACE MOVE': { description: 'Write the previewed move into the destination lanes as ordinary editable keys, in one undo step.' },
    'TAKE SNAPSHOT': { description: 'Save the current lane, parameter or song state so you can compare and restore it later.' },
    'RESTORE': { description: 'Restore the previewed snapshot state in one undo step. Only its captured scope is changed.' },
    'SAVE TEMPLATE': { description: 'Save the song’s lane layout, parameter groups and SONG routes. Include keys only when WITH KEYS is enabled.' },
    'APPLY TEMPLATE': { description: 'Apply the previewed layout or keys to the chosen songs in one undo step. Protected lanes and unresolved bindings stay visible in the preview.' },
    'RESPONSE': { description: 'Shape this route’s live output with a frozen curve, range, inversion or input dead zone.' },
    'GATE': { description: 'Open and close this route on the beat: LENGTH in beats or bars, REPEAT every N beats or bars, SEND STREAM or EDGES.' },
    'OVERRIDE': { description: 'This route sends a value set by hand until it is released — never saved.' },
    'STREAM': { description: 'While open the route sends its value at every send, as routes always have; closed, a 0 at every send. Openings and closings also leave at once. A new GATE starts here for a level source, such as AN·ENERGY.' },
    'EDGES': { description: 'One message as it opens — the value then — and a 0 as it closes, nothing between: for receivers that fire on every message, such as an Arena clip connect or a LightAct cue. An opening whose value is 0 sends nothing. A new GATE starts here for a source that fires on its own — an ON· source, a hit, a NOTE· lane or a pulse such as ESS·ONSET.' },
    'ROUTE': { title: 'Add route', description: 'Connect a source to an OSC, MIDI or DMX destination. A new route belongs to the active song by default.' },
    'BLACKOUT': { description: 'Hold route outputs at zero until blackout is released. Authored keys remain unchanged.' },
    'PANIC': { description: 'Stop transport, zero every route and send MIDI all-notes-off. A running FILLER stops too, and DECK SYNC FOLLOW then holds.' },
    'BPM / BEAT GRID': { description: 'Edit tempo markers, beat alignment and the song’s analysis In/Out range.' },
    'SNAP': { description: 'Place edits on the selected musical grid and enabled snap targets.', ...(ctx === 'KEYFRAMES' ? { shortcut: 'G' } : {}) },
    'DRAW': { description: 'Draw a keyframe curve by dragging across the lane.', ...(ctx === 'KEYFRAMES' ? { shortcut: 'D' } : {}) },
    'FOLLOW': { description: 'Keep the playing position visible as the song advances. Moving the view by hand temporarily pauses following.' },
    'GRID': { description: 'Choose the musical division used for keyframe snapping and keyboard nudges.' },
    'TIME': { description: 'Choose how keyframe times appear in readouts, captions and logs.' },
    'LINEAR': { description: 'Use a straight transition between the selected keys.', shortcut: '1' },
    'SMOOTH': { description: 'Ease smoothly out of and into the selected keys.', shortcut: '2' },
    'STEPPED': { description: 'Hold each key’s value until the next key, creating an immediate change.', shortcut: '3' },
    'EASE IN': { description: 'Start the transition gently and build speed toward the next key.', shortcut: '4' },
    'EASE OUT': { description: 'Start the transition quickly and settle gently into the next key.', shortcut: '5' },
    'SPLINE': { description: 'Fit smooth, monotone tangents through the selected continuous keyframe run while preserving its key times and values.' },
    'KEY': { description: 'Add keys at the current playhead using the parameter’s current values.' },
    'LINK': { description: 'Move and edit matching key times together across the parameter’s components.' },
    'FLOAT': { description: 'Send this OSC route as a float32 value. Click to switch it to an integer.' },
    'INT': { description: 'Round this route’s value to an OSC integer. Click to switch it to a float.' },
  };
  const entry = entries[key];
  if (entry && ['LINEAR', 'SMOOTH', 'STEPPED', 'EASE IN', 'EASE OUT'].includes(key) && ctx !== 'KEYFRAMES') return { description: entry.description };
  return entry;
}

/** The fallbacks a control gets when nothing describes it — what the help audit counts as "still vague". */
const GENERIC_HELP = [/^Run this action/, /^Open the available choices for this control\.$/, /^Turn this option on or off\./, /^Choose this option for the current selection\.$/, /^Show this view and its available controls\.$/, /^Open the linked page or resource\.$/];
export function isGenericHelp(description: string): boolean {
  return GENERIC_HELP.some((re) => re.test(description));
}

/**
 * Every visible control under `root` whose help is still a generic fallback (or titled "Control") — the
 * audit run against every panel and Settings tab to find help that says nothing. Dev / test use.
 */
export function auditHoverHelp(root: ParentNode): { control: HTMLElement; help: HoverHelpContent }[] {
  const controls = new Set(root.querySelectorAll<HTMLElement>(HELP_CONTROL_SELECTOR));
  root.querySelectorAll<HTMLElement>('*').forEach((el) => {
    if (getComputedStyle(el).cursor !== 'pointer') return;
    const c = findHelpControl(el);
    if (c && root.contains(c)) controls.add(c);
  });
  const out: { control: HTMLElement; help: HoverHelpContent }[] = [];
  for (const control of controls) {
    const help = resolveHoverHelp(control);
    if (help && (isGenericHelp(help.description) || help.title === 'Control')) out.push({ control, help });
  }
  return out;
}

/** Titles are temporarily blanked by HoverHelp; the map preserves their readable originals. */
export function resolveHoverHelp(control: HTMLElement, origin: Element = control, titles?: ReadonlyMap<Element, string | null>): HoverHelpContent | null {
  if (control.closest('[data-help="off"]')) return null;
  const readTitle = (el: Element) => titles?.has(el) ? titles.get(el) : el.getAttribute('title');
  let detail: Element = control;
  for (let el: Element | null = origin; el && control.contains(el); el = el.parentElement) {
    if (plain(el.getAttribute('data-help')) || plain(readTitle(el))) { detail = el; break; }
    if (el === control) break;
  }
  const explicit = plain(detail.getAttribute('data-help') || control.getAttribute('data-help'));
  const titleText = plain(readTitle(detail) || readTitle(control));
  const labelled = plain(control.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' '));
  const nearby = plain(control.closest('label')?.textContent || control.parentElement?.querySelector('.st-lbl,.st-label')?.textContent);
  const label = plain(control.getAttribute('data-help-title') || control.getAttribute('aria-label') || labelled || control.textContent || nearby || (control instanceof HTMLInputElement && control.matches('[type="button"],[type="submit"],[type="reset"]') ? control.value : ''));
  const context = contextFor(control);
  const known = catalog(control, label || titleText, context, titleText);
  const shortTitle = !titleText || titleText === label || upper(titleText) === upper(label) || /^(Space|Esc(?:ape)?|Enter|F\d{1,2}|(?:Ctrl|Alt|Shift|Cmd)[+\s].{1,25})$/i.test(titleText) || (control.matches('.ibtn') && /^(maximi[sz]e|restore)$/i.test(titleText));
  const title = plain(control.getAttribute('data-help-title')) || known?.title || cleanLabel(label).slice(0, 100) || (shortTitle ? '' : titleText.slice(0, 100)) || 'Control';
  const row = !explicit && !known ? rowHelp(control) : null;
  const description = explicit || (!shortTitle ? titleText : '') || known?.description || (row?.desc ? `${row.label ? `${row.label}: ` : ''}${row.desc}` : '') || (
    control.matches('[role="tab"]') ? 'Show this view and its available controls.' :
    control.matches('[aria-haspopup]') || /[▾▸⋯]$/.test(label) ? 'Open the available choices for this control.' :
    control.matches('a[href]') ? 'Open the linked page or resource.' :
    control.matches('[aria-pressed],[role="menuitemradio"],[role="menuitemcheckbox"],input[type="radio"]') ? 'Choose this option for the current selection.' :
    `Run this action${context === 'StruKture' ? ' in the current view' : ` in ${context}`}. Additional options or a result appear here when applicable.`
  );
  const disabled = control.matches(':disabled,[aria-disabled="true"],.kfm-chip.off,.item.off,.cbtn.off');
  const disabledReason = disabled ? plain(control.getAttribute('data-help-disabled')) || (!shortTitle ? titleText : '') || 'This action is not available for the current selection or state.' : undefined;
  return { title, context, description, disabled, ...(disabledReason ? { disabledReason } : {}),
    ...((control.getAttribute('data-help-shortcut') || known?.shortcut) ? { shortcut: plain(control.getAttribute('data-help-shortcut') || known?.shortcut) } : {}) };
}

/** Client coordinates, so the card remains inside narrow/zoomed WebView viewports. */
export function hoverHelpPosition(anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, size: { width: number; height: number }, viewport: { width: number; height: number; left?: number; top?: number }) {
  const x0 = (viewport.left ?? 0) + 10, y0 = (viewport.top ?? 0) + 10;
  const right = (viewport.left ?? 0) + viewport.width - 10, bottom = (viewport.top ?? 0) + viewport.height - 10;
  const left = Math.max(x0, Math.min((anchor.left + anchor.right - size.width) / 2, right - size.width));
  const below = anchor.bottom + 9;
  const top = below + size.height <= bottom ? below : anchor.top - size.height - 9;
  return { left, top: Math.max(y0, Math.min(top, bottom - size.height)) };
}
