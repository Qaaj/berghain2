import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SOCKET_COLORS, allNodeDefs, type SocketType } from '../graph/nodes';
import { Canvas, copySelection, deleteSelection, paste, tidy } from './Canvas';
import { DerivedContext, useComputeDerived, useDerived } from './derived';
import { DraftPanel, ProblemsPanel, RefsPanel, RegistryPanel, SimulatePanel } from './panels';
import { PipelineStatus } from './PipelineView';
import { Sidebar } from './Sidebar';
import { deleteGraph, edit, getState, redo, renameGraph, revert, save, setState, undo, useEditor, type State } from './store';

// Shell: slim top bar with menus and the file name, sidebar, canvas, right panel, status bar.

const DIRS: Record<string, string> = { story: 'story', mission: 'missions', dialogue: 'dialogue', place: 'places', pipeline: 'pipelines' };
const isMac = navigator.platform.toLowerCase().includes('mac');
const mod = isMac ? '⌘' : 'Ctrl+';

interface Item {
  label: string;
  hint?: string;
  run: () => void;
  disabled?: boolean;
  sep?: boolean;
}

function Menu({ label, items }: { label: string; items: Item[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button className={open ? 'on' : ''} onClick={() => setOpen((o) => !o)}>
        {label}
      </button>
      {open && (
        <div className="menu-pop">
          {items.map((it, i) => (
            <div key={i}>
              {it.sep && <hr />}
              <button
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.run();
                }}
              >
                <span>{it.label}</span>
                {it.hint && <kbd>{it.hint}</kbd>}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function draftSelection() {
  const s = getState();
  if (!s.graph || (s.graph.kind !== 'dialogue' && s.graph.kind !== 'place')) return;
  const nodes = s.selected.filter((id) => ['dialogue.line', 'place.say'].includes(s.graph!.nodes.find((n) => n.id === id)?.type ?? ''));
  if (!nodes.length) return;
  setState({ panel: 'draft', draftReq: { key: s.openKey!, nodes, n: (s.draftReq?.n ?? 0) + 1 } });
}

function TopBar() {
  const g = useEditor((s) => s.graph);
  const key = useEditor((s) => s.openKey);
  const dirty = useEditor((s) => s.dirty);
  const canUndo = useEditor((s) => s.undo.length > 0);
  const canRedo = useEditor((s) => s.redo.length > 0);
  const sel = useEditor((s) => s.selected.length);
  const lang = useEditor((s) => s.lang);
  const autosave = useEditor((s) => s.autosave);
  const file = g ? `content/${DIRS[g.kind]}/${g.id}.graph.json` : 'no graph';

  const file_: Item[] = [
    { label: 'Save', hint: `${mod}S`, run: () => void save(), disabled: !dirty },
    { label: 'Reload from disk', run: () => void revert(), disabled: !key },
    {
      label: 'Rename graph…',
      run: () => {
        const id = key && prompt('New id (renames the file and moves its text keys)', g?.id);
        if (key && id && id !== g?.id) void renameGraph(key, id);
      },
      disabled: !key,
      sep: true,
    },
    {
      label: 'Delete graph…',
      run: () => key && confirm(`Delete ${file}? Git still has it.`) && void deleteGraph(key),
      disabled: !key,
    },
    { label: autosave ? 'Autosave: on' : 'Autosave: off', run: () => setState({ autosave: !autosave }), sep: true },
  ];
  const edit_: Item[] = [
    { label: 'Undo', hint: `${mod}Z`, run: undo, disabled: !canUndo },
    { label: 'Redo', hint: `${mod}⇧Z`, run: redo, disabled: !canRedo },
    { label: 'Copy', hint: `${mod}C`, run: copySelection, disabled: !sel, sep: true },
    { label: 'Paste', hint: `${mod}V`, run: () => void paste() },
    { label: 'Duplicate', hint: `${mod}D`, run: () => (copySelection(), void paste()), disabled: !sel },
    { label: 'Delete', hint: 'Del', run: deleteSelection, disabled: !sel },
    { label: 'Select all', hint: `${mod}A`, run: () => setState((s) => ({ selected: s.graph?.nodes.map((n) => n.id) ?? [] })) },
    { label: 'Add node…', hint: 'Shift+A', run: () => setState({ addMenu: { x: innerWidth / 2 - 140, y: innerHeight / 3, n: Date.now() } }), sep: true },
    { label: 'Draft selection', run: draftSelection, disabled: (g?.kind !== 'dialogue' && g?.kind !== 'place') || !sel },
  ];
  const view_: Item[] = [
    { label: 'Problems', run: () => setState({ panel: 'problems' }) },
    { label: 'Refs', run: () => setState({ panel: 'refs' }) },
    { label: 'Simulate', run: () => setState({ panel: 'simulate' }) },
    { label: 'Graph settings', run: () => setState({ panel: 'graph' }) },
    { label: 'Tidy overlapping nodes', run: tidy, disabled: !g, sep: true },
    { label: lang === 'en' ? 'Text: English → Deutsch' : 'Text: Deutsch → English', run: () => setState({ lang: lang === 'en' ? 'de' : 'en' }), sep: true },
    { label: 'Open the game', run: () => window.open('/', 'berghain-game') },
  ];

  return (
    <header className="topbar">
      <span className="brand">
        berghain<span className="brand-2">2</span>
        <span className="brand-sub">graph</span>
      </span>
      <Menu label="File" items={file_} />
      <Menu label="Edit" items={edit_} />
      <Menu label="View" items={view_} />
      <div className="filename" title={file}>
        {file}
        <span className={`dirty-dot ${dirty ? '' : 'clean'}`} title={dirty ? `Unsaved (${mod}S)` : 'Saved'} />
      </div>
      <div className="lang seg">
        {(['en', 'de'] as const).map((l) => (
          <button key={l} className={lang === l ? 'on' : ''} onClick={() => setState({ lang: l })} title="Language of the text fields">
            {l}
          </button>
        ))}
      </div>
    </header>
  );
}

function GraphPanel() {
  const g = useEditor((s) => s.graph);
  const [meta, setMeta] = useState('');
  const [bad, setBad] = useState(false);
  useEffect(() => setMeta(JSON.stringify(g?.meta ?? {}, null, 2)), [g?.meta]);
  if (!g) return null;
  return (
    <div className="panel-body graph-settings">
      <label className="lbl">title</label>
      <input className="inset" value={g.title ?? ''} onChange={(e) => edit((d) => void (d.title = e.target.value || undefined), 'title')} />
      <label className="lbl">notes · tone and intent, also fed to drafting</label>
      <textarea className="inset text" rows={5} value={g.notes ?? ''} onChange={(e) => edit((d) => void (d.notes = e.target.value || undefined), 'notes')} />
      <label className="lbl">
        meta{' '}
        {g.kind === 'dialogue'
          ? '· broke: node for choices you can’t afford'
          : g.kind === 'place'
            ? '· maps: its levels (tilemaps), here: what here() may name'
            : '· autostart: true for the story'}
      </label>
      <textarea
        className={`inset mono text ${bad ? 'bad' : ''}`}
        rows={4}
        value={meta}
        onChange={(e) => {
          setMeta(e.target.value);
          try {
            const v = JSON.parse(e.target.value) as Record<string, unknown>;
            setBad(false);
            edit((d) => {
              if (Object.keys(v).length) d.meta = v;
              else delete d.meta;
            }, 'meta');
          } catch {
            setBad(true);
          }
        }}
      />
    </div>
  );
}

const TABS: { id: State['panel']; label: string }[] = [
  { id: 'problems', label: 'Problems' },
  { id: 'refs', label: 'Refs' },
  { id: 'simulate', label: 'Simulate' },
  { id: 'draft', label: 'Draft' },
  { id: 'registry', label: 'Registry' },
  { id: 'graph', label: 'Graph' },
];

function RightPanel() {
  const panel = useEditor((s) => s.panel);
  const d = useDerived();
  const errors = d.problems.filter((p) => p.severity === 'error').length;
  const warnings = d.problems.length - errors;
  const body: Record<string, ReactNode> = {
    problems: <ProblemsPanel />,
    refs: <RefsPanel />,
    simulate: <SimulatePanel />,
    draft: <DraftPanel />,
    registry: <RegistryPanel />,
    graph: <GraphPanel />,
  };
  return (
    <aside className="rpanel">
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={panel === t.id ? 'on' : ''} onClick={() => setState({ panel: t.id })}>
            {t.label}
            {t.id === 'problems' && (errors > 0 || warnings > 0) && <span className={`badge ${errors ? 'error' : 'warning'}`}>{errors || warnings}</span>}
          </button>
        ))}
      </nav>
      {/* Simulate stays mounted so its scratch state survives tab switches */}
      <div className={panel === 'simulate' ? 'tab-live' : 'tab-hidden'}>{body.simulate}</div>
      {panel !== 'simulate' && body[panel]}
    </aside>
  );
}

function StatusBar() {
  const zoom = useEditor((s) => s.zoom);
  const g = useEditor((s) => s.graph);
  const sel = useEditor((s) => s.selected.length);
  const types = new Set<SocketType>();
  for (const d of allNodeDefs()) if (!g || d.kinds.includes(g.kind)) for (const s of [...d.inputs, ...d.outputs]) types.add(s.type);
  if (g && g.kind !== 'pipeline') types.add('flow');
  const hints: [string, string][] = [
    ['Space / Shift+A', 'Add'],
    ['Wheel', 'Zoom'],
    ['MMB / Space', 'Pan'],
    ['Drag', 'Select'],
    ['F', 'Frame'],
    ['Del', 'Delete'],
    [`${mod}S`, 'Save'],
  ];
  return (
    <footer className="statusbar">
      <span>{Math.round(zoom * 100)}%</span>
      <span>{g?.nodes.length ?? 0} nodes</span>
      <span>{g?.edges.length ?? 0} links</span>
      <span>{sel} selected</span>
      {g?.kind === 'pipeline' && <PipelineStatus />}
      <span className="grow" />
      <span className="legend">
        {[...types].map((t) => (
          <span key={t}>
            <i style={{ background: SOCKET_COLORS[t] }} />
            {t}
          </span>
        ))}
      </span>
      <span className="hints">
        {hints.map(([k, v]) => (
          <span key={k}>
            <kbd>{k}</kbd> {v}
          </span>
        ))}
      </span>
    </footer>
  );
}

function Toast() {
  const t = useEditor((s) => s.toast);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!t) return;
    setShown(true);
    const h = setTimeout(() => setShown(false), t.kind === 'error' ? 6000 : 2600);
    return () => clearTimeout(h);
  }, [t]);
  if (!t || !shown) return null;
  return <div className={`toast ${t.kind}`}>{t.text}</div>;
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select');
      const m = e.metaKey || e.ctrlKey;
      if (m && e.key.toLowerCase() === 's') {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.();
        void save();
        return;
      }
      if (typing || !m) return;
      const k = e.key.toLowerCase();
      if (k === 'z') (e.preventDefault(), e.shiftKey ? redo() : undo());
      else if (k === 'y') (e.preventDefault(), redo());
      else if (k === 'c') copySelection();
      else if (k === 'v') (e.preventDefault(), void paste());
      else if (k === 'd') (e.preventDefault(), copySelection(), void paste());
      else if (k === 'a') (e.preventDefault(), setState((s) => ({ selected: s.graph?.nodes.map((n) => n.id) ?? [] })));
    };
    window.addEventListener('keydown', onKey);
    const warn = (e: BeforeUnloadEvent) => {
      if (getState().dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', warn);
    };
  }, []);
}

export function App() {
  const ready = useEditor((s) => s.ready);
  const error = useEditor((s) => s.error);
  const derived = useComputeDerived();
  useShortcuts();
  if (!ready) return <div className="boot">loading graphs…</div>;
  if (error) return <div className="boot error">Couldn't load content: {error}. Is this the dev server (npm run dev)?</div>;
  return (
    <DerivedContext.Provider value={derived}>
      <div className="app">
        <TopBar />
        <div className="main">
          <Sidebar />
          <Canvas />
          <RightPanel />
        </div>
        <StatusBar />
        <Toast />
      </div>
    </DerivedContext.Provider>
  );
}
