/**
 * Engineer's service report for one visit, made for a phone: 7 steps, saves itself as a draft
 * (every change, after a short pause), photos from the camera (shrunk before upload),
 * signature pads, and a final checklist that must be all green (or explained) to submit.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError } from '../../api';
import { Charges, Checklist, compressPhoto, EQUIPMENT_STATUSES, fromLocalInput, SignaturePad, toLocalInput, UPLOAD_PHOTO_CATEGORIES, when, type Context, type Material, type Report } from './shared';

type PhotoRules = { before: boolean; afterWhenDone: boolean; afterWhenChargeable: boolean; equipment: boolean };
const DONE = ['Fully Operational', 'Partially Operational', 'Temporarily Restored'];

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
const STEP_OF: Record<string, number> = { customer: 0, workorder: 0, summary: 1, status: 1, photos: 2, materials: 3, visit: 3, feedback: 4, custsign: 5, engsign: 5 };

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
  const [rules, setRules] = useState<PhotoRules | null>(null);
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
    api<PhotoRules>('GET', '/settings/report-photos').then(setRules).catch(() => undefined);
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

  const sign = async (type: 'Customer' | 'Engineer', dataUrl: string, name: string, designation: string) => {
    setError('');
    try {
      await api('PUT', `/service-reports/${report.id}/signatures/${type}`, { dataUrl, name, designation });
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError ? Object.values(e.fields)[0] ?? e.message : 'Signature not saved.');
    }
  };
  const pendingNeeded = !!form.equipmentStatus && form.equipmentStatus !== 'Fully Operational';
  const pendingMissing = pendingNeeded && (form.pendingIssues.trim() || form.statusReason.trim()).length < 5 && !!fields.status;
  const summaryIssue = fields.summary || fields.status || '';
  const requiredCats = rules
    ? [rules.before && 'Before', ((rules.afterWhenDone && DONE.includes(form.equipmentStatus)) || (rules.afterWhenChargeable && ctx.call.coverage === 'Chargeable')) && 'After', rules.equipment && 'Equipment'].filter((x): x is string => !!x)
    : [];
  const legacyPhotos = report.photos.filter((p) => p.category === 'During' || p.category === 'Additional');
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
              {ctx.workOrder?.projectId && (
                <>
                  <dt>Project</dt>
                  <dd>
                    {ctx.workOrder.projectName ?? ctx.workOrder.projectId} <span className="muted small mono">{ctx.workOrder.projectId}</span>
                  </dd>
                </>
              )}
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
            <label className="field">
              <span>
                Problem Observed<b className="req"> *</b>
              </span>
              <textarea rows={3} placeholder="Describe the problem found during inspection." value={form.problemObserved} onChange={(e) => set('problemObserved', e.target.value)} />
              {err('problemObserved')}
            </label>
            <label className="field">
              <span>
                Work Performed<b className="req"> *</b>
              </span>
              <textarea rows={4} placeholder="Describe the repair, maintenance, or service work completed." value={form.workPerformed} onChange={(e) => set('workPerformed', e.target.value)} />
              {err('workPerformed')}
            </label>
            <label className="field">
              <span>
                Final Equipment Status<b className="req"> *</b>
              </span>
              <select value={form.equipmentStatus} onChange={(e) => set('equipmentStatus', e.target.value)}>
                <option value="">Choose…</option>
                {EQUIPMENT_STATUSES.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              {err('equipmentStatus')}
            </label>
            <label className="field">
              <span>
                Pending Issues{pendingNeeded && <b className="req"> *</b>}
              </span>
              <textarea rows={3} placeholder="Mention any pending work or unresolved problems." value={form.pendingIssues} onChange={(e) => set('pendingIssues', e.target.value)} className={pendingMissing ? 'invalid' : undefined} />
              {pendingNeeded && <small className="muted">Required: the status is not Fully Operational. Write what is left or the next action.</small>}
              {err('pendingIssues')}
            </label>
            {summaryIssue && <div className="field-error">{summaryIssue}</div>}
          </>
        )}

        {step === 2 && (
          <>
            {UPLOAD_PHOTO_CATEGORIES.map((c) => (
              <PhotoCard key={c.key} reportId={report.id} cat={c} required={requiredCats.includes(c.key)} photos={photosOf(c.key)} onChanged={refresh} onError={setError} />
            ))}
            {legacyPhotos.length > 0 && <p className="muted small">{legacyPhotos.length} older photo{legacyPhotos.length > 1 ? 's' : ''} (During / Additional) are kept on this report.</p>}
            {(requiredCats.length > 0 || form.photoException) && (
              <label className="field">
                <span>Required photo not possible? Reason</span>
                <textarea rows={2} placeholder="e.g. Photography not allowed at site / camera not working" value={form.photoException} onChange={(e) => set('photoException', e.target.value)} />
                <small className="muted">Your coordinator checks this exception when verifying the report.</small>
                {err('photoException')}
              </label>
            )}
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
            <div className="sr-summary">
              <div className="sr-review-head">
                <h3 className="sub-title">Work Done</h3>
                <button type="button" className="link-btn" onClick={() => void go(1)}>
                  Edit
                </button>
              </div>
              <dl className="sr-dl">
                <dt>Problem Observed</dt>
                <dd>{form.problemObserved || <span className="text-error">Not filled</span>}</dd>
                <dt>Work Performed</dt>
                <dd>{form.workPerformed || <span className="text-error">Not filled</span>}</dd>
                <dt>Final Status</dt>
                <dd>{form.equipmentStatus || <span className="text-error">Not chosen</span>}</dd>
                <dt>Pending Issues</dt>
                <dd>{form.pendingIssues || (pendingNeeded ? <span className="text-error">Required</span> : 'None')}</dd>
              </dl>
              <div className="sr-review-head">
                <h3 className="sub-title">Photos</h3>
                <button type="button" className="link-btn" onClick={() => void go(2)}>
                  Edit
                </button>
              </div>
              <dl className="sr-dl">
                {UPLOAD_PHOTO_CATEGORIES.map((c) => (
                  <Fragment key={c.key}>
                    <dt>{c.label}</dt>
                    <dd>
                      {photosOf(c.key).length} photo{photosOf(c.key).length === 1 ? '' : 's'}
                      {requiredCats.includes(c.key) && !photosOf(c.key).length && <span className="text-error"> (required{form.photoException ? ' – exception given' : ''})</span>}
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </div>
            <h3 className="sub-title">Checklist</h3>
            <Checklist items={report.checklist} />
            {failing.length > 0 ? (
              <div className="alert alert-warn">
                {failing.length} item{failing.length > 1 ? 's' : ''} still to complete.{' '}
                <button type="button" className="link-btn" onClick={() => void go(STEP_OF[failing[0]!.key] ?? 0)}>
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
          ← Previous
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

type UploadItem = { key: string; url: string; progress: number; error?: string };

/** One photo category: camera or gallery, preview while uploading (with progress), remove / replace. */
function PhotoCard(props: { reportId: number; cat: { key: string; label: string; hint: string }; required: boolean; photos: Report['photos']; onChanged: () => Promise<void>; onError: (m: string) => void }) {
  const { reportId, cat, required, photos, onChanged, onError } = props;
  const [items, setItems] = useState<UploadItem[]>([]);
  const replaceId = useRef<number | null>(null);
  const replaceInput = useRef<HTMLInputElement>(null);

  const send = (blob: Blob, key: string) =>
    new Promise<void>((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `/api/service-reports/${reportId}/photos`);
      x.withCredentials = true;
      x.setRequestHeader('X-Requested-With', 'HelpDeskPro');
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.setRequestHeader('X-Category', cat.key);
      x.setRequestHeader('X-Caption', '');
      x.upload.onprogress = (e) => e.lengthComputable && setItems((l) => l.map((i) => (i.key === key ? { ...i, progress: Math.round((e.loaded / e.total) * 100) } : i)));
      x.onload = () => {
        if (x.status >= 200 && x.status < 300) return resolve();
        let msg = 'Photo upload failed.';
        try {
          const d = JSON.parse(x.responseText);
          msg = d.fields ? (Object.values(d.fields)[0] as string) : (d.error ?? msg);
        } catch {
          /* keep the default */
        }
        reject(new Error(msg));
      };
      x.onerror = () => reject(new Error('No network: photo not uploaded. Try again.'));
      x.send(blob);
    });

  const upload = async (files: FileList | null, replacing: number | null = null) => {
    if (!files?.length) return;
    onError('');
    const list = Array.from(files).map((f, n) => ({ file: f, item: { key: `${Date.now()}-${n}-${f.name}`, url: URL.createObjectURL(f), progress: 0 } }));
    setItems((l) => [...l, ...list.map((x) => x.item)]);
    let ok = 0;
    for (const { file, item } of list) {
      try {
        await send(await compressPhoto(file), item.key);
        ok++;
        setItems((l) => l.filter((i) => i.key !== item.key));
        URL.revokeObjectURL(item.url);
      } catch (e) {
        setItems((l) => l.map((i) => (i.key === item.key ? { ...i, error: e instanceof Error ? e.message : 'Upload failed.' } : i)));
      }
    }
    if (ok && replacing) await api('DELETE', `/service-reports/${reportId}/photos/${replacing}`).catch(() => undefined);
    await onChanged().catch(() => undefined);
  };
  const remove = async (id: number) => {
    if (!window.confirm('Remove this photo?')) return;
    try {
      await api('DELETE', `/service-reports/${reportId}/photos/${id}`);
      await onChanged();
    } catch (e) {
      onError(e instanceof ApiError ? e.message : 'Could not remove the photo.');
    }
  };
  const busy = items.some((i) => !i.error);

  return (
    <div className="sr-photo-group">
      <div className="sr-photo-head">
        <div>
          <strong>
            {cat.label} <span className="count">{photos.length}</span>
          </strong>
          {required && <span className="sr-req-tag">Required</span>}
          <div className="muted small">{cat.hint}</div>
        </div>
      </div>
      <div className="sr-photo-btns">
        <label className="btn btn-secondary">
          📷 Camera
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => void upload(e.target.files).then(() => (e.target.value = ''))} />
        </label>
        <label className="btn btn-secondary">
          🖼 Gallery
          <input type="file" accept="image/*" multiple hidden onChange={(e) => void upload(e.target.files).then(() => (e.target.value = ''))} />
        </label>
      </div>
      <input
        ref={replaceInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          void upload(e.target.files, replaceId.current).then(() => (e.target.value = ''));
          replaceId.current = null;
        }}
      />
      {(photos.length > 0 || items.length > 0) && (
        <div className="sr-thumbs">
          {photos.map((p) => (
            <figure key={p.id}>
              <img src={`/api/service-reports/${reportId}/photos/${p.id}`} alt={`${cat.label} photo`} loading="lazy" />
              <button type="button" className="btn-ico" aria-label="Remove photo" onClick={() => void remove(p.id)}>
                ✕
              </button>
              <button
                type="button"
                className="sr-replace"
                disabled={busy}
                onClick={() => {
                  replaceId.current = p.id;
                  replaceInput.current?.click();
                }}
              >
                Replace
              </button>
            </figure>
          ))}
          {items.map((i) => (
            <figure key={i.key} className={i.error ? 'up-failed' : 'uploading'}>
              <img src={i.url} alt="Uploading photo" />
              {i.error ? (
                <button type="button" className="btn-ico" aria-label="Dismiss" onClick={() => setItems((l) => l.filter((x) => x.key !== i.key))}>
                  ✕
                </button>
              ) : null}
              <div className="sr-progress" aria-label={i.error ? i.error : `Uploading ${i.progress}%`}>
                {i.error ? <span>{i.error}</span> : <i style={{ width: `${Math.max(5, i.progress)}%` }} />}
              </div>
            </figure>
          ))}
        </div>
      )}
    </div>
  );
}
