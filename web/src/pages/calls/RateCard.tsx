/** Rate Card: standard service charges and the default GST rate (configurable, nothing hardcoded). */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError, formatMoney, getMeta, type Rate } from '../../api';
import { useCan } from '../../App';
import { useValidDefault, withSaved } from '../../options';

type Form = { lineType: string; name: string; unit: string; rate: string; isActive: boolean };
const EMPTY: Form = { lineType: 'Visit charge', name: '', unit: 'per visit', rate: '', isActive: true };

export function RateCard() {
  const canWrite = useCan('Rate Card', 'write');
  const [rates, setRates] = useState<Rate[] | null>(null);
  const [tax, setTax] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [units, setUnits] = useState<string[]>([]);
  const [form, setForm] = useState<Form>(EMPTY);
  const [editId, setEditId] = useState<number | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [loadError, setLoadError] = useState('');

  const load = useCallback(
    () =>
      api<{ rates: Rate[]; defaultTaxRate: number }>('GET', '/rate-card').then((r) => {
        setRates(r.rates);
        setTax(String(r.defaultTaxRate));
      }).catch((e) => setLoadError(e instanceof ApiError ? e.message : 'Could not load the rate card.')),
    [],
  );
  useEffect(() => {
    void load();
    getMeta()
      .then((m) => {
        setTypes(m.chargeLineTypes.filter((t) => t !== 'Discount'));
        setUnits(m.rateUnits);
      })
      .catch(() => undefined);
  }, [load]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setFields({});
    try {
      if (editId) await api('PUT', `/rate-card/${editId}`, form);
      else await api('POST', '/rate-card', form);
      setMessage(editId ? 'Rate updated.' : `"${form.name}" added.`);
      setForm(EMPTY);
      setEditId(null);
      await load();
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : { form: 'Could not reach the server.' });
    }
  };
  const saveTax = async () => {
    setFields({});
    try {
      await api('PUT', '/rate-card/tax', { defaultTaxRate: tax });
      setMessage(`Default GST rate set to ${tax}%. It applies to new calls.`);
    } catch (err) {
      setFields(err instanceof ApiError ? err.fields : {});
    }
  };
  const setUnit = useCallback((v: string) => setForm((f) => ({ ...f, unit: v })), []);
  useValidDefault(!!editId, form.unit, units, setUnit);
  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Rate Card</h1>
          <p className="muted">Standard charges the coordinator picks when estimating a chargeable call. Amounts can still be changed on each call.</p>
        </div>
      </div>
      {loadError && <div className="alert alert-error">{loadError}</div>}
      {message && (
        <div className="alert alert-success" role="status">
          {message}
        </div>
      )}

      <div className="card form" style={{ marginBottom: 16 }}>
        <h2 className="section-title">Default GST rate</h2>
        <div className="inline-add">
          <input type="number" min={0} max={50} step="0.01" aria-label="Default GST rate" value={tax} disabled={!canWrite} onChange={(e) => setTax(e.target.value)} style={{ maxWidth: 120 }} />
          <span>%</span>
          {canWrite && (
            <button type="button" className="btn btn-small" onClick={saveTax}>
              Save
            </button>
          )}
        </div>
        {err('defaultTaxRate')}
        <p className="hint">Used for new calls; each call's GST can be changed on its Charges tab.</p>
      </div>

      {canWrite && (
        <form className="card form form-wide" onSubmit={save} noValidate style={{ marginBottom: 16 }}>
          <h2 className="section-title">{editId ? 'Edit rate' : 'Add a rate'}</h2>
          <div className="field-row three">
            <div className="field">
              <label htmlFor="lineType">Charge type</label>
              <select id="lineType" value={form.lineType} onChange={(e) => setForm({ ...form, lineType: e.target.value })}>
                {withSaved(types, form.lineType, !!editId).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="rateName">Name</label>
              <input id="rateName" type="text" maxLength={100} placeholder="e.g. Standard visit – Dehradun" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              {err('name')}
            </div>
            <div className="field">
              <label htmlFor="rateAmt">Rate (₹)</label>
              <div className="inline-add">
                <input id="rateAmt" type="number" min={0} step="0.01" value={form.rate} onChange={(e) => setForm({ ...form, rate: e.target.value })} />
                <select aria-label="Unit" value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
                  {withSaved(units, form.unit, !!editId).map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </div>
              {err('rate')}
            </div>
          </div>
          <label className="check-item">
            <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} /> Active
          </label>
          <div className="form-actions">
            <button type="submit" className="btn">
              {editId ? 'Save' : '+ Add rate'}
            </button>
            {editId && (
              <button type="button" className="link-btn" onClick={() => { setEditId(null); setForm(EMPTY); }}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Charge type</th>
              <th>Name</th>
              <th className="num">Rate</th>
              <th>Unit</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rates?.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  No rates yet. Add your standard visit, labour and travel charges.
                </td>
              </tr>
            )}
            {rates?.map((r) => (
              <tr key={r.id}>
                <td>{r.lineType}</td>
                <td>{r.name}</td>
                <td className="num">{formatMoney(r.rate)}</td>
                <td>{r.unit}</td>
                <td>
                  <span className={r.isActive ? 'badge' : 'badge badge-grey'}>{r.isActive ? 'Active' : 'Off'}</span>
                </td>
                <td>
                  {canWrite && (
                    <button type="button" className="link-btn" onClick={() => { setEditId(r.id); setForm({ lineType: r.lineType, name: r.name, unit: r.unit, rate: String(r.rate), isActive: r.isActive }); }}>
                      Edit
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
