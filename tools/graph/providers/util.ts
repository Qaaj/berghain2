import type { Png } from './types';

// Small helpers shared by the adapters. Nothing here ever logs or returns a key.

export function key(...names: string[]): string {
  for (const n of names) {
    const v = process.env[n];
    if (v && v.trim()) return v.trim();
  }
  throw new Error(`missing ${names.join(' or ')}: add it to .env.local at the repo root (git-ignored)`);
}

export const hasKey = (...names: string[]) => names.some((n) => !!process.env[n]?.trim());

// fetch with a readable error: status plus the API's own message, never the request headers
export async function call(provider: string, url: string, init: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new Error(`${provider}: request failed (${(e as Error).message})`);
  }
  const body = await res.text();
  if (!res.ok) {
    let msg = body.slice(0, 500);
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string };
      msg = typeof j.error === 'string' ? j.error : j.error?.message ?? msg;
    } catch {
      /* not JSON */
    }
    throw new Error(`${provider}: HTTP ${res.status}: ${msg}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${provider}: response was not JSON: ${body.slice(0, 200)}`);
  }
}

export function pngFromBase64(b64: string): Png {
  const data = Buffer.from(b64, 'base64');
  if (data.length < 24 || data.readUInt32BE(12) !== 0x49484452) throw new Error('provider returned an image that is not a PNG');
  return { data, width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

// The closest ratio from a provider's list, for APIs that take aspect ratios instead of sizes
export function nearestAspect(width: number, height: number, options: string[]): string {
  const want = Math.log(width / height);
  let best = options[0];
  for (const o of options) {
    const [w, h] = o.split(':').map(Number);
    if (Math.abs(Math.log(w / h) - want) < Math.abs(Math.log(Number(best.split(':')[0]) / Number(best.split(':')[1])) - want)) best = o;
  }
  return best;
}

export const withNegative = (prompt: string, negative?: string) => (negative?.trim() ? `${prompt}\n\nAvoid: ${negative.trim()}` : prompt);

// Rough token count for estimates: ~4 characters per token
export const tokens = (s: string | undefined) => Math.ceil((s?.length ?? 0) / 4);
