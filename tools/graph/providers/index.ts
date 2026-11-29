import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../io';
import { anthropic } from './anthropic';
import { gemini } from './gemini';
import { openai } from './openai';
import type { Capability, Provider } from './types';

export type * from './types';

// Registered adapters, in order of preference when a node leaves the provider empty. Add new providers here.
const PROVIDERS: Provider[] = [anthropic, openai, gemini];

export function registerProvider(p: Provider) {
  const i = PROVIDERS.findIndex((x) => x.id === p.id);
  if (i >= 0) PROVIDERS[i] = p;
  else PROVIDERS.push(p);
}

export function listProviders(cap?: Capability): Provider[] {
  loadEnv();
  return PROVIDERS.filter((p) => !cap || p.capabilities.includes(cap));
}

export function getProvider(id: string, cap?: Capability): Provider {
  loadEnv();
  const p = PROVIDERS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown provider '${id}' (have: ${PROVIDERS.map((x) => x.id).join(', ') || 'none'})`);
  if (cap && !p.capabilities.includes(cap)) throw new Error(`provider '${id}' can't do ${cap}`);
  if (!p.available()) throw new Error(`provider '${id}' needs ${p.envKeys.join(', ')} in .env.local`);
  return p;
}

// The first available provider for a capability, for nodes that leave the provider on "auto"
export function defaultProvider(cap: Capability): Provider {
  const p = listProviders(cap).find((x) => x.available());
  if (!p) throw new Error(`no provider for ${cap}: add a key to .env.local (${listProviders(cap).flatMap((x) => x.envKeys).join(' / ')})`);
  return p;
}

// Keys live in .env.local at the repo root (git-ignored); real env vars win
let loaded = false;
function loadEnv() {
  if (loaded) return;
  loaded = true;
  const file = join(ROOT, '.env.local');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
