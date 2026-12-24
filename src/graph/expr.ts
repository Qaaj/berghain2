import type { FlowState, MessageSize, Registry } from './types';

// The condition/effect language used inside flow graphs (docs/content-graphs.md, "Expressions"). Deliberately small:
// every function is listed in FUNCTIONS with typed arguments, so the editor can autocomplete and the validator can
// reject unknown items, flags, missions and events before the game ever runs.

export type Ast =
  | { k: 'num'; v: number; at: number }
  | { k: 'sym'; v: string; at: number }
  | { k: 'call'; fn: string; args: Ast[]; at: number }
  | { k: 'un'; op: '!' | '-'; a: Ast; at: number }
  | { k: 'bin'; op: BinOp; a: Ast; b: Ast; at: number };

type BinOp = '&&' | '||' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '+' | '-' | '*';

export interface Diagnostic {
  message: string;
  at: number; // character offset in the expression
  severity: 'error' | 'warning';
}

export class ExprError extends Error {
  constructor(
    message: string,
    public at: number,
  ) {
    super(message);
  }
}

// --- Lexer / parser ------------------------------------------------------------------------------------------------

interface Tok {
  t: 'num' | 'id' | 'str' | 'op' | 'end';
  v: string;
  at: number;
}

const OPS = ['&&', '||', '==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '!', '(', ')', ',', ';'];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const at = i;
    if (/[0-9]/.test(ch)) {
      while (i < src.length && /[0-9_]/.test(src[i])) i++;
      out.push({ t: 'num', v: src.slice(at, i).replace(/_/g, ''), at });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      // Dotted ids (jule.done, levels.level1.chapter2.text) are one token
      while (i < src.length && /[A-Za-z0-9_.]/.test(src[i])) i++;
      out.push({ t: 'id', v: src.slice(at, i), at });
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < src.length && src[i] !== '"') i++;
      if (i >= src.length) throw new ExprError('unterminated string', at);
      out.push({ t: 'str', v: src.slice(at + 1, i), at });
      i++;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`unexpected '${ch}'`, at);
    out.push({ t: 'op', v: op, at });
    i += op.length;
  }
  out.push({ t: 'end', v: '', at: src.length });
  return out;
}

const PREC: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5, '*': 6 };

class Parser {
  private i = 0;
  constructor(private toks: Tok[]) {}

  private peek() {
    return this.toks[this.i];
  }
  private next() {
    return this.toks[this.i++];
  }
  private expect(v: string) {
    const t = this.next();
    if (t.v !== v || t.t === 'str') throw new ExprError(`expected '${v}'`, t.at);
  }
  atEnd() {
    return this.peek().t === 'end';
  }
  pos() {
    return this.peek().at;
  }
  eat(v: string) {
    if (this.peek().t === 'op' && this.peek().v === v) {
      this.i++;
      return true;
    }
    return false;
  }

  expr(min = 0): Ast {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      const p = t.t === 'op' ? PREC[t.v] : undefined;
      if (p === undefined || p <= min) return a;
      this.next();
      a = { k: 'bin', op: t.v as BinOp, a, b: this.expr(p), at: t.at };
    }
  }

  private unary(): Ast {
    const t = this.peek();
    if (t.t === 'op' && (t.v === '!' || t.v === '-')) {
      this.next();
      return { k: 'un', op: t.v, a: this.unary(), at: t.at };
    }
    return this.primary();
  }

  private primary(): Ast {
    const t = this.next();
    if (t.t === 'num') return { k: 'num', v: Number(t.v), at: t.at };
    if (t.t === 'str') return { k: 'sym', v: t.v, at: t.at };
    if (t.t === 'id') {
      if (this.eat('(')) {
        const args: Ast[] = [];
        if (!this.eat(')')) {
          do args.push(this.expr());
          while (this.eat(','));
          this.expect(')');
        }
        return { k: 'call', fn: t.v, args, at: t.at };
      }
      return { k: 'sym', v: t.v, at: t.at };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = this.expr();
      this.expect(')');
      return e;
    }
    throw new ExprError(t.t === 'end' ? 'unexpected end' : `unexpected '${t.v}'`, t.at);
  }
}

export function parseExpr(src: string): Ast {
  const p = new Parser(lex(src));
  const e = p.expr();
  if (!p.atEnd()) throw new ExprError('unexpected text after expression', p.pos());
  return e;
}

