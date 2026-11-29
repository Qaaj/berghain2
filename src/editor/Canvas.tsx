import {
  Background,
  BackgroundVariant,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type OnConnectStartParams,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SOCKET_COLORS, allNodeDefs, inputsOf, nodeDef, outputsOf, type NodeTypeDef } from '../graph/nodes';
import type { Graph, GraphEdge, GraphNode } from '../graph/types';
import { familyOf } from '../graph/types';
import { GraphNodeView, type FlowNode } from './NodeView';
import { PipelineToolbar } from './PipelineView';
import { edit, getState, resolveConflict, setState, textOf, toast, useEditor, writeText } from './store';

// The node canvas. React Flow draws; the store owns the graph. Positions are committed on drag end, everything else
// (connect, delete, paste, add) goes straight through edit() so it lands on the undo stack.

const nodeTypes = { graph: GraphNodeView };

const edgeId = (e: GraphEdge) => `${e.from[0]}.${e.from[1]}>${e.to[0]}.${e.to[1]}`;

function socketType(g: Graph, node: string, socket: string, side: 'in' | 'out') {
  const n = g.nodes.find((x) => x.id === node);
  if (!n) return undefined;
  return (side === 'out' ? outputsOf(n) : inputsOf(n)).find((s) => s.name === socket);
}

