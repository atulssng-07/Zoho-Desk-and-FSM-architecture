/** 1.6 Engineers: search and filter by zone, skill, status, lead. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, getMeta, getSkills, getZones, type EngineerList as ListData, type Skill, type Zone } from '../api';
import { Can } from '../App';

const STATUS_BADGE: Record<string, string> = { Active: 'badge', 'On leave': 'badge badge-amber', Left: 'badge badge-grey' };

export function EngineerList() {
  const [statuses, setStatuses] = useState<string[]>(['Active', 'On leave', 'Left']);
  useEffect(() => {
    getMeta().then((m) => setStatuses(m.optionsAll.engineerStatuses)).catch(() => undefined);
  }, []);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const zoneId = params.get('zoneId') ?? '';
  const skillId = params.get('skillId') ?? '';
  const status = params.get('status') ?? '';
  const canLead = params.get('canLead') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;

  const [data, setData] = useState<ListData | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [search, setSearch] = useState(q);
  const [error, setError] = useState('');

  useEffect(() => setSearch(q), [q]);
  useEffect(() => {
    getZones().then(setZones).catch(() => undefined);
    getSkills().then(setSkills).catch(() => undefined);
  }, []);

  useEffect(() => {
    const query = new URLSearchParams();
    if (q) query.set('q', q);
    if (zoneId) query.set('zoneId', zoneId);
    if (skillId) query.set('skillId', skillId);
    if (status) query.set('status', status);
    if (canLead) query.set('canLead', canLead);
    if (page > 1) query.set('page', String(page));
    setData(null);
    api<ListData>('GET', `/engineers?${query}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load engineers.'));
  }, [q, zoneId, skillId, status, canLead, page]);

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    update({ q: search.trim() });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Engineers</h1>
          <p className="muted">Field and service engineers, their base zone and skills.</p>
        </div>
        <div className="row-actions">
          <Link to="/skills" className="btn btn-secondary">
            Skills list
          </Link>
          <Can doc="Engineer" action="create">
          <Link to="/engineers/new" className="btn">
            + Add engineer
          </Link>
          </Can>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="filters" onSubmit={submit}>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee ID, mobile" aria-label="Search engineers" />
        <select value={zoneId} onChange={(e) => update({ zoneId: e.target.value })} aria-label="Zone">
          <option value="">All zones</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>
              {z.name}
            </option>
          ))}
        </select>
        <select value={skillId} onChange={(e) => update({ skillId: e.target.value })} aria-label="Skill">
          <option value="">All skills</option>
          {skills.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => update({ status: e.target.value })} aria-label="Status">
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={canLead} onChange={(e) => update({ canLead: e.target.value })} aria-label="Can lead">
          <option value="">Lead: any</option>
          <option value="yes">Can lead</option>
          <option value="no">Cannot lead</option>
        </select>
        <button type="submit" className="btn btn-secondary">
          Search
        </button>
        {(q || zoneId || skillId || status || canLead) && (
          <Link to="/engineers" className="link">
            Clear
          </Link>
        )}
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Engineer</th>
              <th>Employee ID</th>
              <th>Mobile</th>
              <th>Zone</th>
              <th>Skills</th>
              <th>Jobs/day</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={7} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  No engineers found.
                </td>
              </tr>
            )}
            {data?.items.map((e) => (
              <tr key={e.id}>
                <td>
                  <Link to={`/engineers/${e.id}/edit`}>{e.engineerName}</Link>
                  {e.canLead && <span className="badge badge-blue" style={{ marginLeft: 6 }}>Lead</span>}
                  {e.designation && <div className="muted small">{e.designation}</div>}
                </td>
                <td className="mono">{e.erpnextEmployeeId}</td>
                <td>{e.mobile}</td>
                <td>{e.zone}</td>
                <td>{e.skills.length ? e.skills.join(', ') : <span className="muted">—</span>}</td>
                <td>{e.maxJobsPerDay}</td>
                <td>
                  <span className={STATUS_BADGE[e.status] ?? 'badge'}>{e.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <div className="step-links">
          {data.page > 1 && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page - 1) })}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {data.page} of {data.pages} · {data.total} engineers
          </span>
          {data.page < data.pages && (
            <button type="button" className="link-btn" onClick={() => update({ page: String(data.page + 1) })}>
              Next →
            </button>
          )}
        </div>
      )}
    </>
  );
}