// Effects: statements separated by ';' (a trailing ';' is fine)
export function parseEffects(src: string): Ast[] {
  const p = new Parser(lex(src));
  const out: Ast[] = [];
  while (!p.atEnd()) {
    if (p.eat(';')) continue;
    out.push(p.expr());
    if (!p.atEnd() && !p.eat(';')) throw new ExprError("expected ';' between effects", p.pos());
  }
  return out;
}

// --- Function table ------------------------------------------------------------------------------------------------

// What a symbol argument names; the validator checks each against the registry or the other graphs
export type ArgKind = 'item' | 'flag' | 'mission' | 'step' | 'event' | 'const' | 'key' | 'size' | 'here' | 'num';
type Ret = 'bool' | 'num' | 'effect';

export interface FnDef {
  args: ArgKind[];
  optional?: number; // how many trailing args may be left out
  ret: Ret;
  doc: string;
}

export const FUNCTIONS: Record<string, FnDef> = {
  has: { args: ['item'], ret: 'bool', doc: 'the player carries at least one' },
  count: { args: ['item'], ret: 'num', doc: 'how many the player carries' },
  flag: { args: ['flag'], ret: 'bool', doc: 'a remembered fact is set' },
  price: { args: ['item'], ret: 'num', doc: "the item's price in cents (registry)" },
  const: { args: ['const'], ret: 'num', doc: 'a named number (registry constants)' },
  started: { args: ['mission'], ret: 'bool', doc: 'the mission was ever started' },
  active: { args: ['mission'], ret: 'bool', doc: 'started and not finished' },
  done: { args: ['mission'], ret: 'bool', doc: 'finished with outcome done' },
  failed: { args: ['mission'], ret: 'bool', doc: 'finished with outcome failed' },
  at: { args: ['mission', 'step'], ret: 'bool', doc: 'the mission is at this step' },
  here: { args: ['here'], ret: 'bool', doc: "place graphs: the scene says this applies here (meta.here lists them, e.g. the station, 'arriving')" },

  give: { args: ['item'], ret: 'effect', doc: 'the player gets the item' },
  take: { args: ['item', 'num'], optional: 1, ret: 'effect', doc: 'the player hands one over, or this many: take(bottle, count(bottle))' },
  pay: { args: ['num'], ret: 'effect', doc: 'the player receives cents' },
  charge: { args: ['num'], ret: 'effect', doc: 'the player pays cents' },
  set: { args: ['flag'], ret: 'effect', doc: 'remember a fact' },
  unset: { args: ['flag'], ret: 'effect', doc: 'forget a fact' },
  emit: { args: ['event'], ret: 'effect', doc: 'announce an event missions and the story can wait on' },
  start: { args: ['mission'], ret: 'effect', doc: 'start a mission' },
  chapter: { args: ['num'], ret: 'effect', doc: 'set the chapter' },
  pass: { args: ['num'], ret: 'effect', doc: 'this many minutes of the night go by' },
  message: { args: ['key', 'size'], optional: 1, ret: 'effect', doc: 'show a localised message' },
};

export const VARIABLES: Record<string, { ret: 'num'; doc: string }> = {
  money: { ret: 'num', doc: 'wallet in cents' },
  chapter: { ret: 'num', doc: 'current chapter' },
  time: { ret: 'num', doc: 'minutes since 22:00; the night ends at 480 (06:00)' },
};

export const SIZES: MessageSize[] = ['small', 'medium', 'large'];

// --- Checking ------------------------------------------------------------------------------------------------------

// Every id an expression mentions, by kind: used for cross-graph lint and "who emits/listens to this" in the editor
export interface Ref {
  kind: ArgKind;
  id: string;
  fn: string;
  mission?: string; // for kind 'step'
  at: number;
}

export interface CheckContext {
  registry: Registry;
  missions: Record<string, string[]>; // mission id -> step node ids; story counts as a mission
  here?: string[]; // what here() may name in the graph being checked (a place's meta.here); unchecked when absent
}

type Type = 'bool' | 'num' | 'effect' | 'sym';

export function checkCondition(src: string, ctx: CheckContext) {
  return check(src, ctx, 'bool');
}
export function checkNumber(src: string, ctx: CheckContext) {
  return check(src, ctx, 'num');
}
export function checkEffects(src: string, ctx: CheckContext) {
  return check(src, ctx, 'effect');
}

