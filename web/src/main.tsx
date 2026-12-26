import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import '@fontsource-variable/inter';
import './styles.css';
import { registerServiceWorker } from './push';

// Customer links (/l/… site location, /t/… live tracking, /feedback/… and old /f/… feedback) open without a login
const isPublic = /^\/(l|t|f|feedback)\//.test(window.location.pathname);
const PublicApp = lazy(() => import('./public/PublicApp').then((m) => ({ default: m.PublicApp })));

if (!isPublic) {
  // Phone notifications, and an engineer's trip that was running before the page closed
  void registerServiceWorker();
  // The GPS tracker (and its map code) loads only when an engineer's trip was running
  try {
    if (localStorage.getItem('hdp.trip') || localStorage.getItem('hdp.trip.queue')) void import('./tracker').then((m) => m.resumeTrip());
  } catch {
    /* storage blocked */
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      {isPublic ? (
        <Suspense fallback={<p className="container loading">Loading…</p>}>
          <PublicApp />
        </Suspense>
      ) : (
        <App />
      )}
    </BrowserRouter>
  </StrictMode>,
);
