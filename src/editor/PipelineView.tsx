import { Panel } from '@xyflow/react';
import { useState, type ReactNode } from 'react';
import type { GraphNode } from '../graph/types';
import {
  cancelGenerate,
  confirmGenerate,
  describe,
  fileUrl,
  isOutputNode,
  isProviderNode,
  pinVariant,
  providerMeta,
  requestGenerate,
  runGraph,
  runSelected,
  unpinNode,
  usePipeline,
  type NodeResult,
  type NodeStatus,
  type Sidecar,
  type VariantList,
  type VariantRun,
} from './pipeline';
import { edit, useEditor } from './store';

// What a pipeline node shows inside its card: its output (pixel-crisp thumbnails on a checkerboard, text, swatches,
// the written file), a status pill, Generate / variants for model nodes and the candidates of a pick node. Plus the
// canvas toolbar: Run graph, Run selected, the cost of what's not generated yet and the last run.

const BOX_W = 198; // inside a 220px card with 10px margins
const WIDE_W = 262; // inside a 284px (.wide) card
const BOX_H = 150;

const usd = (n: number | undefined) => (n === undefined ? '?' : n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`);

// --- pixels --------------------------------------------------------------------------------------------------------

// Integer upscale that fits the box (pixel art stays crisp); images bigger than the box shrink to fit
function fit(w: number, h: number, maxW: number, maxH: number) {
  const s = Math.min(maxW / w, maxH / h);
  return s >= 1 ? Math.floor(s) : s;
}

function Pix({ path, v, maxW, maxH, title, onClick, className = '', badge }: { path: string; v: number; maxW: number; maxH: number; title?: string; onClick?: () => void; className?: string; badge?: ReactNode }) {
  const [size, setSize] = useState<{ src: string; w: number; h: number } | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const src = fileUrl(path, v);
  const known = size && size.src === src ? size : null;
  const s = known ? fit(known.w, known.h, maxW - 4, maxH - 4) : 1;
  return (
    <div
      className={`pix checker ${onClick ? 'clickable nodrag' : ''} ${className}`}
      style={{ height: known ? Math.max(Math.min(maxH, Math.round(known.h * s) + 12), 40) : maxH }}
      title={title}
      onClick={onClick}
      onDoubleClick={(e) => {
        e.stopPropagation();
        window.open(src, '_blank');
      }}
    >
      {broken === src ? (
        <span className="pix-none">no file</span>
      ) : (
        <img
          src={src}
          alt=""
          draggable={false}
          style={known ? { width: Math.round(known.w * s), height: Math.round(known.h * s) } : { visibility: 'hidden' }}
          onLoad={(e) => setSize({ src, w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onError={() => setBroken(src)}
        />
      )}
      {known && <span className="pix-dim">{`${known.w}×${known.h}${s >= 2 ? ` ·${s}x` : ''}`}</span>}
      {badge}
    </div>
  );
}

function Grid({ children, n }: { children: ReactNode; n: number }) {
  return <div className={`pix-grid cols-${n <= 1 ? 1 : n <= 4 ? 2 : 3}`}>{children}</div>;
}

const tileSize = (n: number, w = BOX_W) => (n <= 1 ? w : n <= 4 ? (w - 4) / 2 : (w - 8) / 3);

// --- status --------------------------------------------------------------------------------------------------------

const STATUS_LABEL: Record<NodeStatus | 'running' | 'idle', string> = {
  cached: 'cached',
  ran: 'ran',
  pinned: 'pinned',
  unpinned: 'unpinned',
  missing: 'not generated',
  error: 'error',
  skipped: 'waiting',
  running: 'running',
  idle: 'not run',
};

function Pill({ status, title }: { status: NodeStatus | 'running' | 'idle'; title?: string }) {
  return (
    <span className={`pill pill-${status}`} title={title}>
      <i />
      {STATUS_LABEL[status]}
    </span>
  );
}

function statusTitle(r: NodeResult | undefined) {
  if (!r) return undefined;
  const lines = [r.error, ...r.warnings].filter(Boolean);
  if (r.costUsd) lines.push(`cost ${usd(r.costUsd)}`);
  lines.push(`${r.ms} ms${r.hash ? ` · ${r.hash.slice(0, 12)}` : ''}`);
  return lines.join('\n');
}

function sidecarTitle(s: { provider: string; model: string; prompt?: string; seed?: number; costUsd?: number; date?: string }, extra = '') {
  return [
    extra,
    `${s.provider} · ${s.model}`,
    `seed ${s.seed ?? 'random'} · cost ${usd(s.costUsd)}`,
    s.date ? new Date(s.date).toLocaleString() : '',
    s.prompt ? `\n${s.prompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// --- outputs -------------------------------------------------------------------------------------------------------

function Outputs({ r }: { r: NodeResult }) {
  const parts: ReactNode[] = [];
  for (const [name, o] of Object.entries(r.outputs)) {
    if (o.type === 'image' && o.images?.length) {
      const n = o.images.length;
      parts.push(
        n === 1 ? (
          <Pix key={name} path={o.images[0]} v={r.v} maxW={BOX_W} maxH={BOX_H} />
        ) : (
          <Grid key={name} n={n}>
            {o.images.map((p, i) => (
              <Pix key={i} path={p} v={r.v} maxW={tileSize(n)} maxH={tileSize(n)} badge={<span className="pix-idx">{i}</span>} />
            ))}
          </Grid>
        ),
      );
    } else if (o.type === 'text' && o.text !== undefined) {
      parts.push(
        <div key={name} className="pv-text" title={o.text}>
          {Object.keys(r.outputs).length > 1 && <span className="pv-text-name">{name}</span>}
          {o.text.length > 280 ? `${o.text.slice(0, 280)}…` : o.text || <span className="muted">(empty)</span>}
        </div>,
      );
    } else if (o.type === 'palette' && o.colors) {
      parts.push(
        <div key={name} className="swatches" title={`${o.colors.length} colours`}>
          {o.colors.map((c, i) => (
            <i key={i} style={{ background: c }} title={c} />
          ))}
        </div>,
      );
    } else if (o.type === 'number') {
      parts.push(
        <div key={name} className="pv-num">
          <span className="muted">{name}</span> <b>{o.value}</b>
        </div>,
      );
    }
  }
  return <>{parts}</>;
}

function AssetOut({ node, r }: { node: GraphNode; r: NodeResult | undefined }) {
  const path = String(node.params.path ?? '');
  const shown = r?.thumbnails[0] ?? (path.endsWith('.png') ? path : '');
  const state = !r ? null : r.status === 'error' || r.status === 'skipped' ? null : r.written.length ? 'written' : 'unchanged';
  return (
    <>
      {shown && <Pix path={shown} v={r?.v ?? 0} maxW={BOX_W} maxH={BOX_H} />}
      <div className="pv-path">
        <code title={path}>{path || '(no path)'}</code>
        {state && <span className={`pv-wrote ${state.replace(' ', '-')}`}>{state}</span>}
      </div>
      {r && r.written.length > 1 && <div className="pv-files muted">{r.written.slice(1).join(', ')}</div>}
    </>
  );
}

// --- model nodes ---------------------------------------------------------------------------------------------------

function currentRun(list: VariantList | undefined): VariantRun | undefined {
  return list?.runs[list.runs.length - 1];
}

function GenerateBar({ node, r, list }: { node: GraphNode; r: NodeResult | undefined; list: VariantList | undefined }) {
  const gen = usePipeline((s) => s.gen[node.id]);
  const generated = !!(list?.runs.length || list?.pinned || r?.status === 'pinned' || r?.status === 'unpinned');
  const meta = providerMeta(node.type);
  const label = generated ? '↻ Re-roll' : meta.result === 'rank' ? '✦ Rank' : '✦ Generate';
  if (gen?.phase === 'confirm') {
    const e = gen.estimate;
    const row = e.nodes[0];
    return (
      <div className="gen-confirm nodrag">
        <div className="gen-what">
          {row && meta.result === 'image' ? `${row.count} variant${row.count === 1 ? '' : 's'} · ` : ''}
          {row?.provider ?? '?'} {row?.model ?? ''} · <b>~{usd(e.totalUsd)}</b>
          {!e.complete && <span className="muted"> (partly unknown)</span>}
        </div>
        <div className="gen-btns">
          <button className="btn ghost" onClick={() => cancelGenerate(node.id)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void confirmGenerate(node.id)}>
            {generated ? 'Re-roll' : 'Generate'} · {usd(e.totalUsd)}
          </button>
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="gen-bar nodrag">
        <button className="btn gen" disabled={gen?.phase === 'estimating' || gen?.phase === 'running'} onClick={() => void requestGenerate(node.id)} title="Asks a model (costs money); shows the price first">
          {gen?.phase === 'estimating' ? 'pricing…' : gen?.phase === 'running' ? 'generating…' : label}
        </button>
        {list?.pinned && (
          <button className="btn ghost small" onClick={() => void unpinNode(node.id)} title={`Remove ${list.pinned.file}`}>
            unpin
          </button>
        )}
      </div>
      {gen?.phase === 'error' && (
        <div className="gen-error nodrag">
          <b>{gen.error}</b>
          {gen.hint && <span>{gen.hint}</span>}
          <button className="btn ghost small" onClick={() => cancelGenerate(node.id)}>
            dismiss
          </button>
        </div>
      )}
    </>
  );
}

function Variants({ node, r, list }: { node: GraphNode; r: NodeResult | undefined; list: VariantList | undefined }) {
  const run = currentRun(list);
  const pinned = list?.pinned;
  const meta = providerMeta(node.type);
  const isPinned = (i: number) => !!pinned && pinned.sidecar.run === run?.run && pinned.sidecar.variant === i;
  if (run && meta.result === 'image') {
    const n = run.variants.length;
    return (
      <>
        <Grid n={n}>
          {run.variants.map((vr) =>
            vr.image ? (
              <Pix
                key={vr.index}
                path={vr.image}
                v={0}
                maxW={tileSize(n)}
                maxH={tileSize(n)}
                className={isPinned(vr.index) ? 'pinned' : ''}
                title={sidecarTitle({ ...run, seed: run.seed }, `variant ${vr.index} · ${isPinned(vr.index) ? 'pinned' : 'click to pin'}`)}
                onClick={() => !isPinned(vr.index) && void pinVariant(node.id, vr.index, run.run)}
                badge={
                  <span className="pix-idx">
                    {vr.index}
                    {isPinned(vr.index) ? ' · pinned' : ''}
                  </span>
                }
              />
            ) : null,
          )}
        </Grid>
        <div className="pv-hint muted">{pinned ? 'pinned one ships; click another to re-pin' : 'click a variant to pin it'}</div>
      </>
    );
  }
  if (run && meta.result === 'text') {
    return (
      <div className="text-variants">
        {run.variants.map((vr) => (
          <button
            key={vr.index}
            className={`pv-text clickable nodrag ${isPinned(vr.index) ? 'pinned' : ''}`}
            title={sidecarTitle(run, isPinned(vr.index) ? 'pinned' : 'click to pin')}
            onClick={() => !isPinned(vr.index) && void pinVariant(node.id, vr.index, run.run)}
          >
            {(vr.text ?? '').slice(0, 220)}
          </button>
        ))}
      </div>
    );
  }
  if (run && meta.result === 'rank') {
    const res = run.variants[0]?.result;
    return res ? (
      <button className={`pv-text clickable nodrag ${isPinned(0) ? 'pinned' : ''}`} title={sidecarTitle(run)} onClick={() => !isPinned(0) && void pinVariant(node.id, 0, run.run)}>
        best <b>{res.best}</b> · {res.reasoning}
      </button>
    ) : null;
  }
  // Pinned with no runs left in .graph-cache (a fresh clone): the pinned file is all there is
  if (pinned && r) return <PinnedOnly r={r} sidecar={pinned.sidecar} />;
  return r ? <Outputs r={r} /> : null;
}

function PinnedOnly({ r, sidecar }: { r: NodeResult; sidecar: Sidecar }) {
  const img = r.outputs.image?.images?.[0];
  if (img) return <Pix path={img} v={r.v} maxW={BOX_W} maxH={BOX_H} title={sidecarTitle(sidecar, 'pinned')} className="pinned" />;
  return <Outputs r={r} />;
}

// --- pick ----------------------------------------------------------------------------------------------------------

function PickCandidates({ node, r }: { node: GraphNode; r: NodeResult | undefined }) {
  const edges = useEditor((s) => s.graph?.edges);
  const results = usePipeline((s) => s.results);
  const indexed = (edges ?? []).some((e) => e.to[0] === node.id && e.to[1] === 'index');
  const cands: { path: string; from: string; v: number }[] = [];
  let waiting = false;
  for (const e of edges ?? []) {
    if (e.to[0] !== node.id || e.to[1] !== 'variants') continue;
    const up = results[e.from[0]];
    const imgs = up?.outputs[e.from[1]]?.images;
    if (!imgs) waiting = true;
    else imgs.forEach((p) => cands.push({ path: p, from: e.from[0], v: up.v }));
  }
  const picked = Number(node.params.picked ?? 0);
  const chosen = r?.outputs.image?.images?.[0];
  if (!cands.length) return r ? <Outputs r={r} /> : null;
  const n = cands.length;
  return (
    <>
      <Grid n={n}>
        {cands.map((c, i) => {
          const on = indexed ? c.path === chosen : i === picked;
          return (
            <Pix
              key={i}
              path={c.path}
              v={c.v}
              maxW={tileSize(n, WIDE_W)}
              maxH={tileSize(n, WIDE_W)}
              className={on ? 'picked' : ''}
              title={`${i} · from ${c.from}${indexed ? ' (index input decides)' : on ? ' · picked' : ' · click to pick'}`}
              onClick={
                indexed || on
                  ? undefined
                  : () =>
                      edit((g) => {
                        g.nodes.find((x) => x.id === node.id)!.params.picked = i;
                      }, `${node.id}.picked`)
              }
              badge={<span className="pix-idx">{i}</span>}
            />
          );
        })}
      </Grid>
      <div className="pv-hint muted">
        {indexed ? 'the index input picks' : `click to pick · ${n} candidate${n === 1 ? '' : 's'}`}
        {waiting ? ' · some inputs not ready' : ''}
      </div>
    </>
  );
}

// --- the node section ----------------------------------------------------------------------------------------------

export function PipelinePreview({ node }: { node: GraphNode }) {
  const r = usePipeline((s) => s.results[node.id]);
  const running = usePipeline((s) => !!s.running[node.id]);
  const list = usePipeline((s) => s.variants[node.id]);
  const provider = isProviderNode(node.type);
  const out = isOutputNode(node.type);
  // Variants belong to the saved params; ignore them while the working copy's hash differs
  const vlist = list && r?.hash && list.hash === r.hash ? list : undefined;
  const status: NodeStatus | 'running' | 'idle' = running ? 'running' : r ? r.status : 'idle';
  const fresh = r && r.target && r.status === 'ran' ? `fresh-${r.v}` : '';

  let body: ReactNode = null;
  if (out) body = <AssetOut node={node} r={r} />;
  else if (node.type === 'pick') body = <PickCandidates node={node} r={r} />;
  else if (provider) body = <Variants node={node} r={r} list={vlist} />;
  else if (r) body = <Outputs r={r} />;

  return (
    <div className={`pv ${running ? 'running' : ''}`} key={fresh || undefined}>
      {provider && <GenerateBar node={node} r={r} list={vlist} />}
      {body && <div className={`pv-body ${fresh ? 'fresh' : ''}`}>{body}</div>}
      <div className="pv-meta">
        <Pill status={status} title={statusTitle(r)} />
        {r?.status === 'error' || r?.status === 'skipped' || r?.status === 'missing' ? (
          <span className={`pv-err ${r.status}`} title={r.error}>
            {r.error}
          </span>
        ) : (
          <>
            <span className="grow" />
            {r?.costUsd ? <span className="muted">{usd(r.costUsd)}</span> : null}
            {r && <span className="muted">{r.ms} ms</span>}
          </>
        )}
      </div>
    </div>
  );
}

// --- toolbar -------------------------------------------------------------------------------------------------------

export function PipelineToolbar() {
  const busy = usePipeline((s) => s.busy > 0);
  const last = usePipeline((s) => s.last);
  const pending = usePipeline((s) => s.pending);
  const sel = useEditor((s) => s.selected.length);
  return (
    <Panel position="top-center" className="pipe-bar">
      <button className="btn primary" onClick={() => void runGraph()} disabled={busy} title="Evaluate every node and write the output files (never calls a provider)">
        ▶ Run graph
      </button>
      <button className="btn" onClick={() => void runSelected()} disabled={busy || !sel} title="Evaluate the selected nodes and what they need">
        Run selected{sel ? ` (${sel})` : ''}
      </button>
      <span className="sep" />
      {busy ? <span className="spin" /> : null}
      <span className="pipe-last" title={last ? `${last.label} at ${new Date(last.at).toLocaleTimeString()}\n${last.written.join('\n')}` : 'Nothing run yet'}>
        {last ? (
          <>
            <span className="muted">{last.label}:</span> {describe(last)}
          </>
        ) : (
          <span className="muted">{busy ? 'evaluating…' : 'not run yet'}</span>
        )}
      </span>
      {pending && (
        <>
          <span className="sep" />
          <span className="pipe-cost" title={`Not generated yet: ${pending.nodes.join(', ')}`}>
            ≈ {usd(pending.usd)}
            {pending.complete ? '' : '+'} to generate {pending.nodes.length}
          </span>
        </>
      )}
    </Panel>
  );
}

export function PipelineStatus() {
  const last = usePipeline((s) => s.last);
  const pending = usePipeline((s) => s.pending);
  const busy = usePipeline((s) => s.busy > 0);
  return (
    <>
      <span className={busy ? 'run-dot on' : 'run-dot'} />
      {last && <span title={last.written.join('\n') || 'no files written'}>{`last run: ${last.ran} ran · ${last.cached} cached · ${last.written.length} written`}</span>}
      {pending && <span>{`≈ ${usd(pending.usd)} to generate`}</span>}
    </>
  );
}
