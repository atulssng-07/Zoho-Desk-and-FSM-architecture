/** Skill master (1.6): add, rename, change category, switch off. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError, getMeta, type Skill } from '../api';
import { Can, useCan } from '../App';

type Draft = { name: string; category: string; isActive: boolean; relatedIds: number[] };

export function SkillList() {
  const canEdit = useCan('Skill', 'write');
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [add, setAdd] = useState<Omit<Draft, 'relatedIds'>>({ name: '', category: '', isActive: true });
  const [addFields, setAddFields] = useState<Record<string, string>>({});
  const [editId, setEditId] = useState<number | null>(null);
  const [edit, setEdit] = useState<Draft>({ name: '', category: '', isActive: true, relatedIds: [] });
  const [editFields, setEditFields] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = () =>
    api<Skill[]>('GET', '/skills')
      .then(setSkills)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load skills.'));

  useEffect(() => {
    void load();
    getMeta().then((m) => setCategories(m.assetCategories)).catch(() => undefined);
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setAddFields({});
    setMessage('');
    try {
      const s = await api<Skill>('POST', '/skills', add);
      setAdd({ name: '', category: add.category, isActive: true });
      setMessage(`Skill "${s.name}" added.`);
      await load();
    } catch (err) {
      if (err instanceof ApiError) setAddFields(err.fields);
      else setError('Could not reach the server.');
    }
  };

  const saveEdit = async () => {
    setEditFields({});
    setMessage('');
    try {
      const { relatedIds, ...rest } = edit;
      await api('PUT', `/skills/${editId}`, rest);
      await api('PUT', `/skills/${editId}/related`, { relatedIds });
      setEditId(null);
      setMessage('Skill updated.');
      await load();
    } catch (err) {
      if (err instanceof ApiError) setEditFields(err.fields);
      else setError('Could not reach the server.');
    }
  };

  const categorySelect = (value: string, onChange: (v: string) => void, label: string, invalid: boolean) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} aria-invalid={invalid}>
      <option value="">Category…</option>
      {categories.map((c) => (
        <option key={c}>{c}</option>
      ))}
    </select>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            <Link to="/engineers" className="link">
              ← Engineers
            </Link>
          </p>
          <h1>Skills</h1>
          <p className="muted">The skills you can give engineers. Category matches the asset / work order category, so jobs can be matched to engineers.</p>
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

      <Can doc="Skill" action="create">
      <form className="card inline-add" style={{ marginBottom: 16 }} onSubmit={save} noValidate>
        <input type="text" maxLength={80} placeholder="New skill name, e.g. Biometric setup" aria-label="New skill name" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} aria-invalid={!!addFields.name} />
        {categorySelect(add.category, (v) => setAdd({ ...add, category: v }), 'New skill category', !!addFields.category)}
        <button type="submit" className="btn btn-small">
          + Add skill
        </button>
        {(addFields.name || addFields.category) && <p className="error">{[addFields.name, addFields.category].filter(Boolean).join(' ')}</p>}
      </form>
      </Can>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Skill</th>
              <th>Category</th>
              <th>Related skills</th>
              <th>Engineers</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {!skills && (
              <tr>
                <td colSpan={6} className="empty">
                  Loading…
                </td>
              </tr>
            )}
            {skills?.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  No skills yet. Add the first one above.
                </td>
              </tr>
            )}
            {skills?.map((s) =>
              editId === s.id ? (
                <tr key={s.id}>
                  <td>
                    <input type="text" maxLength={80} aria-label="Skill name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} aria-invalid={!!editFields.name} />
                    {editFields.name && <p className="error">{editFields.name}</p>}
                  </td>
                  <td>
                    {categorySelect(edit.category, (v) => setEdit({ ...edit, category: v }), 'Skill category', !!editFields.category)}
                    {editFields.category && <p className="error">{editFields.category}</p>}
                  </td>
                  <td>
                    <details className="related-pick">
                      <summary>{edit.relatedIds.length ? `${edit.relatedIds.length} chosen` : 'Choose…'}</summary>
                      <div className="related-opts">
                        {skills
                          .filter((o) => o.id !== s.id)
                          .map((o) => (
                            <label key={o.id} className="check-item small">
                              <input type="checkbox" checked={edit.relatedIds.includes(o.id)} onChange={(e) => setEdit({ ...edit, relatedIds: e.target.checked ? [...edit.relatedIds, o.id] : edit.relatedIds.filter((x) => x !== o.id) })} /> {o.name} <span className="muted">({o.category})</span>
                            </label>
                          ))}
                      </div>
                    </details>
                    <p className="hint">Engineers with a related skill can be suggested when no one has this one.</p>
                    {editFields.relatedIds && <p className="error">{editFields.relatedIds}</p>}
                  </td>
                  <td>{s.engineersCount}</td>
                  <td>
                    <label className="check-item">
                      <input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active
                    </label>
                  </td>
                  <td>
                    <div className="row-actions">
                      <button type="button" className="btn btn-small" onClick={saveEdit}>
                        Save
                      </button>
                      <button type="button" className="link-btn" onClick={() => setEditId(null)}>
                        Cancel
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{s.category}</td>
                  <td className="small">{s.relatedIds?.length ? s.relatedIds.map((r) => skills.find((o) => o.id === r)?.name).filter(Boolean).join(', ') : <span className="muted">—</span>}</td>
                  <td>
                    {s.engineersCount ? <Link to={`/engineers?skillId=${s.id}`}>{s.engineersCount}</Link> : <span className="muted">0</span>}
                  </td>
                  <td>
                    <span className={s.isActive ? 'badge' : 'badge badge-grey'}>{s.isActive ? 'Active' : 'Switched off'}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="link-btn"
                      hidden={!canEdit}
                      onClick={() => {
                        setEditId(s.id);
                        setEdit({ name: s.name, category: s.category, isActive: s.isActive, relatedIds: s.relatedIds ?? [] });
                        setEditFields({});
                      }}
                    >
                      Edit
                    </button>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
