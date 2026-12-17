/** 1.7 Ticket Category: add or edit (top level or sub-category). */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, getMeta, getSkills, type Meta, type Skill, type TicketCategory, type TicketCategoryRow } from '../api';
import { useGoWithFlash } from '../App';

type Form = { categoryName: string; parentId: string; defaultPriority: string; skillId: string; estHours: string; isActive: boolean };

const PRIORITY_HINT: Record<string, string> = {
  P1: 'P1 – Critical (site down / safety)',
  P2: 'P2 – High',
  P3: 'P3 – Normal',
  P4: 'P4 – Low',
};

export function TicketCategoryForm() {
  const { categoryId } = useParams();
  const [params] = useSearchParams();
  const editing = !!categoryId;
  const go = useGoWithFlash();
  const listUrl = '/ticket-categories';

  const [meta, setMeta] = useState<Meta | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [all, setAll] = useState<TicketCategoryRow[]>([]);
  const [current, setCurrent] = useState<TicketCategory | null>(null);
  const [form, setForm] = useState<Form>({ categoryName: '', parentId: params.get('parent') ?? '', defaultPriority: 'P3', skillId: '', estHours: '', isActive: true });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    Promise.all([
      getMeta(),
      getSkills(),
      api<TicketCategoryRow[]>('GET', '/ticket-categories'),
      editing ? api<TicketCategory>('GET', `/ticket-categories/${categoryId}`) : Promise.resolve(null),
    ])
      .then(([m, ss, cats, cat]) => {
        setMeta(m);
        setSkills(ss);
        setAll(cats);
        if (cat) {
          setCurrent(cat);
          setForm({
            categoryName: cat.categoryName,
            parentId: cat.parentId ? String(cat.parentId) : '',
            defaultPriority: cat.defaultPriority,
            skillId: cat.skillId ? String(cat.skillId) : '',
            estHours: cat.estHours ? String(cat.estHours) : '',
            isActive: cat.isActive,
          });
        } else {
          // A new sub-category starts with its parent's priority, skill and time
          const parent = cats.find((c) => String(c.id) === params.get('parent'));
          if (parent) {
            setForm((f) => ({
              ...f,
              defaultPriority: parent.defaultPriority,
              skillId: parent.skillId ? String(parent.skillId) : '',
              estHours: parent.estHours ? String(parent.estHours) : '',
            }));
          }
        }
        setLoaded(true);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the page.'));
  }, [categoryId, editing, params]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = { ...form, parentId: form.parentId ? Number(form.parentId) : null, skillId: form.skillId ? Number(form.skillId) : null, estHours: form.estHours || null };
    try {
      if (editing) await api('PUT', `/ticket-categories/${categoryId}`, body);
      else await api('POST', '/ticket-categories', body);
      go(listUrl, { type: 'success', text: editing ? 'Category updated.' : 'Category added.' });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const a11y = (key: keyof Form) => ({
    id: key,
    className: fields[key] ? 'invalid' : undefined,
    'aria-invalid': !!fields[key],
    'aria-describedby': fields[key] ? `${key}-error` : undefined,
  });
  const err = (key: keyof Form) =>
    fields[key] ? (
      <p className="error" id={`${key}-error`}>
        {fields[key]}
      </p>
    ) : null;

  const hasChildren = !!current && all.some((c) => c.parentId === current.id);
  const parents = all.filter((c) => c.parentId === null && c.id !== current?.id && (c.isActive || c.id === current?.parentId));
  const skillChoices = skills.filter((s) => s.isActive || s.id === current?.skillId);

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            <Link to={listUrl} className="link">
              ← Work Order Categories
            </Link>
          </p>
          <h1>{editing ? `Edit ${current?.categoryName ?? 'category'}` : form.parentId ? 'Add sub-category' : 'Add category'}</h1>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="card form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="categoryName">
            Category Name <span className="req">*</span>
          </label>
          <input type="text" maxLength={80} placeholder="e.g. CCTV, or NVR not recording" value={form.categoryName} onChange={(e) => set('categoryName', e.target.value)} {...a11y('categoryName')} />
          {err('categoryName')}
        </div>

        <div className="field">
          <label htmlFor="parentId">Under (parent category)</label>
          <select value={form.parentId} onChange={(e) => set('parentId', e.target.value)} disabled={hasChildren} {...a11y('parentId')}>
            <option value="">— None: this is a top-level category —</option>
            {parents.map((c) => (
              <option key={c.id} value={c.id}>
                {c.categoryName}
              </option>
            ))}
          </select>
          {hasChildren && <p className="hint">This category has sub-categories, so it stays top level.</p>}
          {err('parentId')}
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="defaultPriority">
              Default Priority <span className="req">*</span>
            </label>
            <select value={form.defaultPriority} onChange={(e) => set('defaultPriority', e.target.value)} {...a11y('defaultPriority')}>
              {(meta?.priorities ?? ['P1', 'P2', 'P3', 'P4']).map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_HINT[p] ?? p}
                </option>
              ))}
            </select>
            <p className="hint">The coordinator can still change it on each work order.</p>
            {err('defaultPriority')}
          </div>
          <div className="field">
            <label htmlFor="estHours">Estimated Time (hours)</label>
            <input type="number" min={0.25} max={200} step={0.25} placeholder="e.g. 1.5" value={form.estHours} onChange={(e) => set('estHours', e.target.value)} {...a11y('estHours')} />
            <p className="hint">Typical time on site. Used to plan an engineer's day.</p>
            {err('estHours')}
          </div>
        </div>

        <div className="field">
          <label htmlFor="skillId">Skill Needed</label>
          <select value={form.skillId} onChange={(e) => set('skillId', e.target.value)} {...a11y('skillId')}>
            <option value="">— Any engineer —</option>
            {skillChoices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.category}){s.isActive ? '' : ' – switched off'}
              </option>
            ))}
          </select>
          <p className="hint">Dispatch will suggest engineers who have this skill.</p>
          {err('skillId')}
        </div>

        <div className="field check">
          <input id="isActive" type="checkbox" checked={form.isActive} onChange={(e) => set('isActive', e.target.checked)} />
          <label htmlFor="isActive">Active (can be chosen on new work orders)</label>
        </div>
        {err('isActive')}
        {editing && !form.parentId && current?.isActive && !form.isActive && hasChildren && (
          <p className="hint">Its sub-categories will be switched off too.</p>
        )}

        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy || !loaded}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add category'}
          </button>
          <Link to={listUrl} className="link">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
