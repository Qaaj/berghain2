import { Handle, Position, useUpdateNodeInternals, type NodeProps, type Node } from '@xyflow/react';
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { SOCKET_COLORS, nodeDef, outputsOf, inputsOf, type ParamDef, type SocketDef } from '../graph/nodes';
import type { Graph, GraphKind, GraphNode } from '../graph/types';
import { useDerived } from './derived';
import { BufferedInput, CommitInput, ExprField, Segmented, TextField, type ExprType } from './fields';
import { PipelinePreview } from './PipelineView';
import { ProviderSelect } from './ProviderSelect';
import { inspectKey, sayKey, SHARED_TEXT } from '../graph/places';
import { edit, getState, setState, textOf, useEditor, writeText } from './store';

// Renders any node from its NodeTypeDef: header, socket rows, inline params. List params become compact rows, each
// with its own output socket (choice:<id>, branch:<id>, exit:<id>), so new node types need no editor changes.

export type FlowNodeData = { node: GraphNode; kind: GraphKind; graphId: string };
export type FlowNode = Node<FlowNodeData, 'graph'>;

const ID_RE = /^[a-z0-9_]+$/;
const EXPR_TYPES = new Set(['condition', 'number-expr', 'effects', 'event']);

// --- Edits ---------------------------------------------------------------------------------------------------------

const nodeIn = (g: Graph, id: string) => g.nodes.find((n) => n.id === id)!;

export function setParam(nodeId: string, name: string, value: unknown) {
  edit((g) => {
    const n = nodeIn(g, nodeId);
    if (value === undefined || value === '') delete n.params[name];
    else n.params[name] = value;
  }, `${nodeId}.${name}`);
}

function setRowField(nodeId: string, list: string, i: number, field: string, value: unknown) {
  edit((g) => {
    const row = (nodeIn(g, nodeId).params[list] as Record<string, unknown>[])[i];
    if (value === undefined) delete row[field];
    else row[field] = value;
  }, `${nodeId}.${list}[${i}].${field}`);
}

// Localisation keys that hang off a node / list row. A place.interact shows its prompt label, a key that several
// interactables share (prompt.<verb>), so it doesn't move when the node is renamed.
function textKeys(kind: GraphKind, graphId: string, nodeId: string, type: string, params?: Record<string, unknown>) {
  if (kind === 'dialogue' && type === 'dialogue.line') return { line: `talk.${graphId}.${nodeId}.line`, row: (id: string) => `talk.${graphId}.${nodeId}.${id}` };
  if (kind === 'mission' && (type === 'machine.step' || type === 'machine.end')) return { line: `missions.${graphId}.${nodeId}`, row: null };
  if (type === 'place.say') {
    const line = sayKey(graphId, { id: nodeId, params: params ?? {} });
    return line.startsWith(SHARED_TEXT) ? { line, row: null, shared: true } : { line, row: null };
  }
  if (type === 'place.inspect') return { line: inspectKey(graphId, nodeId, 'title'), row: (id: string) => inspectKey(graphId, nodeId, `${id}.look`) };
  if (type === 'place.interact' && typeof params?.prompt === 'string' && params.prompt) return { line: params.prompt, row: null, shared: true };
  return null;
}

const LINE_PLACEHOLDER: Record<string, string> = {
  'dialogue.line': 'what the NPC says',
  'place.say': 'what is said ("a|b" picks one, {money} the wallet)',
  'place.inspect': 'close-up title',
  'place.interact': 'prompt label',
};

const DRAFTABLE = new Set(['dialogue.line', 'place.say']);

// Renames keep the text: copy every language's string to the new key (the old one stays until someone prunes it)
function copyText(from: string, to: string) {
  for (const lang of Object.keys(getState().loc)) {
    const v = textOf(from, lang);
    if (v !== undefined && textOf(to, lang) === undefined) void writeText(to, v, lang);
  }
}