function check(src: string, ctx: CheckContext, want: 'bool' | 'num' | 'effect') {
  const diags: Diagnostic[] = [];
  const refs: Ref[] = [];
  let asts: Ast[];
  try {
    asts = want === 'effect' ? parseEffects(src) : [parseExpr(src)];
  } catch (e) {
    if (e instanceof ExprError) return { diags: [{ message: e.message, at: e.at, severity: 'error' as const }], refs };
    throw e;
  }
  const err = (message: string, at: number) => diags.push({ message, at, severity: 'error' });

  const typeOf = (a: Ast): Type => {
    switch (a.k) {
      case 'num':
        return 'num';
      case 'sym':
        if (a.v in VARIABLES) return 'num';
        err(`unknown name '${a.v}'`, a.at);
        return 'num';
      case 'un': {
        const t = typeOf(a.a);
        if (a.op === '!' && t !== 'bool') err("'!' needs a condition", a.at);
        if (a.op === '-' && t !== 'num') err("'-' needs a number", a.at);
        return a.op === '!' ? 'bool' : 'num';
      }
      case 'bin': {
        const l = typeOf(a.a);
        const r = typeOf(a.b);
        if (a.op === '&&' || a.op === '||') {
          if (l !== 'bool' || r !== 'bool') err(`'${a.op}' joins conditions`, a.at);
          return 'bool';
        }
        if (l !== 'num' || r !== 'num') err(`'${a.op}' needs numbers`, a.at);
        return a.op === '+' || a.op === '-' || a.op === '*' ? 'num' : 'bool';
      }
      case 'call': {
        const def = FUNCTIONS[a.fn];
        if (!def) {
          err(`unknown function '${a.fn}'`, a.at);
          return 'bool';
        }
        const min = def.args.length - (def.optional ?? 0);
        if (a.args.length < min || a.args.length > def.args.length) {
          err(`${a.fn}() takes ${min === def.args.length ? min : `${min}-${def.args.length}`} argument(s)`, a.at);
        }
        a.args.forEach((arg, i) => {
          const kind = def.args[i];
          if (!kind) return;
          if (kind === 'num') {
            if (typeOf(arg) !== 'num') err(`${a.fn}() needs a number`, arg.at);
            return;
          }
          if (arg.k !== 'sym') return err(`${a.fn}() needs a ${kind} name`, arg.at);
          const ref: Ref = { kind, id: arg.v, fn: a.fn, at: arg.at };
          if (kind === 'step' && a.args[0]?.k === 'sym') ref.mission = a.args[0].v;
          refs.push(ref);
          checkRef(ref, ctx, err);
        });
        return def.ret;
      }
    }
  };

  for (const a of asts) {
    const t = typeOf(a);
    if (want === 'effect' && t !== 'effect') err('not an effect (give, take, pay, set, emit, ...)', a.at);
    if (want !== 'effect' && t === 'effect') err(`'${(a as { fn?: string }).fn}' is an effect, not a value`, a.at);
    else if (want === 'bool' && t !== 'bool' && t !== 'effect') err('expected a condition', a.at);
    else if (want === 'num' && t !== 'num' && t !== 'effect') err('expected a number', a.at);
  }
  return { diags, refs };
}

function checkRef(ref: Ref, ctx: CheckContext, err: (m: string, at: number) => void) {
  const { registry: r } = ctx;
  switch (ref.kind) {
    case 'item':
      if (!(ref.id in r.items)) err(`unknown item '${ref.id}'`, ref.at);
      else if (ref.fn === 'price' && r.items[ref.id].price === undefined) err(`item '${ref.id}' has no price`, ref.at);
      break;
    case 'const':
      if (!(ref.id in r.constants)) err(`unknown constant '${ref.id}'`, ref.at);
      break;
    case 'mission':
      if (!(ref.id in ctx.missions)) err(`unknown mission '${ref.id}'`, ref.at);
      break;
    case 'step':
      if (ref.mission && ctx.missions[ref.mission] && !ctx.missions[ref.mission].includes(ref.id)) {
        err(`mission '${ref.mission}' has no step '${ref.id}'`, ref.at);
      }
      break;
    case 'size':
      if (!SIZES.includes(ref.id as MessageSize)) err(`size is one of ${SIZES.join(', ')}`, ref.at);
      break;
    case 'here':
      if (ctx.here && !ctx.here.includes(ref.id)) {
        err(ctx.here.length ? `here() is one of ${ctx.here.join(', ')} (meta.here)` : `here() needs the place's meta.here to list '${ref.id}'`, ref.at);
      }
      break;
    // flags, events and keys are checked across all graphs by validate.ts (set somewhere / emitted somewhere / exists)
  }
}

