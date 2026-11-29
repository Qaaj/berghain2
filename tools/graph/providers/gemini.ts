import type { ImageRequest, Png, Provider } from './types';
import { call, hasKey, key, nearestAspect, pngFromBase64, withNegative } from './util';

// Google Gemini: text, vision and image generation/editing ("Nano Banana") through the Interactions API (REST).
// Model ids from aistudio.google.com/docs (2026-11). Image output is ~$30 per 1M tokens on Nano Banana 2.1, about
// $0.034 for a 1K image; Google doesn't publish text prices on the models page, so text has no estimate.

const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const REVISION = '2026-05-20';
const TEXT_MODELS = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.5-flash-lite'];
const IMAGE_MODELS = ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3-pro-image', 'gemini-3.1-flash-lite-image'];
const PER_IMAGE_1K = 0.034;
const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

type Part = { type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string };

const imagePart = (p: Png): Part => ({ type: 'image', mime_type: 'image/png', data: p.data.toString('base64') });

async function interact(body: Record<string, unknown>): Promise<unknown> {
  return call('gemini', URL, {
    method: 'POST',
    headers: { 'x-goog-api-key': key('GEMINI_API_KEY', 'GOOGLE_API_KEY'), 'Content-Type': 'application/json', 'Api-Revision': REVISION },
    body: JSON.stringify(body),
  });
}

// Collects the model's output blocks, skipping thought steps (which can include draft "thought images")
function blocks(res: unknown): { texts: string[]; images: string[] } {
  const out = { texts: [] as string[], images: [] as string[] };
  const r = res as { steps?: { type?: string; content?: unknown[] }[]; outputs?: unknown[] };
  const list: unknown[] = r.steps
    ? r.steps.filter((s) => s.type !== 'thought').flatMap((s) => s.content ?? [])
    : (r.outputs ?? []);
  for (const b of list as { type?: string; text?: string; data?: string }[]) {
    if (b.type === 'text' && b.text) out.texts.push(b.text);
    if (b.type === 'image' && b.data) out.images.push(b.data);
  }
  const conv = (res as { output_image?: { data?: string } }).output_image?.data;
  if (!out.images.length && conv) out.images.push(conv);
  return out;
}

async function images(req: ImageRequest, lead: Png[]) {
  const model = req.model || IMAGE_MODELS[0];
  const n = Math.max(1, req.count ?? 1);
  const prompt = withNegative(req.prompt, req.negative) + (req.transparent ? '\n\nPlain flat background, nothing behind the subject.' : '');
  const parts: Part[] = [...lead.map(imagePart), ...(req.references ?? []).map(imagePart), { type: 'text', text: prompt }];
  const out: Png[] = [];
  // One image per request; there's no n parameter
  for (let i = 0; i < n; i++) {
    const res = await interact({
      model,
      input: parts,
      response_format: { type: 'image', mime_type: 'image/png', aspect_ratio: nearestAspect(req.width, req.height, ASPECTS), image_size: '1K' },
    });
    const b = blocks(res);
    if (!b.images.length) throw new Error(`gemini: no image in the answer${b.texts.length ? `: ${b.texts.join(' ').slice(0, 200)}` : ''}`);
    out.push(pngFromBase64(b.images[0]));
  }
  return { images: out, usage: { model, costUsd: n * PER_IMAGE_1K } };
}

async function text(model: string, input: string | Part[], json?: boolean) {
  const res = await interact({ model, input });
  const t = blocks(res).texts.join('');
  if (!t) throw new Error('gemini: empty answer');
  return { text: json ? (t.match(/\{[\s\S]*\}/)?.[0] ?? t) : t, usage: { model } };
}

const withSystem = (system: string | undefined, prompt: string) => (system ? `${system}\n\n${prompt}` : prompt);

export const gemini: Provider = {
  id: 'gemini',
  label: 'Google Gemini',
  capabilities: ['text', 'vision', 'image.generate', 'image.edit'],
  models: { text: TEXT_MODELS, vision: TEXT_MODELS, 'image.generate': IMAGE_MODELS, 'image.edit': IMAGE_MODELS },
  envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  available: () => hasKey('GEMINI_API_KEY', 'GOOGLE_API_KEY'),

  estimate(cap, req) {
    if (cap === 'image.generate' || cap === 'image.edit') return Math.max(1, (req as ImageRequest).count ?? 1) * PER_IMAGE_1K;
    return undefined;
  },

  async text(req) {
    const json = req.json ? '\n\nAnswer with a single JSON object and nothing else.' : '';
    return text(req.model || TEXT_MODELS[0], withSystem(req.system, req.prompt) + json, req.json);
  },

  async vision(req) {
    const json = req.json ? '\n\nAnswer with a single JSON object and nothing else.' : '';
    return text(req.model || TEXT_MODELS[0], [...req.images.map(imagePart), { type: 'text', text: withSystem(req.system, req.prompt) + json }], req.json);
  },

  generateImage: (req) => images(req, []),
  editImage: (req) => images(req, [req.image]),
};
