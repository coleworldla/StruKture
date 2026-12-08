import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { PANEL_NAMES, hasPanel, type DockState, type PanelKey } from '@/dock/tree';
import { PANEL_DETAILS, PANEL_GROUPS, panelMatches } from '@/dock/panelCatalog';
import { useUiScale } from './uiScale';

interface Props {
  dock: DockState;
  onOpen: (key: PanelKey) => void;
  onClose: (restoreFocus: boolean) => void;
}

/** Keep search local to the picker so typing does not redraw the workspace. */
export function AddPanelMenu({ dock, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const zoom = useUiScale((s) => s.pct / 100);
  const [bounds, setBounds] = useState({ left: 12, top: 52, width: 620, height: 600 });
  const groups = PANEL_GROUPS.filter((group) => category === 'all' || group.id === category)
    .map((group) => ({ ...group, panels: group.panels.filter((key) => panelMatches(key, query)) }))
    .filter((group) => group.panels.length);
  const matches = groups.flatMap((group) => group.panels);
  const total = PANEL_GROUPS.reduce((n, group) => n + group.panels.length, 0);

  useLayoutEffect(() => {
    const place = () => {
      const anchor = document.getElementById('add-panel-trigger')?.getBoundingClientRect();
      const viewportWidth = window.innerWidth / zoom, viewportHeight = window.innerHeight / zoom;
      const width = Math.min(620, Math.max(0, viewportWidth - 24));
      const top = Math.min((anchor?.bottom ?? 44 * zoom) / zoom + 8, viewportHeight - 12);
      const left = Math.max(12, Math.min((anchor?.right ?? window.innerWidth) / zoom - width, viewportWidth - width - 12));
      setBounds({ left, top, width, height: Math.max(0, Math.min(600, viewportHeight - top - 12)) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [zoom]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (!menu.current?.contains(target) && !target.closest('#add-panel-trigger')) onClose(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [onClose]);

  useEffect(() => { if (results.current) results.current.scrollTop = 0; }, [query, category]);

  const chooseCategory = (id: string) => { setCategory(id); setQuery(''); };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation(); // Panel search must not trigger transport or editor shortcuts.
    if (event.key === 'Escape') { event.preventDefault(); onClose(true); return; }
    const target = event.target as HTMLElement;
    if (target === search.current && event.key === 'Enter' && matches.length) {
      event.preventDefault(); onOpen(matches[0]); return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('.addmenu-item') ?? [])];
    const index = buttons.indexOf(target as HTMLButtonElement);
    if (target !== search.current && index < 0) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(buttons.length - 1, index + 1) : index - 1;
    if (next < 0) search.current?.focus();
    else { buttons[next]?.focus(); buttons[next]?.scrollIntoView?.({ block: 'nearest' }); }
  };

  return (
    <div id="add-panel-menu" ref={menu} className={`addmenu${bounds.width < 500 ? ' compact' : ''}`} style={{ ...bounds, zIndex: Math.max(80, dock.zTop + 1) }} role="dialog" aria-label="Choose a panel" onKeyDown={onKey}>
      <div className="addmenu-head">
        <div className="addmenu-title">PANELS <span>{total}</span></div>
        <button type="button" className="addmenu-close" aria-label="Close panel picker" title="Close (Esc)" onClick={() => onClose(true)}>✕</button>
      </div>
      <div className="addmenu-search">
        <input ref={search} autoFocus type="search" aria-label="Search panels" placeholder="Search panels or actions…" value={query}
          onChange={(event) => { setQuery(event.target.value); setCategory('all'); }} />
      </div>
      <div className="addmenu-browser">
        <nav className="addmenu-categories" aria-label="Panel categories">
          <button type="button" aria-pressed={category === 'all'} onClick={() => chooseCategory('all')}><span>All panels</span><span>{total}</span></button>
          {PANEL_GROUPS.map((group) => <button type="button" key={group.id} aria-pressed={category === group.id} onClick={() => chooseCategory(group.id)}>
            <span>{group.label}</span><span>{group.panels.length}</span>
          </button>)}
        </nav>
        <div className="addmenu-results" ref={results}>
          {groups.map((group) => (
            <section className="addmenu-group" key={group.id} aria-labelledby={`panel-group-${group.id}`}>
              <h3 id={`panel-group-${group.id}`}>{group.label}</h3>
              {group.panels.map((key) => {
                const isOpen = !!dock.floats[key] || hasPanel(dock.layout, key);
                return <button type="button" key={key} className={`addmenu-item${isOpen ? ' open' : ''}`} onClick={() => onOpen(key)}
                  aria-label={`${PANEL_NAMES[key]}${isOpen ? ' — already open' : ''}`} title={`${PANEL_DETAILS[key].description}${isOpen ? ' — already in this workspace' : ''}`}>
                  <span className="addmenu-copy"><span className="nm">{PANEL_NAMES[key]}</span><span className="description">{PANEL_DETAILS[key].description}</span></span>
                  <span className="note" aria-hidden="true">{isOpen ? 'OPEN' : '+'}</span>
                </button>;
              })}
            </section>
          ))}
          {!matches.length && <div className="addmenu-empty">No panels match “{query}”.<button type="button" onClick={() => { chooseCategory('all'); search.current?.focus(); }}>Show all panels</button></div>}
        </div>
      </div>
      <div className="addmenu-footer"><span role="status">{matches.length} {matches.length === 1 ? 'panel' : 'panels'}</span><span>↓ browse · Enter open · Esc close</span></div>
    </div>
  );
}
