/** Zone drop-down grouped by state, and the zone that covers a city. */
import type { Zone } from '../api';

const ACROSS = 'Across states';

/** Active zone whose locations include the city (same state first, then zones across states). */
export function zoneForPlace(zones: Zone[], state: string, city: string): Zone | null {
  const c = city.trim().toLowerCase();
  if (!c) return null;
  const has = (z: Zone) => z.isActive && (z.locations ?? []).some((l) => l.toLowerCase() === c);
  return zones.find((z) => has(z) && z.state === state) ?? zones.find((z) => has(z) && !z.state) ?? null;
}

export function ZoneSelect({
  zones,
  value,
  onChange,
  state = '',
  keepId,
  attrs,
}: {
  zones: Zone[];
  value: string;
  onChange: (v: string) => void;
  state?: string;
  keepId?: number | null;
  attrs?: Record<string, unknown>;
}) {
  const usable = zones.filter((z) => z.isActive || z.id === keepId);
  const groups = new Map<string, Zone[]>();
  for (const z of usable) {
    const g = z.state || ACROSS;
    groups.set(g, [...(groups.get(g) ?? []), z]);
  }
  // The site's state first, then zones across states, then the other states A-Z
  const order = [...groups.keys()].sort((a, b) => {
    const rank = (g: string) => (g === state ? 0 : g === ACROSS ? 1 : 2);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} {...attrs}>
      <option value="">Choose…</option>
      {order.map((g) => (
        <optgroup key={g} label={g === state ? `${g} (this site)` : g}>
          {groups.get(g)!.map((z) => (
            <option key={z.id} value={z.id}>
              {z.name}
              {!z.isActive ? ' (off)' : ''}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