function renameRow(node: GraphNode, kind: GraphKind, graphId: string, list: ParamDef, i: number, next: string) {
  const rows = node.params[list.name] as { id: string }[];
  const old = rows[i].id;
  edit((g) => {
    (nodeIn(g, node.id).params[list.name] as { id: string }[])[i].id = next;
    if (list.socketPrefix) {
      for (const e of g.edges) if (e.from[0] === node.id && e.from[1] === `${list.socketPrefix}:${old}`) e.from[1] = `${list.socketPrefix}:${next}`;
    }
  });
  const keys = textKeys(kind, graphId, node.id, node.type);
  if (keys?.row) copyText(keys.row(old), keys.row(next));
}

export function renameNode(node: GraphNode, kind: GraphKind, graphId: string, next: string) {
  edit((g) => {
    nodeIn(g, node.id).id = next;
    for (const e of g.edges) {
      if (e.from[0] === node.id) e.from[0] = next;
      if (e.to[0] === node.id) e.to[0] = next;
    }
    if (g.meta?.broke === node.id) g.meta.broke = next;
  });
  setState((s) => ({ selected: s.selected.map((x) => (x === node.id ? next : x)) }));
  const keys = textKeys(kind, graphId, node.id, node.type, node.params);
  const nextKeys = textKeys(kind, graphId, next, node.type, node.params);
  if (keys && nextKeys && !('shared' in keys)) {
    copyText(keys.line, nextKeys.line);
    if (keys.row && nextKeys.row) for (const c of (node.params.choices as { id: string }[] | undefined) ?? []) copyText(keys.row(c.id), nextKeys.row(c.id));
  }
}

function addRow(node: GraphNode, list: ParamDef) {
  const rows = (node.params[list.name] as { id: string }[] | undefined) ?? [];
  const base = list.name === 'choices' ? 'choice' : list.name === 'exits' ? 'exit' : list.name === 'branches' ? 'branch' : 'item';
  let id = base;
  for (let i = 2; rows.some((r) => r.id === id); i++) id = `${base}${i}`;
  const row: Record<string, unknown> = { id };
  for (const f of list.fields ?? []) if (f.name !== 'id' && f.default !== undefined) row[f.name] = f.default;
  edit((g) => {
    const n = nodeIn(g, node.id);
    n.params[list.name] = [...((n.params[list.name] as unknown[]) ?? []), row];
  });
}

function removeRow(node: GraphNode, list: ParamDef, i: number) {
  const rows = node.params[list.name] as { id: string }[];
  const sock = list.socketPrefix ? `${list.socketPrefix}:${rows[i].id}` : null;
  edit((g) => {
    (nodeIn(g, node.id).params[list.name] as unknown[]).splice(i, 1);
    if (sock) g.edges = g.edges.filter((e) => !(e.from[0] === node.id && e.from[1] === sock));
  });
}

function moveRow(node: GraphNode, list: ParamDef, i: number, d: -1 | 1) {
  edit((g) => {
    const rows = nodeIn(g, node.id).params[list.name] as unknown[];
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
  });
}

// --- Pieces --------------------------------------------------------------------------------------------------------

function Sock({ s, side }: { s: SocketDef; side: 'in' | 'out' }) {
  return (
    <Handle
      type={side === 'in' ? 'target' : 'source'}
      position={side === 'in' ? Position.Left : Position.Right}
      id={s.name}
      className={`sock sock-${s.type}`}
      style={{ ['--c' as string]: SOCKET_COLORS[s.type] }}
    />
  );
}

