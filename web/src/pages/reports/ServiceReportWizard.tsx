/**
 * Engineer's service report for one visit, made for a phone: 7 steps, saves itself as a draft
 * (every change, after a short pause), photos from the camera (shrunk before upload),
 * signature pads, and a final checklist that must be all green (or explained) to submit.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api';
import { Charges, Checklist, compressPhoto, EQUIPMENT_STATUSES, fromLocalInput, PHOTO_CATEGORIES, SignaturePad, toLocalInput, when, type Context, type Material, type Report } from './shared';

const STEPS = ['Details', 'Work done', 'Photos', 'Materials & time', 'Feedback', 'Signatures', 'Review & submit'] as const;
const NOT_FULL = ['Partially Operational', 'Temporarily Restored', 'Not Resolved', 'Further Visit Required', 'Awaiting Material', 'Awaiting Customer Approval'];
/** Fields the wizard edits (everything else is read-only or managed by the server). */
const EDITABLE = [
  'altContactName', 'altContactMobile', 'altContactDesignation', 'technicalNotes', 'problemObserved', 'initialInspection', 'diagnosis', 'workPerformed', 'rectification', 'testing',
  'equipmentStatus', 'statusReason', 'pendingIssues', 'recommendations', 'followUpRequired', 'followUpNote', 'remarks', 'photoException', 'arrivalAt', 'workStartAt', 'workEndAt', 'checkoutAt',
  'labourHours', 'travelMinutes', 'technicians', 'additionalWorkNote', 'rating', 'feedback', 'customerRemarks', 'issueResolved', 'equipmentWorking', 'anotherVisit', 'wouldRecommend',
  'feedbackName', 'feedbackDesignation', 'customerNotAvailable', 'notAvailableReason', 'ackConfirmed', 'signatureRefused', 'refusalReason',
] as const;
type Form = Pick<Report, (typeof EDITABLE)[number]> & { materials: Material[] };
const toForm = (r: Report): Form => ({ ...(Object.fromEntries(EDITABLE.map((k) => [k, r[k]])) as Pick<Report, (typeof EDITABLE)[number]>), materials: r.materials.map(({ itemCode, itemName, description, qty, uom, serialNo, remarks }) => ({ itemCode, itemName, description, qty, uom, serialNo, remarks })) });
const blankMaterial = (): Material => ({ itemCode: '', itemName: '', description: '', qty: 1, uom: 'Nos', serialNo: '', remarks: '' });
const STEP_OF: Record<string, number> = { customer: 0, workorder: 0, summary: 1, status: 1, followup: 1, photos: 2, materials: 3, visit: 3, feedback: 4, custsign: 5, engsign: 5 };

