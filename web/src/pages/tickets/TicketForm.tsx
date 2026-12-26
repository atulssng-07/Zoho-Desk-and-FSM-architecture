/** 1.9 Ticket: log a new ticket, or edit an open one. */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  api,
  ApiError,
  formatDateTime,
  getMeta,
  type AssetBrief,
  type CoverageInfo,
  type CustomerDetailData,
  type CustomerHit,
  type Meta,
  type Ticket,
  type TicketCategoryRow,
  type UserOption,
} from '../../api';
import { useAuth, useCan, useField, useGoWithFlash } from '../../App';
import { SerialCheckBox, type SerialCheck } from '../serials/SerialParts';
import { ProjectPicker } from './ProjectPicker';
import { WorkOrderHistory } from './WorkOrderHistory';
import { ADD, AddCategoryDialog, AddOptionDialog } from '../../components/QuickAdd';
import { useValidDefault, withSaved } from '../../options';

type Form = {
  source: string;
  siteId: string;
  contactId: string;
  callerName: string;
  callerMobile: string;
  assetIds: number[];
  affectedCount: string;
  categoryId: string;
  subcategoryId: string;
  subject: string;
  description: string;
  amcId: string;
  coverage: string; // '' = as worked out
  coverageReason: string;
  priority: string;
  agentId: string;
  chargeType: string;
  serviceCharge: string;
  visitNeeded: boolean;
  parentTicketId: string;
  fsmWoId: string;
  serialNo: string;
  floorId: string;
  projectId: string;
  projectMismatchReason: string;
};

const EMPTY: Form = {
  source: 'Phone', siteId: '', contactId: '', callerName: '', callerMobile: '', assetIds: [], affectedCount: '',
  categoryId: '', subcategoryId: '', subject: '', description: '', amcId: '', coverage: '', coverageReason: '',
  priority: 'P3', agentId: '', chargeType: '', serviceCharge: '', visitNeeded: false, parentTicketId: '', fsmWoId: '', serialNo: '', floorId: '', projectId: '', projectMismatchReason: '',
};

type Duplicate = { id: number; ticketNo: string; subject: string; status: string; createdAt: string };

const MAX_SUBJECT_LENGTH = 120;

