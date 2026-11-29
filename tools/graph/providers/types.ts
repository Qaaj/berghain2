// Model providers behind the content tools (docs/content-graphs.md, decision 7). Nodes ask for a capability, not a
// vendor; an adapter declares which capabilities it has. To add a provider: one file in this folder implementing
// Provider, plus one line in index.ts. Adapters run in Node only (Vite plugin, CLI, MCP) and read keys from env.

export type Capability = 'text' | 'image.generate' | 'image.edit' | 'vision';

export interface Png {
  data: Buffer; // PNG bytes
  width: number;
  height: number;
}

export interface TextRequest {
  model?: string; // provider default when left out
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  json?: boolean; // ask for a single JSON object back
}

export interface ImageRequest {
  model?: string;
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  count?: number; // variants, default 1
  seed?: number; // honoured where the provider supports it
  references?: Png[]; // style/subject references
  transparent?: boolean;
}

export interface EditRequest extends ImageRequest {
  image: Png;
  mask?: Png; // white = repaint
}

export interface VisionRequest {
  model?: string;
  system?: string;
  prompt: string;
  images: Png[];
  json?: boolean;
}

export interface Usage {
  costUsd?: number; // best estimate, for the editor's "this will cost" prompt and logs
  model: string;
}

export interface Provider {
  id: string; // "anthropic", "openai", "gemini", ...
  label: string;
  capabilities: Capability[];
  models: Partial<Record<Capability, string[]>>; // first entry is the default
  envKeys: string[]; // env vars it needs, e.g. ["ANTHROPIC_API_KEY"]
  available(): boolean; // keys present
  estimate?(cap: Capability, req: TextRequest | ImageRequest | VisionRequest): number | undefined; // USD
  text?(req: TextRequest): Promise<{ text: string; usage: Usage }>;
  generateImage?(req: ImageRequest): Promise<{ images: Png[]; usage: Usage }>;
  editImage?(req: EditRequest): Promise<{ images: Png[]; usage: Usage }>;
  vision?(req: VisionRequest): Promise<{ text: string; usage: Usage }>;
}
