/**
 * Maps (OpenStreetMap + Leaflet): a map with markers and lines, a pin picker,
 * and phone-position helpers. No API key needed.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef, useState } from 'react';

export type LatLng = { lat: number; lng: number };
export const DEFAULT_CENTER: LatLng = { lat: 30.3165, lng: 78.0322 }; // Dehradun

export type MarkerKind = 'site' | 'engineer' | 'me' | 'base' | 'live' | 'stale' | 'moving' | 'atsite';
export type MapMarker = { id: string; point: LatLng; kind: MarkerKind; label?: string; title?: string; popup?: string; accuracyM?: number | null };
export type MapLine = { id: string; points: [number, number][]; color?: string; dashed?: boolean };

const iconCache = new Map<string, L.DivIcon>();
function iconFor(kind: MarkerKind, label = '') {
  const key = `${kind}|${label}`;
  let icon = iconCache.get(key);
  if (!icon) {
    const isPin = kind === 'site' || kind === 'base';
    icon = L.divIcon({
      className: `map-icon map-${kind}`,
      html: isPin ? `<span class="pin"><b>${kind === 'base' ? '⌂' : ''}</b></span>${label ? `<em>${escapeHtml(label)}</em>` : ''}` : `<span class="dot"></span>${label ? `<em>${escapeHtml(label)}</em>` : ''}`,
      iconSize: isPin ? [28, 36] : [20, 20],
      iconAnchor: isPin ? [14, 34] : [10, 10],
      popupAnchor: isPin ? [0, -30] : [0, -10],
    });
    iconCache.set(key, icon);
  }
  return icon;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

type TileConfig = { url: string; attribution: string; maxZoom: number };
const OSM: TileConfig = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
  maxZoom: 19,
};
// Tile source comes from the server (.env MAP_TILE_URL), loaded once
let tileConfig: Promise<TileConfig> | null = null;
let loaded: TileConfig | null = null;
const loadTileConfig = () =>
  (tileConfig ??= fetch('/api/public/map-config', { credentials: 'same-origin' })
    .then((r) => (r.ok ? (r.json() as Promise<TileConfig>) : OSM))
    .then((c) => (loaded = c?.url ? c : OSM))
    .catch(() => (loaded = OSM)));
void loadTileConfig(); // start early, before the first map opens

function baseLayer() {
  const start = loaded ?? OSM;
  const layer = L.tileLayer(start.url, {
    maxZoom: start.maxZoom,
    attribution: start.attribution,
    // OpenStreetMap needs the site address (Referer) or it shows "Access blocked"
    referrerPolicy: 'strict-origin-when-cross-origin',
    crossOrigin: false,
  } as L.TileLayerOptions);
  void loadTileConfig().then((c) => {
    if (c.url === start.url && c.attribution === start.attribution) return;
    layer.options.maxZoom = c.maxZoom;
    const map = (layer as unknown as { _map?: L.Map })._map;
    if (map?.attributionControl) {
      map.attributionControl.removeAttribution(start.attribution);
      map.attributionControl.addAttribution(c.attribution);
    }
    layer.options.attribution = c.attribution;
    layer.setUrl(c.url);
  });
  return layer;
}

/**
 * A map showing markers and lines. `fitKey`: when it changes, the view fits all markers again
 * (so a 20-second refresh does not jump the map while someone is looking around).
 */
export function MapView({
  markers,
  lines = [],
  height = 360,
  fitKey,
  focus,
  onMarkerClick,
  className,
}: {
  markers: MapMarker[];
  lines?: MapLine[];
  height?: number | string;
  fitKey?: string;
  focus?: LatLng | null;
  onMarkerClick?: (id: string) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const clickRef = useRef(onMarkerClick);
  clickRef.current = onMarkerClick;
  const fitted = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!box.current) return;
    const m = L.map(box.current, { zoomControl: true, attributionControl: true }).setView([DEFAULT_CENTER.lat, DEFAULT_CENTER.lng], 11);
    baseLayer().addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const l of lines) {
      if (l.points.length < 2) continue;
      L.polyline(l.points, { color: l.color ?? '#1d5fbf', weight: 4, opacity: 0.8, dashArray: l.dashed ? '6 8' : undefined }).addTo(g);
    }
    for (const mk of markers) {
      if (mk.accuracyM && mk.accuracyM > 20 && mk.accuracyM < 3000) {
        L.circle([mk.point.lat, mk.point.lng], { radius: mk.accuracyM, color: '#1d5fbf', weight: 1, fillOpacity: 0.08 }).addTo(g);
      }
      const marker = L.marker([mk.point.lat, mk.point.lng], { icon: iconFor(mk.kind, mk.label), title: mk.title ?? mk.label ?? '' }).addTo(g);
      if (mk.popup) marker.bindPopup(mk.popup);
      marker.on('click', () => clickRef.current?.(mk.id));
    }
    const key = fitKey ?? markers.map((x) => x.id).join(',');
    if (fitted.current !== key && markers.length) {
      fitted.current = key;
      const pts = [...markers.map((x) => [x.point.lat, x.point.lng] as [number, number]), ...lines.flatMap((l) => l.points)];
      if (pts.length === 1) m.setView(pts[0]!, 15);
      else m.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 16 });
    }
  }, [markers, lines, fitKey]);

  useEffect(() => {
    if (focus && map.current) map.current.setView([focus.lat, focus.lng], Math.max(map.current.getZoom(), 14));
  }, [focus]);

  return <div ref={box} className={`map-box${className ? ` ${className}` : ''}`} style={{ height }} />;
}

