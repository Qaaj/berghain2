import Anthropic from '@anthropic-ai/sdk';
import type { Provider, TextRequest, VisionRequest } from './types';
import { hasKey, key, tokens } from './util';

// Anthropic: text (writing image prompts, drafting) and vision (ranking variants). Official SDK.
// Models and prices from the claude-api reference (2026-11): $ per 1M input / output tokens.

const PRICES: Record<string, [number, number]> = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};
const MODELS = Object.keys(PRICES);
const IMAGE_TOKENS = 1600; // a ~1MP image; smaller ones cost less

let client: Anthropic | undefined;
const api = () => (client ??= new Anthropic({ apiKey: key('ANTHROPIC_API_KEY') }));

function cost(model: string, input: number, output: number): number | undefined {
  const p = PRICES[model];
  return p && (input * p[0] + output * p[1]) / 1e6;
}

const JSON_HINT = '\n\nAnswer with a single JSON object and nothing else.';

async function ask(model: string, system: string | undefined, content: Anthropic.Beta.BetaContentBlockParam[], maxTokens: number) {
  const res = await api().beta.messages.create({
    model,
    // Thinking is always on for the current models and counts against max_tokens, so leave room for it
    max_tokens: Math.max(maxTokens, 4000),
    output_config: { effort: 'low' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default', // a refused request is retried on a fallback model in the same call
    ...(system ? { system } : {}),
    messages: [{ role: 'user', content }],
  });
  if (res.stop_reason === 'refusal') throw new Error(`anthropic: the model declined (${res.stop_details?.category ?? 'no category'})`);
  const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  if (!text) throw new Error(`anthropic: empty answer (stop_reason ${res.stop_reason})`);
  return { text, usage: { model: res.model, costUsd: cost(model, res.usage.input_tokens, res.usage.output_tokens) } };
}

export const anthropic: Provider = {
  id: 'anthropic',
  label: 'Anthropic Claude',
  capabilities: ['text', 'vision'],
  models: { text: MODELS, vision: MODELS },
  envKeys: ['ANTHROPIC_API_KEY'],
  available: () => hasKey('ANTHROPIC_API_KEY'),

  estimate(cap, req) {
    if (cap !== 'text' && cap !== 'vision') return undefined;
    const r = req as TextRequest & VisionRequest;
    const model = r.model || MODELS[0];
    const input = tokens(r.prompt) + tokens(r.system) + (cap === 'vision' ? (r.images?.length || 4) * IMAGE_TOKENS : 0);
    return cost(model, input, (r as TextRequest).maxTokens ?? 2000);
  },

  async text(req) {
    const model = req.model || MODELS[0];
    return ask(model, req.system, [{ type: 'text', text: req.prompt + (req.json ? JSON_HINT : '') }], req.maxTokens ?? 2000);
  },

  async vision(req) {
    const model = req.model || MODELS[0];
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    req.images.forEach((im, i) => {
      content.push({ type: 'text', text: `Image ${i}:` });
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: im.data.toString('base64') } });
    });
    content.push({ type: 'text', text: req.prompt + (req.json ? JSON_HINT : '') });
    return ask(model, req.system, content, 2000);
  },
};