export function ServiceReportWizard() {
  const { callId } = useParams();
  const navigate = useNavigate();
  const [ctx, setCtx] = useState<Context | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [canStart, setCanStart] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [step, setStep] = useState(0);
  const [save, setSave] = useState<'idle' | 'pending' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const token = useRef(crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

  const load = useCallback(async () => {
    try {
      const d = await api<{ context: Context; report: Report | null; canStart: boolean }>('GET', `/calls/${callId}/service-report`);
      setCtx(d.context);
      setCanStart(d.canStart);
      if (d.report && !d.report.editable) {
        navigate(`/service-reports/${d.report.id}`, { replace: true });
        return;
      }
      setReport(d.report);
      if (d.report) setForm(toForm(d.report));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the service report.');
    }
  }, [callId, navigate]);
  useEffect(() => {
    void load();
  }, [load]);

  // ---- Autosave: 1.2 s after the last change, and when leaving the page
  const flush = useCallback(async () => {
    if (!report || !form || !dirty.current) return;
    dirty.current = false;
    setSave('saving');
    try {
      const r = await api<Report>('PUT', `/service-reports/${report.id}`, form);
      setReport(r);
      setFields({});
      setSave('saved');
    } catch (e) {
      dirty.current = true;
      setSave('error');
      if (e instanceof ApiError) {
        setFields(e.fields);
        if (e.status !== 422) setError(e.message);
      }
    }
  }, [report, form]);
  useEffect(() => {
    if (!dirty.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 1200);
    return () => window.clearTimeout(timer.current);
  }, [form, flush]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    dirty.current = true;
    setSave('pending');
    setForm((f) => (f ? { ...f, [k]: v } : f));
  };
  const go = async (n: number) => {
    await flush();
    setStep(n);
    window.scrollTo({ top: 0 });
  };
  const refresh = async () => {
    if (!report) return;
    const d = await api<{ report: Report }>('GET', `/service-reports/${report.id}`);
    setReport(d.report);
  };

  const start = async () => {
    setBusy(true);
    try {
      const r = await api<Report>('POST', `/calls/${callId}/service-report`);
      setReport(r);
      setForm(toForm(r));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the report.');
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!report) return;
    setBusy(true);
    setError('');
    try {
      await flush();
      const r = await api<Report>('POST', `/service-reports/${report.id}/submit`, { token: token.current });
      navigate(`/service-reports/${r.id}?submitted=1`, { replace: true });
    } catch (e) {
      if (e instanceof ApiError) {
        setError(e.message);
        setFields(e.fields);
        await refresh().catch(() => undefined);
      } else setError('Could not submit. Check the network and try again; nothing is lost.');
    } finally {
      setBusy(false);
    }
  };

  if (error && !ctx)
    return (
      <div className="page">
        <div className="alert alert-error">{error}</div>
      </div>
    );
  if (!ctx) return <div className="page muted">Loading…</div>;

  const header = (
    <div className="sr-head card">
      <div>
        <div className="muted small">
          {ctx.workOrder ? `${ctx.workOrder.no} · ` : ''}
          {ctx.call.no}
        </div>
        <strong>{ctx.customer?.name}</strong>
        <div className="small">{ctx.site?.name}</div>
      </div>
      {report && (
        <div className="sr-head-r">
          <div className="mono small">{report.reportNo}</div>
          {report.status === 'Rejected' && <span className="chip st-rejected">Sent back</span>}
          <div className={`sr-save ${save}`} aria-live="polite">
            {save === 'saving' ? 'Saving…' : save === 'saved' ? 'Draft saved' : save === 'pending' ? 'Editing…' : save === 'error' ? 'Not saved' : ''}
          </div>
        </div>
      )}
    </div>
  );

  if (!report || !form)
    return (
      <div className="page sr-page">
        {header}
        <div className="card">
          <h1 className="h2">Service report</h1>
          <p>Fill this before you leave site: what you found, what you did, photos, materials, customer feedback and signatures. The visit is completed when you submit it.</p>
          {canStart ? (
            <button type="button" className="btn btn-block" onClick={start} disabled={busy}>
              {busy ? 'Starting…' : 'Start service report'}
            </button>
          ) : (
            <div className="alert alert-warn">The report can be started once the visit is In Progress (start work first).</div>
          )}
          {error && <div className="alert alert-error">{error}</div>}
        </div>
        <Link to={`/calls/${callId}`}>← Back to the visit</Link>
      </div>
    );

  const photosOf = (cat: string) => report.photos.filter((p) => p.category === cat);
  const err = (k: string) => fields[k] && <div className="field-error">{fields[k]}</div>;
  const yesNo = (k: 'issueResolved' | 'equipmentWorking' | 'anotherVisit' | 'wouldRecommend', label: string) => (
    <div className="sr-yn">
      <span>{label}</span>
      <div className="seg">
        {[true, false].map((v) => (
          <button key={String(v)} type="button" className={form[k] === v ? 'on' : ''} onClick={() => set(k, form[k] === v ? null : v)}>
            {v ? 'Yes' : 'No'}
          </button>
        ))}
      </div>
    </div>
  );
  const text = (k: keyof Form, label: string, opts: { rows?: number; required?: boolean; hint?: string } = {}) => (
    <label className="field">
      <span>
        {label}
        {opts.required && <b className="req"> *</b>}
      </span>
      {opts.rows ? (
        <textarea rows={opts.rows} value={String(form[k] ?? '')} onChange={(e) => set(k, e.target.value as never)} />
      ) : (
        <input value={String(form[k] ?? '')} onChange={(e) => set(k, e.target.value as never)} />
      )}
      {opts.hint && <small className="muted">{opts.hint}</small>}
      {err(k)}
    </label>
  );
  const dtField = (k: 'arrivalAt' | 'workStartAt' | 'workEndAt' | 'checkoutAt', label: string) => (
    <label className="field">
      <span>{label}</span>
      <div className="sr-dt">
        <input type="datetime-local" value={toLocalInput(form[k])} onChange={(e) => set(k, fromLocalInput(e.target.value))} />
        <button type="button" className="btn btn-small btn-secondary" onClick={() => set(k, new Date().toISOString())}>
          Now
        </button>
      </div>
      {err(k)}
    </label>
  );

  const upload = async (cat: string, files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError('');
    try {
      for (const f of Array.from(files)) {
        const blob = await compressPhoto(f);
        const res = await fetch(`/api/service-reports/${report.id}/photos`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'HelpDeskPro', 'Content-Type': 'application/octet-stream', 'X-Category': cat, 'X-Caption': '' },
          body: blob,
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error ?? 'Photo upload failed.');
        }
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Photo upload failed.');
    } finally {
      setBusy(false);
    }
  };
  const removePhoto = async (id: number) => {
    await api('DELETE', `/service-reports/${report.id}/photos/${id}`);
    await refresh();
  };
  const sign = async (type: 'Customer' | 'Engineer', dataUrl: string, name: string, designation: string) => {
    setError('');
    try {
      await api('PUT', `/service-reports/${report.id}/signatures/${type}`, { dataUrl, name, designation });
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? Object.values(e.fields)[0] ?? e.message : 'Signature not saved.');
    }
  };
  const sigOf = (t: 'Customer' | 'Engineer') => report.signatures.find((s) => s.signerType === t);
  const failing = report.checklist.filter((i) => !i.ok);

  return (
    <div className="page sr-page">
      {header}
      {report.status === 'Rejected' && report.reviewRemarks && (
        <div className="alert alert-warn">
          <strong>Sent back for correction:</strong> {report.reviewRemarks}
        </div>
      )}
      <nav className="sr-steps" aria-label="Report steps">
        {STEPS.map((s, i) => (
          <button key={s} type="button" className={`${i === step ? 'active' : ''}${report.checklist.some((c) => !c.ok && STEP_OF[c.key] === i) ? ' todo' : ''}`} onClick={() => void go(i)} aria-current={i === step ? 'step' : undefined}>
            <span>{i + 1}</span>
            <em>{s}</em>
          </button>
        ))}
      </nav>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      <section className="card sr-card">
        <h2 className="section-title">
          {step + 1}. {STEPS[step]}
        </h2>

        {step === 0 && (
          <>
            <dl className="sr-dl">
              <dt>Work order</dt>
              <dd>{ctx.workOrder ? `${ctx.workOrder.no} – ${ctx.workOrder.subject}` : ctx.call.subject}</dd>
              <dt>Category</dt>
              <dd>{[ctx.category, ctx.subcategory].filter(Boolean).join(' › ')}</dd>
              <dt>Priority</dt>
              <dd>{ctx.call.priority}</dd>
              <dt>Site</dt>
              <dd>{[ctx.site?.address, ctx.site?.city, ctx.site?.pincode].filter(Boolean).join(', ') || '—'}</dd>
              <dt>Contact</dt>
              <dd>{ctx.contact ? `${ctx.contact.name}${ctx.contact.mobile ? ` · ${ctx.contact.mobile}` : ''}` : '—'}</dd>
              <dt>Engineers</dt>
              <dd>{ctx.team.map((t) => `${t.name}${t.isLead ? ' (lead)' : ''}`).join(', ')}</dd>
              {ctx.amc && (
                <>
                  <dt>AMC</dt>
                  <dd>
                    {ctx.amc.no} (till {ctx.amc.endDate})
                  </dd>
                </>
              )}
            </dl>
            {ctx.workOrder?.description && <p className="sr-quote">{ctx.workOrder.description}</p>}
            {ctx.assets.length > 0 && (
              <div className="small">
                <strong>Assets:</strong> {ctx.assets.map((a) => `${a.code} ${[a.brand, a.model].filter(Boolean).join(' ')}${a.serial ? ` (S/N ${a.serial})` : ''}`).join('; ')}
              </div>
            )}
            {ctx.charges && <Charges c={ctx.charges} />}
            <h3 className="sub-title">Different person at site today? (optional)</h3>
            <div className="grid-3">
              {text('altContactName', 'Name')}
              {text('altContactMobile', 'Mobile')}
              {text('altContactDesignation', 'Designation')}
            </div>
            {text('technicalNotes', 'Additional technical information', { rows: 2 })}
          </>
        )}

        {step === 1 && (
          <>
            {text('problemObserved', 'Problem observed', { rows: 3, required: true })}
            {text('initialInspection', 'Initial inspection', { rows: 2 })}
            {text('diagnosis', 'Root cause / diagnosis', { rows: 2, required: true })}
            {text('workPerformed', 'Work performed', { rows: 4, required: true, hint: 'This goes on the customer report and closes the visit.' })}
            {text('rectification', 'Repair / rectification details', { rows: 2 })}
            {text('testing', 'Testing performed', { rows: 2, required: true })}
            <label className="field">
              <span>
                Final equipment status<b className="req"> *</b>
              </span>
              <select value={form.equipmentStatus} onChange={(e) => set('equipmentStatus', e.target.value)}>
                <option value="">Choose…</option>
                {EQUIPMENT_STATUSES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {err('equipmentStatus')}
            </label>
            {NOT_FULL.includes(form.equipmentStatus) && text('statusReason', 'Why is it not fully operational?', { rows: 2, required: true })}
            {text('pendingIssues', 'Pending issues', { rows: 2 })}
            {text('recommendations', 'Recommendations', { rows: 2 })}
            <label className="check">
              <input type="checkbox" checked={form.followUpRequired} onChange={(e) => set('followUpRequired', e.target.checked)} /> Follow-up visit required
            </label>
            {form.followUpRequired && text('followUpNote', 'What should the next visit do?', { rows: 2, required: true })}
            {text('additionalWorkNote', 'Additional work needing customer approval (not charged now)', { rows: 2 })}
            {text('remarks', 'Additional remarks', { rows: 2 })}
          </>
        )}

        {step === 2 && (
          <>
            <p className="muted small">Take photos with the camera. They are shrunk before upload so they go quickly on mobile data.</p>
            {PHOTO_CATEGORIES.map((c) => (
              <div key={c.key} className="sr-photo-group">
                <div className="sr-photo-head">
                  <strong>
                    {c.label} <span className="count">{photosOf(c.key).length}</span>
                  </strong>
                  <label className={`btn btn-small${busy ? ' disabled' : ''}`}>
                    📷 Add
                    <input type="file" accept="image/jpeg,image/png" capture="environment" multiple hidden disabled={busy} onChange={(e) => void upload(c.key, e.target.files).then(() => (e.target.value = ''))} />
                  </label>
                </div>
                <div className="sr-thumbs">
                  {photosOf(c.key).map((p) => (
                    <figure key={p.id}>
                      <img src={`/api/service-reports/${report.id}/photos/${p.id}`} alt={`${c.label} photo`} loading="lazy" />
                      <button type="button" className="btn-ico" aria-label="Remove photo" onClick={() => void removePhoto(p.id)}>
                        ✕
                      </button>
                    </figure>
                  ))}
                </div>
              </div>
            ))}
            {busy && <div className="muted small">Uploading…</div>}
            {text('photoException', 'No completion photo? Say why (exception)', { rows: 2, hint: 'Only if photos are not allowed at site or the camera is not working.' })}
          </>
        )}

        {step === 3 && (
          <>
            <h3 className="sub-title">Materials & spare parts used</h3>
            <p className="muted small">Record only. Stock is not reduced from here.</p>
            {form.materials.map((m, i) => (
              <div key={i} className="sr-mat">
                <div className="grid-2">
                  <label className="field">
                    <span>ERPNext item code</span>
                    <input value={m.itemCode} onChange={(e) => set('materials', form.materials.map((x, j) => (j === i ? { ...x, itemCode: e.target.value } : x)))} />
                  </label>
                  <label className="field">
                    <span>
                      Item name<b className="req"> *</b>
                    </span>
                    <input value={m.itemName} onChange={(e) => set('materials', form.materials.map((x, j) => (j === i ? { ...x, itemName: e.target.value } : x)))} />
                  </label>
                </div>
                <div className="grid-3">
                  <label className="field">
                    <span>Qty</span>
                    <input type="number" min="0.01" step="any" inputMode="decimal" value={m.qty} onChange={(e) => set('materials', form.materials.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)))} />
                  </label>
                  <label className="field">
                    <span>UOM</span>
                    <input value={m.uom} onChange={(e) => set('materials', form.materials.map((x, j) => (j === i ? { ...x, uom: e.target.value } : x)))} />
                  </label>
                  <label className="field">
                    <span>Serial no.</span>
                    <input value={m.serialNo} onChange={(e) => set('materials', form.materials.map((x, j) => (j === i ? { ...x, serialNo: e.target.value } : x)))} />
                  </label>
                </div>
                <div className="sr-mat-foot">
                  <input placeholder="Remarks" value={m.remarks} onChange={(e) => set('materials', form.materials.map((x, j) => (j === i ? { ...x, remarks: e.target.value } : x)))} />
                  <button type="button" className="btn btn-small btn-secondary" onClick={() => set('materials', form.materials.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </div>
              </div>
            ))}
            {err('materials')}
            <button type="button" className="btn btn-small btn-secondary" onClick={() => set('materials', [...form.materials, blankMaterial()])}>
              + Add material
            </button>
            <h3 className="sub-title">Labour & visit time</h3>
            <div className="grid-2 sr-times">
              {dtField('arrivalAt', 'Arrival at site')}
              {dtField('workStartAt', 'Work started')}
              {dtField('workEndAt', 'Work ended')}
              {dtField('checkoutAt', 'Check-out')}
            </div>
            <div className="grid-3">
              <label className="field">
                <span>Labour hours</span>
                <input type="number" min="0" step="0.25" inputMode="decimal" value={form.labourHours ?? ''} onChange={(e) => set('labourHours', e.target.value === '' ? null : Number(e.target.value))} />
              </label>
              <label className="field">
                <span>Travel (min)</span>
                <input type="number" min="0" inputMode="numeric" value={form.travelMinutes ?? ''} onChange={(e) => set('travelMinutes', e.target.value === '' ? null : Number(e.target.value))} />
              </label>
              <label className="field">
                <span>Technicians</span>
                <input type="number" min="1" max="50" inputMode="numeric" value={form.technicians} onChange={(e) => set('technicians', Math.max(1, Number(e.target.value) || 1))} />
              </label>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <label className="check">
              <input type="checkbox" checked={form.customerNotAvailable} onChange={(e) => set('customerNotAvailable', e.target.checked)} /> Customer not available for feedback / signature
            </label>
            {form.customerNotAvailable ? (
              text('notAvailableReason', 'Reason', { rows: 2, required: true })
            ) : (
              <>
                <div className="field">
                  <span>
                    Service rating<b className="req"> *</b>
                  </span>
                  <div className="stars" role="radiogroup" aria-label="Rating">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} type="button" role="radio" aria-checked={form.rating === n} className={form.rating != null && n <= form.rating ? 'on' : ''} onClick={() => set('rating', n)} aria-label={`${n} star${n > 1 ? 's' : ''}`}>
                        ★
                      </button>
                    ))}
                    <span className="muted small">{form.rating ? ['', 'Very poor', 'Poor', 'Average', 'Good', 'Excellent'][form.rating] : ''}</span>
                  </div>
                  {err('rating')}
                </div>
                {yesNo('issueResolved', 'Issue resolved?')}
                {yesNo('equipmentWorking', 'Equipment working properly?')}
                {yesNo('anotherVisit', 'Another visit needed?')}
                {yesNo('wouldRecommend', 'Would recommend our service?')}
                {text('feedback', 'Customer feedback', { rows: 2 })}
                {text('customerRemarks', 'Customer remarks', { rows: 2 })}
                <div className="grid-2">
                  {text('feedbackName', 'Feedback given by', { required: true })}
                  {text('feedbackDesignation', 'Designation')}
                </div>
              </>
            )}
          </>
        )}

        {step === 5 && (
          <>
            <h3 className="sub-title">Customer</h3>
            {form.customerNotAvailable ? (
              <p className="muted">Customer not available: {form.notAvailableReason || '(give the reason in Feedback)'}</p>
            ) : (
              <>
                <label className="check">
                  <input type="checkbox" checked={form.signatureRefused} onChange={(e) => set('signatureRefused', e.target.checked)} /> Customer refused to sign
                </label>
                {form.signatureRefused ? (
                  text('refusalReason', 'Reason for refusal', { rows: 2, required: true })
                ) : (
                  <SignatureBlock type="Customer" saved={sigOf('Customer')} reportId={report.id} defaultName={form.feedbackName || ctx.contact?.name || ''} defaultDesignation={form.feedbackDesignation || ctx.contact?.designation || ''} onSign={sign} ack={
                    <label className="check sr-ack">
                      <input type="checkbox" checked={form.ackConfirmed} onChange={(e) => set('ackConfirmed', e.target.checked)} /> I confirm that the above service activity was performed and the details recorded in this report are correct.
                    </label>
                  } />
                )}
              </>
            )}
            <h3 className="sub-title">Engineer</h3>
            <SignatureBlock type="Engineer" saved={sigOf('Engineer')} reportId={report.id} defaultName={ctx.team.find((t) => t.isLead)?.name ?? ''} defaultDesignation="Service Engineer" onSign={sign} />
          </>
        )}

        {step === 6 && (
          <>
            <Checklist items={report.checklist} />
            {failing.length > 0 ? (
              <div className="alert alert-warn">
                {failing.length} item{failing.length > 1 ? 's' : ''} still to complete.{' '}
                <button type="button" className="link" onClick={() => void go(STEP_OF[failing[0]!.key] ?? 0)}>
                  Go to the first one
                </button>
              </div>
            ) : (
              <p className="muted small">Submitting locks the report, completes the visit and makes the PDF. Your coordinator then verifies it.</p>
            )}
            <button type="button" className="btn btn-block" disabled={busy || !report.ready || !report.canSubmit} onClick={() => void submit()}>
              {busy ? 'Submitting…' : report.status === 'Rejected' ? 'Resubmit service report' : 'Submit service report'}
            </button>
          </>
        )}
      </section>

      <div className="sr-nav">
        <button type="button" className="btn btn-secondary" disabled={step === 0} onClick={() => void go(step - 1)}>
          ← Back
        </button>
        {step < STEPS.length - 1 && (
          <button type="button" className="btn" onClick={() => void go(step + 1)}>
            Next →
          </button>
        )}
      </div>
      <Link to={`/calls/${callId}`} className="small">
        Back to the visit (draft is kept)
      </Link>
      {report.submittedAt && <div className="muted small">Last submitted {when(report.submittedAt)}</div>}
    </div>
  );
}