function ParamField({ p, value, onChange }: { p: ParamDef; value: unknown; onChange: (v: unknown) => void }) {
  const label = p.label ?? p.name;
  if (EXPR_TYPES.has(p.type)) return <ExprField label={label} type={p.type as ExprType} value={(value as string) ?? ''} onChange={(v) => onChange(v || undefined)} />;
  switch (p.type) {
    case 'enum':
      return (
        <div className="field">
          <span className="field-label">{label}</span>
          <Segmented options={p.options ?? []} value={(value as string) ?? (p.default as string)} onChange={onChange} />
        </div>
      );
    case 'number':
      return (
        <div className="field">
          <span className="field-label">{label}</span>
          <BufferedInput
            className="inset num nodrag"
            type="number"
            value={value === undefined ? '' : String(value)}
            placeholder={p.default !== undefined ? String(p.default) : ''}
            onChange={(v) => onChange(v === '' ? undefined : Number(v))}
          />
        </div>
      );
    case 'boolean':
      return (
        <div className="field">
          <span className="field-label">{label}</span>
          <Segmented options={['off', 'on']} value={(value ?? p.default) ? 'on' : 'off'} onChange={(v) => onChange(v === 'on')} />
        </div>
      );
    case 'color':
      return (
        <div className="field">
          <span className="field-label">{label}</span>
          <div className="color-row nodrag">
            <input type="color" value={(value as string) ?? '#000000'} onChange={(e) => onChange(e.target.value)} />
            <BufferedInput className="inset mono" value={(value as string) ?? ''} onChange={(v) => onChange(v || undefined)} />
          </div>
        </div>
      );
    case 'text':
      return (
        <div className="field col">
          <span className="field-label">{label}</span>
          <TextField value={value as string | undefined} onCommit={(v) => onChange(v || undefined)} />
        </div>
      );
    case 'provider':
      return (
        <div className="field">
          <span className="field-label">{label}</span>
          <ProviderSelect capability={p.capability} value={value as string | undefined} onChange={onChange} />
        </div>
      );
    default:
      return (
        <div className="field">
          <span className="field-label">{label}</span>
          <BufferedInput
            className="inset mono nodrag"
            value={(value as string) ?? ''}
            placeholder={p.default !== undefined ? String(p.default) : p.type === 'path' ? 'path/in/repo' : ''}
            onChange={(v) => onChange(v || undefined)}
          />
        </div>
      );
  }
}

function ListParam({ node, p, kind, graphId }: { node: GraphNode; p: ParamDef; kind: GraphKind; graphId: string }) {
  const rows = (node.params[p.name] as Record<string, unknown>[] | undefined) ?? [];
  const keys = textKeys(kind, graphId, node.id, node.type);
  const fields = (p.fields ?? []).filter((f) => f.name !== 'id');
  const lang = useEditor((s) => s.lang);
  useEditor((s) => s.loc); // re-render on text changes
  const linked = useLinkedSockets(node.id);
  const outs = outputsOf(node);
  const noun = p.name === 'branches' ? 'branch' : p.name.replace(/s$/, '');
  // Fields the user just added but hasn't typed into yet (an empty string isn't stored in the graph)
  const [added, setAdded] = useState<Set<string>>(() => new Set());
  return (
    <div className="list">
      {rows.map((row, i) => {
        const id = String(row.id ?? '');
        const sock = p.socketPrefix ? `${p.socketPrefix}:${id}` : null;
        // Optional expression fields stay hidden until they have a value or are added
        const shown = fields.filter((f) => !EXPR_TYPES.has(f.type) || (row[f.name] !== undefined && row[f.name] !== '') || added.has(`${id}.${f.name}`));
        const missing = fields.filter((f) => !shown.includes(f));
        // Several numbers (a hotspot's x, y, w, h) share one line
        const nums = shown.filter((f) => f.type === 'number');
        return (
          <div className={`row ${sock && !linked.has(sock) ? 'unlinked' : ''}`} key={i}>
            <div className="row-head">
              <CommitInput
                className="chip"
                size={Math.max(3, id.length)}
                value={id}
                validate={(v) => (!ID_RE.test(v) ? 'lowercase letters, digits, _' : rows.some((r, j) => j !== i && r.id === v) ? 'id already used' : null)}
                onCommit={(v) => renameRow(node, kind, graphId, p, i, v)}
              />
              {keys?.row ? (
                <TextField
                  className="row-text"
                  multiline={false}
                  value={textOf(keys.row(id), lang)}
                  placeholder={`${noun} text`}
                  onCommit={(v) => void writeText(keys.row!(id), v, lang)}
                />
              ) : (
                <span className="row-spacer" />
              )}
              <RowMenu
                missing={missing}
                onAdd={(f) => setAdded((a) => new Set(a).add(`${id}.${f.name}`))}
                onUp={i > 0 ? () => moveRow(node, p, i, -1) : undefined}
                onDown={i < rows.length - 1 ? () => moveRow(node, p, i, 1) : undefined}
                onRemove={() => removeRow(node, p, i)}
              />
              {sock && <Sock s={outs.find((o) => o.name === sock) ?? { name: sock, type: 'any' }} side="out" />}
            </div>
            {nums.length > 1 && (
              <div className="num-row">
                {nums.map((f) => (
                  <ParamField key={f.name} p={f} value={row[f.name]} onChange={(v) => setRowField(node.id, p.name, i, f.name, v)} />
                ))}
              </div>
            )}
            {shown.filter((f) => nums.length < 2 || !nums.includes(f)).map((f) =>
              EXPR_TYPES.has(f.type) ? (
                <ExprField
                  key={f.name}
                  label={f.label ?? f.name}
                  type={f.type as ExprType}
                  value={String(row[f.name] ?? '')}
                  onChange={(v) => setRowField(node.id, p.name, i, f.name, v || undefined)}
                  onRemove={() => {
                    setAdded((a) => {
                      const n = new Set(a);
                      n.delete(`${id}.${f.name}`);
                      return n;
                    });
                    setRowField(node.id, p.name, i, f.name, undefined);
                  }}
                />
              ) : (
                <ParamField key={f.name} p={f} value={row[f.name]} onChange={(v) => setRowField(node.id, p.name, i, f.name, v)} />
              ),
            )}
          </div>
        );
      })}
      <button className={`add-row nodrag ${rows.length ? 'float' : ''}`} onClick={() => addRow(node, p)} title={`Add a ${noun}`}>
        + {noun}
      </button>
    </div>
  );
}

