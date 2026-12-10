/**
 * Engineer's trip tracker: while "On the way", the phone sends its position.
 *  - every 30 s, or sooner after moving 100 m (not more than every 15 s)
 *  - points are queued when there is no network and sent later (up to 500)
 *  - keeps the screen on while travelling (where the phone allows), because a
 *    web app cannot send its location from the background
 *  - survives a page reload (the trip is remembered on this phone)
 */
import { api, ApiError } from './api';
import { metresBetween, toFix, type Fix } from './components/maps';

type Point = { latitude: number; longitude: number; accuracyM: number; speedKmh: number | null; heading: number | null; recordedAt: string };
export type TrackerState = { callId: number | null; sending: boolean; lastSentAt: string | null; queued: number; error: string; fix: Fix | null; screenOn: boolean };

const KEY = 'hdp.trip';
const QKEY = 'hdp.trip.queue';
const listeners = new Set<(s: TrackerState) => void>();
let state: TrackerState = { callId: null, sending: false, lastSentAt: null, queued: 0, error: '', fix: null, screenOn: false };
let watchId: number | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let lastQueued: Fix | null = null;
let lastQueuedAt = 0;
let wakeLock: { release: () => Promise<void> } | null = null;

const emit = (patch: Partial<TrackerState>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
};

export function subscribeTracker(fn: (s: TrackerState) => void) {
  listeners.add(fn);
  fn(state);
  return () => void listeners.delete(fn);
}

const readQueue = (): Point[] => {
  try {
    return JSON.parse(localStorage.getItem(QKEY) ?? '[]') as Point[];
  } catch {
    return [];
  }
};
const writeQueue = (q: Point[]) => {
  try {
    localStorage.setItem(QKEY, JSON.stringify(q.slice(-500)));
  } catch {
    /* storage full or blocked: points stay in memory only */
  }
  emit({ queued: Math.min(q.length, 500) });
};

async function keepScreenOn() {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    if (!nav.wakeLock || document.visibilityState !== 'visible' || wakeLock) return;
    wakeLock = await nav.wakeLock.request('screen');
    emit({ screenOn: true });
    (wakeLock as unknown as EventTarget).addEventListener?.('release', () => {
      wakeLock = null;
      emit({ screenOn: false });
    });
  } catch {
    emit({ screenOn: false });
  }
}

function onFix(f: Fix) {
  emit({ fix: f, error: '' });
  const now = Date.now();
  const moved = lastQueued ? metresBetween(lastQueued, f) : Infinity;
  if (now - lastQueuedAt < 15_000 || (moved < 100 && now - lastQueuedAt < 30_000)) return;
  lastQueued = f;
  lastQueuedAt = now;
  writeQueue([...readQueue(), { latitude: f.lat, longitude: f.lng, accuracyM: f.accuracyM, speedKmh: f.speedKmh, heading: f.heading, recordedAt: f.at }]);
  void flush();
}

let flushing = false;
export async function flush() {
  const q = readQueue();
  if (flushing || !q.length) return;
  flushing = true;
  emit({ sending: true });
  try {
    await api('POST', '/my/locations', { points: q.slice(0, 500), callId: state.callId });
    writeQueue(readQueue().slice(q.length));
    emit({ lastSentAt: new Date().toISOString(), error: '' });
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 422)) {
      writeQueue([]); // not an engineer / bad data: drop, do not retry forever
      emit({ error: err.message });
    } else emit({ error: 'No network: positions are kept and sent later.' });
  } finally {
    flushing = false;
    emit({ sending: false });
  }
}

function startWatching() {
  if (watchId !== null || !('geolocation' in navigator)) return;
  watchId = navigator.geolocation.watchPosition((pos) => onFix(toFix(pos)), (err) => emit({ error: err.code === 1 ? 'Location is blocked: allow it in the browser settings.' : 'Waiting for GPS…' }), {
    enableHighAccuracy: true,
    maximumAge: 5_000,
    timeout: 60_000,
  });
  timer = setInterval(() => void flush(), 30_000);
  void keepScreenOn();
}

function stopWatching() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (timer) clearInterval(timer);
  timer = null;
  void wakeLock?.release().catch(() => undefined);
  wakeLock = null;
}

/** Start sharing for a call (after "On the way"). */
export function startTrip(callId: number) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ callId, since: new Date().toISOString() }));
  } catch {
    /* private mode: works until the page is closed */
  }
  lastQueuedAt = 0;
  lastQueued = null;
  emit({ callId, error: '' });
  startWatching();
}

/** Stop sharing (Reached, cancelled, or the call ended). Sends what is left. */
export function stopTrip() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  stopWatching();
  void flush();
  emit({ callId: null });
}

/** On app start: carry on a trip that was running before the page was closed. */
export function resumeTrip() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { callId: number; since: string } | null;
    // A trip older than 12 hours was forgotten: stop it
    if (saved && Date.now() - Date.parse(saved.since) < 12 * 3_600_000) startTrip(saved.callId);
    else if (saved) localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  if (readQueue().length) void flush();
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.callId) {
    void keepScreenOn();
    void flush();
  }
});
window.addEventListener('online', () => void flush());