function SignatureBlock(props: {
  type: 'Customer' | 'Engineer';
  saved: Report['signatures'][number] | undefined;
  reportId: number;
  defaultName: string;
  defaultDesignation: string;
  onSign: (type: 'Customer' | 'Engineer', dataUrl: string, name: string, designation: string) => Promise<void>;
  ack?: React.ReactNode;
}) {
  const [name, setName] = useState(props.saved?.signerName ?? props.defaultName);
  const [designation, setDesignation] = useState(props.saved?.designation ?? props.defaultDesignation);
  const [redo, setRedo] = useState(false);
  const [v, setV] = useState(0);
  return (
    <div className="sr-sign">
      <div className="grid-2">
        <label className="field">
          <span>
            Name<b className="req"> *</b>
          </span>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>Designation</span>
          <input value={designation} onChange={(e) => setDesignation(e.target.value)} />
        </label>
      </div>
      {props.ack}
      {props.saved && !redo ? (
        <div className="sig-saved">
          <img src={`/api/service-reports/${props.reportId}/signatures/${props.type}?v=${props.saved.signedAt}`} alt={`${props.type} signature`} />
          <div className="small muted">
            Signed by {props.saved.signerName} · {when(props.saved.signedAt)}
          </div>
          <button type="button" className="btn btn-small btn-secondary" onClick={() => setRedo(true)}>
            Sign again
          </button>
        </div>
      ) : (
        <SignaturePad
          key={v}
          disabled={!name.trim()}
          onDone={(d) =>
            void props.onSign(props.type, d, name.trim(), designation.trim()).then(() => {
              setRedo(false);
              setV((x) => x + 1);
            })
          }
        />
      )}
      {!name.trim() && <div className="small muted">Enter the name first.</div>}
    </div>
  );
}
