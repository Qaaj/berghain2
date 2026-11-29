import { useState } from 'react';
import type { GraphKind } from '../graph/types';
import { useDerived } from './derived';
import { createGraph, open, setState, useEditor } from './store';

// Graphs grouped by kind with a + per group, and the registry sections

const GROUPS: { kind: GraphKind; label: string }[] = [
  { kind: 'story', label: 'Story' },
  { kind: 'mission', label: 'Missions' },
  { kind: 'dialogue', label: 'Dialogue' },
  { kind: 'place', label: 'Places' },
  { kind: 'pipeline', label: 'Pipelines' },
];

function NewGraph({ kind, onDone }: { kind: GraphKind; onDone: () => void }) {
  const [id, setId] = useState('');
  const ok = /^[a-z0-9_]+$/.test(id);
  return (
    <div className="new-graph">
      <input
        autoFocus
        className={`inset ${id && !ok ? 'bad' : ''}`}
        placeholder={kind === 'dialogue' ? 'npc id' : kind === 'place' ? 'place id (the scene names it)' : `${kind} id`}
        value={id}
        onChange={(e) => setId(e.target.value)}
        onBlur={onDone}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onDone();
          if (e.key === 'Enter' && ok) {
            void createGraph(kind, id);
            onDone();
          }
        }}
      />
    </div>
  );
}

export function Sidebar() {
  const graphs = useEditor((s) => s.graphs);
  const openKey = useEditor((s) => s.openKey);
  const dirty = useEditor((s) => s.dirty);
  const panel = useEditor((s) => s.panel);
  const section = useEditor((s) => s.registrySection);
  const registry = useEditor((s) => s.registry);
  const d = useDerived();
  const [adding, setAdding] = useState<GraphKind | null>(null);
  const counts = (key: string) => {
    const ps = d.problems.filter((p) => p.graph === key);
    return { e: ps.filter((p) => p.severity === 'error').length, w: ps.filter((p) => p.severity === 'warning').length };
  };

  return (
    <aside className="sidebar">
      {GROUPS.map(({ kind, label }) => {
        const list = Object.values(graphs)
          .filter((g) => g.kind === kind)
          .sort((a, b) => a.id.localeCompare(b.id));
        return (
          <section key={kind}>
            <header>
              <span>{label}</span>
              <button className="icon-btn ghost" title={`New ${kind} graph`} onClick={() => setAdding(kind)}>
                +
              </button>
            </header>
            {list.map((g) => {
              const key = `${g.kind}:${g.id}`;
              const c = counts(key);
              return (
                <button key={key} className={`graph-item ${key === openKey ? 'on' : ''}`} onClick={() => open(key)} title={g.notes}>
                  <span className="g-title">{g.title ?? g.id}</span>
                  <span className="g-id">{g.id}</span>
                  {key === openKey && dirty && <span className="dirty-dot" title="Unsaved changes" />}
                  {c.e > 0 && <span className="badge error">{c.e}</span>}
                  {!c.e && c.w > 0 && <span className="badge warning">{c.w}</span>}
                </button>
              );
            })}
            {!list.length && adding !== kind && <p className="none">none yet</p>}
            {adding === kind && <NewGraph kind={kind} onDone={() => setAdding(null)} />}
          </section>
        );
      })}
      <section>
        <header>
          <span>Registry</span>
        </header>
        {(['items', 'npcs', 'events', 'constants'] as const).map((s) => (
          <button
            key={s}
            className={`graph-item ${panel === 'registry' && section === s ? 'on' : ''}`}
            onClick={() => setState({ panel: 'registry', registrySection: s })}
          >
            <span className="g-title">{s}</span>
            <span className="g-id">{Object.keys(registry[s]).length}</span>
          </button>
        ))}
      </section>
    </aside>
  );
}
