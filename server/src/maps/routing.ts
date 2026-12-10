/**
 * Road distance between two points from an OSRM server (free, OpenStreetMap roads).
 * Results are kept in route_cache. If the server cannot be reached, the
 * straight-line distance × ROAD_FACTOR is used and marked "estimated".
 */
import { and, eq } from 'drizzle-orm';
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { routeCache } from '../db/schema.js';
import { metresBetween, type Point } from './geo.js';

export type RoutingFetch = (url: string, init?: RequestInit) => Promise<Response>;
export type RoadDistance = { km: number; minutes: number; method: 'road' | 'estimated'; note?: string };

const r5 = (n: number) => Math.round(n * 1e5) / 1e5;
const r2 = (n: number) => Math.round(n * 100) / 100;
const CACHE_DAYS = 180;

/** Estimate when the road service is down: straight line × factor, at 30 km/h in hills and towns. */
export function estimate(from: Point, to: Point, factor: number): RoadDistance {
  const km = r2((metresBetween(from, to) / 1000) * factor);
  return { km, minutes: Math.round((km / 30) * 60), method: 'estimated' };
}

async function osrm(maps: Config['maps'], from: Point, to: Point, fetchFn: RoutingFetch, geometry: boolean) {
  const url = `${maps.routingUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=${geometry ? 'full&geometries=geojson' : 'false'}&alternatives=false`;
  const res = await fetchFn(url, { signal: AbortSignal.timeout(maps.timeoutSeconds * 1000), headers: { 'User-Agent': 'HelpDeskPro/1.0 (Dreamzcraft)' } });
  if (!res.ok) throw new Error(`Road service answered HTTP ${res.status}`);
  const body = (await res.json()) as { code?: string; routes?: { distance: number; duration: number; geometry?: { coordinates: [number, number][] } }[] };
  const route = body.routes?.[0];
  if (body.code !== 'Ok' || !route) throw new Error(`Road service found no road route (${body.code ?? 'no answer'})`);
  return route;
}

export async function roadDistance(db: Db, maps: Config['maps'], from: Point, to: Point, fetchFn: RoutingFetch = fetch): Promise<RoadDistance> {
  const key = { fromLat: r5(from.lat), fromLng: r5(from.lng), toLat: r5(to.lat), toLng: r5(to.lng) };
  const [hit] = await db
    .select()
    .from(routeCache)
    .where(and(eq(routeCache.fromLat, key.fromLat), eq(routeCache.fromLng, key.fromLng), eq(routeCache.toLat, key.toLat), eq(routeCache.toLng, key.toLng)))
    .limit(1);
  if (hit && Date.now() - hit.fetchedAt.getTime() < CACHE_DAYS * 86_400_000) return { km: hit.distanceKm, minutes: hit.minutes, method: 'road' };

  try {
    const route = await osrm(maps, from, to, fetchFn, false);
    const km = r2(route.distance / 1000);
    const minutes = Math.round(route.duration / 60);
    await db
      .insert(routeCache)
      .values({ ...key, distanceKm: km, minutes })
      .onConflictDoUpdate({ target: [routeCache.fromLat, routeCache.fromLng, routeCache.toLat, routeCache.toLng], set: { distanceKm: km, minutes, fetchedAt: new Date() } });
    return { km, minutes, method: 'road' };
  } catch (err) {
    return { ...estimate(from, to, maps.roadFactor), note: (err as Error).message };
  }
}

/** Road line for drawing on the map (not cached: it starts from where the engineer is now). */
export async function routeLine(maps: Config['maps'], from: Point, to: Point, fetchFn: RoutingFetch = fetch) {
  try {
    const route = await osrm(maps, from, to, fetchFn, true);
    return {
      km: r2(route.distance / 1000),
      minutes: Math.round(route.duration / 60),
      method: 'road' as const,
      line: (route.geometry?.coordinates ?? []).map(([lng, lat]) => [lat, lng] as [number, number]),
    };
  } catch {
    const e = estimate(from, to, maps.roadFactor);
    return { ...e, line: [[from.lat, from.lng], [to.lat, to.lng]] as [number, number][] };
  }
}
