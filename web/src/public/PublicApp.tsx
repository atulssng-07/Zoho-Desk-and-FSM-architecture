/** Pages customers open from a link, without logging in. */
import { Route, Routes } from 'react-router';
import { ShareSiteLocation } from './ShareSiteLocation';
import { TrackVisit } from './TrackVisit';
import { FeedbackForm } from './FeedbackForm';
import { BrandingProvider, Logo, useBranding } from '../branding';

export function PublicApp() {
  return (
    <BrandingProvider>
      <Routes>
        {/* The feedback portal has its own light, customer-facing look */}
        <Route path="/feedback/:token" element={<FeedbackForm />} />
        <Route path="/f/:token" element={<FeedbackForm />} />
        <Route path="*" element={<PublicFrame />} />
      </Routes>
    </BrandingProvider>
  );
}

function PublicFrame() {
  const { branding } = useBranding();
  return (
    <div className="public">
      <header className="public-head">
        <Logo dark height={30} showName={false} />
        <span className="brand">{branding.shortName || branding.companyName} Service</span>
      </header>
      <main className="public-main">
        <Routes>
          <Route path="/l/:token" element={<ShareSiteLocation />} />
          <Route path="/t/:token" element={<TrackVisit />} />
          <Route path="*" element={<p className="muted">This link is not valid.</p>} />
        </Routes>
      </main>
    </div>
  );
}