function RowMenu({
  missing,
  onAdd,
  onUp,
  onDown,
  onRemove,
}: {
  missing: ParamDef[];
  onAdd: (f: ParamDef) => void;
  onUp?: () => void;
  onDown?: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="row-menu nodrag" onMouseLeave={() => setOpen(false)}>
      <button className="icon-btn ghost" title="Row options" onClick={() => setOpen((o) => !o)}>
        ⋯
      </button>
      {open && (
        <div className="pop">
          {missing.map((f) => (
            <button key={f.name} onClick={() => (onAdd(f), setOpen(false))}>
              add {f.label ?? f.name}
            </button>
          ))}
          {onUp && <button onClick={() => (onUp(), setOpen(false))}>move up</button>}
          {onDown && <button onClick={() => (onDown(), setOpen(false))}>move down</button>}
          <button className="danger" onClick={() => (onRemove(), setOpen(false))}>
            remove
          </button>
        </div>
      )}
    </div>
  );
}

function useLinkedSockets(nodeId: string) {
  const edges = useEditor((s) => s.graph?.edges);
  return useMemo(() => new Set((edges ?? []).filter((e) => e.from[0] === nodeId).map((e) => e.from[1])), [edges, nodeId]);
}

// --- Node ----------------------------------------------------------------------------------------------------------

