/**
 * Assign Engineer — the next step after a ticket is logged.
 * "+ Assign" one or more engineers (the ★ one leads), pick the day and time, send.
 * Every assigned engineer gets the job on their phone; any one of them can complete it.
 */
import { useRef, useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { addDays, api, ApiError, CALL_STATUS_BADGE, getMeta, PRIORITY_BADGE, shortDay, todayIST, weekday, type Meta, type RecommendationInfo, type Suggestion } from '../../api';
import { RecCard, RecHeader } from '../../components/EngineerRec';
import { useGoWithFlash } from '../../App';

type View = {
  ticket: {
    id: number;
    ticketNo: string;
    subject: string;
    description: string;
    priority: string;
    status: string;
    coverage: string;
    customerName: string;
    siteName: string;
    city: string;
    address: string;
    zoneName: string;
    category: string;
    siteId: number | null;
    siteCustomerId: number | null;
    hasLocation: boolean;
    geofenceM: number;
    fromErpnext: boolean;
  };
  closed: boolean;
  call: { id: number; callNo: string; status: string; callType: string; scheduledDate: string | null; slotStart: string | null; slotEnd: string | null; engineers: { id: number; name: string; isLead: boolean }[] } | null;
  date: string;
  engineers: Suggestion[];
  recommendation?: RecommendationInfo;
};
type Warning = { kind: string; message: string };
const SLOTS = [
  { label: 'Whole day', start: '', end: '' },
  { label: 'Morning 09:30–13:00', start: '09:30', end: '13:00' },
  { label: 'Afternoon 14:00–18:00', start: '14:00', end: '18:00' },
];
const nextWorkday = (d: string) => {
  let x = d;
  while (weekday(x) === 0) x = addDays(x, 1);
  return x;
};

export function AssignEngineer() {
  const { ticketId = '' } = useParams();
  const [params] = useSearchParams();
  const isNew = params.get('new') === '1';
  const go = useGoWithFlash();
  const [view, setView] = useState<View | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loadError, setLoadError] = useState('');
  const [date, setDate] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [team, setTeam] = useState<number[]>([]);
  const [lead, setLead] = useState<number | null>(null);
  const [callType, setCallType] = useState('Complaint');
  const [note, setNote] = useState('');
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [warnings, setWarnings] = useState<Warning[] | null>(null);
  const [overbook, setOverbook] = useState<string | null>(null);
  const [overbookReason, setOverbookReason] = useState('');
  const [skillOverride, setSkillOverride] = useState<string | null>(null);
  const [skillOverrideReason, setSkillOverrideReason] = useState('');
  const [tab, setTab] = useState<'rec' | 'all'>('rec');
  const [resched, setResched] = useState({ requestedBy: '', reason: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (d?: string, slot?: { start: string; end: string }) => {
      try {
        const q = new URLSearchParams();
        if (d) q.set('date', d);
        if (slot?.start && slot.end) {
          q.set('slotStart', slot.start);
          q.set('slotEnd', slot.end);
        }
        const v = await api<View>('GET', `/tickets/${ticketId}/assign${q.size ? `?${q}` : ''}`);
        setView(v);
        if (!d) {
          // First load: keep what the visit already has
          setDate(v.call?.scheduledDate ?? nextWorkday(v.date));
          setStart(v.call?.slotStart ?? '');
          setEnd(v.call?.slotEnd ?? '');
          setTeam(v.call?.engineers.map((e) => e.id) ?? []);
          setLead(v.call?.engineers.find((e) => e.isLead)?.id ?? null);
          if (v.call) setCallType(v.call.callType);
          if (!v.call?.scheduledDate && v.date !== nextWorkday(v.date)) void load(nextWorkday(v.date));
        }
      } catch (err) {
        setLoadError(err instanceof ApiError ? err.message : 'Could not load.');
      }
    },
    [ticketId],
  );
  useEffect(() => {
    void load();
    getMeta().then(setMeta).catch(() => undefined);
  }, [load]);
  // A new time slot: recommendations re-checked for clashes (debounced)
  const slotKey = `${start}|${end}`;
  const firstSlot = useRef(true);
  useEffect(() => {
    if (firstSlot.current) {
      firstSlot.current = false;
      return;
    }
    if (!date) return;
    const t = setTimeout(() => void load(date, { start, end }), 300);
    return () => clearTimeout(t);
  }, [slotKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loadError) return <div className="alert alert-error">{loadError}</div>;
  if (!view) return <p className="muted">Loading…</p>;
  const t = view.ticket;
  const byId = new Map(view.engineers.map((e) => [e.id, e]));
  const leadId = lead && team.includes(lead) ? lead : team[0] ?? null;
  const dateMoved = !!view.call?.scheduledDate && (view.call.scheduledDate !== date || (view.call.slotStart ?? '') !== start || (view.call.slotEnd ?? '') !== end);
  const needsReschedule = view.call?.status === 'Reschedule Required' || dateMoved;
  const pickDate = (d: string) => {
    setDate(d);
    setWarnings(null);
    setOverbook(null);
    if (d) void load(d, { start, end });
  };
  const add = (id: number) => {
    setTeam((x) => (x.includes(id) ? x : [...x, id]));
    setWarnings(null);
    setOverbook(null);
  };
  const remove = (id: number) => setTeam((x) => x.filter((y) => y !== id));
  const recOn = view.recommendation?.enabled !== false;
  const matching = (e: Suggestion) => !search || `${e.name} ${e.zone} ${e.designation} ${e.matchedSkill?.name ?? ''}`.toLowerCase().includes(search.toLowerCase());
  const list = view.engineers.filter((e) => !team.includes(e.id) && e.status !== 'Left' && matching(e));
  const recList = list.filter((e) => e.recommended);
  const pool = recOn && tab === 'rec' && !search ? recList : list;
  const shown = showAll || search ? pool : pool.slice(0, 6);
  const unqualified = team.map((id) => byId.get(id)).filter((e): e is Suggestion => !!e && recOn && !e.qualified && e.match !== 'Unknown');
  const finish = (text: string) => go(isNew ? `/tickets/${t.id}?wa=created` : `/tickets/${t.id}`, { type: 'success', text });

  const send = async (confirm = false) => {
    setBusy(true);
    setFields({});
    setError('');
    try {
      const r = await api<{ call: { callNo: string }; created: boolean }>('POST', `/tickets/${t.id}/assign`, {
        engineerIds: team,
        leadEngineerId: leadId,
        scheduledDate: date,
        slotStart: start || null,
        slotEnd: end || null,
        callType,
        note,
        overbookReason,
        skillOverrideReason,
        confirmWarnings: confirm,
        ...(needsReschedule ? resched : {}),
      });
      const names = team.map((id) => byId.get(id)?.name ?? view.call?.engineers.find((e) => e.id === id)?.name).filter(Boolean);
      finish(`${t.ticketNo} sent to ${names.join(' and ')} (visit ${r.call.callNo}, ${shortDay(date)}${start ? ` ${start}–${end}` : ''}).`);
    } catch (err) {
      if (err instanceof ApiError) {
        const data = err.data as { warnings?: Warning[]; overbook?: string; skillOverride?: string } | undefined;
        setSkillOverride(null);
        if (err.status === 409 && data?.warnings) setWarnings(data.warnings);
        else if (err.status === 409 && data?.skillOverride) setSkillOverride(err.message);
        else if (err.status === 409 && data?.overbook) setOverbook(String(data.overbook));
        else if (Object.keys(err.fields).length) {
          setFields(err.fields);
          if (err.fields.overbookReason) setOverbook(err.fields.overbookReason);
        } else setError(err.message);
      } else setError('Could not reach the server.');
      void load(date); // a new visit may exist now
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted small">
            <Link to={`/tickets/${t.id}`}>← {t.ticketNo}</Link>
          </p>
          <h1>Assign engineer</h1>
          {isNew && <p className="steps small"><span className="done">1 Work Order logged ✓</span> → <b>2 Assign engineer</b> → 3 Tell the customer</p>}
        </div>
      </div>

      <div className="assign-grid">
        <section className="card assign-ticket">
          <div className="muted small mono">{t.ticketNo}</div>
          <h2 className="section-title">{t.subject}</h2>
          <p className="small">
            <span className={PRIORITY_BADGE[t.priority] ?? 'badge'}>{t.priority}</span> <span className="badge">{t.status}</span> <span className="badge badge-grey">{t.coverage}</span>
          </p>
          <dl className="assign-facts">
            <dt>Customer</dt>
            <dd>{t.customerName}</dd>
            <dt>Site</dt>
            <dd>
              {t.siteName}
              <div className="muted small">{[t.address, t.city].filter(Boolean).join(', ')}{t.fromErpnext ? ' · from ERPNext' : ''}</div>
              <div className="small">
                {t.hasLocation ? (
                  <span className="tone-good">📍 GPS set · visit checked within {t.geofenceM} m</span>
                ) : (
                  <span className="tone-warn">
                    No GPS location — the visit can&apos;t be verified.{' '}
                    {t.siteId && t.siteCustomerId && <Link to={`/customers/${t.siteCustomerId}/sites/${t.siteId}/edit`}>Add location</Link>}
                  </span>
                )}
              </div>
            </dd>
            <dt>Zone</dt>
            <dd>{t.zoneName || '—'}</dd>
            <dt>Category</dt>
            <dd>{t.category}</dd>
          </dl>
          {t.description && <p className="small pre-wrap">{t.description}</p>}
          {view.call && (
            <p className="hint">
              Visit <Link to={`/calls/${view.call.id}`}>{view.call.callNo}</Link> <span className={CALL_STATUS_BADGE[view.call.status] ?? 'badge'}>{view.call.status}</span> — changes here update this visit.
            </p>
          )}
        </section>

        <section className="card">
          {view.closed ? (
            <div className="alert alert-warning">This ticket is {t.status}. Reopen it to assign engineers.</div>
          ) : (
            <>
              <h2 className="section-title">
                Assigned engineers <span className="count">{team.length}</span>
              </h2>
              <div className="assigned">
                {team.length === 0 && <p className="muted small">Nobody yet — use “+ Assign” below. You can assign more than one.</p>}
                {team.map((id) => {
                  const e = byId.get(id);
                  const name = e?.name ?? view.call?.engineers.find((x) => x.id === id)?.name ?? `#${id}`;
                  return (
                    <div key={id} className={`assigned-chip${id === leadId ? ' lead' : ''}`}>
                      <button type="button" className="lead-star" title={id === leadId ? 'Lead engineer' : 'Make lead'} aria-label={id === leadId ? `${name} is the lead` : `Make ${name} the lead`} aria-pressed={id === leadId} onClick={() => setLead(id)}>
                        {id === leadId ? '★' : '☆'}
                      </button>
                      <span>
                        <b>{name}</b>
                        <span className="muted small">
                          {' '}
                          {id === leadId ? 'Lead' : 'Helper'}
                          {e ? ` · ${e.jobs} job${e.jobs === 1 ? '' : 's'} that day` : ''}
                          {e?.full ? ' · FULL' : ''}
                        </span>
                      </span>
                      <button type="button" className="chip-x" aria-label={`Remove ${name}`} onClick={() => remove(id)}>
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
              {fields.engineerIds && <p className="error">{fields.engineerIds}</p>}
              {fields.leadEngineerId && <p className="error">{fields.leadEngineerId}</p>}
              {team.length > 1 && <p className="hint">All of them get the job on their phone. Any one can start and complete it with the work done.</p>}

              <div className="field-row three">
                <div className="field">
                  <label htmlFor="as-date">
                    Visit date <span className="req">*</span>
                  </label>
                  <input id="as-date" type="date" min={todayIST()} value={date} onChange={(e) => pickDate(e.target.value)} className={fields.scheduledDate ? 'invalid' : undefined} />
                  <div className="chips small-chips">
                    {[0, 1, 2].map((n) => {
                      const d = nextWorkday(addDays(todayIST(), n));
                      return (
                        <button type="button" key={n} className={`chip${date === d ? ' on' : ''}`} onClick={() => pickDate(d)}>
                          {n === 0 && d === todayIST() ? 'Today' : shortDay(d)}
                        </button>
                      );
                    })}
                  </div>
                  {fields.scheduledDate && <p className="error">{fields.scheduledDate}</p>}
                </div>
                <div className="field">
                  <label htmlFor="as-slot">Time</label>
                  <select id="as-slot" value={SLOTS.find((s) => s.start === start && s.end === end)?.label ?? 'custom'} onChange={(e) => {
                    const s = SLOTS.find((x) => x.label === e.target.value);
                    if (s) (setStart(s.start), setEnd(s.end));
                    else (setStart(start || '10:00'), setEnd(end || '12:00'));
                  }}>
                    {SLOTS.map((s) => (
                      <option key={s.label}>{s.label}</option>
                    ))}
                    <option value="custom">Set a time…</option>
                  </select>
                  {!SLOTS.some((s) => s.start === start && s.end === end) && (
                    <div className="time-pair">
                      <input type="time" aria-label="From" value={start} onChange={(e) => setStart(e.target.value)} />
                      <span>–</span>
                      <input type="time" aria-label="To" value={end} onChange={(e) => setEnd(e.target.value)} />
                    </div>
                  )}
                  {(fields.slotStart || fields.slotEnd) && <p className="error">{fields.slotStart ?? fields.slotEnd}</p>}
                </div>
                <div className="field">
                  <label htmlFor="as-type">Visit type</label>
                  <select id="as-type" value={callType} disabled={!!view.call} onChange={(e) => setCallType(e.target.value)}>
                    {(meta?.callTypes ?? ['Complaint']).map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                  {fields.callType && <p className="error">{fields.callType}</p>}
                </div>
              </div>

              {needsReschedule && (
                <div className="reschedule-box">
                  <b>The visit date changes</b>
                  <div className="field-row">
                    <div className="field">
                      <label htmlFor="as-by">Who asked?</label>
                      <select id="as-by" value={resched.requestedBy} onChange={(e) => setResched({ ...resched, requestedBy: e.target.value })} className={fields.requestedBy ? 'invalid' : undefined}>
                        <option value="">Choose…</option>
                        <option>Customer</option>
                        <option>Engineer</option>
                        <option>Office</option>
                      </select>
                      {fields.requestedBy && <p className="error">{fields.requestedBy}</p>}
                    </div>
                    <div className="field">
                      <label htmlFor="as-why">Why?</label>
                      <input id="as-why" type="text" value={resched.reason} onChange={(e) => setResched({ ...resched, reason: e.target.value })} className={fields.reason ? 'invalid' : undefined} />
                      {fields.reason && <p className="error">{fields.reason}</p>}
                    </div>
                  </div>
                </div>
              )}

              <div className="field">
                <label htmlFor="as-note">Note to the engineers (optional)</label>
                <input id="as-note" type="text" maxLength={500} placeholder="e.g. Carry a spare HDMI cable; call Mr Rawat on arrival" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>

              <RecHeader info={view.recommendation} />
              <div className="section-head assign-pick-head">
                <div className="seg" role="tablist">
                  {recOn && (
                    <button type="button" role="tab" aria-selected={tab === 'rec'} className={tab === 'rec' ? 'on' : ''} onClick={() => (setTab('rec'), setShowAll(false))}>
                      Recommended ({recList.length})
                    </button>
                  )}
                  <button type="button" role="tab" aria-selected={tab === 'all' || !recOn} className={tab === 'all' || !recOn ? 'on' : ''} onClick={() => (setTab('all'), setShowAll(false))}>
                    All engineers ({list.length})
                  </button>
                </div>
                <span className="small muted">for {date ? shortDay(date) : 'the day'}{start && end ? `, ${start}–${end}` : ''}</span>
                <input type="search" placeholder="Search name, zone or skill" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search engineers" />
              </div>
              {recOn && tab === 'rec' && !search && recList.length === 0 && (
                <p className="small muted">
                  {view.recommendation?.required.missing ? 'Skill information missing for this category, so no one can be recommended. ' : list.some((e) => e.qualified) ? 'No engineers available: the qualified ones are busy, full or away that day. ' : 'No qualified engineers found for this skill. '}
                  <button type="button" className="link-btn small" onClick={() => setTab('all')}>
                    See all engineers
                  </button>
                </p>
              )}
              <ul className="rec-list">
                {shown.map((e) => (
                  <RecCard key={e.id} e={e} enabled={recOn} disabled={!e.available} onPick={() => add(e.id)} />
                ))}
              </ul>
              {!showAll && !search && pool.length > 6 && (
                <button type="button" className="link-btn small" onClick={() => setShowAll(true)}>
                  Show all {pool.length}
                </button>
              )}
              {unqualified.length > 0 && (
                <div className="alert alert-warning">
                  {unqualified.map((e) => (
                    <div key={e.id}>
                      <b>{e.name}</b>: {e.cautions.find((x) => /skill/i.test(x)) ?? e.matchLabel}
                    </div>
                  ))}
                  {view.recommendation?.settings.allowOverride ? (
                    <>
                      <div className="small">Do you want to continue with this assignment?</div>
                      {view.recommendation.settings.requireReason && (
                        <div className="field" style={{ marginTop: 8 }}>
                          <label htmlFor="as-skill">Reason to assign without the skill</label>
                          <input id="as-skill" type="text" maxLength={300} value={skillOverrideReason} onChange={(ev) => setSkillOverrideReason(ev.target.value)} className={fields.skillOverrideReason ? 'invalid' : undefined} />
                          {fields.skillOverrideReason && <p className="error">{fields.skillOverrideReason}</p>}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="small">Assigning engineers without the skill is switched off. Choose a qualified engineer.</div>
                  )}
                </div>
              )}
              {skillOverride && <div className="alert alert-error">{skillOverride}</div>}

              {warnings && (
                <div className="alert alert-warning">
                  <b>Please check:</b>
                  <ul>
                    {warnings.map((w, n) => (
                      <li key={n}>{w.message}</li>
                    ))}
                  </ul>
                  <button type="button" className="btn btn-small" disabled={busy} onClick={() => void send(true)}>
                    Assign anyway
                  </button>
                </div>
              )}
              {overbook && (
                <div className="alert alert-warning">
                  {overbook}
                  <div className="field" style={{ marginTop: 8 }}>
                    <label htmlFor="as-ob">Reason to overbook</label>
                    <input id="as-ob" type="text" value={overbookReason} onChange={(e) => setOverbookReason(e.target.value)} />
                  </div>
                </div>
              )}
              {error && <div className="alert alert-error">{error}</div>}

              <div className="form-actions assign-actions">
                <button type="button" className="btn" disabled={busy || !team.length || !date} onClick={() => void send(false)}>
                  {busy ? 'Sending…' : team.length > 1 ? `Assign ${team.length} engineers & notify` : 'Assign & notify'}
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => go(isNew ? `/tickets/${t.id}?wa=created` : `/tickets/${t.id}`, { type: 'success', text: isNew ? `Work Order ${t.ticketNo} logged. No engineer assigned yet.` : 'No change.' })}>
                  {isNew ? 'Skip for now' : 'Cancel'}
                </button>
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}
