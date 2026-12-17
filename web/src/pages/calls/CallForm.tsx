/** New service call: from a ticket ("Plan a visit"), as a follow-up, or on its own (AMC, installation, inspection...). */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, getMeta, type CallDetail, type CustomerDetailData, type CustomerList, type Meta, type Ticket, type TicketCategoryRow } from '../../api';
import { useCan, useGoWithFlash } from '../../App';
import { ADD, AddCategoryDialog } from '../../components/QuickAdd';

export function CallForm() {
  const [params] = useSearchParams();
  const go = useGoWithFlash();
  const ticketId = params.get('ticketId');
  const parentCallId = params.get('parentCallId');
  const [meta, setMeta] = useState<Meta | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [parent, setParent] = useState<CallDetail | null>(null);
  const [cats, setCats] = useState<TicketCategoryRow[]>([]);
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<CustomerList['items'] | null>(null);
  const [customer, setCustomer] = useState<CustomerDetailData | null>(null);
  const [form, setForm] = useState({ callType: ticketId ? 'Complaint' : 'Inspection', siteId: '', contactId: '', categoryId: '', subject: '', description: '', priority: 'P3', estHours: '' });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [addingCat, setAddingCat] = useState(false);
  const canAddCategory = useCan('Ticket Category', 'create');

  useEffect(() => {
    getMeta().then(setMeta).catch(() => undefined);
    api<TicketCategoryRow[]>('GET', '/ticket-categories').then((c) => setCats(c.filter((x) => x.parentId === null && x.isActive))).catch(() => undefined);
    if (ticketId) api<Ticket>('GET', `/tickets/${ticketId}`).then(setTicket).catch((e) => setError(e instanceof ApiError ? e.message : 'Work Order not found.'));
    if (parentCallId)
      api<CallDetail>('GET', `/calls/${parentCallId}`)
        .then((p) => {
          setParent(p);
          setForm((f) => ({ ...f, callType: p.callType, subject: `Follow-up: ${p.subject}`.slice(0, 120), priority: p.priority, categoryId: String(p.categoryId), siteId: String(p.siteId), contactId: p.contactId ? String(p.contactId) : '' }));
          if (!p.ticket || ['Resolved', 'Closed', 'Cancelled'].includes(p.ticket.status)) loadCustomer(p.customerId);
        })
        .catch(() => setError('Earlier call not found.'));
  }, [ticketId, parentCallId]);

  const loadCustomer = (id: number) =>
    api<CustomerDetailData>('GET', `/customers/${id}`).then((d) => {
      setCustomer(d);
      const sites = d.sites.filter((s) => s.status === 'Active');
      setForm((f) => ({ ...f, siteId: f.siteId || (sites.length === 1 ? String(sites[0]!.id) : ''), contactId: f.contactId || String(d.contacts.find((c) => c.isPrimary)?.id ?? '') }));
    });

  const find = async (e: FormEvent) => {
    e.preventDefault();
    const r = await api<CustomerList>('GET', `/customers?q=${encodeURIComponent(search.trim())}`).catch(() => null);
    setHits(r?.items ?? []);
  };

  // A follow-up of a ticket call stays on that ticket (if still open)
  const viaTicket = ticket ?? (parent?.ticket && !['Resolved', 'Closed', 'Cancelled'].includes(parent.ticket.status) ? parent.ticket : null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = viaTicket
      ? { ticketId: viaTicket.id, parentCallId, callType: form.callType, subject: parent ? form.subject : '', description: form.description }
      : { ...form, parentCallId, customerId: customer?.customer.id, siteId: Number(form.siteId) || null, contactId: Number(form.contactId) || null, categoryId: Number(form.categoryId) || null };
    try {
      const c = await api<{ id: number; callNo: string }>('POST', '/calls', body);
      go(`/calls/${c.id}?tab=schedule`, { type: 'success', text: `${c.callNo} created. Now schedule it.` });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const err = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted">
            <Link to={ticket ? `/tickets/${ticket.id}` : '/planner'} className="link">
              ← Back
            </Link>
          </p>
          <h1>{parent ? `Follow-up visit for ${parent.callNo}` : ticket ? `Plan a visit for ${ticket.ticketNo}` : 'New service call'}</h1>
        </div>
      </div>
      {error && <div className="alert alert-error">{error}</div>}

      {!viaTicket && !customer && (
        <form className="card form" onSubmit={find}>
          <label htmlFor="findCustomer" className="strong">
            Customer <span className="req">*</span>
          </label>
          <div className="inline-add">
            <input id="findCustomer" type="search" placeholder="Customer name or ERPNext ID" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
            <button type="submit" className="btn btn-small">
              Search
            </button>
          </div>
          {hits?.length === 0 && <p className="muted">No customer found.</p>}
          <ul className="pick-list">
            {hits?.map((h) => (
              <li key={h.id}>
                <button type="button" className="link-btn" onClick={() => loadCustomer(h.id)}>
                  {h.customerName}
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">For a customer complaint, log a work order first and use "Plan a visit" on it.</p>
        </form>
      )}

      {(viaTicket || customer) && (
        <form className="card form form-wide" onSubmit={submit} noValidate>
          {viaTicket ? (
            <div className="customer-strip">
              <div>
                <span className="muted small">From work order</span>
                <div className="strong">
                  {viaTicket.ticketNo} {ticket && `– ${ticket.subject}`}
                </div>
                {ticket && (
                  <div className="muted small">
                    {ticket.customer?.customerName} · {ticket.site?.siteName} · {ticket.categoryName} · {ticket.priority} · {ticket.coverage}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="customer-strip">
              <div>
                <span className="muted small">Customer</span>
                <div className="strong">{customer!.customer.customerName}</div>
              </div>
              {!parent && (
                <button type="button" className="link-btn" onClick={() => { setCustomer(null); setHits(null); }}>
                  Change
                </button>
              )}
            </div>
          )}

          <div className="field-row">
            <div className="field">
              <label htmlFor="callType">
                Call type <span className="req">*</span>
              </label>
              <select id="callType" value={form.callType} onChange={(e) => set('callType', e.target.value)}>
                {(meta?.callTypes ?? []).filter((t) => viaTicket || t !== 'Complaint').map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
              {err('callType')}
            </div>
            {!viaTicket && (
              <div className="field">
                <label htmlFor="priority">Priority</label>
                <select id="priority" value={form.priority} onChange={(e) => set('priority', e.target.value)}>
                  {['P1', 'P2', 'P3', 'P4'].map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {!viaTicket && customer && (
            <>
              <div className="field-row three">
                <div className="field">
                  <label htmlFor="siteId">
                    Site <span className="req">*</span>
                  </label>
                  <select id="siteId" value={form.siteId} disabled={!!parent} onChange={(e) => set('siteId', e.target.value)}>
                    <option value="">Choose…</option>
                    {customer.sites.filter((s) => s.status === 'Active').map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.siteName} ({s.city})
                      </option>
                    ))}
                  </select>
                  {err('siteId')}
                </div>
                <div className="field">
                  <label htmlFor="contactId">Contact</label>
                  <select id="contactId" value={form.contactId} onChange={(e) => set('contactId', e.target.value)}>
                    <option value="">—</option>
                    {customer.contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.contactName}
                      </option>
                    ))}
                  </select>
                  {err('contactId')}
                </div>
                <div className="field">
                  <label htmlFor="categoryId">
                    Category <span className="req">*</span>
                  </label>
                  <select id="categoryId" value={form.categoryId} onChange={(e) => (e.target.value === ADD ? setAddingCat(true) : set('categoryId', e.target.value))}>
                    <option value="">Choose…</option>
                    {cats.map((c) => (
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
                  {addingCat && (
                    <AddCategoryDialog
                      onCancel={() => setAddingCat(false)}
                      onAdded={(row) => {
                        setCats((cs) => [...cs, row]);
                        set('categoryId', String(row.id));
                        setAddingCat(false);
                      }}
                    />
                  )}
                  {err('categoryId')}
                </div>
              </div>
            </>
          )}
          {(!viaTicket || parent) && (
            <div className="field">
              <label htmlFor="subject">
                Subject <span className="req">*</span>
              </label>
              <input id="subject" type="text" maxLength={120} value={form.subject} onChange={(e) => set('subject', e.target.value)} placeholder="e.g. Quarterly CCTV inspection" />
              {err('subject')}
            </div>
          )}
          <div className="field">
            <label htmlFor="description">Job details</label>
            <textarea id="description" rows={3} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder={viaTicket ? 'Leave blank to use the work order description' : ''} />
          </div>
          {err('ticketId')}
          {err('parentCallId')}
          <div className="form-actions">
            <button type="submit" className="btn" disabled={busy}>
              {busy ? 'Creating…' : 'Create call'}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
