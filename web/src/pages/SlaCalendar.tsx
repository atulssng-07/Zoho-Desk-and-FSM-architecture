/** 1.8 Business hours (per weekday) and holidays: what the SLA clock counts. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError, formatDate, type BusinessHour, type Holiday } from '../api';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first

type HolidayData = { year: number; holidayLists: string[]; items: Holiday[] };

export function SlaCalendar() {
  const [week, setWeek] = useState<BusinessHour[] | null>(null);
  const [weekFields, setWeekFields] = useState<Record<string, string>>({});
  const [year, setYear] = useState(new Date().getFullYear());
  const [hol, setHol] = useState<HolidayData | null>(null);
  const [add, setAdd] = useState({ holidayDate: '', description: '' });
  const [addFields, setAddFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const fail = (err: unknown, fallback: string) => setError(err instanceof ApiError ? err.message : fallback);

  useEffect(() => {
    api<BusinessHour[]>('GET', '/business-hours').then(setWeek).catch((e) => fail(e, 'Could not load business hours.'));
  }, []);
  const loadHolidays = (y = year) => api<HolidayData>('GET', `/holidays?year=${y}`).then(setHol).catch((e) => fail(e, 'Could not load holidays.'));
  useEffect(() => {
    void loadHolidays(year);
  }, [year]); // eslint-disable-line react-hooks/exhaustive-deps

  const setDay = (d: number, change: Partial<BusinessHour>) => setWeek((w) => w!.map((x) => (x.dayOfWeek === d ? { ...x, ...change } : x)));

  const saveWeek = async () => {
    setBusy(true);
    setWeekFields({});
    setMessage('');
    setError('');
    try {
      setWeek(await api<BusinessHour[]>('PUT', '/business-hours', week));
      setMessage('Business hours saved.');
    } catch (err) {
      if (err instanceof ApiError) {
        setWeekFields(err.fields);
        setError(err.fields.form ?? err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const saveHoliday = async (e: FormEvent) => {
    e.preventDefault();
    setAddFields({});
    setMessage('');
    try {
      const h = await api<Holiday>('POST', '/holidays', add);
      setAdd({ holidayDate: '', description: '' });
      setMessage(`Holiday on ${formatDate(h.holidayDate)} added.`);
      const y = Number(h.holidayDate.slice(0, 4));
      if (y !== year) setYear(y);
      else await loadHolidays();
    } catch (err) {
      if (err instanceof ApiError) setAddFields(err.fields);
      else setError('Could not reach the server.');
    }
  };

  const removeHoliday = async (h: Holiday) => {
    if (!window.confirm(`Remove the holiday on ${formatDate(h.holidayDate)}?`)) return;
    try {
      await api('DELETE', `/holidays/${h.id}`);
      await loadHolidays();
    } catch (err) {
      fail(err, 'Could not remove the holiday.');
    }
  };

  const syncErpnext = async () => {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const r = await api<{ read: number; added: number; updated: number }>('POST', '/holidays/sync-erpnext');
      setMessage(`ERPNext: ${r.read} holidays read, ${r.added} added, ${r.updated} updated.`);
      await loadHolidays();
    } catch (err) {
      fail(err, 'Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            <Link to="/sla" className="link">
              ← SLA Policies
            </Link>
          </p>
          <h1>Business hours & holidays</h1>
          <p className="muted">The SLA clock counts only these hours (except 24x7 priorities). Saturday is off here; a policy can count it for urgent priorities.</p>
        </div>
      </div>

      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <div className="card form" style={{ marginBottom: 16 }}>
        <h2 className="section-title">Business hours</h2>
        <table className="child-table">
          <thead>
            <tr>
              <th>Day</th>
              <th>Working</th>
              <th>Opens</th>
              <th>Closes</th>
            </tr>
          </thead>
          <tbody>
            {!week && (
              <tr>
                <td colSpan={4}>Loading…</td>
              </tr>
            )}
            {week &&
              ORDER.map((d) => {
                const day = week.find((x) => x.dayOfWeek === d);
                if (!day) return null;
                return (
                  <tr key={d}>
                    <td>{DAY_NAMES[d]}</td>
                    <td>
                      <input type="checkbox" aria-label={`${DAY_NAMES[d]} is a working day`} checked={day.isWorking} onChange={(e) => setDay(d, { isWorking: e.target.checked })} />
                    </td>
                    <td>
                      <input type="time" aria-label={`${DAY_NAMES[d]} opens`} value={day.startTime} onChange={(e) => setDay(d, { startTime: e.target.value })} />
                    </td>
                    <td>
                      <input type="time" aria-label={`${DAY_NAMES[d]} closes`} value={day.endTime} onChange={(e) => setDay(d, { endTime: e.target.value })} />
                      {weekFields[`day.${d}`] && <p className="error">{weekFields[`day.${d}`]}</p>}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
        <p className="hint">Saturday's times are used when a policy ticks "Sat" for a priority, even while Saturday is off here.</p>
        <button type="button" className="btn" onClick={saveWeek} disabled={busy || !week}>
          Save business hours
        </button>
      </div>

      <div className="card form">
        <div className="page-head" style={{ marginBottom: 8 }}>
          <h2 className="section-title">Holidays</h2>
          <div className="row-actions">
            <button type="button" className="link-btn" onClick={() => setYear(year - 1)} aria-label="Previous year">
              ←
            </button>
            <b>{year}</b>
            <button type="button" className="link-btn" onClick={() => setYear(year + 1)} aria-label="Next year">
              →
            </button>
          </div>
        </div>
        <p className="hint">
          {hol?.holidayLists.length ? (
            <>
              From ERPNext Holiday List: <b>{hol.holidayLists.join(', ')}</b> (weekly offs skipped).{' '}
              <button type="button" className="link-btn" onClick={syncErpnext} disabled={busy}>
                Sync from ERPNext now
              </button>
            </>
          ) : (
            <>To read holidays from ERPNext, add ERPNEXT_HOLIDAY_LISTS=&lt;Holiday List name&gt; to .env. You can also add them here.</>
          )}
        </p>

        <form className="inline-add" onSubmit={saveHoliday} noValidate style={{ marginBottom: 12 }}>
          <input type="date" aria-label="Holiday date" value={add.holidayDate} onChange={(e) => setAdd({ ...add, holidayDate: e.target.value })} aria-invalid={!!addFields.holidayDate} />
          <input type="text" maxLength={140} placeholder="e.g. Diwali" aria-label="Holiday name" value={add.description} onChange={(e) => setAdd({ ...add, description: e.target.value })} aria-invalid={!!addFields.description} />
          <button type="submit" className="btn btn-small">
            + Add holiday
          </button>
          {(addFields.holidayDate || addFields.description) && <p className="error">{[addFields.holidayDate, addFields.description].filter(Boolean).join(' ')}</p>}
        </form>

        <table className="child-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Holiday</th>
              <th>From</th>
              <th aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {hol?.items.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  No holidays in {year}.
                </td>
              </tr>
            )}
            {hol?.items.map((h) => (
              <tr key={h.id}>
                <td>
                  {formatDate(h.holidayDate)} <span className="muted small">{DAY_NAMES[new Date(`${h.holidayDate}T00:00:00Z`).getUTCDay()]}</span>
                </td>
                <td>{h.description}</td>
                <td>{h.source === 'erpnext' ? <span className="badge badge-blue">ERPNext</span> : <span className="badge badge-grey">Added here</span>}</td>
                <td>
                  <button type="button" className="link-btn text-error" onClick={() => removeHoliday(h)} aria-label={`Remove ${h.description}`}>
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
