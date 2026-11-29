import type { Graph, GraphKind, Registry } from '../graph/types';

// Client for the dev server's /__graph/ API (tools/graph/vite-plugin.ts)

export type Localisation = Record<string, Record<string, unknown>>;

export interface ProviderInfo {
  id: string;
  label: string;
  capabilities: string[];
  models: Record<string, string[] | undefined>;
  envKeys: string[];
  available: boolean;
}

export interface DraftResult {
  drafts?: Record<string, { line: string; choices: Record<string, string> }>;
  errors?: Record<string, string>;
  provider?: string;
  model?: string;
  error?: string;
  hint?: string;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/__graph${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${method} ${path}: ${res.status}`);
  return data;
}

const q = encodeURIComponent;

export const api = {
  all: () => call<{ graphs: Graph[]; registry: Registry; localisation: Localisation }>('GET', '/all'),
  graph: (key: string) => call<Graph>('GET', `/graph?key=${q(key)}`),
  save: (g: Graph) => call<{ ok: true }>('PUT', `/graph?key=${q(`${g.kind}:${g.id}`)}`, g),
  create: (kind: GraphKind, id: string, title?: string) => call<Graph>('POST', '/graph', { kind, id, title }),
  remove: (key: string) => call<{ ok: true }>('DELETE', `/graph?key=${q(key)}`),
  rename: (key: string, id: string) => call<Graph>('POST', '/rename', { key, id }),
  registry: () => call<Registry>('GET', '/registry'),
  saveRegistry: (r: Registry) => call<{ ok: true }>('PUT', '/registry', r),
  localisation: () => call<Localisation>('GET', '/localisation'),
  text: (lang: string, key: string, value: string) => call<{ ok: true }>('PUT', '/text', { lang, key, value }),
  providers: (capability?: string) => call<ProviderInfo[]>('GET', `/providers${capability ? `?capability=${q(capability)}` : ''}`),
  draft: (req: { key: string; nodes: string[]; graph: Graph; provider?: string; model?: string; lang: string; instruction?: string }) =>
    call<DraftResult>('POST', '/draft', req),
};
