import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join, relative, resolve } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { allNodeDefs } from '../../src/graph/nodes';
import type { Graph, GraphKind } from '../../src/graph/types';
import { buildDraftPrompt, parseDraft, type Draft } from './draft';
import {
  CONTENT,
  LOCALISATION,
  formatGraph,
  graphKey,
  graphPath,
  listGraphFiles,
  loadGraphs,
  parseKey,
  readGraph,
  readGraphFile,
  readLocalisation,
  readRegistry,
  writeGraph,
  writeRegistry,
  writeText,
  type Localisation,
} from './io';
import { loadExtraProviders, pipelineRoute, shutdownPipelines } from './pipeline-routes';
import { defaultProvider, getProvider, listProviders } from './providers/index';

// The node editor's backend (docs/content-graphs.md, decision 6): a dev-only REST API under /__graph/ over
// tools/graph/io.ts, plus a file watcher that pushes `graph:changed` over Vite's HMR socket when something other than
// the editor (an agent, git, a hand edit) changes content/ or the localisation. Provider keys stay in this process.

const REGISTRY = join(CONTENT, 'registry.json');

// What we last wrote to each file, so the watcher can tell our own saves from outside edits
const ours = new Map<string, string>();
const remember = (path: string) => ours.set(resolve(path), existsSync(path) ? readFileSync(path, 'utf8') : '');

export function graphEditorPlugin(): Plugin {
  return {
    name: 'berghain-graph-editor',
    apply: 'serve',
    async configureServer(server) {
      await loadExtraProviders((m) => server.config.logger.info(m, { timestamp: true }));
      // The pipeline evaluator's Python worker lives as long as the dev server
      server.httpServer?.once('close', () => void shutdownPipelines());

      // /editor -> editor.html (the second Vite page; `vite build` only builds index.html)
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/editor' || req.url === '/editor/' || req.url?.startsWith('/editor?')) {
          req.url = '/editor.html' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
        }
        next();
      });

      server.middlewares.use('/__graph', (req, res) => {
        handle(req, res, server).catch((e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }));
      });

      server.watcher.add([CONTENT, LOCALISATION]);
      const changed = (path: string) => {
        const abs = resolve(path);
        const inContent = abs.startsWith(CONTENT + '/');
        if (!inContent && abs !== LOCALISATION) return;
        const now = existsSync(abs) ? readFileSync(abs, 'utf8') : '';
        if (ours.get(abs) === now) return; // the editor's own write echoing back
        ours.delete(abs);
        let key: string;
        if (abs === LOCALISATION) key = 'localisation';
        else if (abs === REGISTRY) key = 'registry';
        else if (abs.endsWith('.graph.json')) {
          key = keyFromPath(abs, now);
          if (!key) return;
        } else return;
        server.ws.send({ type: 'custom', event: 'graph:changed', data: { key, deleted: !now } });
        server.config.logger.info(`graph:changed ${key} (${relative(server.config.root, abs)})`, { timestamp: true });
      };
      server.watcher.on('change', changed);
      server.watcher.on('add', changed);
      server.watcher.on('unlink', changed);
    },
  };
}

// <kind>:<id> from a path; the file may be gone (unlink), so derive it from the folder name
function keyFromPath(abs: string, text: string): string {
  try {
    if (text) {
      const g = JSON.parse(text) as Graph;
      return graphKey(g);
    }
  } catch {
    // half-written file: fall through to the path
  }
  const dirs: Record<string, GraphKind> = { story: 'story', missions: 'mission', dialogue: 'dialogue', pipelines: 'pipeline' };
  const rel = relative(CONTENT, abs).split('/');
  const kind = dirs[rel[0]];
  return kind ? `${kind}:${rel[1].replace(/\.graph\.json$/, '')}` : '';
}

async function body<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

const ID = /^[a-z0-9_]+$/;