/** Pin picker: tap the map or drag the pin. */
export function PinPicker({ value, onChange, height = 320, hint }: { value: LatLng | null; onChange: (p: LatLng) => void; height?: number; hint?: LatLng | null }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pin = useRef<L.Marker | null>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    if (!box.current) return;
    const start = value ?? hint ?? DEFAULT_CENTER;
    const m = L.map(box.current).setView([start.lat, start.lng], value ? 17 : hint ? 15 : 12);
    baseLayer().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => change.current(round(e.latlng)));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
      pin.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    if (!value) {
      pin.current?.remove();
      pin.current = null;
      return;
    }
    if (!pin.current) {
      pin.current = L.marker([value.lat, value.lng], { draggable: true, icon: iconFor('site'), autoPan: true }).addTo(m);
      pin.current.on('dragend', () => change.current(round(pin.current!.getLatLng())));
    } else pin.current.setLatLng([value.lat, value.lng]);
    if (!m.getBounds().pad(-0.1).contains([value.lat, value.lng])) m.setView([value.lat, value.lng], Math.max(m.getZoom(), 16));
  }, [value]);

  return <div ref={box} className="map-box map-picker" style={{ height }} />;
}

const round = (p: { lat: number; lng: number }): LatLng => ({ lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 });

export type Fix = LatLng & { accuracyM: number; speedKmh: number | null; heading: number | null; at: string };

export function toFix(pos: GeolocationPosition): Fix {
  const c = pos.coords;
  return {
    lat: Math.round(c.latitude * 1e6) / 1e6,
    lng: Math.round(c.longitude * 1e6) / 1e6,
    accuracyM: Math.round(c.accuracy),
    speedKmh: c.speed == null || Number.isNaN(c.speed) ? null : Math.round(c.speed * 36) / 10,
    heading: c.heading == null || Number.isNaN(c.heading) ? null : Math.round(c.heading),
    at: new Date(pos.timestamp || Date.now()).toISOString(),
  };
}

export function geoErrorText(err: GeolocationPositionError | Error) {
  if ('code' in err) {
    if (err.code === 1) return 'Location is blocked. Allow location for this site in the browser settings, then try again.';
    if (err.code === 2) return 'The phone could not find its position. Turn on GPS / Location and go near a window or outside.';
    if (err.code === 3) return 'Finding the position took too long. Try again outside, with GPS on.';
  }
  return err.message || 'Could not read the position.';
}

/**
 * Best phone position within `waitMs`: keeps listening until accuracy is good
 * (≤ 30 m) or time is up, then gives the best one seen.
 */
export function getPosition(waitMs = 20_000, goodM = 30): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('This browser cannot read the location.'));
    if (!window.isSecureContext) return reject(new Error('Location needs the https:// address of the app.'));
    let best: Fix | null = null;
    let done = false;
    const finish = (err?: GeolocationPositionError) => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(id);
      clearTimeout(timer);
      if (best) resolve(best);
      else reject(err ?? new Error('No position.'));
    };
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const f = toFix(pos);
        if (!best || f.accuracyM < best.accuracyM) best = f;
        if (f.accuracyM <= goodM) finish();
      },
      (err) => {
        if (err.code === 1 || !best) finish(err);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: waitMs },
    );
    const timer = setTimeout(() => finish(), waitMs);
  });
}

/** Watch the phone position while a component is shown. */
export function useWatchPosition(on: boolean) {
  const [fix, setFix] = useState<Fix | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!on || !('geolocation' in navigator)) return;
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        setFix(toFix(pos));
        setError('');
      },
      (err) => setError(geoErrorText(err)),
      { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [on]);
  return { fix, error };
}

export function metresBetween(a: LatLng, b: LatLng) {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const distanceText = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10_000 ? 0 : 1)} km` : `${Math.round(m)} m`);

export const directionsUrl = (to: LatLng) => `https://www.google.com/maps/dir/?api=1&destination=${to.lat},${to.lng}&travelmode=driving`;
export const pointUrl = (p: LatLng) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;

/** Time ago in words, short. */
export function ago(iso: string | Date | null | undefined) {
  if (!iso) return 'never';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
