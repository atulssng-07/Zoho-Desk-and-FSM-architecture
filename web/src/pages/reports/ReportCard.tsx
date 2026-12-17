/** Service report box on a visit page: start / continue / view, and its status. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../../api';
import { useCan } from '../../App';

type R = { context: unknown; canStart: boolean; report: { id: number; reportNo: string; status: string; editable: boolean; reviewRemarks: string; checklist: { ok: boolean }[] } | null };

export function ReportCard({ callId, status }: { callId: number; status: string }) {
  const [d, setD] = useState<R | null>(null);
  const can = useCan('Service Report', 'read');
  useEffect(() => {
    if (!can) return;
    api<R>('GET', `/calls/${callId}/service-report`)
      .then(setD)
      .catch(() => setD(null));
  }, [callId, status, can]);
  if (!d || (!d.report && !d.canStart && status !== 'Completed')) return null;
  const r = d.report;
  const left = r ? r.checklist.filter((i) => !i.ok).length : 0;
  return (
    <div className={`card sr-callcard${r?.status === 'Rejected' ? ' warn' : ''}`}>
      <div>
        <strong>📄 Service report</strong>{' '}
        {r ? (
          <>
            <span className="mono small">{r.reportNo}</span> <span className={`chip st-${r.status.toLowerCase()}`}>{r.status === 'Submitted' ? 'Awaiting verification' : r.status === 'Rejected' ? 'Sent back' : r.status}</span>
            {r.editable && left > 0 && <span className="muted small"> · {left} item{left > 1 ? 's' : ''} left</span>}
            {r.status === 'Rejected' && r.reviewRemarks && <div className="small">{r.reviewRemarks}</div>}
          </>
        ) : status === 'Completed' ? (
          <span className="chip chip-warn">Not made</span>
        ) : (
          <span className="muted small">Fill it before leaving site. Submitting it completes this visit.</span>
        )}
      </div>
      {r ? (
        <Link className={`btn btn-small${r.editable ? '' : ' btn-secondary'}`} to={r.editable ? `/calls/${callId}/report` : `/service-reports/${r.id}`}>
          {r.editable ? (r.status === 'Rejected' ? 'Correct & resubmit' : 'Continue report') : 'View report'}
        </Link>
      ) : d.canStart ? (
        <Link className="btn btn-small" to={`/calls/${callId}/report`}>
          Start report
        </Link>
      ) : null}
    </div>
  );
}