export const buildSubject = (customerName: string, categoryName: string, subcategoryName: string) => {
  const clean = (value: string) => value.replace(/\s+/g, ' ').trim();
  const firstWord = clean(customerName).split(' ')[0] ?? '';
  const parts = [firstWord, clean(categoryName), clean(subcategoryName)].filter((part) => part.length > 0);
  if (parts.length < 3) return '';
  const subject = parts.join(' - ');
  if (subject.length <= MAX_SUBJECT_LENGTH) return subject;
  const cut = subject.slice(0, MAX_SUBJECT_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trim();
};

export function TicketForm() {
  const seeCharge = useField('Ticket', 'serviceCharge');
  const editCharge = useField('Ticket', 'serviceCharge', 'write');
  const { ticketId } = useParams();
  const editing = !!ticketId;
  const [params] = useSearchParams();
  const { user } = useAuth();
  const go = useGoWithFlash();
  const navigate = useNavigate();

  const [meta, setMeta] = useState<Meta | null>(null);
  const [cats, setCats] = useState<TicketCategoryRow[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [current, setCurrent] = useState<Ticket | null>(null);
  const [customerId, setCustomerId] = useState<number | null>(params.get('customerId') ? Number(params.get('customerId')) : null);
  const [customer, setCustomer] = useState<CustomerDetailData | null>(null);
  const [siteAssets, setSiteAssets] = useState<AssetBrief[]>([]);
  const [coverage, setCoverage] = useState<CoverageInfo | null>(null);
  const [serialCheck, setSerialCheck] = useState<SerialCheck | null>(null);
  const canSerials = useCan('Serial Number', 'read');
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<CustomerHit[] | null>(null);
  const [form, setForm] = useState<Form>({ ...EMPTY, agentId: user ? String(user.id) : '', projectId: params.get('projectId') ?? '' });
  const canProject = useCan('Project', 'read');
  const canChangeProject = useCan('Project', 'write');
  const [projectRequired, setProjectRequired] = useState(false);
  useEffect(() => {
    if (canProject) api<{ required: boolean }>('GET', '/settings/projects').then((s) => setProjectRequired(s.required)).catch(() => undefined);
  }, [canProject]);
  const [subjectTouched, setSubjectTouched] = useState(editing);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [duplicates, setDuplicates] = useState<Duplicate[] | null>(null);
  const [adding, setAdding] = useState<null | 'category' | 'subcategory' | 'chargeType'>(null);
  const canAddCategory = useCan('Ticket Category', 'create');
  const canEditSite = useCan('Site', 'write');
  // Floors of the chosen site
  const [floors, setFloors] = useState<{ id: number; name: string; isActive: boolean }[] | null>(null);
  const [newFloor, setNewFloor] = useState<string | null>(null);
  const [floorErr, setFloorErr] = useState('');
  const canAddOption = useCan('Dropdown Option', 'write');
  const canAssignCall = useCan('Service Call', 'assign');
  const canCreateCall = useCan('Service Call', 'create');
  const canAssign = canAssignCall && canCreateCall;

  // Lists and (when editing) the ticket
  useEffect(() => {
    Promise.all([getMeta(), api<TicketCategoryRow[]>('GET', '/ticket-categories'), api<UserOption[]>('GET', '/user-options')])
      .then(([m, c, u]) => {
        setMeta(m);
        setCats(c);
        setUsers(u);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the page.'));
    if (editing) {
      api<Ticket>('GET', `/tickets/${ticketId}`)
        .then((t) => {
          setCurrent(t);
          setCustomerId(t.customerId);
          setForm({
            source: t.source, siteId: String(t.siteId), contactId: String(t.contactId), callerName: t.callerName, callerMobile: t.callerMobile,
            assetIds: t.assetIds, affectedCount: t.affectedCount === null ? '' : String(t.affectedCount), categoryId: String(t.categoryId),
            subcategoryId: String(t.subcategoryId), subject: t.subject, description: t.description, amcId: t.amcId ? String(t.amcId) : '',
            coverage: t.coverageOverridden ? t.coverage : '', coverageReason: '', priority: t.priority, agentId: t.agentId ? String(t.agentId) : '',
            chargeType: t.chargeType, serviceCharge: t.serviceCharge === null ? '' : String(t.serviceCharge), visitNeeded: t.visitNeeded,
            parentTicketId: t.parentTicketId ? String(t.parentTicketId) : '', fsmWoId: t.fsmWoId, serialNo: t.serialNo ?? '', floorId: t.floorId ? String(t.floorId) : '', projectId: t.projectId ?? '', projectMismatchReason: t.projectMismatchReason ?? '',
          });
        })
        .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the work order.'));
    }
  }, [editing, ticketId]);

  // The chosen customer's sites and contacts
  useEffect(() => {
    if (!customerId) return setCustomer(null);
    api<CustomerDetailData>('GET', `/customers/${customerId}`)
      .then((d) => {
        setCustomer(d);
        if (!editing) {
          const activeSites = d.sites.filter((s) => s.status === 'Active');
          const site = activeSites.length === 1 ? activeSites[0]! : null;
          const primary = d.contacts.find((c) => c.isPrimary) ?? d.contacts[0];
          setForm((f) => ({ ...f, siteId: site ? String(site.id) : '', contactId: primary ? String(primary.id) : '', assetIds: [] }));
        }
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the customer.'));
  }, [customerId, editing]);

  // The site's assets
  useEffect(() => {
    if (!customerId || !form.siteId) return setFloors(null);
    let live = true;
    api<{ id: number; name: string; isActive: boolean }[]>('GET', `/customers/${customerId}/sites/${form.siteId}/floors`)
      .then((fl) => {
        if (!live) return;
        setFloors(fl);
        // A floor of another site never stays selected
        setForm((f) => (f.floorId && !fl.some((x) => String(x.id) === f.floorId) ? { ...f, floorId: '' } : f));
      })
      .catch(() => live && setFloors([]));
    return () => {
      live = false;
    };
  }, [customerId, form.siteId]);
  const addFloor = async () => {
    if (!newFloor?.trim() || !customerId) return;
    setFloorErr('');
    try {
      const f = await api<{ id: number; name: string; isActive: boolean }>('POST', `/customers/${customerId}/sites/${form.siteId}/floors`, { name: newFloor.trim() });
      setFloors((fl) => [...(fl ?? []), f]);
      set('floorId', String(f.id));
      setNewFloor(null);
    } catch (e) {
      setFloorErr(e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Not added.');
    }
  };
  useEffect(() => {
    if (!customerId || !form.siteId) return setSiteAssets([]);
    api<AssetBrief[]>('GET', `/customers/${customerId}/sites/${form.siteId}/assets`).then(setSiteAssets).catch(() => setSiteAssets([]));
  }, [customerId, form.siteId]);

  // Coverage preview (warranty / AMC / chargeable)
  const assetKey = form.assetIds.join(',');
  useEffect(() => {
    if (!customerId || !form.siteId || !form.categoryId) return setCoverage(null);
    api<CoverageInfo>('POST', '/tickets/coverage', {
      customerId, siteId: Number(form.siteId), categoryId: Number(form.categoryId), assetIds: form.assetIds, amcId: form.amcId ? Number(form.amcId) : null,
    })
      .then((c) => {
        setCoverage(c);
        if (!editing && !form.amcId && c.amcId) setForm((f) => ({ ...f, amcId: String(c.amcId) }));
      })
      .catch(() => setCoverage(null));
  }, [customerId, form.siteId, form.categoryId, assetKey, form.amcId, editing]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setSource = useCallback((v: string) => setForm((f) => ({ ...f, source: v })), []);
  useValidDefault(editing, form.source, meta?.ticketSources, setSource);

  const findCustomer = async (e?: FormEvent) => {
    e?.preventDefault();
    if (search.trim().length < 2) return;
    setHits(await api<CustomerHit[]>('GET', `/tickets/find-customer?q=${encodeURIComponent(search.trim())}`).catch(() => []));
  };

  const tops = cats.filter((c) => c.parentId === null && (c.isActive || String(c.id) === form.categoryId));
  const subs = cats.filter((c) => c.parentId !== null && String(c.parentId) === form.categoryId && (c.isActive || String(c.id) === form.subcategoryId));

  /** Choosing a sub-category fills in its default priority (new tickets). */
  const pickSub = (value: string) => {
    if (value === ADD) return setAdding('subcategory');
    const sub = cats.find((c) => String(c.id) === value);
    setForm((f) => ({ ...f, subcategoryId: value, priority: !editing && sub ? sub.defaultPriority : f.priority }));
  };
  const pickCategory = (value: string) => {
    if (value === ADD) return setAdding('category');
    const cat = cats.find((c) => String(c.id) === value);
    setForm((f) => ({ ...f, categoryId: value, subcategoryId: '', amcId: editing ? f.amcId : '', priority: !editing && cat ? cat.defaultPriority : f.priority }));
  };

  // A verified serial number in warranty makes it Warranty (the server decides the same way)
  const serialWarranty = serialCheck?.suggestion === 'Warranty';
  const autoCov = serialWarranty ? 'Warranty' : coverage?.autoCoverage || '';
  const effective = form.coverage || autoCov;
  const needsVerification = serialCheck?.suggestion === 'Verification Required' && effective === 'Chargeable';
  const chargeable = effective === 'Chargeable';

  const customerName = customer?.customer.customerName ?? '';
  const selectedCategory = cats.find((c) => String(c.id) === form.categoryId) ?? null;
  const selectedSubcategory = cats.find((c) => String(c.id) === form.subcategoryId) ?? null;
  const categoryName = selectedCategory?.categoryName ?? '';
  const subcategoryName = selectedSubcategory?.categoryName ?? '';
  const generatedSubject = useMemo(
    () => buildSubject(customerName, categoryName, subcategoryName),
    [customerName, categoryName, subcategoryName],
  );

  useEffect(() => {
    if (subjectTouched) return;
    if (generatedSubject) {
      if (form.subject !== generatedSubject) set('subject', generatedSubject);
    } else if (form.subject) {
      set('subject', '');
    }
  }, [subjectTouched, generatedSubject, form.subject]);

  const regenerateSubject = () => {
    if (!generatedSubject) return;
    set('subject', generatedSubject);
    setSubjectTouched(false);
  };

  const submit = async (confirmDuplicate = false) => {
    setBusy(true);
    setFields({});
    setError('');
    const body = {
      ...form,
      customerId,
      siteId: form.siteId ? Number(form.siteId) : null,
      contactId: form.contactId ? Number(form.contactId) : null,
      categoryId: form.categoryId ? Number(form.categoryId) : null,
      subcategoryId: form.subcategoryId ? Number(form.subcategoryId) : null,
      amcId: form.amcId ? Number(form.amcId) : null,
      agentId: form.agentId ? Number(form.agentId) : null,
      parentTicketId: form.parentTicketId ? Number(form.parentTicketId) : null,
      coverage: form.coverage || null,
      chargeType: chargeable ? form.chargeType : null,
      // Not sent without Project read: the server keeps the current project
      projectId: canProject ? form.projectId || null : undefined,
      confirmDuplicate,
    };
    const runoCallId = !editing && params.get('runoCallId') ? Number(params.get('runoCallId')) : undefined;
    try {
      const t = editing
        ? await api<Ticket>('PUT', `/tickets/${ticketId}`, body)
        : await api<Ticket>('POST', '/tickets', runoCallId && runoCallId > 0 ? { ...body, runoCallId } : body);
      go(editing ? `/tickets/${t.id}` : canAssign ? `/tickets/${t.id}/assign?new=1` : `/tickets/${t.id}?wa=created`, {
        type: 'success',
        text: editing ? 'Work Order updated.' : `Work Order ${t.ticketNo} logged${runoCallId && runoCallId > 0 ? ' and linked to Runo call.' : '.'}`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && Array.isArray(err.data.duplicates)) {
        setDuplicates(err.data.duplicates as Duplicate[]);
      } else if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit(false);
  };

  const a11y = (key: keyof Form) => ({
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

  const contactsHere = useMemo(() => customer?.contacts ?? [], [customer]);
  const backUrl = editing ? `/tickets/${ticketId}` : params.get('runoCallId') ? '/call-management/workspace' : customerId && params.get('customerId') ? `/customers/${customerId}/tickets` : '/tickets';

  const parentCat = cats.find((c) => String(c.id) === form.categoryId) ?? null;
  return (
    <>
      {(adding === 'category' || adding === 'subcategory') && (
        <AddCategoryDialog
          parent={adding === 'subcategory' ? parentCat : null}
          onCancel={() => setAdding(null)}
          onAdded={(row) => {
            setCats((cs) => [...cs, row]);
            setAdding(null);
            if (row.parentId === null) setForm((f) => ({ ...f, categoryId: String(row.id), subcategoryId: '', amcId: editing ? f.amcId : '', priority: editing ? f.priority : row.defaultPriority }));
            else setForm((f) => ({ ...f, subcategoryId: String(row.id), priority: editing ? f.priority : row.defaultPriority }));
          }}
        />
      )}
      {adding === 'chargeType' && (
        <AddOptionDialog
          listKey="chargeTypes"
          label="Charge Type"
          onCancel={() => setAdding(null)}
          onAdded={(v) => {
            setMeta((m) => (m ? { ...m, chargeTypes: [...m.chargeTypes, v] } : m));
            set('chargeType', v);
            setAdding(null);
          }}
        />
      )}
      <div className="page-head">
        <div>
          <h1>{editing ? `Edit ${current?.ticketNo ?? 'work order'}` : 'New work order'}</h1>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {duplicates && (
        <div className="alert alert-warn" role="alert">
          <b>An open work order already exists for this site and category in the last 48 hours:</b>
          <ul>
            {duplicates.map((d) => (
              <li key={d.id}>
                <Link to={`/tickets/${d.id}`} target="_blank">
                  {d.ticketNo}
                </Link>{' '}
                – {d.subject} ({d.status}, {formatDateTime(d.createdAt)})
              </li>
            ))}
          </ul>
          <div className="row-actions">
            <button type="button" className="btn btn-small" onClick={() => submit(true)} disabled={busy}>
              It's a different issue: log it anyway
            </button>
            <button type="button" className="link-btn" onClick={() => setDuplicates(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Step 1: customer */}
      {!editing && !customerId && (
        <form className="card form" onSubmit={findCustomer}>
          <label htmlFor="findCustomer" className="strong">
            Find the customer <span className="req">*</span>
          </label>
          <div className="inline-add">
            <input id="findCustomer" type="search" placeholder="Customer name, contact mobile, or site name" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
            <button type="submit" className="btn btn-small">
              Search
            </button>
          </div>
          {hits?.length === 0 && <p className="muted">No customer found. Customers come from ERPNext: check the name, or run Sync.</p>}
          {hits && hits.length > 0 && (
            <ul className="pick-list">
              {hits.map((h) => (
                <li key={h.id}>
                  <button type="button" className="link-btn" onClick={() => setCustomerId(h.id)}>
                    {h.customerName}
                  </button>{' '}
                  <span className="muted small">{h.erpnextId}</span>
                  {h.status === 'Blocked' && <span className="badge badge-red" style={{ marginLeft: 6 }}>Blocked</span>}
                </li>
              ))}
            </ul>
          )}
        </form>
      )}

      {customerId && (
        <div className="wo-create">
        <form className="form form-wide" onSubmit={onSubmit} noValidate>
          <section className="card wo-form-card" aria-labelledby="wo-customer-heading">
            <h2 className="wo-card-title" id="wo-customer-heading">
              Customer &amp; Service Information
            </h2>
            <div className="customer-strip">
            <div>
              <span className="muted small">Customer</span>
              <div className="strong">{customer?.customer.customerName ?? '…'}</div>
            </div>
            {!editing && (
              <button type="button" className="link-btn" onClick={() => { setCustomerId(null); setCustomer(null); setHits(null); navigate('/tickets/new', { replace: true }); }}>
                Change customer
              </button>
            )}
          </div>
          {customer?.customer.status === 'Blocked' && (
            <div className="alert alert-warn" role="status">
              This customer is <b>Blocked</b> in ERPNext (e.g. payment pending). You can still log the ticket.
            </div>
          )}
          {customer && customer.sites.length === 0 && (
            <div className="alert alert-warn" role="status">
              This customer has no site yet. <Link to={`/customers/${customerId}/sites/new`}>Add a site first</Link>.
            </div>
          )}
          {customer && customer.contacts.length === 0 && (
            <div className="alert alert-warn" role="status">
              This customer has no contact yet. <Link to={`/customers/${customerId}/contacts/new`}>Add a contact first</Link>.
            </div>
          )}
          {canProject && customer && (
            <ProjectPicker
              customerId={customerId}
              customerErpnextId={customer.customer.erpnextId}
              customerName={customer.customer.customerName}
              value={form.projectId}
              onChange={(v) => set('projectId', v)}
              readOnly={editing && !canChangeProject}
              required={projectRequired}
              error={fields.projectId}
              reason={form.projectMismatchReason}
              onReason={(v) => set('projectMismatchReason', v)}
              reasonError={fields.projectMismatchReason}
            />
          )}

          <div className="field-row three">
            <div className="field">
              <label htmlFor="source">
                Source <span className="req">*</span>
              </label>
              <select value={form.source} onChange={(e) => set('source', e.target.value)} {...a11y('source')}>
                {withSaved(meta?.ticketSources, form.source, editing).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {err('source')}
            </div>
            <div className="field">
              <label htmlFor="siteId">
                Site <span className="req">*</span>
              </label>
              <select value={form.siteId} onChange={(e) => setForm((f) => ({ ...f, siteId: e.target.value, floorId: '', assetIds: [], amcId: editing ? f.amcId : '', contactId: customer?.contacts.find((c) => String(c.siteId) === e.target.value)?.id.toString() ?? f.contactId }))} {...a11y('siteId')}>
                <option value="">Choose…</option>
                {customer?.sites
                  .filter((s) => s.status === 'Active' || String(s.id) === String(current?.siteId))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.siteName} ({s.city}){s.hasLocation ? ' · 📍' : ' · no location'}
                    </option>
                  ))}
              </select>
              {err('siteId')}
              {(() => {
                const s = customer?.sites.find((x) => String(x.id) === form.siteId);
                if (!s) return null;
                return (
                  <p className="hint small">
                    {s.address ? `${s.address}, ` : ''}
                    {s.city}
                    {s.addressType ? ` · ${s.addressType}` : ''}
                    {s.erpnextAddressId ? ' · from ERPNext' : ''}
                    <br />
                    {s.hasLocation ? <span className="tone-good">📍 GPS set · visits checked within {s.geofenceM ?? 200} m</span> : <span className="tone-warn">No GPS location — Lystloc can&apos;t verify the visit. Add it on the site page.</span>}
                  </p>
                );
              })()}
            </div>
            <div className="field">
              <label htmlFor="contactId">
                Contact <span className="req">*</span>
              </label>
              <select value={form.contactId} onChange={(e) => set('contactId', e.target.value)} {...a11y('contactId')}>
                <option value="">Choose…</option>
                {contactsHere.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.contactName}
                    {c.mobile ? ` (${c.mobile})` : ''}
                    {c.isPrimary ? ' ★' : ''}
                  </option>
                ))}
              </select>
              {err('contactId')}
            </div>
          </div>

          <div className="field-row three">
            <div className="field">
              <label htmlFor="callerName">Caller Name</label>
              <input type="text" maxLength={140} placeholder="If not the contact" value={form.callerName} onChange={(e) => set('callerName', e.target.value)} {...a11y('callerName')} />
              {err('callerName')}
            </div>
            <div className="field">
              <label htmlFor="callerMobile">Caller Mobile</label>
              <input type="tel" maxLength={20} value={form.callerMobile} onChange={(e) => set('callerMobile', e.target.value)} {...a11y('callerMobile')} />
              {err('callerMobile')}
            </div>
            <div className="field">
              <label htmlFor="affectedCount">Devices / Users Affected</label>
              <input type="number" min={0} value={form.affectedCount} onChange={(e) => set('affectedCount', e.target.value)} {...a11y('affectedCount')} />
              {err('affectedCount')}
            </div>
          </div>

          <div className="field-row three">
            <div className="field">
              <label htmlFor="floorId">Floor</label>
              {newFloor === null ? (
                <select
                  value={form.floorId}
                  disabled={!form.siteId}
                  onChange={(e) => (e.target.value === ADD ? setNewFloor('') : set('floorId', e.target.value))}
                  {...a11y('floorId')}
                >
                  <option value="">{!form.siteId ? 'Choose a site first' : floors?.length ? 'Choose…' : 'No floors set for this site'}</option>
                  {floors
                    ?.filter((f) => f.isActive || String(f.id) === form.floorId)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                        {f.isActive ? '' : ' (off)'}
                      </option>
                    ))}
                  {canEditSite && form.siteId && (
                    <option value={ADD} className="add-option">
                      + Add floor…
                    </option>
                  )}
                </select>
              ) : (
                <div className="inline-add">
                  <input
                    autoFocus
                    maxLength={60}
                    placeholder="e.g. First Floor, Block B, Terrace"
                    value={newFloor}
                    onChange={(e) => setNewFloor(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void addFloor();
                      }
                      if (e.key === 'Escape') setNewFloor(null);
                    }}
                  />
                  <button type="button" className="btn btn-small" onClick={() => void addFloor()} disabled={!newFloor.trim()}>
                    Add
                  </button>
                  <button type="button" className="btn btn-small btn-secondary" onClick={() => setNewFloor(null)}>
                    Cancel
                  </button>
                </div>
              )}
              {floorErr && <p className="field-error">{floorErr}</p>}
              {form.siteId && floors?.length === 0 && !canEditSite && <p className="hint small">Ask an admin to add the floors of this site.</p>}
              {err('floorId')}
            </div>
            <div className="field">
              <label htmlFor="categoryId">
                Category <span className="req">*</span>
              </label>
              <select value={form.categoryId} onChange={(e) => pickCategory(e.target.value)} {...a11y('categoryId')}>
                <option value="">Choose…</option>
                {tops.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.categoryName}
                  </option>
                ))}
                {canAddCategory && (
                  <option value={ADD} className="add-option">
                    + Add Category…
                  </option>
                )}
              </select>
              {err('categoryId')}
            </div>
            <div className="field">
              <label htmlFor="subcategoryId">
                Sub-category <span className="req">*</span>
              </label>
              <select value={form.subcategoryId} onChange={(e) => pickSub(e.target.value)} disabled={!form.categoryId} {...a11y('subcategoryId')}>
                <option value="">{form.categoryId ? 'Choose…' : 'Choose a category first'}</option>
                {subs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.categoryName}
                  </option>
                ))}
                {canAddCategory && form.categoryId && (
                  <option value={ADD} className="add-option">
                    + Add Sub-category…
                  </option>
                )}
              </select>
              {err('subcategoryId')}
            </div>
          </div>
          <fieldset className="gps">
            <legend>Asset(s) Affected</legend>
            {!form.siteId && <p className="hint">Choose the site to see its assets.</p>}
            {form.siteId && siteAssets.length === 0 && <p className="hint">No assets registered at this site.</p>}
            <div className="check-grid">
              {siteAssets.map((a) => (
                <label key={a.id} className="check-item">
                  <input
                    type="checkbox"
                    checked={form.assetIds.includes(a.id)}
                    onChange={() => set('assetIds', form.assetIds.includes(a.id) ? form.assetIds.filter((x) => x !== a.id) : [...form.assetIds, a.id])}
                  />
                  <span>
                    <span className="mono">{a.assetCode}</span> {a.category} · {a.brand} {a.modelNo}
                    {a.locationDetail && <span className="muted small"> – {a.locationDetail}</span>}
                  </span>
                </label>
              ))}
            </div>
            {err('assetIds')}
          </fieldset>
          </section>

          <section className="card wo-form-card" aria-labelledby="wo-issue-heading">
            <h2 className="wo-card-title" id="wo-issue-heading">
              Issue Details &amp; Work Order Information
            </h2>
            <div className="field">
              <div className="wo-subject-head">
                <label htmlFor="subject">
                  Subject <span className="req">*</span>
                </label>
                <button type="button" className="link-btn wo-regenerate" onClick={regenerateSubject} disabled={!generatedSubject} title="Restore the automatically generated subject">
                  Regenerate Subject
                </button>
              </div>
              <input
                type="text"
                maxLength={120}
                value={form.subject}
                onChange={(e) => {
                  set('subject', e.target.value);
                  setSubjectTouched(true);
                }}
                {...a11y('subject')}
              />
              <p className="hint">{form.subject.length}/120</p>
              {err('subject')}
            </div>
            <div className="field">
              <label htmlFor="description">
                Issue Details <span className="req">*</span>
              </label>
              <textarea rows={4} value={form.description} onChange={(e) => set('description', e.target.value)} {...a11y('description')} />
              {err('description')}
            </div>

            <fieldset className="gps">
              <legend>Coverage and charges</legend>
              {canSerials && (
                <SerialCheckBox
                  value={form.serialNo}
                  onChange={(v) => set('serialNo', v)}
                  customerId={customerId ?? null}
                  siteId={form.siteId}
                  categoryId={form.categoryId}
                  onResult={setSerialCheck}
                  error={err('serialNo')}
                />
              )}
              {editing && current?.serialInfo && !serialCheck && form.serialNo === current.serialNo && (
                <p className="hint">
                  Checked {new Date(current.serialInfo.checkedAt).toLocaleDateString('en-IN')}: {current.serialInfo.warrantyStatus}, ownership {current.serialInfo.ownership.toLowerCase()}.
                </p>
              )}
              {serialWarranty && <p className="hint">Coverage: <b>Warranty</b> from the verified serial number.</p>}
              {!coverage && <p className="hint">Choose site and category to work out coverage.</p>}
              {coverage && (
                <p className="hint">
                  Works out as <b>{coverage.autoCoverage}</b>
                  {coverage.warrantyAssets.length > 0 && <> (in warranty: {coverage.warrantyAssets.join(', ')})</>}
                  {coverage.autoCoverage === 'AMC' && <> (AMC covers this category)</>}
                  {coverage.autoCoverage === 'Chargeable' && <> (no warranty, no AMC covering this category)</>}.
                </p>
              )}
              <div className="field-row three">
                <div className="field">
                  <label htmlFor="amcId">AMC Contract</label>
                  <select value={form.amcId} onChange={(e) => set('amcId', e.target.value)} {...a11y('amcId')}>
                    <option value="">— None —</option>
                    {(coverage?.amcOptions ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.contractNo} ({c.categories.join(', ')}){c.covers ? '' : ' – does not cover this category'}
                      </option>
                    ))}
                    {current?.amcId && !coverage?.amcOptions.some((c) => c.id === current.amcId) && <option value={current.amcId}>{current.amcNo} (ended)</option>}
                  </select>
                  {err('amcId')}
                </div>
                <div className="field">
                  <label htmlFor="coverage">Coverage</label>
                  <select value={form.coverage} onChange={(e) => set('coverage', e.target.value)} {...a11y('coverage')}>
                    <option value="">{coverage ? `${coverage.autoCoverage} (worked out)` : 'Worked out'}</option>
                    {(meta?.coverages ?? []).filter((c) => c !== coverage?.autoCoverage).map((c) => (
                      <option key={c} value={c}>
                        {c} (override)
                      </option>
                    ))}
                  </select>
                  {err('coverage')}
                </div>
                <div className="field">
                  <label htmlFor="priority">
                    Priority <span className="req">*</span>
                  </label>
                  <select value={form.priority} onChange={(e) => set('priority', e.target.value)} {...a11y('priority')}>
                    {(meta?.priorities ?? ['P1', 'P2', 'P3', 'P4']).map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                  {editing && current && form.priority !== current.priority && <p className="hint">Due times will be recalculated from the creation time.</p>}
                  {err('priority')}
                </div>
              </div>
              {((form.coverage && form.coverage !== autoCov && !(current?.coverageOverridden && current.coverage === form.coverage)) || needsVerification) && (
                <div className="field">
                  <label htmlFor="coverageReason">
                    {needsVerification ? 'Coverage verification note (who checked, how)' : 'Reason for changing coverage'} <span className="req">*</span>
                  </label>
                  {needsVerification && <p className="hint">Coverage Verification Required: {serialCheck?.reason}</p>}
                  <input type="text" maxLength={300} value={form.coverageReason} onChange={(e) => set('coverageReason', e.target.value)} {...a11y('coverageReason')} />
                  {err('coverageReason')}
                </div>
              )}
              <div className="field-row">
                <div className="field">
                  <label htmlFor="chargeType">Charge Type {chargeable && <span className="req">*</span>}</label>
                  {chargeable ? (
                    <select value={form.chargeType} onChange={(e) => (e.target.value === ADD ? setAdding('chargeType') : set('chargeType', e.target.value))} {...a11y('chargeType')}>
                      <option value="">Choose…</option>
                      {withSaved(meta?.chargeTypes, form.chargeType, editing && !form.chargeType.startsWith('Free')).map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                      {canAddOption && (
                        <option value={ADD} className="add-option">
                          + Add Charge Type…
                        </option>
                      )}
                    </select>
                  ) : (
                    <input type="text" readOnly value={effective === 'Warranty' ? 'Free (Warranty)' : effective === 'AMC' ? 'Free (AMC)' : ''} aria-label="Charge type" />
                  )}
                  {err('chargeType')}
                </div>
                {seeCharge && (
                  <div className="field">
                    <label htmlFor="serviceCharge">Service Charge (₹) {chargeable && <span className="req">*</span>}</label>
                    <input type="number" min={0} step="0.01" value={form.serviceCharge} readOnly={!editCharge} onChange={(e) => set('serviceCharge', e.target.value)} {...a11y('serviceCharge')} />
                    {err('serviceCharge')}
                  </div>
                )}
              </div>
            </fieldset>

            <div className="field-row">
              <div className="field">
                <label htmlFor="agentId">Assigned Agent</label>
                <select value={form.agentId} onChange={(e) => set('agentId', e.target.value)} {...a11y('agentId')}>
                  <option value="">— Not assigned —</option>
                  {users
                    .filter((u) => u.isActive || String(u.id) === form.agentId)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName || u.username}
                      </option>
                    ))}
                </select>
                {err('agentId')}
              </div>
              <div className="field check" style={{ alignSelf: 'center' }}>
                <input id="visitNeeded" type="checkbox" checked={form.visitNeeded} onChange={(e) => set('visitNeeded', e.target.checked)} />
                <label htmlFor="visitNeeded">Site visit needed (goes to the Call Planner in Phase 2)</label>
              </div>
            </div>

            <details className="more">
              <summary>More: related work order, Zoho FSM WO</summary>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="parentTicketId">Related Work Order (id)</label>
                  <input type="text" inputMode="numeric" placeholder="Work Order id of an earlier work order" value={form.parentTicketId} onChange={(e) => set('parentTicketId', e.target.value)} {...a11y('parentTicketId')} />
                  {current?.parentTicketNo && <p className="hint">Now: {current.parentTicketNo}</p>}
                  {err('parentTicketId')}
                </div>
                <div className="field">
                  <label htmlFor="fsmWoId">Zoho FSM WO ID</label>
                  <input type="text" maxLength={60} placeholder="Only during the parallel run" value={form.fsmWoId} onChange={(e) => set('fsmWoId', e.target.value)} {...a11y('fsmWoId')} />
                  {err('fsmWoId')}
                </div>
              </div>
            </details>

            <p className="hint">Diagnostic questions per category come with module 1.10.</p>

            {form.siteId && (
              <a href="#woh" className="woh-jump">
                Previous work order history for this location ↓
              </a>
            )}

            <div className="form-actions">
              <button type="submit" className="btn" disabled={busy || !customer}>
                {busy ? 'Saving…' : editing ? 'Save changes' : 'Log work order'}
              </button>
              <Link to={backUrl} className="link">
                Cancel
              </Link>
            </div>
          </section>
        </form>
        <WorkOrderHistory customerId={customerId ?? null} siteId={form.siteId} floorId={form.floorId} categoryId={form.categoryId} subcategoryId={form.subcategoryId} excludeId={editing ? ticketId : undefined} />
        </div>
      )}
    </>
  );
}