function blankGraph(kind: GraphKind, id: string, title?: string): Graph {
  const g: Graph = { version: 1, id, kind, title: title || id, nodes: [], edges: [] };
  if (kind === 'dialogue') {
    g.nodes.push({ id: 'start', type: 'dialogue.start', pos: [0, 0], params: { branches: [] } });
    g.nodes.push({ id: 'hello', type: 'dialogue.line', pos: [340, 0], params: { choices: [] } });
    g.edges.push({ from: ['start', 'else'], to: ['hello', 'in'] });
  } else if (kind !== 'pipeline') {
    g.nodes.push({ id: 'start', type: 'machine.start', pos: [0, 0], params: {} });
  }
  return g;
}

function writeLocalisation(loc: Localisation) {
  writeFileSync(LOCALISATION, JSON.stringify(loc, null, 2) + '\n');
}

async function handle(req: IncomingMessage, res: ServerResponse, server: ViteDevServer) {
  const url = new URL(req.url ?? '/', 'http://x');
  const route = `${req.method} ${url.pathname}`;
  const key = url.searchParams.get('key') ?? '';

  switch (route) {
    // Everything the editor needs at boot, in one request
    case 'GET /all': {
      return send(res, 200, { graphs: loadGraphs(), registry: readRegistry(), localisation: readLocalisation() });
    }
    case 'GET /graphs': {
      return send(
        res,
        200,
        listGraphFiles().map((f) => {
          const g = readGraphFile(f);
          return { key: graphKey(g), kind: g.kind, id: g.id, title: g.title ?? g.id };
        }),
      );
    }
    case 'GET /graph':
      return send(res, 200, readGraph(key));
    case 'PUT /graph': {
      const g = await body<Graph>(req);
      const { kind, id } = parseKey(key);
      if (g.kind !== kind || g.id !== id) return send(res, 400, { error: `body is ${graphKey(g)}, url says ${key}` });
      const path = graphPath(kind, id);
      ours.set(path, formatGraph(g));
      writeGraph(g);
      return send(res, 200, { ok: true, path: relative(server.config.root, path) });
    }
    case 'POST /graph': {
      const { kind, id, title } = await body<{ kind: GraphKind; id: string; title?: string }>(req);
      if (!ID.test(id ?? '')) return send(res, 400, { error: 'id must be lowercase letters, digits, _' });
      const path = graphPath(kind, id);
      if (existsSync(path)) return send(res, 409, { error: `${kind}:${id} already exists` });
      const g = blankGraph(kind, id, title);
      ours.set(path, formatGraph(g));
      writeGraph(g);
      return send(res, 200, g);
    }
    case 'DELETE /graph': {
      const { kind, id } = parseKey(key);
      const path = graphPath(kind, id);
      if (!existsSync(path)) return send(res, 404, { error: `no ${key}` });
      ours.set(path, '');
      unlinkSync(path);
      return send(res, 200, { ok: true });
    }
    case 'POST /rename': {
      const { key: from, id } = await body<{ key: string; id: string }>(req);
      const { kind, id: old } = parseKey(from);
      if (!ID.test(id ?? '')) return send(res, 400, { error: 'id must be lowercase letters, digits, _' });
      const src = graphPath(kind, old);
      const dst = graphPath(kind, id);
      if (existsSync(dst)) return send(res, 409, { error: `${kind}:${id} already exists` });
      const g = readGraphFile(src);
      g.id = id;
      ours.set(src, '');
      ours.set(dst, formatGraph(g));
      writeGraph(g);
      unlinkSync(src);
      // Text keys are derived from the graph id; move them along
      const loc = readLocalisation();
      const branch = kind === 'dialogue' ? 'talk' : kind === 'mission' ? 'missions' : null;
      if (branch) {
        let moved = false;
        for (const tree of Object.values(loc)) {
          const sub = tree[branch] as Record<string, unknown> | undefined;
          if (sub && old in sub) {
            sub[id] = sub[old];
            delete sub[old];
            moved = true;
          }
        }
        if (moved) {
          writeLocalisation(loc);
          remember(LOCALISATION);
          server.ws.send({ type: 'custom', event: 'berghain:text', data: {} });
        }
      }
      return send(res, 200, g);
    }
    case 'GET /registry':
      return send(res, 200, readRegistry());
    case 'PUT /registry': {
      const r = await body<Parameters<typeof writeRegistry>[0]>(req);
      ours.set(REGISTRY, JSON.stringify(r, null, 2) + '\n');
      writeRegistry(r);
      return send(res, 200, { ok: true });
    }
    case 'GET /localisation':
      return send(res, 200, readLocalisation());
    case 'PUT /text': {
      const { lang, key: k, value } = await body<{ lang: string; key: string; value: string }>(req);
      if (!lang || !k || typeof value !== 'string') return send(res, 400, { error: 'need lang, key, value' });
      writeText(lang, k, value);
      remember(LOCALISATION);
      server.ws.send({ type: 'custom', event: 'berghain:text', data: { lang, key: k } });
      return send(res, 200, { ok: true });
    }
    case 'GET /providers': {
      const cap = url.searchParams.get('capability') as Parameters<typeof listProviders>[0] | null;
      return send(
        res,
        200,
        listProviders(cap ?? undefined).map((p) => ({
          id: p.id,
          label: p.label,
          capabilities: p.capabilities,
          models: p.models,
          envKeys: p.envKeys, // names only, never values
          available: p.available(),
        })),
      );
    }
    case 'GET /node-types':
      // Server-side view of the registered types (pipeline types may only be registered in Node)
      return send(res, 200, allNodeDefs().map((d) => ({ type: d.type, kinds: d.kinds, title: d.title, category: d.category })));
    case 'POST /draft':
      return draft(req, res);
  }
  if (url.pathname.startsWith('/pipeline/') && (await pipelineRoute(req, res, route, url))) return;
  send(res, 404, { error: `no route ${route}` });
}

