import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inputsOf, nodeDef } from '../../../src/graph/nodes';
import { OUTPUT_NODES, OUTPUT_ROOTS, PROVIDER_NODES } from '../../../src/graph/pipeline-nodes';
import type { Problem } from '../../../src/graph/validate';
import type { Graph } from '../../../src/graph/types';
import { ROOT } from '../io';
import { listProviders } from '../providers';
import { rel, SCRIPTS } from './store';
import { topoOrder } from './evaluate';

// Pipeline checks that need Node (files, Python sources, providers), plugged into src/graph/validate.ts as `extra`.
// Built from every graph at once because an output file may have only one owner across all pipelines.

export function pipelineValidator(graphs: Graph[]): (g: Graph) => Problem[] {
  const owners = new Map<string, string[]>(); // repo-relative output path -> "pipeline:<id>/<node>"
  for (const g of graphs) {
    if (g.kind !== 'pipeline') continue;
    for (const n of g.nodes) {
      for (const p of ownedPaths(n.type, n.params)) owners.set(p, [...(owners.get(p) ?? []), `${g.id}/${n.id}`]);
    }
  }
  return (g) => (g.kind === 'pipeline' ? checkPipeline(g, owners) : []);
}

function ownedPaths(type: string, params: Record<string, unknown>): string[] {
  if (!OUTPUT_NODES.includes(type)) return [];
  const out: string[] = [];
  if (typeof params.path === 'string' && params.path) out.push(rel(resolve(ROOT, params.path)));
  if (type === 'out.asset' && typeof params.aseprite === 'string' && params.aseprite) out.push(rel(resolve(ROOT, params.aseprite)));
  return out;
}

const sourceCache = new Map<string, string | null>();
function pySource(module: string): string | null {
  if (!sourceCache.has(module)) {
    const f = join(SCRIPTS, `${module}.py`);
    sourceCache.set(module, /^[A-Za-z_][A-Za-z0-9_]*$/.test(module) && existsSync(f) ? readFileSync(f, 'utf8') : null);
  }
  return sourceCache.get(module)!;
}

function checkPipeline(g: Graph, owners: Map<string, string[]>): Problem[] {
  const problems: Problem[] = [];
  const gid = `pipeline:${g.id}`;
  const p = (message: string, node?: string, field?: string, severity: 'error' | 'warning' = 'error') =>
    problems.push({ graph: gid, node, field, message, severity });

  try {
    topoOrder(g);
  } catch (e) {
    p((e as Error).message);
  }

  for (const n of g.nodes) {
    if (!nodeDef(n.type)) continue; // reported by the shared validator
    const str = (k: string) => (typeof n.params[k] === 'string' ? (n.params[k] as string) : '');

    for (const sock of inputsOf(n)) {
      if (!sock.optional && !g.edges.some((e) => e.to[0] === n.id && e.to[1] === sock.name)) p(`input '${sock.name}' is not connected`, n.id);
    }

    if (n.type === 'source.python' || n.type === 'source.tilesheet') {
      const mod = str('module');
      const fn = str('function');
      const src = pySource(mod);
      if (!src) p(`no module art/scripts/${mod}.py`, n.id, 'module');
      else if (!new RegExp(`^def ${fn.replace(/[^A-Za-z0-9_]/g, '')}\\(`, 'm').test(src) || !fn) p(`${mod}.py has no top-level function '${fn}'`, n.id, 'function');
      const args = n.params.args;
      if (typeof args === 'string' && args.trim()) {
        try {
          if (!Array.isArray(JSON.parse(args))) throw new Error();
        } catch {
          p(`args must be a JSON array`, n.id, 'args');
        }
      }
    }

    if (n.type === 'source.file') {
      const path = str('path');
      if (!path || !existsSync(resolve(ROOT, path))) p(`no file at '${path}'`, n.id, 'path');
      else if (owners.has(rel(resolve(ROOT, path)))) p(`reads '${path}', which a pipeline writes: use that pipeline's nodes instead`, n.id, 'path', 'warning');
    }

    const model = PROVIDER_NODES[n.type];
    if (model) {
      const id = str('provider');
      const have = listProviders(model.capability);
      if (id && !have.some((x) => x.id === id)) p(`no provider '${id}' with ${model.capability} (have: ${have.map((x) => x.id).join(', ') || 'none'})`, n.id, 'provider');
      if ((n.type === 'source.llm_image' || n.type === 'source.llm_edit' || n.type === 'llm.text') && !str('prompt') && !g.edges.some((e) => e.to[0] === n.id && e.to[1] === 'prompt')) {
        p('needs a prompt (param or input)', n.id, 'prompt');
      }
    }

    if (OUTPUT_NODES.includes(n.type)) {
      const path = str('path');
      const r = rel(resolve(ROOT, path));
      if (!path || r.startsWith('..') || !OUTPUT_ROOTS.some((root) => r.startsWith(root)) || r.endsWith('/')) {
        p(`output path '${path}' must be a file under ${OUTPUT_ROOTS.join(' or ')}`, n.id, 'path');
      }
      if (n.type === 'out.asset') {
        if (!r.endsWith('.png')) p(`output path should end in .png`, n.id, 'path');
        const scale = n.params.scale ?? 3;
        if (typeof scale !== 'number' || !Number.isInteger(scale) || scale < 1) p('scale must be a whole number >= 1', n.id, 'scale');
        const ase = str('aseprite');
        if (ase && (!rel(resolve(ROOT, ase)).startsWith('art/') || !ase.endsWith('.aseprite'))) p(`aseprite path must be art/<name>.aseprite`, n.id, 'aseprite');
      }
      for (const path of ownedPaths(n.type, n.params)) {
        const who = owners.get(path) ?? [];
        if (who.length > 1) p(`'${path}' has ${who.length} owners: ${who.join(', ')} (each file needs exactly one)`, n.id, 'path');
      }
    }

    if (n.type === 'pick' && typeof n.params.picked === 'number' && (n.params.picked < 0 || !Number.isInteger(n.params.picked))) {
      p('picked must be a whole number >= 0', n.id, 'picked');
    }
  }
  return problems;
}
