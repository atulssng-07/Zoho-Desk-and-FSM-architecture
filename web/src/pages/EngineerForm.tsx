/** 1.6 Engineer: add or edit, with the skills child table. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { EngineerTabs } from './performance/Performance';
import { LocationEditor } from '../components/LocationEditor';
import { ZoneSelect } from '../components/ZoneSelect';
import { api, ApiError, getMeta, getSkills, getZones, type Engineer, type Meta, type Skill, type UserOption, type Zone } from '../api';
import { useGoWithFlash } from '../App';
import { withSaved } from '../options';
import { RecordShell } from '../components/RecordShell';

type Form = {
  engineerName: string;
  erpnextEmployeeId: string;
  lystlocEmployeeId: string;
  mobile: string;
  whatsapp: string;
  designation: string;
  baseZoneId: string;
  canLead: boolean;
  maxJobsPerDay: string;
  userId: string;
  status: string;
  baseLabel: string;
  baseLatitude: string;
  baseLongitude: string;
};

type SkillRow = { skillId: string; level: string; years: string; certified: boolean; active: boolean; remarks: string };
const blankRow = (): SkillRow => ({ skillId: '', level: '2', years: '', certified: false, active: true, remarks: '' });

const EMPTY: Form = {
  engineerName: '', erpnextEmployeeId: '', lystlocEmployeeId: '', mobile: '', whatsapp: '', designation: '',
  baseZoneId: '', canLead: false, maxJobsPerDay: '4', userId: '', status: 'Active',
  baseLabel: '', baseLatitude: '', baseLongitude: '',
};

const LEVELS = [
  { value: '1', label: 'Beginner' },
  { value: '2', label: 'Intermediate' },
  { value: '3', label: 'Advanced' },
  { value: '4', label: 'Expert' },
];

function EngineerFormInner() {
  const { engineerId } = useParams();
  const editing = !!engineerId;
  const go = useGoWithFlash();
  const listUrl = '/engineers';

  const [meta, setMeta] = useState<Meta | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [showBase, setShowBase] = useState(false);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [current, setCurrent] = useState<Engineer | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [rows, setRows] = useState<SkillRow[]>([blankRow()]);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    Promise.all([
      getMeta(),
      getZones(),
      getSkills(),
      api<UserOption[]>('GET', '/user-options'),
      editing ? api<Engineer>('GET', `/engineers/${engineerId}`) : Promise.resolve(null),
    ])
      .then(([m, zs, ss, us, eng]) => {
        setMeta(m);
        setZones(zs);
        setSkills(ss);
        setUsers(us);
        if (eng) {
          setCurrent(eng);
          setForm({
            engineerName: eng.engineerName, erpnextEmployeeId: eng.erpnextEmployeeId, lystlocEmployeeId: eng.lystlocEmployeeId,
            mobile: eng.mobile, whatsapp: eng.whatsapp, designation: eng.designation, baseZoneId: String(eng.baseZoneId),
            canLead: eng.canLead, maxJobsPerDay: String(eng.maxJobsPerDay), userId: eng.userId ? String(eng.userId) : '', status: eng.status,
            baseLabel: eng.baseLabel ?? '', baseLatitude: eng.baseLatitude == null ? '' : String(eng.baseLatitude), baseLongitude: eng.baseLongitude == null ? '' : String(eng.baseLongitude),
          });
          setShowBase(eng.baseLatitude != null);
          setRows(eng.skills.map((s) => ({ skillId: String(s.skillId), level: String(s.level), years: s.yearsExperience == null ? '' : String(Number(s.yearsExperience)), certified: s.isCertified, active: s.skillActive !== false, remarks: s.remarks ?? '' })));
        }
        setLoaded(true);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the page.'));
  }, [engineerId, editing]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setRow = (n: number, change: Partial<SkillRow>) => setRows((rs) => rs.map((r, i) => (i === n ? { ...r, ...change } : r)));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = {
      ...form,
      baseZoneId: form.baseZoneId ? Number(form.baseZoneId) : null,
      userId: form.userId ? Number(form.userId) : null,
      skills: rows.filter((r) => r.skillId).map((r) => ({ skillId: Number(r.skillId), level: Number(r.level), yearsExperience: r.years.trim() === '' ? null : Number(r.years), isCertified: r.certified, skillActive: r.active, remarks: r.remarks.trim() })),
    };
    try {
      if (editing) await api('PUT', `/engineers/${engineerId}`, body);
      else await api('POST', '/engineers', body);
      go(listUrl, { type: 'success', text: editing ? 'Engineer updated.' : 'Engineer added.' });
    } catch (err) {
      if (err instanceof ApiError) {
        // Skill row messages come back numbered among the filled rows only
        const filled = rows.map((r, i) => (r.skillId ? i : -1)).filter((i) => i >= 0);
        const mapped: Record<string, string> = {};
        for (const [k, v] of Object.entries(err.fields)) {
          const m = k.match(/^skills\.(\d+)\.(\w+)$/);
          mapped[m ? `skills.${filled[Number(m[1])]}.${m[2]}` : k] = v;
        }
        setFields(mapped);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!current || !window.confirm(`Remove ${current.engineerName}? Usually it is better to set the status to "Left".`)) return;
    try {
      await api('DELETE', `/engineers/${engineerId}`);
      go(listUrl, { type: 'success', text: `${current.engineerName} removed.` });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove the engineer.');
    }
  };

  const a11y = (key: string) => ({
    id: key,
    className: fields[key] ? 'invalid' : undefined,
    'aria-invalid': !!fields[key],
    'aria-describedby': fields[key] ? `${key}-error` : undefined,
  });
  const err = (key: string) =>
    fields[key] ? (
      <p className="error" id={`${key}-error`}>
        {fields[key]}
      </p>
    ) : null;

  const currentSkillIds = new Set(current?.skills.map((s) => s.skillId) ?? []);
  const skillChoices = skills.filter((s) => s.isActive || currentSkillIds.has(s.id));
  const categories = [...new Set(skillChoices.map((s) => s.category))];

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            <Link to={listUrl} className="link">
              ← Engineers
            </Link>
          </p>
          <h1>{editing ? `Edit ${current?.engineerName ?? 'engineer'}` : 'Add engineer'}</h1>
        </div>
      </div>
      {editing && engineerId && <EngineerTabs id={engineerId} />}

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="card form form-wide" onSubmit={submit} noValidate>
        <div className="field-row">
          <div className="field">
            <label htmlFor="engineerName">
              Engineer Name <span className="req">*</span>
            </label>
            <input type="text" maxLength={140} value={form.engineerName} onChange={(e) => set('engineerName', e.target.value)} {...a11y('engineerName')} />
            {err('engineerName')}
          </div>
          <div className="field">
            <label htmlFor="designation">Designation</label>
            <input type="text" maxLength={140} placeholder="e.g. Service Engineer" value={form.designation} onChange={(e) => set('designation', e.target.value)} {...a11y('designation')} />
            {err('designation')}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="erpnextEmployeeId">
              ERPNext Employee ID <span className="req">*</span>
            </label>
            <input type="text" maxLength={140} placeholder="e.g. HR-EMP-00012" value={form.erpnextEmployeeId} onChange={(e) => set('erpnextEmployeeId', e.target.value)} {...a11y('erpnextEmployeeId')} />
            <p className="hint">Used to send job hours and costs back to ERPNext.</p>
            {err('erpnextEmployeeId')}
          </div>
          <div className="field">
            <label htmlFor="lystlocEmployeeId">Lystloc Employee ID</label>
            <input type="text" maxLength={60} value={form.lystlocEmployeeId} onChange={(e) => set('lystlocEmployeeId', e.target.value)} {...a11y('lystlocEmployeeId')} />
            <p className="hint">Links this engineer's Lystloc check-ins and GPS.</p>
            {err('lystlocEmployeeId')}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="mobile">
              Mobile <span className="req">*</span>
            </label>
            <input type="tel" maxLength={20} placeholder="10 digits" value={form.mobile} onChange={(e) => set('mobile', e.target.value)} {...a11y('mobile')} />
            {err('mobile')}
          </div>
          <div className="field">
            <label htmlFor="whatsapp">WhatsApp Number</label>
            <input type="tel" maxLength={20} placeholder="Leave blank if same as mobile" value={form.whatsapp} onChange={(e) => set('whatsapp', e.target.value)} {...a11y('whatsapp')} />
            {form.mobile && !form.whatsapp && (
              <button type="button" className="link-btn add-inline" onClick={() => set('whatsapp', form.mobile)}>
                Same as mobile
              </button>
            )}
            {err('whatsapp')}
          </div>
        </div>

        <div className="field-row three">
          <div className="field">
            <label htmlFor="baseZoneId">
              Base Zone <span className="req">*</span>
            </label>
            <ZoneSelect zones={zones} value={form.baseZoneId} keepId={current?.baseZoneId} onChange={(v) => set('baseZoneId', v)} attrs={a11y('baseZoneId')} />
            {err('baseZoneId')}
          </div>
          <div className="field">
            <label htmlFor="maxJobsPerDay">Max Jobs per Day</label>
            <input type="number" min={1} max={20} value={form.maxJobsPerDay} onChange={(e) => set('maxJobsPerDay', e.target.value)} {...a11y('maxJobsPerDay')} />
            {err('maxJobsPerDay')}
          </div>
          <div className="field">
            <label htmlFor="status">Status</label>
            <select value={form.status} onChange={(e) => set('status', e.target.value)} {...a11y('status')}>
              {withSaved(meta?.engineerStatuses ?? ['Active'], form.status, editing).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            {err('status')}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="userId">App User (login)</label>
            <select value={form.userId} onChange={(e) => set('userId', e.target.value)} {...a11y('userId')}>
              <option value="">— None —</option>
              {users
                .filter((u) => (u.isActive && (!u.engineerId || u.engineerId === current?.id)) || u.id === current?.userId)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName ? `${u.fullName} (${u.username})` : u.username}
                  </option>
                ))}
            </select>
            <p className="hint">The login this engineer uses on the mobile app. One login per engineer.</p>
            {err('userId')}
          </div>
          <div className="field check" style={{ alignSelf: 'center' }}>
            <input id="canLead" type="checkbox" checked={form.canLead} onChange={(e) => set('canLead', e.target.checked)} />
            <label htmlFor="canLead">Can lead a job (team leader on multi-engineer jobs)</label>
          </div>
        </div>

        <fieldset className="gps">
          <legend>Travel base (start point for travel allowance)</legend>
          {!showBase ? (
            <>
              <p className="hint">Uses the office set in Travel Allowance → Settings.</p>
              <button type="button" className="btn btn-secondary btn-small" onClick={() => setShowBase(true)}>
                Set a different base for this engineer
              </button>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="baseLabel">Base name</label>
                <input type="text" maxLength={140} placeholder='e.g. "Home, Haridwar" or "Kumaon office"' value={form.baseLabel} onChange={(e) => set('baseLabel', e.target.value)} {...a11y('baseLabel')} />
                {err('baseLabel')}
              </div>
              <LocationEditor
                latitude={form.baseLatitude}
                longitude={form.baseLongitude}
                errors={{ latitude: fields.baseLatitude }}
                height={240}
                onChange={(la, lo) => setForm((f) => ({ ...f, baseLatitude: la, baseLongitude: lo }))}
              />
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setForm((f) => ({ ...f, baseLabel: '', baseLatitude: '', baseLongitude: '' }));
                  setShowBase(false);
                }}
              >
                Use the office instead
              </button>
            </>
          )}
        </fieldset>

        <fieldset className="gps">
          <legend>
            Skills {form.status === 'Active' && <span className="req">*</span>}
          </legend>
          <p className="hint">
            Level 1 = basic, 2 = works independently, 3 = expert. Need a new skill?{' '}
            <Link to="/skills" className="link">
              Open the Skills list
            </Link>
            .
          </p>
          {err('skills')}
          <div className="table-wrap">
          <table className="child-table">
            <thead>
              <tr>
                <th>Skill</th>
                <th>Level</th>
                <th>Years</th>
                <th>Certified</th>
                <th>Active</th>
                <th>Remarks</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, n) => (
                <tr key={n}>
                  <td>
                    <select value={r.skillId} onChange={(e) => setRow(n, { skillId: e.target.value })} aria-label={`Skill ${n + 1}`} {...a11y(`skills.${n}.skillId`)} id={undefined}>
                      <option value="">Choose…</option>
                      {categories.map((c) => (
                        <optgroup key={c} label={c}>
                          {skillChoices
                            .filter((s) => s.category === c)
                            .map((s) => (
                              <option key={s.id} value={s.id} disabled={rows.some((o, i) => i !== n && o.skillId === String(s.id))}>
                                {s.name}
                                {s.isActive ? '' : ' (switched off)'}
                              </option>
                            ))}
                        </optgroup>
                      ))}
                    </select>
                    {err(`skills.${n}.skillId`)}
                  </td>
                  <td>
                    <select value={r.level} onChange={(e) => setRow(n, { level: e.target.value })} aria-label={`Level ${n + 1}`}>
                      {LEVELS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                    {err(`skills.${n}.level`)}
                  </td>
                  <td>
                    <input type="number" min={0} max={60} step={0.5} style={{ width: 70 }} value={r.years} onChange={(e) => setRow(n, { years: e.target.value })} aria-label={`Years of experience ${n + 1}`} />
                    {err(`skills.${n}.yearsExperience`)}
                  </td>
                  <td>
                    <input type="checkbox" checked={r.certified} onChange={(e) => setRow(n, { certified: e.target.checked })} aria-label={`Certified ${n + 1}`} />
                  </td>
                  <td>
                    <input type="checkbox" checked={r.active} onChange={(e) => setRow(n, { active: e.target.checked })} aria-label={`Skill active ${n + 1}`} />
                  </td>
                  <td>
                    <input type="text" maxLength={300} value={r.remarks} onChange={(e) => setRow(n, { remarks: e.target.value })} aria-label={`Remarks ${n + 1}`} placeholder="e.g. Hikvision certified" />
                    {err(`skills.${n}.remarks`)}
                  </td>
                  <td>
                    <button type="button" className="link-btn text-error" onClick={() => setRows((rs) => rs.filter((_, i) => i !== n))} aria-label={`Remove skill ${n + 1}`}>
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <button type="button" className="link-btn add-inline" onClick={() => setRows((rs) => [...rs, blankRow()])}>
            + Add skill
          </button>
        </fieldset>

        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy || !loaded}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add engineer'}
          </button>
          <Link to={listUrl} className="link">
            Cancel
          </Link>
          <span className="spacer" />
          {editing && (
            <button type="button" className="link-btn text-error" onClick={remove}>
              Remove engineer
            </button>
          )}
        </div>
      </form>
    </>
  );
}

/** Page with the form sidebar (Assigned To, files) and Comments / Activity. */
export function EngineerForm() {
  const { engineerId } = useParams();
  return (
    <RecordShell recordKey="engineer" id={engineerId ? Number(engineerId) : null}>
      <EngineerFormInner />
    </RecordShell>
  );
}
