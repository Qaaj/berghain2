# Model providers

Pipeline nodes ask for a *capability* (`text`, `vision`, `image.generate`, `image.edit`), not a vendor. Each file here
is one adapter implementing `Provider` from `types.ts`; `index.ts` registers them in order of preference (a node with
an empty `provider` param gets the first one that has a key).

| Adapter | Capabilities | Key (in `.env.local`) | API |
|---|---|---|---|
| `anthropic.ts` | text, vision | `ANTHROPIC_API_KEY` | official `@anthropic-ai/sdk` |
| `openai.ts` | text, vision, image.generate, image.edit | `OPENAI_API_KEY` | REST: Responses API, Images API |
| `gemini.ts` | text, vision, image.generate, image.edit | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | REST: Interactions API |

Keys live in `.env.local` at the repo root (git-ignored); real environment variables win. Adapters run in Node only,
so keys never reach the browser, and errors never include them.

Providers are only called on an explicit regenerate (`npm run graph -- run pipeline:x --regenerate node`); everything
else reads pinned results from `art/generated/`. See `docs/content-graphs.md`, decisions 7 and 8.

## Adding a provider (Replicate/Flux, Stability, a local ComfyUI...)

1. Create `tools/graph/providers/<id>.ts` exporting a `Provider`:
   - `id`, `label`, `capabilities`
   - `models`: per capability, the default model first
   - `envKeys` and `available()` (use `hasKey` from `util.ts`; a local server can check an env var with its URL)
   - `estimate(cap, req)`: dollars for one call, or `undefined` if unknown (the editor shows it before Generate)
   - the methods for its capabilities: `text`, `vision`, `generateImage`, `editImage`. Return PNG bytes (`Png`, see
     `pngFromBase64`) and `usage.costUsd` when the API reports it. Honour `count` (loop if the API has no `n`),
     `seed` where supported, and fold `negative` into the prompt (`withNegative`) if the API has no negative prompt.
2. Add it to `PROVIDERS` in `index.ts`.
3. `npm run build` type-checks it. With a key in `.env.local`, prove it with one tiny call per capability, e.g. a
   pipeline node with `provider` set to your id and `--regenerate` on it.

Use `call()` from `util.ts` for REST requests: it turns HTTP failures into one readable line without echoing headers.

## Known gaps

- `EditRequest.mask` is "white = repaint"; OpenAI's edit endpoint wants transparent = repaint. The OpenAI adapter
  passes the mask through as-is, so draw masks in OpenAI's convention until a conversion lands.
- Gemini's image API has no seed or variant count: the adapter makes one request per variant and ignores `seed`.
- Prices are hard-coded estimates from the vendors' pages (2026-11). Gemini text has none.
