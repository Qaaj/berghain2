import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { ROOT } from '../io';

// Client for art/scripts/pipeline_worker.py: one long-lived Python process that draws, runs the Pillow image ops and
// talks to Aseprite. The worker imports the drawing modules once, so it is restarted whenever art/scripts changes
// (the evaluator passes the scripts hash it saw).

const SCRIPT = join(ROOT, 'art/scripts/pipeline_worker.py');

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

class Worker {
  private proc: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private next = 1;
  private stderr: string[] = [];
  private dead?: Error;

  constructor(readonly scriptsHash: string) {
    this.proc = spawn(process.env.PYTHON ?? 'python3', [SCRIPT], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      let msg: { id: number; ok: boolean; result?: unknown; error?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        this.stderr.push(line);
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error ?? 'worker error'));
    });
    createInterface({ input: this.proc.stderr }).on('line', (line) => {
      this.stderr.push(line);
      if (this.stderr.length > 60) this.stderr.shift();
      if (process.env.GRAPH_DEBUG) console.error('[worker]', line);
    });
    const fail = (why: string) => {
      this.dead = new Error(`pipeline worker ${why}${this.stderr.length ? `:\n${this.stderr.slice(-15).join('\n')}` : ''}`);
      for (const p of this.pending.values()) p.reject(this.dead);
      this.pending.clear();
    };
    this.proc.on('exit', (code) => fail(`exited (${code})`));
    this.proc.on('error', (e) => fail(`could not start python3 (${e.message}); Pillow is needed, see npm run doctor`));
  }

  call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.proc.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
    });
  }

  get alive() {
    return !this.dead;
  }

  async close() {
    if (this.dead) return;
    this.proc.stdin.end();
    await new Promise((r) => this.proc.once('exit', r));
  }
}

let current: Worker | undefined;

export function worker(scriptsHash: string): Worker {
  if (current && (current.scriptsHash !== scriptsHash || !current.alive)) {
    void current.close();
    current = undefined;
  }
  return (current ??= new Worker(scriptsHash));
}

export async function stopWorker() {
  const w = current;
  current = undefined;
  await w?.close();
}