function GraphNodeViewImpl({ data, selected }: NodeProps<FlowNode>) {
  const { node, kind, graphId } = data;
  const def = nodeDef(node.type);
  const d = useDerived();
  const lang = useEditor((s) => s.lang);
  useEditor((s) => s.loc);
  const simHere = useEditor((s) => s.sim.some((m) => m.key === `${kind}:${graphId}` && m.node === node.id));
  const isBroke = useEditor((s) => s.graph?.meta?.broke === node.id);
  const updateInternals = useUpdateNodeInternals();
  const outs = outputsOf(node);
  const ins = inputsOf(node);
  const sockSig = outs.map((s) => s.name).join(',') + '|' + ins.map((s) => s.name).join(',');
  useEffect(() => updateInternals(node.id), [sockSig, node.id, updateInternals]);

  const problems = d.problems.filter((p) => p.graph === `${kind}:${graphId}` && p.node === node.id);
  const errors = problems.filter((p) => p.severity === 'error').length;

  if (!def) {
    return (
      <div className={`gnode unknown ${selected ? 'sel' : ''}`}>
        <div className="gnode-head">
          <span className="dot" style={{ background: '#666' }} />
          <b>{node.id}</b>
          <span className="cat">unknown type</span>
        </div>
        <div className="gnode-body">
          <p className="muted">'{node.type}' isn't registered. Its params are kept as they are.</p>
        </div>
        {ins.map((s) => (
          <Sock key={s.name} s={s} side="in" />
        ))}
      </div>
    );
  }

  const listSockets = new Set(
    def.params.filter((p) => p.type === 'list' && p.socketPrefix).flatMap((p) => ((node.params[p.name] as { id: string }[]) ?? []).map((r) => `${p.socketPrefix}:${r.id}`)),
  );
  const staticOuts = def.outputs;
  const tailOuts = outs.filter((s) => !listSockets.has(s.name) && !staticOuts.some((x) => x.name === s.name));
  const keys = textKeys(kind, graphId, node.id, node.type, node.params);
  // A lone input sits on the header edge instead of taking a row of its own (keeps cards compact)
  const headIn = ins.length === 1 && staticOuts.length === 0 ? ins[0] : null;
  const rowIns = headIn ? [] : ins;
  const rowsCount = Math.max(rowIns.length, staticOuts.length);
  const wide = node.type === 'dialogue.line' || node.type === 'place.say' || node.type === 'pick' || def.params.some((p) => p.type === 'list');

  const sockRow = (i: number): ReactNode => {
    const a = rowIns[i];
    const b = staticOuts[i];
    return (
      <div className="sock-row" key={i}>
        {a && (
          <span className="in-label">
            <Sock s={a} side="in" />
            {a.label ?? a.name}
          </span>
        )}
        <span className="grow" />
        {b && (
          <span className="out-label">
            {b.label ?? b.name}
            <Sock s={b} side="out" />
          </span>
        )}
      </div>
    );
  };

  return (
    <div
      className={`gnode ${wide ? 'wide' : ''} ${selected ? 'sel' : ''} ${simHere ? 'sim' : ''} ${errors ? 'err' : problems.length ? 'warn' : ''}`}
      style={{ ['--accent' as string]: def.color }}
      title={def.doc}
    >
      <div className="gnode-head">
        {headIn && <Sock s={headIn} side="in" />}
        <span className="dot" />
        <b>{def.title}</b>
        <CommitInput
          className="node-id"
          value={node.id}
          validate={(v) => (!ID_RE.test(v) ? 'lowercase letters, digits, _' : getState().graph?.nodes.some((n) => n.id === v) ? 'id already used' : null)}
          onCommit={(v) => renameNode(node, kind, graphId, v)}
        />
        {isBroke && <span className="tag" title="meta.broke: where a choice you can't afford leads">broke</span>}
        {problems.length > 0 && (
          <span className={`badge ${errors ? 'error' : 'warning'}`} title={problems.map((p) => p.message).join('\n')}>
            {problems.length}
          </span>
        )}
        <span className="cat">{def.category}</span>
      </div>
      <div className="gnode-body">
        {Array.from({ length: rowsCount }, (_, i) => sockRow(i))}
        {keys && (
          <div className="line-text" title={'shared' in keys ? `${keys.line}: shared${node.type === 'place.say' ? ' by every say node that points at it' : ' by every interactable with this prompt'}` : keys.line}>
            <TextField
              className="npc-line"
              value={textOf(keys.line, lang)}
              placeholder={LINE_PLACEHOLDER[node.type] ?? 'objective text'}
              onCommit={(v) => void writeText(keys.line, v, lang)}
            />
            {DRAFTABLE.has(node.type) && (
              <button
                className="draft-btn nodrag"
                title="Draft this line and its choices with a text model"
                onClick={() => setState((s) => ({ panel: 'draft', draftReq: { key: `${kind}:${graphId}`, nodes: [node.id], n: (s.draftReq?.n ?? 0) + 1 } }))}
              >
                draft
              </button>
            )}
          </div>
        )}
        {def.params.map((p) =>
          p.type === 'list' ? (
            <ListParam key={p.name} node={node} p={p} kind={kind} graphId={graphId} />
          ) : (
            <ParamField key={p.name} p={p} value={node.params[p.name]} onChange={(v) => setParam(node.id, p.name, v)} />
          ),
        )}
        {tailOuts.map((s) => (
          <div className="sock-row" key={s.name}>
            <span className="grow" />
            <span className="out-label">
              {s.label ?? s.name}
              <Sock s={s} side="out" />
            </span>
          </div>
        ))}
        {kind === 'pipeline' && <PipelinePreview node={node} />}
      </div>
    </div>
  );
}

export const GraphNodeView = memo(GraphNodeViewImpl);
