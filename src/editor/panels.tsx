import { useEffect, useMemo, useState } from 'react';
import type { Effect } from '../graph/expr';
import { clockText } from '../graph/night';
import { fillVars, inspectKey, sayKey, variants } from '../graph/places';
import { FlowRuntime, type OfferedChoice } from '../graph/runtime';
import type { DialogueChoice, FlowState, Graph, InspectSpot, PlaceStep, Registry } from '../graph/types';
import { api, type DraftResult } from './api';
import { useDerived, type Use } from './derived';
import { useProviders } from './ProviderSelect';
import { focusNode, getState, saveRegistry, setState, textOf, toast, useEditor, writeText } from './store';

// Right-hand panels: Problems, Refs, Simulate, Draft, Registry.

const short = (key: string) => key.replace(/^(\w+):/, '$1 · ');

function Where({ graphKey, node, extra }: { graphKey: string; node?: string; extra?: string }) {
  return (
    <button className="where" onClick={() => node && focusNode(graphKey, node)} disabled={!node}>
      <span className="muted">{short(graphKey)}</span>
      {node && <b>{node}</b>}
      {extra && <span className="muted">{extra}</span>}
    </button>
  );
}

// --- Problems ------------------------------------------------------------------------------------------------------

export function ProblemsPanel() {
  const d = useDerived();
  const openKey = useEditor((s) => s.openKey);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const list = d.problems
    .filter((p) => !onlyOpen || p.graph === openKey)
    .sort((a, b) => (a.severity === b.severity ? (a.graph === openKey ? -1 : 0) - (b.graph === openKey ? -1 : 0) : a.severity === 'error' ? -1 : 1));
  return (
    <div className="panel-body">
      <div className="panel-tools">
        <label className="check">
          <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> this graph only
        </label>
      </div>
      {!list.length && <p className="empty">No problems. Every graph checks out against the registry and the text.</p>}
      <ul className="problems">
        {list.map((p, i) => (
          <li key={i} className={p.severity} onClick={() => p.node && focusNode(p.graph, p.node)} title={p.node ? 'Jump to node' : undefined}>
            <span className={`sev ${p.severity}`} />
            <div>
              <div className="msg">{p.message}</div>
              <div className="loc">
                {short(p.graph)}
                {p.node && <b> {p.node}</b>}
                {p.field && <span> · {p.field}</span>}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// --- Refs ----------------------------------------------------------------------------------------------------------

const VERB: Record<string, [string, string]> = {
  flag: ['set by', 'read by'],
  event: ['emitted by', 'waited on by'],
  mission: ['started by', 'checked by'],
  item: ['given / taken by', 'checked by'],
  const: ['', 'used by'],
  step: ['', 'checked by'],
  key: ['', 'shown by'],
};

function RefGroup({ kind, id, uses }: { kind: string; id: string; uses: Use[] }) {
  const d = useDerived();
  const [w, r] = VERB[kind] ?? ['written by', 'read by'];
  const writes = uses.filter((u) => u.write);
  const reads = uses.filter((u) => !u.write);
  const missionGraph = kind === 'mission' ? d.graphs.find((g) => (g.kind === 'mission' || g.kind === 'story') && g.id === id) : undefined;
  const inRegistry =
    (kind === 'event' && id in d.ctx.registry.events) || (kind === 'item' && id in d.ctx.registry.items) || (kind === 'const' && id in d.ctx.registry.constants);
  return (
    <div className="ref">
      <div className="ref-head">
        <span className={`kind k-${kind}`}>{kind}</span>
        <b>{id}</b>
        {inRegistry && <span className="muted">registry</span>}
        {missionGraph && (
          <button className="link" onClick={() => focusNode(`${missionGraph.kind}:${missionGraph.id}`, missionGraph.nodes[0]?.id ?? '')}>
            open graph
          </button>
        )}
      </div>
      {w && (
        <div className="ref-list">
          <span className="ref-verb">{w}</span>
          {writes.length ? (
            writes.map((u, i) => <Where key={i} graphKey={u.key} node={u.node} extra={`${u.fn}()`} />)
          ) : (
            <span className={kind === 'flag' || (kind === 'event' && !inRegistry) ? 'warn-text' : 'muted'}>{kind === 'event' && inRegistry ? 'the game' : 'nothing'}</span>
          )}
        </div>
      )}
      <div className="ref-list">
        <span className="ref-verb">{r}</span>
        {reads.length ? reads.map((u, i) => <Where key={i} graphKey={u.key} node={u.node} extra={u.fn === 'on' ? 'on' : `${u.fn}()`} />) : <span className="muted">nothing</span>}
      </div>
    </div>
  );
}

export function RefsPanel() {
  const d = useDerived();
  const openKey = useEditor((s) => s.openKey);
  const g = useEditor((s) => s.graph);
  const selected = useEditor((s) => s.selected);
  const ids = useMemo(() => {
    const out = new Map<string, { kind: string; id: string }>();
    const sel = new Set(selected);
    for (const u of d.uses) if (u.key === openKey && sel.has(u.node) && u.kind !== 'size') out.set(`${u.kind}:${u.id}`, { kind: u.kind, id: u.id });
    // A mission graph: who starts it and who checks its state; a step: who checks at(mission, step)
    if (g && (g.kind === 'mission' || g.kind === 'story')) {
      out.set(`mission:${g.id}`, { kind: 'mission', id: g.id });
      for (const s of selected) if (d.uses.some((u) => u.kind === 'step' && u.id === s && u.mission === g.id)) out.set(`step:${s}`, { kind: 'step', id: s });
    }
    return [...out.values()];
  }, [d, openKey, selected, g]);
  return (
    <div className="panel-body">
      {!selected.length && <p className="empty">Select a node to see where the flags, events, items and missions it mentions are set and read.</p>}
      {selected.length > 0 && !ids.length && <p className="empty">The selected node doesn't mention any ids.</p>}
      {ids.map(({ kind, id }) => (
        <RefGroup key={`${kind}:${id}`} kind={kind} id={id} uses={(d.byId.get(`${kind}:${id}`) ?? []).filter((u) => kind !== 'step' || u.mission === g?.id)} />
      ))}
    </div>
  );
}

// --- Simulate ------------------------------------------------------------------------------------------------------

const blank = (): FlowState => ({ inventory: [], flags: [], money: 0, chapter: 0, time: 0, missions: {} });

interface LogEntry {
  text: string;
  kind: 'effect' | 'event' | 'say' | 'pick' | 'error' | 'info';
}

function fmtEffect(e: Effect) {
  if ('id' in e) return `${e.fn}(${e.id})`;
  if ('n' in e) return `${e.fn}(${e.n})`;
  return `message(${e.key}, ${e.size})`;
}

const euros = (c: number) => `${(c / 100).toFixed(2)} €`;

export function SimulatePanel() {
  const d = useDerived();
  const registry = useEditor((s) => s.registry);
  const lang = useEditor((s) => s.lang);
  useEditor((s) => s.loc);
  const [st, setSt] = useState<FlowState>(blank);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [talk, setTalk] = useState<{ npc: string; node: string | null; choices: OfferedChoice[] } | null>(null);
  const npcs = d.graphs.filter((g) => g.kind === 'dialogue').map((g) => g.id);
  const [npc, setNpc] = useState('');
  const [event, setEvent] = useState('');
  const [newItem, setNewItem] = useState('');
  const [newFlag, setNewFlag] = useState('');
  const npcSel = npc || npcs[0] || '';
  const eventSel = event || d.vocab.event[0] || '';
  const places = d.graphs.filter((g) => g.kind === 'place');
  const [place, setPlace] = useState('');
  const [target, setTarget] = useState('');
  const [here, setHere] = useState('');
  // The open place graph unless another one is picked
  const openKey = useEditor((s) => s.openKey);
  const openPlace = openKey?.startsWith('place:') ? openKey.slice(6) : '';
  const placeSel = place && places.some((g) => g.id === place) ? place : openPlace || (places[0]?.id ?? '');
  const placeGraph = places.find((g) => g.id === placeSel);
  const targets = (placeGraph?.nodes ?? []).filter((n) => n.type === 'place.interact').map((n) => String(n.params.target ?? '')).filter(Boolean);
  const targetSel = targets.includes(target) ? target : (targets[0] ?? '');
  const hereTags = here.split(',').map((s) => s.trim()).filter(Boolean);
  const [closeup, setCloseup] = useState<{ place: string; node: string; spots: InspectSpot[] } | null>(null);

  // Mark where the simulation is on the canvas
  useEffect(() => {
    const marks = Object.entries(st.missions)
      .filter(([, at]) => at !== 'done' && at !== 'failed')
      .map(([id, at]) => {
        const g = d.graphs.find((x) => (x.kind === 'mission' || x.kind === 'story') && x.id === id);
        return { key: g ? `${g.kind}:${g.id}` : '', node: at };
      });
    if (talk?.node) marks.push({ key: `dialogue:${talk.npc}`, node: talk.node });
    if (closeup) marks.push({ key: `place:${closeup.place}`, node: closeup.node });
    setState({ sim: marks });
  }, [st, talk, closeup, d.graphs]);
  useEffect(() => () => setState({ sim: [] }), []);

  // Run one action on a fresh runtime over the current graphs (edits apply immediately) and a copy of the state
  const run = (fn: (rt: FlowRuntime, out: LogEntry[]) => void) => {
    const next = structuredClone(st);
    const out: LogEntry[] = [];
    const before = { ...next.missions };
    const rt = new FlowRuntime(d.graphs as Graph[], registry as Registry, next, {
      effect: (e, source) => out.push({ text: `${short(source)}  ${fmtEffect(e)}${e.fn === 'message' ? `  “${textOf(e.key, lang) ?? '?'}”` : ''}`, kind: e.fn === 'emit' ? 'event' : 'effect' }),
    });
    try {
      fn(rt, out);
    } catch (e) {
      out.push({ text: e instanceof Error ? e.message : String(e), kind: 'error' });
    }
    for (const [id, at] of Object.entries(next.missions)) if (before[id] !== at) out.push({ text: `${id}: ${before[id] ?? '—'} → ${at}`, kind: 'info' });
    setSt(next);
    setLog((l) => [...l, ...out].slice(-300));
    return rt;
  };

  const say = (n: string, node: string) => textOf(`talk.${n}.${node}.line`, lang)?.split('|')[0] ?? `(no text for ${node})`;

  const startTalk = () => {
    let res: { node: string | null; choices: OfferedChoice[] } = { node: null, choices: [] };
    run((rt, out) => {
      const node = rt.startNode(npcSel);
      out.push({ text: `${npcSel}: “${say(npcSel, node)}”`, kind: 'say' });
      res = { node, choices: rt.choices(npcSel, node) };
    });
    setTalk({ npc: npcSel, ...res });
    if (res.node) focusIfOpen(`dialogue:${npcSel}`, res.node);
  };

  const choose = (c: OfferedChoice) => {
    if (!talk?.node) return;
    let res: { node: string | null; choices: OfferedChoice[] } = { node: null, choices: [] };
    run((rt, out) => {
      out.push({ text: `you: “${textOf(`talk.${talk.npc}.${talk.node}.${c.id}`, lang) ?? c.id}”`, kind: 'pick' });
      const r = rt.pick(talk.npc, talk.node!, c.id);
      if (r.broke) out.push({ text: `can't afford ${euros(c.price)}: goes to ${r.next ?? 'the end'}`, kind: 'info' });
      if (r.next) {
        out.push({ text: `${talk.npc}: “${say(talk.npc, r.next)}”`, kind: 'say' });
        res = { node: r.next, choices: rt.choices(talk.npc, r.next) };
      } else out.push({ text: 'conversation over', kind: 'info' });
    });
    setTalk({ npc: talk.npc, ...res });
    if (res.node) focusIfOpen(`dialogue:${talk.npc}`, res.node);
  };

  // What a place script plays, as log lines: every say with its first variant filled in
  const play = (p: string, steps: PlaceStep[] | null, rt: FlowRuntime, out: LogEntry[]) => {
    setCloseup(null);
    if (!steps) return out.push({ text: `${p} has no interact for ${targetSel}`, kind: 'error' });
    if (!steps.length) out.push({ text: 'nothing to play', kind: 'info' });
    for (const s of steps) {
      if (s.kind === 'say') {
        const all = variants(textOf(s.key, lang) ?? `(no text for ${s.key})`);
        out.push({ text: `${s.speaker}: “${fillVars(all[0], s.vars)}”${all.length > 1 ? `  (+${all.length - 1})` : ''}${s.ms ? `  ${s.ms}ms` : ''}`, kind: 'say' });
      } else if (s.kind === 'talk') {
        out.push({ text: `opens the conversation with ${s.npc}`, kind: 'info' });
      } else {
        out.push({ text: `opens the close-up ${s.node} (inspect_${s.art})`, kind: 'info' });
        setCloseup({ place: p, node: s.node, spots: rt.inspectSpots(p, s.node, hereTags) });
      }
    }
    const last = steps[steps.length - 1];
    if (last) focusIfOpen(`place:${p}`, last.node);
  };

  const pickSpot = (spot: InspectSpot) => {
    if (!closeup) return;
    run((rt, out) => {
      rt.inspectUse(closeup.place, closeup.node, spot.id, hereTags);
      const said = textOf(inspectKey(closeup.place, closeup.node, `${spot.id}.${spot.item ? 'take' : 'use'}`), lang);
      out.push({ text: `${spot.id}: “${said ?? 'Nothing useful.'}”`, kind: 'say' });
      setCloseup({ ...closeup, spots: rt.inspectSpots(closeup.place, closeup.node, hereTags).filter((s) => !(spot.item && s.id === spot.id)) });
    });
  };

  const focusIfOpen = (key: string, node: string) => {
    if (getState().openKey === key) focusNode(key, node);
  };

  const steps = (id: string) => d.steps[id] ?? [];

  return (
    <div className="panel-body sim">
      <div className="sim-actions">
        <button
          className="primary"
          onClick={() =>
            run((rt, out) => {
              out.push({ text: 'boot: autostart machines', kind: 'info' });
              rt.boot();
            })
          }
        >
          Boot
        </button>
        <button
          onClick={() => {
            setSt(blank());
            setTalk(null);
            setCloseup(null);
            setLog([]);
          }}
        >
          Reset
        </button>
        <button title="Re-check condition-only exits after editing the state by hand" onClick={() => run((rt) => rt.changed())}>
          Re-check
        </button>
      </div>

      <section className="sim-state">
        <div className="kv">
          <label>money</label>
          <input className="inset num" type="number" value={st.money} onChange={(e) => setSt({ ...st, money: Number(e.target.value) || 0 })} />
          <span className="muted">{euros(st.money)}</span>
        </div>
        <div className="kv">
          <label>chapter</label>
          <input className="inset num" type="number" value={st.chapter} onChange={(e) => setSt({ ...st, chapter: Number(e.target.value) || 0 })} />
        </div>
        <div className="kv">
          <label>time</label>
          <input className="inset num" type="number" value={st.time} onChange={(e) => setSt({ ...st, time: Number(e.target.value) || 0 })} />
          <span className="muted">{clockText(st.time)}</span>
        </div>
        <div className="kv wrap">
          <label>inventory</label>
          <div className="chips">
            {st.inventory.map((it, i) => (
              <span className="chip-x" key={i}>
                {it}
                <button onClick={() => setSt({ ...st, inventory: st.inventory.filter((_, j) => j !== i) })}>×</button>
              </span>
            ))}
            <select
              className="inset"
              value={newItem}
              onChange={(e) => {
                if (e.target.value) setSt({ ...st, inventory: [...st.inventory, e.target.value] });
                setNewItem('');
              }}
            >
              <option value="">+ item</option>
              {d.vocab.item.map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="kv wrap">
          <label>flags</label>
          <div className="chips">
            {st.flags.map((f) => (
              <span className="chip-x" key={f}>
                {f}
                <button onClick={() => setSt({ ...st, flags: st.flags.filter((x) => x !== f) })}>×</button>
              </span>
            ))}
            <input
              className="inset"
              list="sim-flags"
              placeholder="+ flag"
              value={newFlag}
              onChange={(e) => setNewFlag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newFlag.trim()) {
                  if (!st.flags.includes(newFlag.trim())) setSt({ ...st, flags: [...st.flags, newFlag.trim()] });
                  setNewFlag('');
                }
              }}
            />
            <datalist id="sim-flags">
              {d.vocab.flag.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
          </div>
        </div>
        <div className="machines">
          {d.vocab.mission.map((id) => {
            const at = st.missions[id];
            return (
              <div className={`machine ${at === undefined ? 'idle' : at === 'done' ? 'done' : at === 'failed' ? 'failed' : 'running'}`} key={id}>
                <span className="m-dot" />
                <b>{id}</b>
                <select
                  className="inset"
                  value={at ?? ''}
                  onChange={(e) => {
                    const missions = { ...st.missions };
                    if (e.target.value) missions[id] = e.target.value;
                    else delete missions[id];
                    setSt({ ...st, missions });
                  }}
                >
                  <option value="">not started</option>
                  {steps(id).map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                  <option value="done">done</option>
                  <option value="failed">failed</option>
                </select>
              </div>
            );
          })}
        </div>
      </section>

      <section className="sim-row">
        <select className="inset" value={eventSel} onChange={(e) => setEvent(e.target.value)}>
          {d.vocab.event.map((e) => (
            <option key={e}>{e}</option>
          ))}
        </select>
        <button
          onClick={() =>
            run((rt, out) => {
              out.push({ text: `emit ${eventSel}`, kind: 'event' });
              rt.emit(eventSel);
            })
          }
          disabled={!eventSel}
        >
          Emit event
        </button>
      </section>

      <section className="sim-row">
        <select className="inset" value={placeSel} onChange={(e) => setPlace(e.target.value)} title="Place">
          {places.map((g) => (
            <option key={g.id}>{g.id}</option>
          ))}
        </select>
        <input
          className="inset"
          list="sim-here"
          placeholder="here tags"
          title="What the scene passes to here(), comma separated (e.g. fhain, arriving)"
          value={here}
          onChange={(e) => setHere(e.target.value)}
        />
        <datalist id="sim-here">
          {d.vocab.here.map((h) => (
            <option key={h} value={h} />
          ))}
        </datalist>
        <button
          disabled={!placeSel}
          onClick={() =>
            run((rt, out) => {
              out.push({ text: `enter ${placeSel}${hereTags.length ? `: ${hereTags.join(', ')}` : ''}`, kind: 'info' });
              play(placeSel, rt.enter(placeSel, hereTags), rt, out);
            })
          }
        >
          Enter
        </button>
      </section>
      <section className="sim-row">
        <select className="inset" value={targetSel} onChange={(e) => setTarget(e.target.value)} title="Interactable">
          {targets.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <button
          disabled={!targetSel}
          onClick={() =>
            run((rt, out) => {
              out.push({ text: `interact ${placeSel} ${targetSel}`, kind: 'info' });
              play(placeSel, rt.interact(placeSel, targetSel, hereTags), rt, out);
            })
          }
        >
          Interact
        </button>
      </section>

      {closeup && (
        <section className="talk">
          <div className="talk-line">
            <span className="muted">close-up</span> {textOf(inspectKey(closeup.place, closeup.node, 'title'), lang) ?? closeup.node}
          </div>
          {closeup.spots.map((s) => (
            <button key={s.id} className="talk-choice" onClick={() => pickSpot(s)} title={textOf(inspectKey(closeup.place, closeup.node, `${s.id}.look`), lang)}>
              <span>{s.id}</span>
              {s.item && <span className="pays">take {s.item}</span>}
            </button>
          ))}
          <button className="talk-choice end" onClick={() => setCloseup(null)}>
            (close)
          </button>
        </section>
      )}

      <section className="sim-row">
        <select className="inset" value={npcSel} onChange={(e) => setNpc(e.target.value)}>
          {npcs.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        <button onClick={startTalk} disabled={!npcSel}>
          Talk
        </button>
      </section>

      {talk && (
        <section className="talk">
          {talk.node ? (
            <>
              <div className="talk-line">
                <span className="muted">{talk.npc}</span> {say(talk.npc, talk.node)}
              </div>
              {talk.choices.map((c) => (
                <button key={c.id} className={`talk-choice ${c.affordable ? '' : 'broke'}`} onClick={() => choose(c)}>
                  <span>{textOf(`talk.${talk.npc}.${talk.node}.${c.id}`, lang) ?? c.id}</span>
                  {c.price > 0 && <span className="price">−{euros(c.price)}</span>}
                  {c.pays > 0 && <span className="pays">+{euros(c.pays)}</span>}
                </button>
              ))}
              {!talk.choices.length && (
                <button className="talk-choice end" onClick={() => setTalk(null)}>
                  (end of conversation)
                </button>
              )}
            </>
          ) : (
            <div className="muted">Conversation over.</div>
          )}
        </section>
      )}

      <section className="log">
        {log
          .slice()
          .reverse()
          .map((l, i) => (
            <div key={i} className={`log-${l.kind}`}>
              {l.text}
            </div>
          ))}
        {!log.length && <p className="empty">Boot starts the story. Then talk to an NPC, enter a place or use an interactable, or emit an event, and watch effects and mission steps here.</p>}
      </section>
    </div>
  );
}

// --- Draft ---------------------------------------------------------------------------------------------------------

// Word-level diff for showing a draft against the current text
function diffWords(a: string, b: string): { t: string; op: '=' | '-' | '+' }[] {
  const A = a.split(/(\s+)/);
  const B = b.split(/(\s+)/);
  const m = A.length;
  const n = B.length;
  const L = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: { t: string; op: '=' | '-' | '+' }[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (A[i] === B[j]) out.push({ t: A[i++], op: '=' }), j++;
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: A[i++], op: '-' });
    else out.push({ t: B[j++], op: '+' });
  }
  while (i < m) out.push({ t: A[i++], op: '-' });
  while (j < n) out.push({ t: B[j++], op: '+' });
  return out;
}

function Diff({ before, after }: { before: string | undefined; after: string }) {
  if (before === after) return <span className="diff same">{after}</span>;
  return (
    <span className="diff">
      {diffWords(before ?? '', after).map((p, i) => (
        <span key={i} className={p.op === '-' ? 'del' : p.op === '+' ? 'ins' : ''}>
          {p.t}
        </span>
      ))}
    </span>
  );
}

export function DraftPanel() {
  const req = useEditor((s) => s.draftReq);
  const lang = useEditor((s) => s.lang);
  useEditor((s) => s.loc);
  const providers = useProviders('text');
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<DraftResult | null>(null);
  const available = (providers ?? []).filter((p) => p.available);
  const prov = available.find((p) => p.id === provider) ?? available[0];
  const models = prov?.models.text ?? [];

  const roll = async () => {
    const s = getState();
    if (!req || !s.graph) return;
    setBusy(true);
    try {
      setRes(await api.draft({ key: req.key, nodes: req.nodes, graph: s.graph, provider: prov?.id, model: model || undefined, lang, instruction: instruction || undefined }));
    } catch (e) {
      setRes({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    setRes(null);
    if (req && providers) void roll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req?.n, providers]);

  const graphId = req?.key.split(':')[1] ?? '';
  const g = useEditor((s) => s.graph);
  // A dialogue line's text, or a place's say bubble
  const lineKey = (node: string) => (g?.nodes.find((n) => n.id === node)?.type === 'place.say' ? sayKey(graphId, g!.nodes.find((n) => n.id === node)!) : `talk.${graphId}.${node}.line`);
  const accept = async (node: string) => {
    const dr = res?.drafts?.[node];
    if (!dr) return;
    await writeText(lineKey(node), dr.line, lang);
    for (const [c, t] of Object.entries(dr.choices)) await writeText(`talk.${graphId}.${node}.${c}`, t, lang);
    setRes((r) => {
      if (!r?.drafts) return r;
      const drafts = { ...r.drafts };
      delete drafts[node];
      return { ...r, drafts };
    });
    toast(`Wrote ${node} (${lang})`);
  };

  if (!req) return <p className="empty panel-body">Press draft on a dialogue line or a place's say node (or select several and use Edit → Draft selection) to have a text model write it.</p>;

  return (
    <div className="panel-body draft">
      <div className="draft-tools">
        <select className="inset" value={prov?.id ?? ''} onChange={(e) => setProvider(e.target.value)} disabled={!available.length}>
          {!available.length && <option value="">no provider</option>}
          {available.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <select className="inset" value={model} onChange={(e) => setModel(e.target.value)} disabled={!models.length}>
          <option value="">{models[0] ? `${models[0]} (default)` : 'default model'}</option>
          {models.slice(1).map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </div>
      <input className="inset" placeholder="Direction (optional): shorter, more tired, …" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
      <div className="draft-tools">
        <span className="muted">
          {req.nodes.length} line{req.nodes.length > 1 ? 's' : ''} · {req.key} · {lang}
        </span>
        <span className="grow" />
        <button onClick={() => void roll()} disabled={busy}>
          {busy ? 'Drafting…' : 'Re-roll'}
        </button>
        {res?.drafts && Object.keys(res.drafts).length > 1 && (
          <button className="primary" onClick={() => Object.keys(res.drafts!).forEach((n) => void accept(n))}>
            Accept all
          </button>
        )}
      </div>
      {res?.error && (
        <div className="notice error">
          <b>Can't draft yet.</b> {res.error}
          {res.hint && <p>{res.hint}</p>}
        </div>
      )}
      {res?.drafts &&
        Object.entries(res.drafts).map(([node, dr]) => {
          const n = g?.nodes.find((x) => x.id === node);
          const choices = (n?.params.choices as DialogueChoice[] | undefined) ?? [];
          return (
            <div className="draft-node" key={node}>
              <div className="draft-head">
                <b>{node}</b>
                <span className="grow" />
                <button className="primary" onClick={() => void accept(node)}>
                  Accept
                </button>
              </div>
              <div className="draft-line">
                <Diff before={textOf(lineKey(node), lang)} after={dr.line} />
              </div>
              {choices.map((c) =>
                dr.choices[c.id] !== undefined ? (
                  <div className="draft-choice" key={c.id}>
                    <code>{c.id}</code>
                    <Diff before={textOf(`talk.${graphId}.${node}.${c.id}`, lang)} after={dr.choices[c.id]} />
                  </div>
                ) : null,
              )}
            </div>
          );
        })}
      {res?.errors &&
        Object.entries(res.errors).map(([n, e]) => (
          <div className="notice error" key={n}>
            {n}: {e}
          </div>
        ))}
      {res?.model && <p className="muted small">via {res.provider} · {res.model}</p>}
    </div>
  );
}

// --- Registry ------------------------------------------------------------------------------------------------------

export function RegistryPanel() {
  const registry = useEditor((s) => s.registry);
  const section = useEditor((s) => s.registrySection);
  const [r, setR] = useState<Registry>(registry);
  const [newId, setNewId] = useState('');
  useEffect(() => setR(registry), [registry]);
  const dirty = JSON.stringify(r) !== JSON.stringify(registry);
  const sections = ['items', 'npcs', 'events', 'constants'] as const;

  const setEntry = (id: string, v: unknown) => setR({ ...r, [section]: { ...r[section], [id]: v } });
  const remove = (id: string) => {
    const s = { ...r[section] } as Record<string, unknown>;
    delete s[id];
    setR({ ...r, [section]: s });
  };
  const add = () => {
    const id = newId.trim();
    if (!/^[a-z0-9_.]+$/.test(id) || id in r[section]) return toast('Ids are lowercase letters, digits, _ and . and must be new', 'error');
    setEntry(id, section === 'constants' ? 0 : {});
    setNewId('');
  };

  return (
    <div className="panel-body registry">
      <div className="seg wide">
        {sections.map((s) => (
          <button key={s} className={s === section ? 'on' : ''} onClick={() => setState({ registrySection: s })}>
            {s}
          </button>
        ))}
      </div>
      <div className="reg-list">
        {Object.entries(r[section]).map(([id, v]) => (
          <div className="reg-entry" key={id}>
            <div className="reg-head">
              <b>{id}</b>
              <span className="grow" />
              <button className="icon-btn ghost" title="Remove" onClick={() => remove(id)}>
                ×
              </button>
            </div>
            {section === 'constants' ? (
              <input className="inset num" type="number" value={v as number} onChange={(e) => setEntry(id, Number(e.target.value))} />
            ) : (
              <>
                {section === 'items' && (
                  <div className="kv">
                    <label>price</label>
                    <input
                      className="inset num"
                      type="number"
                      placeholder="cents"
                      value={(v as { price?: number }).price ?? ''}
                      onChange={(e) => setEntry(id, { ...(v as object), price: e.target.value === '' ? undefined : Number(e.target.value) })}
                    />
                    <label>icon</label>
                    <input className="inset" value={(v as { icon?: string }).icon ?? ''} onChange={(e) => setEntry(id, { ...(v as object), icon: e.target.value || undefined })} />
                  </div>
                )}
                <textarea
                  className="inset text"
                  rows={2}
                  placeholder="notes"
                  value={(v as { notes?: string }).notes ?? ''}
                  onChange={(e) => setEntry(id, { ...(v as object), notes: e.target.value || undefined })}
                />
              </>
            )}
          </div>
        ))}
      </div>
      <div className="sim-row">
        <input className="inset" placeholder={`new ${section.replace(/s$/, '')} id`} value={newId} onChange={(e) => setNewId(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button onClick={add}>Add</button>
      </div>
      <div className="sim-row">
        <span className="grow" />
        <button disabled={!dirty} onClick={() => setR(registry)}>
          Discard
        </button>
        <button className="primary" disabled={!dirty} onClick={() => void saveRegistry(r)}>
          Save registry
        </button>
      </div>
    </div>
  );
}
