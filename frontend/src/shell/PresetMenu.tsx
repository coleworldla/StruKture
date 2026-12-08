import { PRESETS } from '@/dock/tree';
import { useApp } from '@/store/app';

/** Right-click menu on a preset tab: save / save as / reset to factory / delete. */
export function PresetMenu() {
  const prMenu = useApp((s) => s.prMenu);
  const userLayouts = useApp((s) => s.userLayouts);
  const close = useApp((s) => s.closePresetMenu);
  const saveLayoutTo = useApp((s) => s.saveLayoutTo);
  const saveLayoutAs = useApp((s) => s.saveLayoutAs);
  const resetPresetToFactory = useApp((s) => s.resetPresetToFactory);
  const deleteLayout = useApp((s) => s.deleteLayout);
  if (!prMenu) return null;
  const k = prMenu.key;
  const isUser = !!userLayouts[k];
  const isFactory = !!PRESETS[k];
  const items: { name: string; icon: string; fg: string; run: () => void }[] = [
    { name: `Save current layout to ${k}`, icon: '▣', fg: '#c6cbd8', run: () => saveLayoutTo(k) },
    { name: 'Save as new layout…', icon: '+', fg: '#c6cbd8', run: () => { const nm = window.prompt('Layout name', 'MY LAYOUT'); if (nm == null) { close(); return; } saveLayoutAs(nm); } },
  ];
  if (isFactory && isUser) items.push({ name: `Reset ${k} to factory`, icon: '↺', fg: '#ffc94d', run: () => resetPresetToFactory(k) });
  if (!isFactory) items.push({ name: 'Delete layout', icon: '✕', fg: '#f36f7c', run: () => deleteLayout(k) });
  return (
    <>
      <div className="scrim" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="menu" style={{ left: prMenu.x, top: prMenu.y, width: 224 }}>
        <div className="cap">LAYOUT · {k}</div>
        {items.map((it) => (
          <div key={it.name} className="item" style={{ color: it.fg }} onClick={it.run}>
            <div className="ico">{it.icon}</div>{it.name}
          </div>
        ))}
      </div>
    </>
  );
}
