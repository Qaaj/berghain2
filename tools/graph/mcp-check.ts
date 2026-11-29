import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT } from './io';

// End-to-end check of the MCP server (npm run graph-mcp-check): spawns it over stdio like Claude Code does, drives a
// typical agent session (read jule, edit a condition, validate, simulate, run the npc pipeline, look at a thumbnail),
// then reverts the edit and checks the file is byte-identical and no Python worker is left behind.

type Res = { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };

const JULE = join(ROOT, 'content/dialogue/jule.graph.json');
const before = readFileSync(JULE, 'utf8');
const log = (...a: unknown[]) => console.log(...a);
let failed = 0;
const check = (ok: boolean, what: string) => {
  log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failed++;
};

const transport = new StdioClientTransport({ command: 'npx', args: ['tsx', 'tools/graph/mcp.ts'], cwd: ROOT, stderr: 'pipe' });
let protocolErrors = 0;
transport.onerror = (e) => {
  protocolErrors++;
  log('transport error:', e.message);
};
const client = new Client({ name: 'mcp-check', version: '1.0.0' });
await client.connect(transport);
const serverPid = transport.pid;
const tree: number[] = [serverPid!];
function descendants(pid: number): number[] {
  let kids: number[] = [];
  try {
    kids = execSync(`pgrep -P ${pid}`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number);
  } catch {
    // no children
  }
  return kids.flatMap((k) => [k, ...descendants(k)]);
}

const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Res;
const textOf = (r: Res) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

try {
  const { tools } = await client.listTools();
  log(`tools (${tools.length}): ${tools.map((t) => t.name).join(', ')}`);
  check(tools.length >= 25, 'lists the tools');

  const g = await call('get_graph', { graph: 'jule' });
  check(!g.isError && textOf(g).includes('[ask] dialogue.line'), 'get_graph jule (summary)');
  log(textOf(g).split('\n').slice(0, 6).join('\n'));

  const original = '!flag(jule.asked_why)';
  const edited = '!flag(jule.asked_why) && chapter >= 2';
  const set = await call('set_param', { graph: 'dialogue:jule', node: 'ask', path: 'choices[why].when', value: edited });
  check(!set.isError && readFileSync(JULE, 'utf8').includes(edited), `set_param ask choices[why].when = ${edited}`);

  const v = await call('validate');
  check(!v.isError, `validate: ${textOf(v).split('\n').pop()}`);

  const sim = await call('simulate', { state: { chapter: 1 }, steps: ['boot', 'talk jule: sure, why'] });
  check(!!sim.isError && textOf(sim).includes("doesn't offer 'why'"), 'simulate: the edited condition hides "why" in chapter 1');
  const sim2 = await call('simulate', { steps: ['boot', 'give cigarettes', 'talk jule: sure, why, deal, take'], expect: { money: 1000, missions: { jule_errand: 'asked' } } });
  check(!sim2.isError, 'simulate: in chapter 2 "why" is offered and the tenner arrives');
  log(textOf(sim2).split('\n').slice(0, 14).join('\n'));

  const run = await call('run_pipeline', { graph: 'npc', aseprite: false });
  const runRes = JSON.parse(textOf(run)) as { ok: boolean; nodes: { id: string; status: string }[] };
  check(!run.isError && runRes.ok, `run_pipeline npc: ${runRes.nodes.map((n) => `${n.id}=${n.status}`).join(' ')}`);

  const out = await call('get_node_output', { graph: 'npc', node: 'jule_talk' });
  const img = out.content.find((c) => c.type === 'image');
  check(!out.isError && !!img && img.mimeType === 'image/png', `get_node_output npc/jule_talk returns an image (${img?.data?.length ?? 0} base64 chars)`);

  const cost = await call('regenerate', { graph: 'experiments', nodes: ['gen'] });
  check(!!cost.isError && textOf(cost).startsWith('Not called'), `regenerate without confirm_cost_usd refuses: ${textOf(cost).split('\n')[0].slice(0, 90)}`);

  const types = await call('node_types', { kind: 'dialogue' });
  check(textOf(types).includes('"has"') && textOf(types).includes('dialogue.line'), 'node_types includes node docs and expression functions');

  const revert = await call('set_param', { graph: 'dialogue:jule', node: 'ask', path: 'choices[why].when', value: original });
  check(!revert.isError && readFileSync(JULE, 'utf8') === before, 'reverted: jule.graph.json is byte-identical to before');
} finally {
  if (readFileSync(JULE, 'utf8') !== before) {
    // Leave the repo as we found it even if a step threw
    const { writeFileSync } = await import('node:fs');
    writeFileSync(JULE, before);
  }
  // npx -> tsx -> node: remember the whole process tree so we can check all of it exits
  tree.push(...descendants(serverPid!));
  await client.close();
}

await new Promise((r) => setTimeout(r, 500));
const workers = (() => {
  try {
    return execSync(`pgrep -f '${join(ROOT, 'art/scripts/pipeline_worker.py')}'`, { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
})();
check(!workers, `no pipeline worker left running${workers ? ` (pids ${workers})` : ''}`);
const alive = tree.filter((pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
});
check(!alive.length, `server process tree exited (${tree.join(', ')})${alive.length ? `; still alive: ${alive.join(', ')}` : ''}`);
check(protocolErrors === 0, 'stdout carried only protocol messages');
log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
