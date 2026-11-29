import { sayKey } from '../../src/graph/places';
import { lookup } from '../../src/graph/validate';
import type { DialogueChoice, Graph, GraphNode, PlaceBranch, PlaceInteractParams, PlaceSayParams, Registry } from '../../src/graph/types';

// Which nodes can be drafted, and the localisation keys a draft of one writes
export const DRAFTABLE = ['dialogue.line', 'place.say'];

export function draftKeys(graph: Graph, node: GraphNode, draft: Draft): Record<string, string> {
  if (node.type === 'place.say') return { [sayKey(graph.id, node)]: draft.line };
  const keys: Record<string, string> = { [`talk.${graph.id}.${node.id}.line`]: draft.line };
  for (const [c, v] of Object.entries(draft.choices)) keys[`talk.${graph.id}.${node.id}.${c}`] = v;
  return keys;
}

// Adapter-agnostic prompt for drafting dialogue text (docs/content-graphs.md, decision 4: design time only). Builds the
// context a writer would want (tone notes, who the NPC is, what was said just before and after, what each choice does)
// and parses the model's JSON answer. The Vite plugin, the CLI and the MCP server all call these two functions and
// hand the prompt to whichever `text` provider is configured.

export interface DraftContext {
  graph: Graph;
  node: GraphNode;
  registry: Registry;
  missions: Graph[]; // mission graphs, for the notes of missions this node starts or reads
  text: Record<string, unknown>; // localisation tree of the language being drafted
  lang: string;
  instruction?: string; // optional extra direction from the editor ("shorter", "angrier")
}

export interface Draft {
  line: string;
  choices: Record<string, string>;
}

const say = (ctx: DraftContext, node: string, key: string) => {
  const v = lookup(ctx.text, `talk.${ctx.graph.id}.${node}.${key}`);
  return typeof v === 'string' ? v : undefined;
};

function describeLine(ctx: DraftContext, n: GraphNode) {
  const choices = (n.params.choices as DialogueChoice[] | undefined) ?? [];
  const parts = [`  [${n.id}] NPC: ${JSON.stringify(say(ctx, n.id, 'line') ?? '(no text yet)')}`];
  for (const c of choices) parts.push(`    choice ${c.id}: ${JSON.stringify(say(ctx, n.id, c.id) ?? '(no text yet)')}`);
  return parts.join('\n');
}

export function buildDraftPrompt(ctx: DraftContext): { system: string; prompt: string } {
  if (ctx.node.type === 'place.say') return buildSayPrompt(ctx);
  const { graph: g, node: n, registry } = ctx;
  const npc = registry.npcs[g.id];
  const choices = (n.params.choices as DialogueChoice[] | undefined) ?? [];

  const before = g.edges.filter((e) => e.to[0] === n.id).map((e) => ({ node: g.nodes.find((x) => x.id === e.from[0]), socket: e.from[1] }));
  const after = choices.map((c) => {
    const e = g.edges.find((x) => x.from[0] === n.id && x.from[1] === `choice:${c.id}`);
    return { choice: c, next: e && g.nodes.find((x) => x.id === e.to[0]) };
  });

  // Missions this node touches, so the model knows what the errand is about
  const exprs = choices.flatMap((c) => [c.when, c.do, c.price]).filter(Boolean).join(' ');
  const missions = ctx.missions.filter((m) => new RegExp(`\\b${m.id}\\b`).test(exprs));

  const lines: string[] = [];
  lines.push(`Game: Berghain2, a pixel-art side-scroller set in Neukölln, Berlin. Short, dry, contemporary dialogue.`);
  lines.push(`Language: ${ctx.lang === 'de' ? 'German' : 'English'}.`);
  lines.push(`NPC: ${g.title ?? g.id} (${g.id}).${npc?.notes ? ` ${npc.notes}` : ''}`);
  if (g.notes) lines.push(`Conversation notes: ${g.notes}`);
  for (const m of missions) lines.push(`Mission ${m.id} (${m.title ?? m.id}): ${m.notes ?? ''}`);
  lines.push('');
  if (before.length) {
    lines.push('Lines that lead here (and which choice the player picked):');
    for (const b of before) {
      if (!b.node) continue;
      if (b.node.type === 'dialogue.line') lines.push(describeLine(ctx, b.node) + `\n    -> picked ${b.socket.replace('choice:', '')}`);
      else lines.push(`  conversation start, branch ${b.socket}`);
    }
    lines.push('');
  }
  lines.push(`Write node [${n.id}]. Current text:`);
  lines.push(describeLine(ctx, n));
  lines.push('');
  if (choices.length) {
    lines.push('What each choice does (game rules; the text must fit them):');
    for (const { choice: c, next } of after) {
      const rules = [c.when && `only offered when ${c.when}`, c.price && `costs ${c.price} cents`, c.do && `effects: ${c.do}`].filter(Boolean);
      const nxt = next ? `leads to [${next.id}] ${JSON.stringify(say(ctx, next.id, 'line') ?? '')}` : 'ends the conversation';
      lines.push(`  ${c.id}: ${rules.join('; ') || 'no conditions or effects'}; ${nxt}`);
    }
    lines.push('');
  }
  if (ctx.instruction) lines.push(`Direction from the writer: ${ctx.instruction}\n`);
  lines.push(
    `Answer with one JSON object and nothing else: {"line": "<what the NPC says>", "choices": {${choices.map((c) => `"${c.id}": "<player reply>"`).join(', ')}}}.`,
  );
  lines.push(`Keep the NPC line under 200 characters and each reply under 60. A '|' in a line separates variants shown on repeat visits; keep it only if the current text uses it. Placeholders like {money} must stay.`);

  return {
    system: 'You write dialogue for a small pixel-art game. You answer with a single JSON object and no commentary.',
    prompt: lines.join('\n'),
  };
}