interface DraftRequest {
  key: string; // dialogue graph
  nodes: string[];
  graph?: Graph; // the editor's in-memory version (unsaved edits count)
  provider?: string;
  model?: string;
  lang?: string;
  instruction?: string;
}

async function draft(req: IncomingMessage, res: ServerResponse) {
  const r = await body<DraftRequest>(req);
  const lang = r.lang ?? 'en';
  let provider;
  try {
    provider = r.provider ? getProvider(r.provider, 'text') : defaultProvider('text');
  } catch (e) {
    const envs = listProviders('text').flatMap((p) => p.envKeys);
    return send(res, 200, {
      error: listProviders('text').length ? (e instanceof Error ? e.message : String(e)) : 'No text provider is registered yet.',
      hint: envs.length
        ? `Add ${envs.join(' or ')} to .env.local at the repo root, then restart npm run dev.`
        : 'No text provider is registered yet (tools/graph/providers/index.ts). Once one is, add its key (e.g. ANTHROPIC_API_KEY) to .env.local at the repo root.',
    });
  }
  const graphs = loadGraphs();
  const graph = r.graph ?? readGraph(r.key);
  const registry = readRegistry();
  const text = (readLocalisation()[lang] ?? {}) as Record<string, unknown>;
  const missions = graphs.filter((g) => g.kind === 'mission');
  const drafts: Record<string, Draft> = {};
  const errors: Record<string, string> = {};
  let model = r.model ?? provider.models.text?.[0] ?? '';
  await Promise.all(
    r.nodes.map(async (id) => {
      const node = graph.nodes.find((n) => n.id === id);
      if (!node || node.type !== 'dialogue.line') return void (errors[id] = 'not a dialogue line');
      const { system, prompt } = buildDraftPrompt({ graph, node, registry, missions, text, lang, instruction: r.instruction });
      try {
        const out = await provider.text!({ system, prompt, model: r.model, json: true, maxTokens: 800, temperature: 0.9 });
        model = out.usage.model;
        const ids = ((node.params.choices as { id: string }[] | undefined) ?? []).map((c) => c.id);
        drafts[id] = parseDraft(out.text, ids);
      } catch (e) {
        errors[id] = e instanceof Error ? e.message : String(e);
      }
    }),
  );
  send(res, 200, { drafts, errors, provider: provider.id, model });
}
