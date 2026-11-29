import type { EditRequest, ImageRequest, Png, Provider, TextRequest, VisionRequest } from './types';
import { call, hasKey, key, pngFromBase64, tokens, withNegative } from './util';

// OpenAI: text and vision through the Responses API, image generation and editing through the Images API (REST).
// Model ids and prices from developers.openai.com (2026-11).

const BASE = 'https://api.openai.com/v1';
const TEXT_PRICES: Record<string, [number, number]> = {
  'gpt-6.2-astra': [8, 40],
  'gpt-6.2-sol': [2, 10],
  'gpt-6.1-terra': [1, 5],
  'gpt-6-luna': [0.1, 0.5],
};
const TEXT_MODELS = Object.keys(TEXT_PRICES);
// Flare is the fast-iteration variant, Sunburst the detailed one
const IMAGE_MODELS = ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'];
const IMAGE_OUT_PER_M = 30; // $ per 1M image output tokens
const TEXT_IN_PER_M = 5; // $ per 1M text input tokens to the image models
const QUALITY = 'medium'; // plenty for art that gets downscaled to a 16px grid
// The guide's per-image prices at 1024x1024 (medium); used to estimate before a call
const PER_MP_MEDIUM = 0.053;

const auth = () => ({ Authorization: `Bearer ${key('OPENAI_API_KEY')}` });

// Custom sizes: multiples of 16, between 655,360 and 8,294,400 pixels, sides <= 3840, ratio within 1:3..3:1
export function openaiSize(width: number, height: number): string {
  let w = width;
  let h = height;
  const ratio = Math.min(3, Math.max(1 / 3, w / h));
  h = Math.sqrt((w * h) / ratio);
  w = h * ratio;
  const px = w * h;
  const k = px < 655360 ? Math.sqrt(655360 / px) : px > 8294400 ? Math.sqrt(8294400 / px) : 1;
  const r16 = (v: number) => Math.min(3840, Math.max(16, Math.ceil((v * k) / 16) * 16));
  return `${r16(w)}x${r16(h)}`;
}

function textCost(model: string, input: number, output: number) {
  const p = TEXT_PRICES[model];
  return p && (input * p[0] + output * p[1]) / 1e6;
}

interface ResponsesResult {
  model: string;
  output?: { type: string; content?: { type: string; text?: string }[] }[];
  usage?: { input_tokens: number; output_tokens: number };
}

async function respond(model: string, instructions: string | undefined, input: unknown, maxTokens: number, json?: boolean) {
  const body: Record<string, unknown> = { model, input, max_output_tokens: Math.max(maxTokens, 2000) };
  if (instructions) body.instructions = instructions;
  if (json) body.text = { format: { type: 'json_object' } };
  const res = (await call('openai', `${BASE}/responses`, {
    method: 'POST',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })) as ResponsesResult;
  const text = (res.output ?? []).flatMap((o) => (o.content ?? []).filter((c) => c.type === 'output_text').map((c) => c.text ?? '')).join('');
  if (!text) throw new Error('openai: empty answer');
  return { text, usage: { model: res.model ?? model, costUsd: res.usage && textCost(model, res.usage.input_tokens, res.usage.output_tokens) } };
}

interface ImagesResult {
  data: { b64_json: string }[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { text_tokens?: number } };
}

function imageResult(res: ImagesResult, model: string, count: number, req: ImageRequest) {
  const images = res.data.map((d) => pngFromBase64(d.b64_json));
  const u = res.usage;
  const costUsd = u?.output_tokens !== undefined ? (u.output_tokens * IMAGE_OUT_PER_M + (u.input_tokens_details?.text_tokens ?? u.input_tokens ?? 0) * TEXT_IN_PER_M) / 1e6 : estimateImages(req, count);
  return { images, usage: { model, costUsd } };
}

function estimateImages(req: ImageRequest, count: number) {
  const [w, h] = openaiSize(req.width, req.height).split('x').map(Number);
  return ((w * h) / (1024 * 1024)) * PER_MP_MEDIUM * count;
}

const blob = (p: Png) => new Blob([new Uint8Array(p.data)], { type: 'image/png' });

export const openai: Provider = {
  id: 'openai',
  label: 'OpenAI',
  capabilities: ['text', 'vision', 'image.generate', 'image.edit'],
  models: { text: TEXT_MODELS, vision: TEXT_MODELS, 'image.generate': IMAGE_MODELS, 'image.edit': IMAGE_MODELS },
  envKeys: ['OPENAI_API_KEY'],
  available: () => hasKey('OPENAI_API_KEY'),

  estimate(cap, req) {
    if (cap === 'image.generate' || cap === 'image.edit') {
      const r = req as ImageRequest;
      return estimateImages(r, Math.max(1, r.count ?? 1));
    }
    const r = req as TextRequest & VisionRequest;
    const model = r.model || TEXT_MODELS[0];
    return textCost(model, tokens(r.prompt) + tokens(r.system) + (r.images?.length ?? 0) * 1000, r.maxTokens ?? 2000);
  },

  async text(req) {
    return respond(req.model || TEXT_MODELS[0], req.system, req.prompt, req.maxTokens ?? 2000, req.json);
  },

  async vision(req) {
    const content: unknown[] = req.images.map((im) => ({ type: 'input_image', image_url: `data:image/png;base64,${im.data.toString('base64')}` }));
    content.push({ type: 'input_text', text: req.prompt });
    return respond(req.model || TEXT_MODELS[0], req.system, [{ role: 'user', content }], 2000, req.json);
  },

  async generateImage(req) {
    const model = req.model || IMAGE_MODELS[0];
    const n = Math.max(1, req.count ?? 1);
    const res = (await call('openai', `${BASE}/images/generations`, {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt: withNegative(req.prompt, req.negative),
        n,
        size: openaiSize(req.width, req.height),
        quality: QUALITY,
        output_format: 'png',
        background: req.transparent ? 'transparent' : 'auto',
      }),
    })) as ImagesResult;
    return imageResult(res, model, n, req);
  },

  async editImage(req: EditRequest) {
    const model = req.model || IMAGE_MODELS[0];
    const n = Math.max(1, req.count ?? 1);
    const form = new FormData();
    form.append('model', model);
    form.append('prompt', withNegative(req.prompt, req.negative));
    form.append('n', String(n));
    form.append('size', openaiSize(req.width, req.height));
    form.append('quality', QUALITY);
    form.append('output_format', 'png');
    form.append('background', req.transparent ? 'transparent' : 'auto');
    form.append('image[]', blob(req.image), 'image.png');
    for (const [i, ref] of (req.references ?? []).entries()) form.append('image[]', blob(ref), `reference-${i}.png`);
    if (req.mask) form.append('mask', blob(req.mask), 'mask.png');
    const res = (await call('openai', `${BASE}/images/edits`, { method: 'POST', headers: auth(), body: form })) as ImagesResult;
    return imageResult(res, model, n, req);
  },
};
