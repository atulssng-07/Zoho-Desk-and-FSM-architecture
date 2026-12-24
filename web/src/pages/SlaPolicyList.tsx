/** 1.8 SLA Policies: each with its P1-P4 times. */
import { PageActions } from '../components/PageNav';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError, formatHours, type SlaPolicyRow } from '../api';
import { Can } from '../App';

const PRIORITIES = ['P1', 'P2', 'P3', 'P4'];

export function SlaPolicyList() {
  const [rows, setRows] = useState<SlaPolicyRow[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<SlaPolicyRow[]>('GET', '/sla-policies')
      .then(setRows)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load SLA policies.'));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>SLA Policies</h1>
          <p className="muted">First response and resolution times per priority. Work Orders with no AMC use the default policy.</p>
        </div>
        <PageActions>
        <div className="row-actions">
          <Link to="/sla/calendar" className="btn btn-secondary">
            Business hours & holidays
          </Link>
          <Can doc="SLA Policy" action="create">
          <Link to="/sla/new" className="btn">
            + Add policy
          </Link>
          </Can>
        </div>
        </PageActions>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {rows?.length === 0 && (
        <div className="alert alert-error" role="status">
          No SLA policy yet. Add one: the first policy becomes the default.
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Policy</th>
              {PRIORITIES.map((p) => (
                <th key={p}>{p} response / resolution</th>
              ))}
              <th>AMCs</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {!rows && (
              <tr>
                <td colSpan={7} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {rows?.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/sla/${p.id}/edit`} className="strong">
                    {p.policyName}
                  </Link>
                  {p.isDefault && (
                    <span className="badge badge-teal" style={{ marginLeft: 6 }}>
                      Default
                    </span>
                  )}
                </td>
                {PRIORITIES.map((pr) => {
                  const r = p.rules.find((x) => x.priority === pr);
                  return (
                    <td key={pr}>
                      {r ? (
                        <>
                          {formatHours(r.responseHrs)} / {formatHours(r.resolutionHrs)}
                          <div className="muted small">{r.businessHoursOnly ? (r.includeSaturday ? 'Office hours + Sat' : 'Office hours') : '24x7'}</div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  );
                })}
                <td>{p.amcCount}</td>
                <td>
                  <span className={p.isActive ? 'badge' : 'badge badge-grey'}>{p.isActive ? 'Active' : 'Switched off'}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
