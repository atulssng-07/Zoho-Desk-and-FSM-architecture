/** Small map helpers: distance on the ground, coordinate checks, Google Maps links. */

export type Point = { lat: number; lng: number };

/** Straight-line distance in metres (haversine). */
export function metresBetween(a: Point, b: Point): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Sites and bases are in India. */
export const IN_INDIA = (p: Point) => p.lat >= 6 && p.lat <= 38 && p.lng >= 68 && p.lng <= 98;

export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function toPoint(lat: unknown, lng: unknown): Point | null {
  const a = typeof lat === 'string' ? Number(lat.trim()) : lat;
  const b = typeof lng === 'string' ? Number(lng.trim()) : lng;
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  return { lat: a, lng: b };
}

/**
 * Reads a position from what people paste: "30.3165, 78.0322", or a Google Maps
 * link with @lat,lng / q=lat,lng / ll= / destination= / !3d..!4d..
 */
export function parseLocationText(text: string): Point | null {
  const t = decodeURIComponent(text.trim());
  const pick = (re: RegExp) => {
    const m = t.match(re);
    return m ? toPoint(m[1], m[2]) : null;
  };
  const found =
    pick(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/) ?? // exact pin in place links
    pick(/[?&](?:q|query|ll|destination|daddr|center)=(?:loc:)?(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/) ??
    pick(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/) ??
    pick(/^(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)$/);
  return found && IN_INDIA(found) ? { lat: round6(found.lat), lng: round6(found.lng) } : null;
}

/** Short Google Maps share links that must be opened to find the pin. */
export const SHORT_MAP_LINK = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps)\/[A-Za-z0-9_-]+\/?(\?.*)?$/;
const MAP_HOSTS = /^https:\/\/((www|maps)\.google\.(com|co\.in)|maps\.app\.goo\.gl|goo\.gl)\//;

/** Opens a short Google Maps link (only Google hosts, at most 4 hops) and reads the pin. */
export async function resolveMapLink(url: string, fetchFn: typeof fetch = fetch): Promise<Point | null> {
  let current = url.trim();
  for (let hop = 0; hop < 4; hop++) {
    const direct = parseLocationText(current);
    if (direct) return direct;
    if (!MAP_HOSTS.test(current)) return null;
    const res = await fetchFn(current, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
    const next = res.headers.get('location');
    if (!next) {
      // Some pages carry the pin only in the page itself
      if (res.status === 200) return parseLocationText((await res.text()).slice(0, 200_000).match(/https:\/\/www\.google\.[^"' ]+@-?\d+\.\d+,-?\d+\.\d+[^"' ]*/)?.[0] ?? '');
      return null;
    }
    current = new URL(next, current).toString();
  }
  return parseLocationText(current);
}

/** A Google Maps link that opens turn-by-turn directions on the phone. */
export const directionsLink = (to: Point, from?: Point) =>
  `https://www.google.com/maps/dir/?api=1${from ? `&origin=${from.lat},${from.lng}` : ''}&destination=${to.lat},${to.lng}&travelmode=driving`;
