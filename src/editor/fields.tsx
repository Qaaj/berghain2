import { useEffect, useLayoutEffect, useMemo, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from 'react';
import { FUNCTIONS, SIZES, VARIABLES, checkCondition, checkEffects, checkNumber, type Diagnostic } from '../graph/expr';
import { useDerived, type Derived } from './derived';

// Inline param fields: expression inputs with live checking and autocomplete, localised text areas, segmented enums.

export type ExprType = 'condition' | 'number-expr' | 'effects' | 'event';

interface Suggestion {
  label: string;
  insert: string;
  detail: string;
}

// What could go at the cursor: a function or variable name, or an id of the kind the enclosing call's argument wants
function suggest(src: string, cursor: number, type: ExprType, d: Derived): { from: number; items: Suggestion[] } {
  const before = src.slice(0, cursor);
  const m = before.match(/[A-Za-z_][A-Za-z0-9_.]*$/);
  const prefix = m ? m[0] : '';
  const from = cursor - prefix.length;
  const ids = (list: string[], detail: string) => list.map((id) => ({ label: id, insert: id, detail }));
  let items: Suggestion[] = [];

  if (type === 'event') {
    items = ids(d.vocab.event, 'event');
  } else {
    // Find the innermost open call before the prefix
    let depth = 0;
    let arg = 0;
    let fn: string | null = null;
    for (let i = from - 1; i >= 0; i--) {
      const ch = before[i];
      if (ch === ')') depth++;
      else if (ch === '(') {
        if (depth === 0) {
          fn = before.slice(0, i).match(/([A-Za-z_][A-Za-z0-9_.]*)\s*$/)?.[1] ?? null;
          break;
        }
        depth--;
      } else if (ch === ',' && depth === 0) arg++;
      else if (ch === ';' && depth === 0) break;
    }
    const kind = fn ? FUNCTIONS[fn]?.args[arg] : undefined;
    if (kind && kind !== 'num') {
      if (kind === 'step') {
        const mission = before.slice(0, from).match(/at\(\s*([A-Za-z0-9_.]+)\s*,\s*$/)?.[1];
        items = ids((mission && d.steps[mission]) || [], `step of ${mission ?? '?'}`);
      } else if (kind === 'size') items = ids(SIZES, 'size');
      else items = ids(d.vocab[kind] ?? [], kind);
    } else {
      const want = kind === 'num' || type === 'number-expr' ? ['num'] : type === 'effects' ? ['effect'] : ['bool', 'num'];
      items = [
        ...Object.entries(FUNCTIONS)
          .filter(([, f]) => want.includes(f.ret))
          .map(([name, f]) => ({ label: `${name}(${f.args.join(', ')})`, insert: `${name}(`, detail: f.doc })),
        ...(type !== 'effects' ? Object.entries(VARIABLES).map(([name, v]) => ({ label: name, insert: name, detail: v.doc })) : []),
      ];
    }
  }
  const p = prefix.toLowerCase();
  items = items.filter((s) => s.insert.toLowerCase().startsWith(p) && s.insert !== prefix);
  return { from, items: items.slice(0, 8) };
}

export function checkExpr(src: string, type: ExprType, d: Derived): Diagnostic[] {
  if (!src.trim()) return [];
  if (type === 'event') {
    const id = src.trim();
    if (!/^[a-z0-9_.]+$/.test(id)) return [{ message: 'event ids are lowercase dotted names', at: 0, severity: 'error' }];
    if (!(id in d.ctx.registry.events) && !d.uses.some((u) => u.kind === 'event' && u.id === id && u.write)) {
      return [{ message: `nothing emits '${id}'`, at: 0, severity: 'error' }];
    }
    return [];
  }
  const r = type === 'condition' ? checkCondition(src, d.ctx) : type === 'number-expr' ? checkNumber(src, d.ctx) : checkEffects(src, d.ctx);
  return r.diags;
}

// Controlled inputs inside React Flow nodes get their new props a frame late (the node data goes through React Flow's
// own store), which makes the DOM value jump back and eat keystrokes. Buffer locally and emit; adopt outside changes.
export function useBuffered<T>(outer: T, emit: (v: T) => void): [T, (v: T) => void] {
  const [v, setV] = useState(outer);
  const sent = useRef(outer);
  useEffect(() => {
    if (outer !== sent.current) {
      sent.current = outer;
      setV(outer);
    }
  }, [outer]);
  return [
    v,
    (n: T) => {
      sent.current = n;
      setV(n);
      emit(n);
    },
  ];
}

export function BufferedInput({ value, onChange, ...rest }: { value: string; onChange: (v: string) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [v, setV] = useBuffered(value, onChange);
  return <input {...rest} value={v} onChange={(e) => setV(e.target.value)} />;
}

export function ExprField({
  value: outer,
  type,
  onChange,
  placeholder,
  label,
  onRemove,
}: {
  value: string;
  type: ExprType;
  onChange: (v: string) => void;
  placeholder?: string;
  label?: string;
  onRemove?: () => void;
}) {
  const d = useDerived();
  const [value, setValue] = useBuffered(outer, onChange);
  const ref = useRef<HTMLInputElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const diags = useMemo(() => checkExpr(value, type, d), [value, type, d]);
  const sugg = useMemo(() => (cursor === null || dismissed ? null : suggest(value, cursor, type, d)), [value, cursor, type, d, dismissed]);
  const open = !!sugg && sugg.items.length > 0;
  const pendingCursor = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (pendingCursor.current !== null && ref.current) {
      ref.current.setSelectionRange(pendingCursor.current, pendingCursor.current);
      setCursor(pendingCursor.current);
      pendingCursor.current = null;
    }
  });
  useEffect(() => setActive(0), [sugg?.items.length, sugg?.from]);

  const accept = (s: Suggestion) => {
    if (!sugg || cursor === null) return;
    const next = value.slice(0, sugg.from) + s.insert + value.slice(cursor);
    pendingCursor.current = sugg.from + s.insert.length;
    setValue(next);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (open && sugg) {
      if (e.key === 'ArrowDown') return e.preventDefault(), setActive((a) => (a + 1) % sugg.items.length);
      if (e.key === 'ArrowUp') return e.preventDefault(), setActive((a) => (a - 1 + sugg.items.length) % sugg.items.length);
      if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), accept(sugg.items[active]);
      if (e.key === 'Escape') return e.preventDefault(), setDismissed(true);
    }
    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
    if (e.key === ' ' && e.ctrlKey) return e.preventDefault(), setDismissed(false);
  };

  const err = diags.find((x) => x.severity === 'error') ?? diags[0];
  return (
    <div className={`field expr ${err ? `has-${err.severity}` : ''}`}>
      {label && <span className="field-label">{label}</span>}
      <div className="expr-wrap nodrag nowheel">
        <input
          ref={ref}
          className="inset mono"
          spellCheck={false}
          value={value}
          title={value.length > 30 ? value : undefined}
          placeholder={placeholder ?? (type === 'effects' ? 'give(item); set(flag)' : type === 'event' ? 'event.id' : type === 'number-expr' ? 'price(item)' : 'has(item)')}
          onChange={(e) => {
            setDismissed(false);
            setCursor(e.target.selectionStart);
            setValue(e.target.value);
          }}
          onSelect={(e) => setCursor((e.target as HTMLInputElement).selectionStart)}
          onFocus={(e) => setCursor(e.target.selectionStart)}
          onBlur={() => setTimeout(() => setCursor(null), 120)}
          onKeyDown={onKey}
        />
        {onRemove && (
          <button className="icon-btn ghost" title="Remove field" onClick={onRemove} tabIndex={-1}>
            ×
          </button>
        )}
        {open && sugg && (
          <ul className="ac" role="listbox">
            {sugg.items.map((s, i) => (
              <li
                key={s.label}
                className={i === active ? 'on' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(s);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="ac-label">{s.label}</span>
                <span className="ac-detail">{s.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {err && (
        <div className={`diag ${err.severity}`}>
          {type !== 'event' && <span className="diag-at">{err.at}</span>}
          {err.message}
        </div>
      )}
    </div>
  );
}

// A localised string: local state while typing, written on blur (or after a pause) through the text endpoint
export function TextField({
  value,
  onCommit,
  placeholder,
  className = '',
  multiline = true,
}: {
  value: string | undefined;
  onCommit: (v: string) => void;
  placeholder?: string;
  className?: string;
  multiline?: boolean;
}) {
  const [v, setV] = useState(value ?? '');
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!focused) setV(value ?? '');
  }, [value, focused]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  useEffect(() => {
    if (!focused || v === (value ?? '')) return;
    const t = setTimeout(() => onCommit(v), 800);
    return () => clearTimeout(t);
  }, [v, focused, value, onCommit]);
  const missing = value === undefined;
  return (
    <textarea
      ref={ref}
      rows={1}
      className={`inset text nodrag nowheel ${missing ? 'missing' : ''} ${className}`}
      value={v}
      placeholder={placeholder}
      spellCheck
      onChange={(e) => setV(e.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        if (v !== (value ?? '')) onCommit(v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey && !multiline) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
        if (e.key === 'Escape') {
          setV(value ?? '');
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
    />
  );
}

export function Segmented({ options, value, onChange }: { options: string[]; value: string | undefined; onChange: (v: string) => void }) {
  return (
    <div className="seg nodrag">
      {options.map((o) => (
        <button key={o} className={o === value ? 'on' : ''} onClick={() => onChange(o)}>
          {o}
        </button>
      ))}
    </div>
  );
}

// A plain input that commits on blur / Enter (ids: renaming on every keystroke would churn edges and text keys)
export function CommitInput({
  value,
  onCommit,
  className = '',
  placeholder,
  validate,
  size,
}: {
  value: string;
  onCommit: (v: string) => void;
  className?: string;
  placeholder?: string;
  validate?: (v: string) => string | null;
  size?: number;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const err = v !== value && validate ? validate(v) : null;
  const commit = () => {
    if (v === value) return;
    if (validate?.(v)) return setV(value);
    onCommit(v);
  };
  return (
    <input
      className={`inset nodrag ${err ? 'bad' : ''} ${className}`}
      size={size}
      value={v}
      placeholder={placeholder}
      title={err ?? undefined}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setV(value);
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}
