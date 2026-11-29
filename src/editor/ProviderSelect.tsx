import { useEffect, useState } from 'react';
import { api, type ProviderInfo } from './api';

// Providers for a capability, fetched from the dev server (which reads listProviders(); keys never leave it)

const cache = new Map<string, Promise<ProviderInfo[]>>();
export function useProviders(capability?: string): ProviderInfo[] | null {
  const [list, setList] = useState<ProviderInfo[] | null>(null);
  useEffect(() => {
    const k = capability ?? '';
    if (!cache.has(k)) cache.set(k, api.providers(capability).catch(() => []));
    let live = true;
    void cache.get(k)!.then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, [capability]);
  return list;
}

export function ProviderSelect({ capability, value, onChange }: { capability?: string; value: string | undefined; onChange: (v: string | undefined) => void }) {
  const list = useProviders(capability);
  return (
    <select className="inset nodrag" value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">auto{list && !list.some((p) => p.available) ? ' (none configured)' : ''}</option>
      {(list ?? []).map((p) => (
        <option key={p.id} value={p.id} disabled={!p.available}>
          {p.label}
          {p.available ? '' : ` (needs ${p.envKeys.join(', ')})`}
        </option>
      ))}
    </select>
  );
}