function uniqueId(g: Graph, base: string) {
  const taken = new Set(g.nodes.map((n) => n.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

function newNode(def: NodeTypeDef, g: Graph, pos: [number, number]): GraphNode {
  const params: Record<string, unknown> = {};
  for (const p of def.params) {
    if (p.type === 'list') params[p.name] = [];
    else if (p.default !== undefined) params[p.name] = p.default;
  }
  return { id: uniqueId(g, def.type.split('.').pop()!.replace(/[^a-z0-9_]/g, '_')), type: def.type, pos, params };
}

// --- Clipboard -----------------------------------------------------------------------------------------------------

interface Clip {
  graph: string; // id of the graph copied from (text keys are copied along for dialogue lines)
  kind: Graph['kind'];
  nodes: GraphNode[];
  edges: GraphEdge[];
}
let clipboard: Clip | null = null;

export function copySelection() {
  const s = getState();
  if (!s.graph || !s.selected.length) return;
  const ids = new Set(s.selected);
  clipboard = {
    graph: s.graph.id,
    kind: s.graph.kind,
    nodes: structuredClone(s.graph.nodes.filter((n) => ids.has(n.id))),
    edges: structuredClone(s.graph.edges.filter((e) => ids.has(e.from[0]) && ids.has(e.to[0]))),
  };
  void navigator.clipboard?.writeText(JSON.stringify(clipboard)).catch(() => undefined);
  toast(`Copied ${clipboard.nodes.length} node(s)`);
}

export async function paste(at?: [number, number]) {
  let clip = clipboard;
  try {
    const t = await navigator.clipboard?.readText();
    const parsed = t && (JSON.parse(t) as Clip);
    if (parsed && Array.isArray(parsed.nodes)) clip = parsed;
  } catch {
    // not our JSON on the system clipboard: use the in-memory one
  }
  const s = getState();
  if (!clip || !s.graph) return;
  const g = s.graph;
  const allowed = clip.nodes.filter((n) => nodeDef(n.type)?.kinds.includes(g.kind) ?? true);
  if (!allowed.length) return toast(`Those nodes don't belong in a ${g.kind} graph`, 'error');
  const minX = Math.min(...allowed.map((n) => n.pos[0]));
  const minY = Math.min(...allowed.map((n) => n.pos[1]));
  const off: [number, number] = at ? [at[0] - minX, at[1] - minY] : [40, 40];
  const rename = new Map<string, string>();
  const temp: Graph = structuredClone(g);
  const added: GraphNode[] = [];
  for (const n of allowed) {
    const id = uniqueId(temp, n.id);
    rename.set(n.id, id);
    const copy = { ...structuredClone(n), id, pos: [n.pos[0] + off[0], n.pos[1] + off[1]] as [number, number] };
    temp.nodes.push(copy);
    added.push(copy);
  }
  const edges = clip.edges
    .filter((e) => rename.has(e.from[0]) && rename.has(e.to[0]))
    .map((e) => ({ from: [rename.get(e.from[0])!, e.from[1]] as [string, string], to: [rename.get(e.to[0])!, e.to[1]] as [string, string] }));
  edit((d) => {
    d.nodes.push(...added);
    d.edges.push(...edges);
  });
  setState({ selected: added.map((n) => n.id) });
  // Dialogue text follows its node
  if (clip.kind === 'dialogue' && g.kind === 'dialogue') {
    for (const n of allowed) {
      if (n.type !== 'dialogue.line') continue;
      const to = rename.get(n.id)!;
      const keys = ['line', ...((n.params.choices as { id: string }[] | undefined) ?? []).map((c) => c.id)];
      for (const k of keys) {
        const v = textOf(`talk.${clip.graph}.${n.id}.${k}`);
        if (v !== undefined && (clip.graph !== g.id || to !== n.id)) void writeText(`talk.${g.id}.${to}.${k}`, v);
      }
    }
  }
}

export function deleteSelection() {
  const s = getState();
  if (!s.selected.length) return;
  const ids = new Set(s.selected);
  edit((g) => {
    g.nodes = g.nodes.filter((n) => !ids.has(n.id));
    g.edges = g.edges.filter((e) => !ids.has(e.from[0]) && !ids.has(e.to[0]));
  });
  setState({ selected: [] });
}

let tidyImpl: (() => void) | null = null;
export function tidy() {
  tidyImpl?.();
}

// --- Add menu ------------------------------------------------------------------------------------------------------

function AddMenu({ g, x, y, onPick, onClose }: { g: Graph; x: number; y: number; onPick: (d: NodeTypeDef) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const defs = useMemo(() => {
    const all = allNodeDefs().filter((d) => d.kinds.includes(g.kind));
    const s = q.toLowerCase();
    return all.filter((d) => !s || `${d.title} ${d.type} ${d.category} ${d.doc}`.toLowerCase().includes(s));
  }, [g.kind, q]);
  useEffect(() => setI(0), [q]);
  const left = Math.min(x, window.innerWidth - 300);
  const top = Math.min(y, window.innerHeight - 340);
  return (
    <div className="add-menu" style={{ left, top }} onMouseDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        className="inset"
        placeholder={`Add to ${g.kind}…`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onBlur={onClose}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          if (e.key === 'ArrowDown') (e.preventDefault(), setI((v) => Math.min(v + 1, defs.length - 1)));
          if (e.key === 'ArrowUp') (e.preventDefault(), setI((v) => Math.max(v - 1, 0)));
          if (e.key === 'Enter' && defs[i]) onPick(defs[i]);
        }}
      />
      <ul>
        {defs.map((d, j) => (
          <li
            key={d.type}
            className={j === i ? 'on' : ''}
            onMouseEnter={() => setI(j)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(d);
            }}
          >
            <span className="dot" style={{ background: d.color }} />
            <b>{d.title}</b>
            <span className="muted">{d.type}</span>
            <span className="cat">{d.category}</span>
          </li>
        ))}
        {!defs.length && <li className="muted empty">No node type matches “{q}”</li>}
      </ul>
      {defs[i] && <p className="add-doc">{defs[i].doc}</p>}
    </div>
  );
}

// --- Canvas --------------------------------------------------------------------------------------------------------

function ZoomControls() {
  const rf = useReactFlow();
  return (
    <Panel position="bottom-left" className="zoom-ctl">
      <button title="Zoom out" onClick={() => rf.zoomOut({ duration: 150 })}>
        −
      </button>
      <button title="Fit graph (F)" onClick={() => rf.fitView({ duration: 250, padding: 0.15, maxZoom: 1.2 })}>
        <svg width="14" height="12" viewBox="0 0 14 12" aria-hidden>
          <path d="M1 1v10M13 1v10" stroke="currentColor" strokeWidth="1.4" />
          <rect x="4.5" y="3.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      </button>
      <button title="Zoom in" onClick={() => rf.zoomIn({ duration: 150 })}>
        +
      </button>
    </Panel>
  );
}

function ConflictBanner() {
  const conflicts = useEditor((s) => s.conflicts);
  if (!conflicts.length) return null;
  const fmt = (v: unknown) => (v === undefined ? '(removed)' : JSON.stringify(v));
  return (
    <div className="conflicts">
      <div className="conflicts-head">
        <b>
          {conflicts.length} conflict{conflicts.length > 1 ? 's' : ''} with the file on disk
        </b>
        <span className="muted">Non-conflicting changes from both sides are already merged. Your version is shown until you choose.</span>
      </div>
      {conflicts.map((c, i) => (
        <div className="conflict" key={`${c.node}.${c.field}`}>
          <div className="conflict-row">
            <code>
              {c.node || 'graph'} · {c.field}
            </code>
            <span className="grow" />
            <button onClick={() => resolveConflict(i, false)}>Keep mine</button>
            <button onClick={() => resolveConflict(i, true)}>Take theirs</button>
          </div>
          <div className="mine">
            <span>mine</span> {fmt(c.mine)}
          </div>
          <div className="theirs">
            <span>theirs</span> {fmt(c.theirs)}
          </div>
        </div>
      ))}
    </div>
  );
}

function Flow({ g }: { g: Graph }) {
  const rf = useReactFlow();
  const selected = useEditor((s) => s.selected);
  const focus = useEditor((s) => s.focus);
  const addMenu = useEditor((s) => s.addMenu);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [selEdges, setSelEdges] = useState<Set<string>>(new Set());
  const mouse = useRef({ x: 0, y: 0 });
  const wrap = useRef<HTMLDivElement>(null);
  const pendingConnect = useRef<OnConnectStartParams | null>(null);

  // Store -> React Flow, keeping measured sizes and in-flight drag positions
  useEffect(() => {
    const sel = new Set(selected);
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return g.nodes.map((n) => {
        const o = old.get(n.id);
        return {
          id: n.id,
          type: 'graph' as const,
          position: o?.dragging ? o.position : { x: n.pos[0], y: n.pos[1] },
          data: { node: n, kind: g.kind, graphId: g.id },
          selected: sel.has(n.id),
          measured: o?.measured,
          dragging: o?.dragging,
        };
      });
    });
  }, [g, selected]);

  const edges: Edge[] = useMemo(
    () =>
      g.edges.map((e) => {
        const t = socketType(g, e.from[0], e.from[1], 'out')?.type ?? 'any';
        const id = edgeId(e);
        const on = selEdges.has(id) || selected.includes(e.from[0]) || selected.includes(e.to[0]);
        return {
          id,
          source: e.from[0],
          sourceHandle: e.from[1],
          target: e.to[0],
          targetHandle: e.to[1],
          selected: selEdges.has(id),
          className: on ? 'hot' : undefined,
          style: { stroke: SOCKET_COLORS[t] },
        };
      }),
    [g, selEdges, selected],
  );

  const onNodesChange = useCallback((changes: NodeChange<FlowNode>[]) => {
    setNodes((nds) => {
      const next = applyNodeChanges(changes, nds);
      if (changes.some((c) => c.type === 'select')) {
        const ids = next.filter((n) => n.selected).map((n) => n.id);
        const cur = getState().selected;
        if (ids.length !== cur.length || ids.some((x, i) => x !== cur[i])) queueMicrotask(() => setState({ selected: ids }));
      }
      return next;
    });
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    setSelEdges((cur) => {
      const next = new Set(cur);
      for (const c of changes) if (c.type === 'select') (c.selected ? next.add(c.id) : next.delete(c.id));
      return next;
    });
  }, []);

  const onDragStop = useCallback((_: unknown, __: unknown, moved: FlowNode[]) => {
    const pos = new Map(moved.map((n) => [n.id, [Math.round(n.position.x), Math.round(n.position.y)] as [number, number]]));
    edit((d) => {
      for (const n of d.nodes) if (pos.has(n.id)) n.pos = pos.get(n.id)!;
    });
  }, []);

  const valid = useCallback(
    (c: Connection | Edge) => {
      if (!c.source || !c.target || c.source === c.target) return false;
      const a = socketType(g, c.source, c.sourceHandle ?? '', 'out');
      const b = socketType(g, c.target, c.targetHandle ?? '', 'in');
      return !!a && !!b && (a.type === b.type || a.type === 'any' || b.type === 'any');
    },
    [g],
  );

  const connect = useCallback(
    (c: Connection) => {
      if (!valid(c)) return;
      const from: [string, string] = [c.source, c.sourceHandle ?? ''];
      const to: [string, string] = [c.target, c.targetHandle ?? ''];
      const inp = socketType(g, to[0], to[1], 'in');
      edit((d) => {
        // A flow output leads to one place; a single input takes one edge
        if (familyOf(d.kind) === 'flow') d.edges = d.edges.filter((e) => !(e.from[0] === from[0] && e.from[1] === from[1]));
        if (inp && !inp.multi && inp.type !== 'flow') d.edges = d.edges.filter((e) => !(e.to[0] === to[0] && e.to[1] === to[1]));
        d.edges.push({ from, to });
      });
    },
    [g, valid],
  );

  const onDelete = useCallback(({ nodes: ns, edges: es }: { nodes: FlowNode[]; edges: Edge[] }) => {
    const ids = new Set(ns.map((n) => n.id));
    const eids = new Set(es.map((e) => e.id));
    edit((d) => {
      d.nodes = d.nodes.filter((n) => !ids.has(n.id));
      d.edges = d.edges.filter((e) => !eids.has(edgeId(e)) && !ids.has(e.from[0]) && !ids.has(e.to[0]));
    });
    setSelEdges(new Set());
    setState({ selected: [] });
  }, []);

  // Frame the graph once its nodes have been measured (fitting earlier sees zero-size nodes and zooms way in)
  const initialized = useNodesInitialized();
  const fitted = useRef(false);
  useEffect(() => {
    if (!initialized || fitted.current) return;
    fitted.current = true;
    const f = getState().focus;
    if (f && f.key === `${g.kind}:${g.id}`) return;
    void rf.fitView({ padding: 0.12, maxZoom: 1 });
  }, [initialized, rf, g]);

  // Tidy: push apart nodes that overlap (file positions may predate the editor's card sizes)
  useEffect(() => {
    tidyImpl = () => {
      const size = (id: string) => rf.getInternalNode(id)?.measured ?? { width: 280, height: 160 };
      const cur = getState().graph;
      if (!cur) return;
      const pos = new Map(cur.nodes.map((n) => [n.id, [...n.pos] as [number, number]]));
      // Columns: nodes whose x is within 60px of each other
      const xs = [...new Set(cur.nodes.map((n) => n.pos[0]))].sort((a, b) => a - b);
      const cols: number[][] = [];
      for (const x of xs) {
        const c = cols[cols.length - 1];
        if (c && x - c[0] < 60) c.push(x);
        else cols.push([x]);
      }
      let shift = 0;
      let prevRight = -Infinity;
      for (const c of cols) {
        const members = cur.nodes.filter((n) => c.includes(n.pos[0]));
        const left = Math.min(...members.map((n) => n.pos[0])) + shift;
        if (left < prevRight + 70) shift += prevRight + 70 - left;
        let right = -Infinity;
        let bottom = -Infinity;
        for (const n of [...members].sort((a, b) => a.pos[1] - b.pos[1])) {
          const p = pos.get(n.id)!;
          p[0] += shift;
          if (p[1] < bottom + 28) p[1] = bottom + 28;
          bottom = p[1] + (size(n.id).height ?? 160);
          right = Math.max(right, p[0] + (size(n.id).width ?? 280));
        }
        prevRight = right;
      }
      edit((d) => {
        for (const n of d.nodes) n.pos = pos.get(n.id) ?? n.pos;
      });
      setTimeout(() => void rf.fitView({ padding: 0.12, maxZoom: 1, duration: 250 }), 50);
    };
    return () => {
      tidyImpl = null;
    };
  }, [rf]);

  // Focus requests (Problems / Refs / simulator clicks)
  useEffect(() => {
    if (!focus || focus.key !== `${g.kind}:${g.id}`) return;
    const n = g.nodes.find((x) => x.id === focus.node);
    if (!n) return;
    const t = setTimeout(() => {
      const internal = rf.getInternalNode(n.id);
      const w = internal?.measured.width ?? 300;
      const h = internal?.measured.height ?? 200;
      void rf.setCenter(n.pos[0] + w / 2, n.pos[1] + Math.min(h / 2, 200), { zoom: Math.max(rf.getZoom(), 0.9), duration: 300 });
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);

  const openAdd = (x: number, y: number) => setState((s) => ({ addMenu: { x, y, n: (s.addMenu?.n ?? 0) + 1 } }));

  const pick = (d: NodeTypeDef) => {
    const m = getState().addMenu;
    if (!m) return;
    const p = rf.screenToFlowPosition({ x: m.x, y: m.y });
    const n = newNode(d, g, [Math.round(p.x), Math.round(p.y)]);
    const pc = pendingConnect.current;
    edit((dr) => {
      dr.nodes.push(n);
      // Dropped a dangling connection on empty canvas: wire the new node in
      if (pc?.nodeId && pc.handleId) {
        const ins = inputsOf(n);
        const outs = outputsOf(n);
        if (pc.handleType === 'source' && ins[0]) {
          dr.edges = dr.edges.filter((e) => !(familyOf(dr.kind) === 'flow' && e.from[0] === pc.nodeId && e.from[1] === pc.handleId));
          dr.edges.push({ from: [pc.nodeId, pc.handleId], to: [n.id, ins[0].name] });
        } else if (pc.handleType === 'target' && outs[0]) dr.edges.push({ from: [n.id, outs[0].name], to: [pc.nodeId, pc.handleId] });
      }
    });
    pendingConnect.current = null;
    setState({ addMenu: null, selected: [n.id] });
  };

  // Space taps open the add menu; Space held while dragging pans (React Flow's pan key)
  useEffect(() => {
    let downAt = 0;
    let moved = false;
    const typing = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      return t.closest('input, textarea, select, [contenteditable]') !== null;
    };
    const down = (e: KeyboardEvent) => {
      if (typing(e)) return;
      if (e.code === 'Space' && !e.repeat) {
        downAt = performance.now();
        moved = false;
      }
      if (e.key.toLowerCase() === 'a' && e.shiftKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        openAdd(mouse.current.x, mouse.current.y);
      }
      if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        const sel = getState().selected;
        void rf.fitView({ duration: 250, padding: 0.2, nodes: sel.length ? sel.map((id) => ({ id })) : undefined, maxZoom: 1.2 });
      }
    };
    const up = (e: KeyboardEvent) => {
      if (typing(e) || e.code !== 'Space') return;
      if (!moved && performance.now() - downAt < 300) openAdd(mouse.current.x, mouse.current.y);
    };
    const move = (e: PointerEvent) => {
      if (Math.abs(e.clientX - mouse.current.x) + Math.abs(e.clientY - mouse.current.y) > 2 && downAt && e.buttons) moved = true;
      mouse.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('pointermove', move);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('pointermove', move);
    };
  }, [rf]);

  return (
    <div className="canvas" ref={wrap}>
      <ConflictBanner />
      <ReactFlow<FlowNode, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={onDragStop}
        onConnect={connect}
        onConnectStart={(_, p) => (pendingConnect.current = p)}
        onConnectEnd={(e, st) => {
          if (st.isValid || !pendingConnect.current) return;
          const ev = 'changedTouches' in e ? e.changedTouches[0] : e;
          if ((e.target as HTMLElement).classList.contains('react-flow__pane')) openAdd(ev.clientX, ev.clientY);
          else pendingConnect.current = null;
        }}
        isValidConnection={valid}
        onDelete={onDelete}
        onPaneClick={() => setSelEdges(new Set())}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).classList.contains('react-flow__pane')) openAdd(e.clientX, e.clientY);
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          openAdd(e.clientX, e.clientY);
        }}
        onMove={(_, v) => setState({ zoom: v.zoom })}
        onInit={(inst) => setState({ zoom: inst.getZoom() })}
        deleteKeyCode={['Delete', 'Backspace']}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        selectionKeyCode={null}
        selectionOnDrag
        panOnDrag={[1]}
        panActivationKeyCode="Space"
        zoomOnDoubleClick={false}
        minZoom={0.15}
        maxZoom={2}
        attributionPosition="bottom-right"
        defaultEdgeOptions={{ type: 'default' }}
        connectionLineStyle={{ stroke: '#c9b8f0', strokeWidth: 2 }}
        colorMode="dark"
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.1} color="#2b2b30" />
        <ZoomControls />
        {g.kind === 'pipeline' && <PipelineToolbar />}
      </ReactFlow>
      {addMenu && (
        <AddMenu
          key={addMenu.n}
          g={g}
          x={addMenu.x}
          y={addMenu.y}
          onPick={pick}
          onClose={() => {
            pendingConnect.current = null;
            setState({ addMenu: null });
          }}
        />
      )}
    </div>
  );
}

export function Canvas() {
  const g = useEditor((s) => s.graph);
  const key = useEditor((s) => s.openKey);
  if (!g) {
    return (
      <div className="canvas empty-canvas">
        <p>Pick a graph on the left, or make a new one with +.</p>
      </div>
    );
  }
  return (
    // A provider per graph: React Flow's store would otherwise keep the previous graph's measured nodes
    <ReactFlowProvider key={key}>
      <Flow g={g} />
    </ReactFlowProvider>
  );
}
