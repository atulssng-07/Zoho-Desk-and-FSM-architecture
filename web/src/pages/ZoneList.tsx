/** Setup → Zones: zones by state, with the cities / areas each covers. */
import { PageActions } from '../components/PageNav';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, getMeta, type Zone } from '../api';
import { useCan } from '../App';

type Form = { id: number | null; name: string; state: string; locations: string; notes: string; isActive: boolean };
const EMPTY: Form = { id: null, name: '', state: 'Uttarakhand', locations: '', notes: '', isActive: true };
const ACROSS = 'Across states';

export function ZoneList() {
  const [zones, setZones] = useState<Zone[] | null>(null);
  const [states, setStates] = useState<string[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const [showOff, setShowOff] = useState(false);
  const canCreate = useCan('Zone', 'create');
  const canWrite = useCan('Zone', 'write');
  const canDelete = useCan('Zone', 'delete');

  const load = useCallback(() => {
    api<Zone[]>('GET', '/zones')
      .then(setZones)
      .catch((err) => setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not load zones.' }));
  }, []);
  useEffect(() => {
    load();
    getMeta().then((m) => setStates(m.states)).catch(() => undefined);
  }, [load]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setFields({});
    const body = { name: form.name, state: form.state, locations: form.locations, notes: form.notes, isActive: form.isActive };
    try {
      const z = await api<Zone>(form.id ? 'PUT' : 'POST', form.id ? `/zones/${form.id}` : '/zones', body);
      setMessage({ type: 'success', text: `Zone "${z.name}" ${form.id ? 'saved' : 'added'}.` });
      setForm(null);
      load();
    } catch (err) {
      setFields(err instanceof ApiError ? { ...err.fields, ...(Object.keys(err.fields).length ? {} : { form: err.message }) } : { form: 'Could not save.' });
    }
  };

  const remove = async (z: Zone) => {
    if (!window.confirm(`Remove zone "${z.name}"?`)) return;
    try {
      await api('DELETE', `/zones/${z.id}`);
      setMessage({ type: 'success', text: `Zone "${z.name}" removed.` });
      load();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not remove.' });
    }
  };

  const edit = (z: Zone) => {
    setFields({});
    setForm({ id: z.id, name: z.name, state: z.state ?? '', locations: (z.locations ?? []).join(', '), notes: z.notes ?? '', isActive: z.isActive });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const q = filter.trim().toLowerCase();
  const shown = (zones ?? []).filter(
    (z) => (showOff || z.isActive) && (!q || z.name.toLowerCase().includes(q) || (z.state ?? '').toLowerCase().includes(q) || (z.locations ?? []).some((l) => l.toLowerCase().includes(q))),
  );
  const groups = new Map<string, Zone[]>();
  for (const z of shown) groups.set(z.state || ACROSS, [...(groups.get(z.state || ACROSS) ?? []), z]);
  const order = [...groups.keys()].sort((a, b) => (a === ACROSS ? 1 : b === ACROSS ? -1 : a.localeCompare(b)));
  const offCount = (zones ?? []).filter((z) => !z.isActive).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Zones</h1>
          <p className="muted">
            Service zones by state. List the cities, districts or areas each zone covers: a new site in one of them gets its zone automatically.
          </p>
        </div>
        <PageActions>
        {canCreate && !form && (
          <button type="button" className="btn" onClick={() => { setFields({}); setForm(EMPTY); }}>
            + New zone
          </button>
        )}
        </PageActions>
      </div>

      {message && (
        <div className={`alert ${message.type === 'error' ? 'alert-error' : 'alert-success'}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      {form && (
        <form className="card form" onSubmit={save} noValidate>
          <h2 className="section-title">{form.id ? `Edit zone: ${form.name}` : 'New zone'}</h2>
          <div className="field-row">
            <div className="field">
              <label htmlFor="name">
                Zone name <span className="req">*</span>
              </label>
              <input id="name" type="text" maxLength={60} placeholder="e.g. Garhwal Hills" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={fields.name ? 'invalid' : undefined} autoFocus />
              {fields.name && <p className="error">{fields.name}</p>}
            </div>
            <div className="field">
              <label htmlFor="state">State</label>
              <select id="state" value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} className={fields.state ? 'invalid' : undefined}>
                <option value="">— Across states (e.g. Delhi NCR) —</option>
                {(form.state && !states.includes(form.state) ? [form.state, ...states] : states).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {fields.state && <p className="error">{fields.state}</p>}
            </div>
          </div>
          <div className="field">
            <label htmlFor="locations">Cities / districts / areas covered</label>
            <textarea id="locations" rows={3} placeholder="Dehradun, Mussoorie, Vikasnagar, Selaqui" value={form.locations} onChange={(e) => setForm({ ...form, locations: e.target.value })} className={fields.locations ? 'invalid' : undefined} />
            <p className="hint">Separate with commas. Spelled as written in the site&apos;s City. A city can be in only one zone of a state.</p>
            {fields.locations && <p className="error">{fields.locations}</p>}
            {form.locations.trim() && (
              <div className="chip-row">
                {form.locations
                  .split(/[,;\n]/)
                  .map((l) => l.trim())
                  .filter(Boolean)
                  .map((l, n) => (
                    <span key={`${l}${n}`} className="chip">
                      {l}
                    </span>
                  ))}
              </div>
            )}
          </div>
          <div className="field">
            <label htmlFor="notes">Notes</label>
            <input id="notes" type="text" maxLength={500} placeholder="e.g. Hill visits need 2 days; Kumaon office covers" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            {fields.notes && <p className="error">{fields.notes}</p>}
          </div>
          {form.id && (
            <div className="field check">
              <input id="isActive" type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
              <label htmlFor="isActive">Active (switched off: existing sites and engineers keep it; new ones can&apos;t choose it)</label>
            </div>
          )}
          {fields.form && <p className="error">{fields.form}</p>}
          <div className="form-actions">
            <button type="submit" className="btn">
              {form.id ? 'Save zone' : 'Add zone'}
            </button>
            <button type="button" className="link-btn" onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="filters">
        <input type="search" placeholder="Find a zone, state or city" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find" />
        {offCount > 0 && (
          <label className="inline small">
            <input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show switched-off ({offCount})
          </label>
        )}
      </div>

      {!zones && <p className="muted">Loading…</p>}
      {zones && shown.length === 0 && <p className="muted">No zones found.</p>}
      {order.map((g) => (
        <section key={g} className="zone-group">
          <h2 className="section-title">
            {g} <span className="count">{groups.get(g)!.length}</span>
          </h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>Cities / areas</th>
                  <th className="num">Sites</th>
                  <th className="num">Engineers</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {groups.get(g)!.map((z) => (
                  <tr key={z.id} className={z.isActive ? undefined : 'muted'}>
                    <td>
                      <strong>{z.name}</strong>
                      {!z.isActive && <span className="badge badge-grey" style={{ marginLeft: 6 }}>Off</span>}
                      {z.notes && <div className="muted small">{z.notes}</div>}
                    </td>
                    <td>
                      {(z.locations ?? []).length ? (
                        <div className="chip-row">
                          {z.locations!.map((l) => (
                            <span key={l} className="chip">
                              {l}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="muted small">No cities listed</span>
                      )}
                    </td>
                    <td className="num">{z.siteCount ?? 0}</td>
                    <td className="num">{z.engineerCount ?? 0}</td>
                    <td className="actions">
                      <div className="row-actions">
                        {canWrite && (
                          <button type="button" className="link-btn" onClick={() => edit(z)}>
                            Edit
                          </button>
                        )}
                        {canDelete && !z.siteCount && !z.engineerCount && (
                          <button type="button" className="link-btn danger" onClick={() => void remove(z)}>
                            Remove
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}