// --- Evaluation ----------------------------------------------------------------------------------------------------

export interface EvalEnv {
  state: FlowState;
  registry: Registry;
  here?: string[]; // set while a place runs (FlowRuntime.enter / interact)
}

export function evaluate(a: Ast, env: EvalEnv): number | boolean {
  const { state, registry } = env;
  switch (a.k) {
    case 'num':
      return a.v;
    case 'sym':
      if (a.v === 'money') return state.money;
      if (a.v === 'chapter') return state.chapter;
      if (a.v === 'time') return state.time;
      throw new ExprError(`unknown name '${a.v}'`, a.at);
    case 'un':
      return a.op === '!' ? !evaluate(a.a, env) : -(evaluate(a.a, env) as number);
    case 'bin': {
      if (a.op === '&&') return !!evaluate(a.a, env) && !!evaluate(a.b, env);
      if (a.op === '||') return !!evaluate(a.a, env) || !!evaluate(a.b, env);
      const l = evaluate(a.a, env) as number;
      const r = evaluate(a.b, env) as number;
      switch (a.op) {
        case '==': return l === r;
        case '!=': return l !== r;
        case '<': return l < r;
        case '<=': return l <= r;
        case '>': return l > r;
        case '>=': return l >= r;
        case '+': return l + r;
        case '-': return l - r;
        case '*': return l * r;
      }
      throw new ExprError(`bad operator`, a.at);
    }
    case 'call': {
      const s = (i: number) => (a.args[i] as { v: string }).v;
      const m = () => state.missions[s(0)];
      switch (a.fn) {
        case 'has': return state.inventory.includes(s(0));
        case 'count': return state.inventory.filter((x) => x === s(0)).length;
        case 'flag': return state.flags.includes(s(0));
        case 'price': return registry.items[s(0)]?.price ?? 0;
        case 'const': return registry.constants[s(0)] ?? 0;
        case 'started': return m() !== undefined;
        case 'active': return m() !== undefined && m() !== 'done' && m() !== 'failed';
        case 'done': return m() === 'done';
        case 'failed': return m() === 'failed';
        case 'at': return m() === s(1);
        case 'here': return !!env.here?.includes(s(0));
      }
      throw new ExprError(`'${a.fn}' is an effect, not a value`, a.at);
    }
  }
}

// A resolved effect, for the runtime to apply and the game to show
export type Effect =
  | { fn: 'take'; id: string; count: number }
  | { fn: 'give' | 'set' | 'unset' | 'emit' | 'start'; id: string }
  | { fn: 'pay' | 'charge' | 'chapter' | 'pass'; n: number }
  | { fn: 'message'; key: string; size: MessageSize };

export function resolveEffect(a: Ast, env: EvalEnv): Effect {
  if (a.k !== 'call') throw new ExprError('not an effect', a.at);
  const sym = (i: number) => (a.args[i] as { v: string }).v;
  switch (a.fn) {
    case 'take':
      return { fn: 'take', id: sym(0), count: a.args[1] ? (evaluate(a.args[1], env) as number) : 1 };
    case 'give':
    case 'set':
    case 'unset':
    case 'emit':
    case 'start':
      return { fn: a.fn, id: sym(0) };
    case 'pay':
    case 'charge':
    case 'chapter':
    case 'pass':
      return { fn: a.fn, n: evaluate(a.args[0], env) as number };
    case 'message':
      return { fn: 'message', key: sym(0), size: (a.args[1] ? sym(1) : 'medium') as MessageSize };
  }
  throw new ExprError(`'${a.fn}' is not an effect`, a.at);
}

// Parse cache: graphs are re-evaluated every frame a scene polls them, the strings never change between edits
const cache = new Map<string, Ast | Ast[]>();
export function cachedExpr(src: string): Ast {
  let a = cache.get('e:' + src);
  if (!a) cache.set('e:' + src, (a = parseExpr(src)));
  return a as Ast;
}
export function cachedEffects(src: string): Ast[] {
  let a = cache.get('f:' + src);
  if (!a) cache.set('f:' + src, (a = parseEffects(src)));
  return a as Ast[];
}