const SPEAKER: Record<string, string> = {
  player: 'the player character (a punk with a green mohawk)',
  target: 'the thing or person the player is interacting with',
  keeper: 'the shopkeeper behind the counter',
};

function buildSayPrompt(ctx: DraftContext): { system: string; prompt: string } {
  const { graph: g, node: n } = ctx;
  const p = n.params as PlaceSayParams;
  const said = (id: string) => {
    const node = g.nodes.find((x) => x.id === id);
    const v = node && lookup(ctx.text, sayKey(g.id, node));
    return typeof v === 'string' ? v : undefined;
  };
  // Walk back to the interact/enter node this bubble hangs off, collecting the bubbles before it
  const before: string[] = [];
  let origin = '';
  for (let at = n.id, guard = 0; guard < 20; guard++) {
    const e = g.edges.find((x) => x.to[0] === at);
    const from = e && g.nodes.find((x) => x.id === e.from[0]);
    if (!e || !from) break;
    if (from.type === 'place.say') {
      before.unshift(`  [${from.id}] ${(from.params as PlaceSayParams).speaker ?? 'target'}: ${JSON.stringify(said(from.id) ?? '(no text yet)')}`);
      at = from.id;
      continue;
    }
    const ip = from.params as PlaceInteractParams;
    const branch = (ip.branches ?? []).find((b: PlaceBranch) => `branch:${b.id}` === e.from[1]);
    const when = branch ? `when ${branch.when ?? 'always'}` : 'when no other branch holds';
    origin = from.type === 'place.interact' ? `the player uses '${ip.target}' (${when})` : `the player arrives (${when})`;
    break;
  }
  const next = g.edges.find((x) => x.from[0] === n.id && x.from[1] === 'then');
  const after = next && g.nodes.find((x) => x.id === next.to[0]);

  const lines: string[] = [];
  lines.push(`Game: Berghain2, a pixel-art side-scroller set in Neukölln, Berlin. Short, dry, contemporary lines.`);
  lines.push(`Language: ${ctx.lang === 'de' ? 'German' : 'English'}.`);
  lines.push(`Place: ${g.title ?? g.id} (${g.id}).${g.notes ? ` ${g.notes}` : ''}`);
  if (origin) lines.push(`This speech bubble shows when ${origin}.`);
  lines.push(`Who says it: ${SPEAKER[p.speaker ?? 'target'] ?? p.speaker}.`);
  if (p.do) lines.push(`What happens as it is said (game rules; the text must fit them): ${p.do}`);
  const vars = ['money', ...(p.vars ?? []).map((v) => v.id)];
  lines.push(`Placeholders it may use, shown as euro amounts: ${vars.map((v) => `{${v}}`).join(', ')}${(p.vars ?? []).length ? ` (${(p.vars ?? []).map((v) => `${v.id} = ${v.value}`).join('; ')})` : ''}.`);
  if (before.length) lines.push(`Bubbles just before it:\n${before.join('\n')}`);
  if (after?.type === 'place.say') lines.push(`The bubble right after it: ${JSON.stringify(said(after.id) ?? '(no text yet)')}`);
  lines.push('');
  lines.push(`Write bubble [${n.id}]. Current text: ${JSON.stringify(said(n.id) ?? '(no text yet)')}`);
  if (ctx.instruction) lines.push(`Direction from the writer: ${ctx.instruction}`);
  lines.push('');
  lines.push(`Answer with one JSON object and nothing else: {"line": "<the bubble text>"}.`);
  lines.push(`Keep it under 70 characters; it is a speech bubble. A '|' separates variants picked at random; keep that shape if the current text uses it. Placeholders like {money} must stay.`);
  return {
    system: 'You write short in-world lines for a small pixel-art game. You answer with a single JSON object and no commentary.',
    prompt: lines.join('\n'),
  };
}

export function parseDraft(text: string, choiceIds: string[]): Draft {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('the model did not answer with JSON');
  const raw = JSON.parse(m[0]) as { line?: unknown; choices?: Record<string, unknown> };
  if (typeof raw.line !== 'string') throw new Error('the draft has no "line"');
  const choices: Record<string, string> = {};
  for (const id of choiceIds) {
    const v = raw.choices?.[id];
    if (typeof v === 'string') choices[id] = v;
  }
  return { line: raw.line, choices };
}
