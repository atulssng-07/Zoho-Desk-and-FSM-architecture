/** Pages customers open from a link, without logging in. */
import { Route, Routes } from 'react-router';
import { ShareSiteLocation } from './ShareSiteLocation';
import { TrackVisit } from './TrackVisit';
import { FeedbackForm } from './FeedbackForm';

export function PublicApp() {
  return (
    <div className="public">
      <header className="public-head">
        <span className="brand">Dreamzcraft Service</span>
      </header>
      <main className="public-main">
        <Routes>
          <Route path="/l/:token" element={<ShareSiteLocation />} />
          <Route path="/t/:token" element={<TrackVisit />} />
          <Route path="/f/:token" element={<FeedbackForm />} />
          <Route path="*" element={<p className="muted">This link is not valid.</p>} />
        </Routes>
      </main>
    </div>
  );
}
