/**
 * Email box (like ERPNext's): From, To / CC / BCC, Subject, rich-text message,
 * signature, send me a copy, read receipt, attachments and a printed PDF.
 * Sent by our server (SMTP) and kept in the customer's communication history.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { api, ApiError } from '../api';

type Ctx = {
  configured: boolean;
  from: string[];
  customerName: string;
  contacts: { id: number; name: string; email: string; designation: string; isPrimary: boolean }[];
  signature: string;
  myEmail: string | null;
  files: { id: number; name: string; size: number; module: string; createdAt: string }[];
  printFormats: { key: string; label: string }[];
  subject: string;
  vars: Record<string, string>;
};
type Template = { id: number; name: string; subject: string; body: string; isShared: boolean; createdBy: number | null; ownerName: string | null; canEdit: boolean };
const FIELDS: { key: string; label: string }[] = [
  { key: 'customer_name', label: 'Customer' },
  { key: 'contact_name', label: 'Contact' },
  { key: 'site_name', label: 'Site' },
  { key: 'ticket_no', label: 'Work Order no.' },
  { key: 'ticket_subject', label: 'Work Order subject' },
  { key: 'visit_date', label: 'Visit date' },
  { key: 'my_name', label: 'My name' },
  { key: 'today', label: 'Today' },
];
const fill = (text: string, vars: Record<string, string>) => text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, k: string) => (k in vars ? vars[k] || '' : all));
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const ACCEPT = '.jpg,.jpeg,.png,.webp,.heic,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.mp4,.mov,.webm';
const size = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Email addresses as chips; type and press Enter / comma, or pick a contact. */
function AddressField({ id, label, value, onChange, suggestions, error, extra }: { id: string; label: string; value: string[]; onChange: (v: string[]) => void; suggestions: { email: string; name: string }[]; error?: string; extra?: React.ReactNode }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const parts = raw.split(/[,;\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return;
    onChange([...new Set([...value, ...parts])]);
    setText('');
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (['Enter', ',', ';', 'Tab'].includes(e.key) && text.trim()) {
      e.preventDefault();
      add(text);
    } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
  };
  const list = `${id}-list`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="em-row">
        <div className={`chip-input${error ? ' invalid' : ''}`} onClick={() => document.getElementById(id)?.focus()}>
          {value.map((v) => (
            <span key={v} className={`addr-chip${EMAIL_RE.test(v) ? '' : ' bad'}`}>
              {suggestions.find((s) => s.email.toLowerCase() === v)?.name ?? v}
              <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>
                ×
              </button>
            </span>
          ))}
          <input id={id} list={list} type="email" value={text} onChange={(e) => (e.target.value.endsWith(',') ? add(e.target.value) : setText(e.target.value))} onKeyDown={key} onBlur={() => add(text)} placeholder={value.length ? '' : 'Type an email or pick a contact'} />
          <datalist id={list}>
            {suggestions.filter((s) => !value.includes(s.email.toLowerCase())).map((s) => (
              <option key={s.email} value={s.email}>
                {s.name}
              </option>
            ))}
          </datalist>
        </div>
        {extra}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** Small rich-text editor (bold, lists, colours, links, tables…) on a contentEditable box. */
export function Editor({ html, onChange, editorRef }: { html: string; onChange: (h: string) => void; editorRef: React.RefObject<HTMLDivElement | null> }) {
  useEffect(() => {
    if (editorRef.current && editorRef.current.innerHTML !== html) editorRef.current.innerHTML = html;
    // only when replaced from outside (signature, reset)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html]);
  const run = (cmd: string, value?: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false, value);
    onChange(editorRef.current?.innerHTML ?? '');
  };
  const link = () => {
    const url = window.prompt('Link address (https://…)', 'https://');
    if (url && /^(https?:|mailto:|tel:)/i.test(url)) run('createLink', url);
  };
  const image = () => {
    const url = window.prompt('Picture address (https://…)', 'https://');
    if (url && /^https?:/i.test(url)) run('insertImage', url);
  };
  const table = (rows: number, cols: number) => {
    const cell = '<td style="border:1px solid #c8d0da;padding:6px">&nbsp;</td>';
    run('insertHTML', `<table style="border-collapse:collapse"><tbody>${`<tr>${cell.repeat(cols)}</tr>`.repeat(rows)}</tbody></table><p><br></p>`);
  };
  const B = ({ cmd, value, title, children }: { cmd: string; value?: string; title: string; children: React.ReactNode }) => (
    <button type="button" title={title} aria-label={title} onMouseDown={(e) => (e.preventDefault(), run(cmd, value))}>
      {children}
    </button>
  );
  return (
    <div className="rte">
      <div className="rte-bar" role="toolbar" aria-label="Formatting">
        <select aria-label="Paragraph style" defaultValue="" onChange={(e) => (run('formatBlock', e.target.value || 'P'), (e.target.value = ''))}>
          <option value="">Normal</option>
          <option value="H1">Heading 1</option>
          <option value="H2">Heading 2</option>
          <option value="H3">Heading 3</option>
          <option value="P">Paragraph</option>
        </select>
        <select aria-label="Text size" defaultValue="" onChange={(e) => (e.target.value && run('fontSize', e.target.value), (e.target.value = ''))}>
          <option value="">Size</option>
          <option value="2">Small</option>
          <option value="3">Normal</option>
          <option value="4">Large</option>
          <option value="5">Huge</option>
        </select>
        <span className="rte-sep" />
        <B cmd="bold" title="Bold (Ctrl+B)"><b>B</b></B>
        <B cmd="italic" title="Italic (Ctrl+I)"><i>I</i></B>
        <B cmd="underline" title="Underline (Ctrl+U)"><u>U</u></B>
        <B cmd="strikeThrough" title="Strikethrough"><s>S</s></B>
        <B cmd="removeFormat" title="Clear formatting">T<sub>x</sub></B>
        <label className="rte-color" title="Text colour">
          A
          <input type="color" aria-label="Text colour" onChange={(e) => run('foreColor', e.target.value)} />
        </label>
        <label className="rte-color hl" title="Highlight">
          A
          <input type="color" defaultValue="#fff59d" aria-label="Highlight colour" onChange={(e) => run('hiliteColor', e.target.value)} />
        </label>
        <span className="rte-sep" />
        <B cmd="formatBlock" value="BLOCKQUOTE" title="Quote">❝</B>
        <B cmd="formatBlock" value="PRE" title="Code">{'</>'}</B>
        <button type="button" title="Link" aria-label="Link" onMouseDown={(e) => (e.preventDefault(), link())}>🔗</button>
        <button type="button" title="Picture from a web address" aria-label="Picture" onMouseDown={(e) => (e.preventDefault(), image())}>🖼</button>
        <span className="rte-sep" />
        <B cmd="insertOrderedList" title="Numbered list">1.</B>
        <B cmd="insertUnorderedList" title="Bullet list">•</B>
        <B cmd="insertHTML" value="☐&nbsp;" title="Check box">☐</B>
        <select aria-label="Align" defaultValue="" onChange={(e) => (e.target.value && run(e.target.value), (e.target.value = ''))}>
          <option value="">Align</option>
          <option value="justifyLeft">Left</option>
          <option value="justifyCenter">Centre</option>
          <option value="justifyRight">Right</option>
          <option value="justifyFull">Justify</option>
        </select>
        <B cmd="outdent" title="Decrease indent">⇤</B>
        <B cmd="indent" title="Increase indent">⇥</B>
        <select aria-label="Insert table" defaultValue="" onChange={(e) => {
          const [r, c] = e.target.value.split('x').map(Number);
          if (r && c) table(r, c);
          e.target.value = '';
        }}>
          <option value="">Table</option>
          <option value="2x2">2 × 2</option>
          <option value="3x3">3 × 3</option>
          <option value="4x3">4 × 3</option>
          <option value="5x4">5 × 4</option>
        </select>
      </div>
      <div ref={editorRef} className="rte-body" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Message" onInput={(e) => onChange((e.target as HTMLDivElement).innerHTML)} />
    </div>
  );
}

export function EmailComposer({ customerId, to: presetTo, ticketId, onClose, onSent }: { customerId: number; to?: string[]; ticketId?: number; onClose: () => void; onSent?: (msg: string) => void }) {
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [loadError, setLoadError] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState<string[]>(presetTo ?? []);
  const [cc, setCc] = useState<string[]>([]);
  const [bcc, setBcc] = useState<string[]>([]);
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [html, setHtml] = useState('');
  const [copyMe, setCopyMe] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const [attachPrint, setAttachPrint] = useState(false);
  const [printFormat, setPrintFormat] = useState('');
  const [files, setFiles] = useState<number[]>([]);
  const [uploading, setUploading] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [small, setSmall] = useState(false);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = () =>
    api<Ctx>('GET', `/customers/${customerId}/email${ticketId ? `?ticketId=${ticketId}` : ''}`)
      .then((c) => {
        setCtx(c);
        setFrom((f) => f || c.from[0] || '');
        setSubject((s) => s || c.subject);
        setPrintFormat((p) => p || c.printFormats[0]?.key || '');
        if (!presetTo?.length) setTo((t) => (t.length ? t : c.contacts.filter((x) => x.isPrimary).map((x) => x.email.toLowerCase())));
        return c;
      })
      .catch((err) => setLoadError(err instanceof ApiError ? err.message : 'Could not open the email box.'));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  // Templates
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [editing, setEditing] = useState<null | { id?: number; name: string; subject: string; body: string; isShared: boolean }>(null);
  const loadTemplates = () => api<Template[]>('GET', '/email-templates').then(setTemplates).catch(() => undefined);
  useEffect(() => {
    void loadTemplates();
  }, []);
  const chosen = templates.find((t) => String(t.id) === templateId);
  const useTemplate = (idText: string) => {
    if (idText === 'new') return setEditing({ name: '', subject: '', body: '', isShared: true });
    setTemplateId(idText);
    const t = templates.find((x) => String(x.id) === idText);
    if (!t || !ctx) return;
    const current = (editorRef.current?.innerText ?? '').trim();
    if (current && !window.confirm(`Replace the subject and message with "${t.name}"?`)) return;
    // Values are escaped before they go into the message
    const safe = Object.fromEntries(Object.entries(ctx.vars).map(([k, v]) => [k, esc(v)]));
    if (t.subject) setSubject(fill(t.subject, ctx.vars));
    const next = fill(t.body, safe);
    if (editorRef.current) editorRef.current.innerHTML = next;
    setHtml(next);
  };
  const saveAsTemplate = () => setEditing({ name: '', subject, body: editorRef.current?.innerHTML ?? html, isShared: true });

  const addSignature = () => {
    if (!ctx?.signature) return;
    const next = `${editorRef.current?.innerHTML ?? html}<p><br></p><div class="signature">--<br>${ctx.signature}</div>`;
    setHtml(next);
  };
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    setError('');
    try {
      const added: number[] = [];
      for (const file of Array.from(list)) {
        const res = await fetch(`/api/attachments?refModule=Customer&refId=${customerId}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'HelpDeskPro', 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Caption': 'Email attachment' },
          body: file,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.fields?.file ?? body.error ?? `Upload failed (${res.status})`);
        added.push(body.id);
      }
      await load();
      setFiles((f) => [...f, ...added]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };
  const send = async () => {
    setSending(true);
    setFields({});
    setError('');
    try {
      await api('POST', `/customers/${customerId}/email`, {
        from,
        to,
        cc,
        bcc,
        subject,
        html: editorRef.current?.innerHTML ?? html,
        sendMeCopy: copyMe,
        readReceipt: receipt,
        attachmentIds: files,
        printFormat: attachPrint ? printFormat : null,
        ticketId: ticketId ?? null,
      });
      onSent?.(`Email sent to ${to.join(', ')}.`);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length) {
        setFields(err.fields);
        if (err.fields.cc || err.fields.bcc) setShowCc(true);
        if (err.fields.form) setError(err.fields.form);
      } else setError(err instanceof ApiError ? err.message : 'Could not reach the server.');
    } finally {
      setSending(false);
    }
  };
  const discard = () => {
    const dirty = subject !== (ctx?.subject ?? '') || (editorRef.current?.innerText ?? '').trim() || files.length;
    if (!dirty || window.confirm('Discard this email?')) onClose();
  };

  const sugg = (ctx?.contacts ?? []).map((c) => ({ email: c.email, name: `${c.name} <${c.email}>` }));
  const picked = (ctx?.files ?? []).filter((f) => files.includes(f.id));
  const total = picked.reduce((s, f) => s + f.size, 0);

  return (
    <div className="qa-backdrop em-backdrop" onMouseDown={(e) => e.target === e.currentTarget && discard()}>
      <div className={`card em-box${small ? ' em-small' : ''}`} role="dialog" aria-modal="true" aria-label="New email" onKeyDown={(e) => e.key === 'Escape' && discard()}>
        <div className="em-head">
          <h2 className="section-title">{subject || `Email · ${ctx?.customerName ?? ''}`}</h2>
          <div className="em-head-actions">
            <button type="button" className="icon-btn" title={small ? 'Bigger' : 'Smaller'} aria-label={small ? 'Bigger' : 'Smaller'} onClick={() => setSmall(!small)}>
              {small ? '⤢' : '⤡'}
            </button>
            <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={discard}>
              ×
            </button>
          </div>
        </div>
        {loadError && <div className="alert alert-error">{loadError}</div>}
        {!ctx && !loadError && <p className="muted">Loading…</p>}
        {ctx && (
          <div className="em-scroll">
            {!ctx.configured && (
              <div className="alert alert-warning">
                Email is not set up on the server yet (Microsoft 365 settings in <code>.env</code>). You can write the email, but it can't be sent until the Admin sets it up.
              </div>
            )}
            <div className="field-row em-top">
              <div className="field">
                <label htmlFor="em-from">
                  From <span className="req">*</span>
                </label>
                <select id="em-from" value={from} onChange={(e) => setFrom(e.target.value)} className={fields.from ? 'invalid' : undefined}>
                  {ctx.from.length === 0 && <option value="">— not set up —</option>}
                  {ctx.from.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
                {fields.from && <p className="error">{fields.from}</p>}
              </div>
              <AddressField
                id="em-to"
                label="To"
                value={to}
                onChange={setTo}
                suggestions={sugg}
                error={fields.to}
                extra={
                  <button type="button" className="icon-btn em-cc-toggle" aria-expanded={showCc} title="CC / BCC" aria-label="Show CC and BCC" onClick={() => setShowCc(!showCc)}>
                    {showCc ? '▴' : '▾'}
                  </button>
                }
              />
            </div>
            {showCc && (
              <div className="field-row">
                <AddressField id="em-cc" label="CC" value={cc} onChange={setCc} suggestions={sugg} error={fields.cc} />
                <AddressField id="em-bcc" label="BCC" value={bcc} onChange={setBcc} suggestions={sugg} error={fields.bcc} />
              </div>
            )}
            <div className="field em-template">
              <label htmlFor="em-template">Template</label>
              <div className="em-row">
                <select id="em-template" value={templateId} onChange={(e) => useTemplate(e.target.value)}>
                  <option value="">— No template —</option>
                  {templates.some((t) => t.isShared) && (
                    <optgroup label="Standard / shared">
                      {templates.filter((t) => t.isShared).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {templates.some((t) => !t.isShared) && (
                    <optgroup label="My templates">
                      {templates.filter((t) => !t.isShared).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="new">+ New template…</option>
                </select>
                {chosen?.canEdit && (
                  <button type="button" className="btn btn-secondary btn-small" onClick={() => setEditing({ id: chosen.id, name: chosen.name, subject: chosen.subject, body: chosen.body, isShared: chosen.isShared })}>
                    Edit
                  </button>
                )}
                <button type="button" className="btn btn-secondary btn-small" title="Save this subject and message as a template" onClick={saveAsTemplate}>
                  Save as template
                </button>
              </div>
              {chosen && <p className="hint">Filled from “{chosen.name}”. You can change anything before sending.</p>}
            </div>
            <div className="field">
              <label htmlFor="em-subject">
                Subject <span className="req">*</span>
              </label>
              <input id="em-subject" type="text" maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} className={fields.subject ? 'invalid' : undefined} />
              {fields.subject && <p className="error">{fields.subject}</p>}
            </div>
            <div className="field">
              <label>Message</label>
              <Editor html={html} onChange={setHtml} editorRef={editorRef} />
              {fields.html && <p className="error">{fields.html}</p>}
            </div>
            <button type="button" className="btn btn-secondary btn-small" onClick={addSignature} disabled={!ctx.signature} title={ctx.signature ? '' : 'Set your signature in My Account'}>
              Add Signature
            </button>
            {!ctx.signature && <span className="hint"> Set your signature in My Account.</span>}

            <div className="em-options">
              <div>
                <label className="check">
                  <input type="checkbox" checked={copyMe} onChange={(e) => setCopyMe(e.target.checked)} /> Send me a copy
                </label>
                {fields.sendMeCopy && <p className="error">{fields.sendMeCopy}</p>}
                {copyMe && ctx.myEmail && <p className="hint">BCC to {ctx.myEmail}</p>}
                <label className="check">
                  <input type="checkbox" checked={receipt} onChange={(e) => setReceipt(e.target.checked)} /> Send Read Receipt
                </label>
                <label className="check">
                  <input type="checkbox" checked={attachPrint} onChange={(e) => setAttachPrint(e.target.checked)} /> Attach Document Print
                </label>
                {attachPrint && (
                  <div className="field">
                    <label htmlFor="em-print">Select Print Format</label>
                    <select id="em-print" value={printFormat} onChange={(e) => setPrintFormat(e.target.value)}>
                      {ctx.printFormats.map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div>
                <div className="em-att-head">
                  <span>Select Attachments</span>
                  <button type="button" className="btn btn-secondary btn-small" disabled={uploading} onClick={() => fileInput.current?.click()}>
                    {uploading ? 'Uploading…' : '+ Add Attachment'}
                  </button>
                  <input ref={fileInput} type="file" accept={ACCEPT} multiple hidden onChange={(e) => void upload(e.target.files)} />
                </div>
                {fields.attachments && <p className="error">{fields.attachments}</p>}
                <div className="em-files">
                  {ctx.files.length === 0 && <p className="muted small">No files yet. Added files are also kept in the customer's Attachments.</p>}
                  {ctx.files.map((f) => (
                    <label key={f.id} className="check em-file">
                      <input type="checkbox" checked={files.includes(f.id)} onChange={(e) => setFiles(e.target.checked ? [...files, f.id] : files.filter((x) => x !== f.id))} />
                      <span className="em-file-name">{f.name}</span>
                      <span className="muted small">
                        {size(f.size)}
                        {f.module !== 'Customer' ? ` · ${f.module}` : ''}
                      </span>
                    </label>
                  ))}
                </div>
                {picked.length > 0 && <p className={`small ${total > 20 * 1048576 ? 'error' : 'muted'}`}>{picked.length} file(s), {size(total)} (limit 20 MB)</p>}
              </div>
            </div>
            {error && <div className="alert alert-error">{error}</div>}
          </div>
        )}
        {editing && (
          <TemplateEditor
            value={editing}
            onCancel={() => setEditing(null)}
            onSaved={(t) => {
              setEditing(null);
              void loadTemplates().then(() => setTemplateId(String(t.id)));
            }}
            onDeleted={() => {
              setEditing(null);
              setTemplateId('');
              void loadTemplates();
            }}
          />
        )}
        <div className="em-foot">
          <button type="button" className="btn btn-secondary" onClick={discard}>
            Discard
          </button>
          <button type="button" className="btn" disabled={sending || !ctx || !ctx.configured} onClick={() => void send()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Make or change a template. {{fields}} are filled in when the template is used. */
function TemplateEditor({ value, onCancel, onSaved, onDeleted }: { value: { id?: number; name: string; subject: string; body: string; isShared: boolean }; onCancel: () => void; onSaved: (t: Template) => void; onDeleted: () => void }) {
  const [name, setName] = useState(value.name);
  const [subject, setSubject] = useState(value.subject);
  const [body, setBody] = useState(value.body);
  const [shared, setShared] = useState(value.isShared);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const [lastBox, setLastBox] = useState<'subject' | 'body'>('body');
  const insert = (key: string) => {
    const token = `{{${key}}}`;
    if (lastBox === 'subject' && subjectRef.current) {
      const el = subjectRef.current;
      const at = el.selectionStart ?? subject.length;
      setSubject(subject.slice(0, at) + token + subject.slice(el.selectionEnd ?? at));
      return;
    }
    ref.current?.focus();
    document.execCommand('insertText', false, token);
    setBody(ref.current?.innerHTML ?? body);
  };
  const save = async () => {
    setBusy(true);
    setFields({});
    setError('');
    try {
      const payload = { name, subject, body: ref.current?.innerHTML ?? body, isShared: shared };
      const t = await api<Template>(value.id ? 'PUT' : 'POST', value.id ? `/email-templates/${value.id}` : '/email-templates', payload);
      onSaved(t);
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length) setFields(err.fields);
      else setError(err instanceof ApiError ? err.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!value.id || !window.confirm(`Delete the template "${value.name}"?`)) return;
    try {
      await api('DELETE', `/email-templates/${value.id}`);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete.');
    }
  };
  return (
    <div className="qa-backdrop tpl-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="card em-box tpl-box" role="dialog" aria-modal="true" aria-label={value.id ? 'Edit template' : 'New template'} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onCancel())}>
        <div className="em-head">
          <h2 className="section-title">{value.id ? `Edit template · ${value.name}` : 'New email template'}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel}>
            ×
          </button>
        </div>
        <div className="em-scroll">
          <div className="field-row">
            <div className="field">
              <label htmlFor="tpl-name">
                Template name <span className="req">*</span>
              </label>
              <input id="tpl-name" type="text" maxLength={100} value={name} autoFocus placeholder="e.g. AMC renewal reminder" onChange={(e) => setName(e.target.value)} className={fields.name ? 'invalid' : undefined} />
              {fields.name && <p className="error">{fields.name}</p>}
            </div>
            <div className="field">
              <label>Who can use it</label>
              <label className="check">
                <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Shared with everyone (standard)
              </label>
              {!shared && <p className="hint">Only you will see it.</p>}
            </div>
          </div>
          <div className="field">
            <label htmlFor="tpl-subject">Subject</label>
            <input id="tpl-subject" ref={subjectRef} type="text" maxLength={300} value={subject} onFocus={() => setLastBox('subject')} onChange={(e) => setSubject(e.target.value)} className={fields.subject ? 'invalid' : undefined} />
            {fields.subject && <p className="error">{fields.subject}</p>}
          </div>
          <div className="field">
            <label>Insert a field (filled in when used)</label>
            <div className="chips">
              {FIELDS.map((f) => (
                <button type="button" key={f.key} className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(f.key)}>
                  + {f.label}
                </button>
              ))}
            </div>
          </div>
          <div className="field" onFocus={() => setLastBox('body')}>
            <label>Message</label>
            <Editor html={body} onChange={() => undefined} editorRef={ref} />
            {fields.body && <p className="error">{fields.body}</p>}
          </div>
          {error && <div className="alert alert-error">{error}</div>}
        </div>
        <div className="em-foot">
          {value.id && (
            <button type="button" className="btn btn-danger btn-small tpl-delete" onClick={() => void remove()}>
              Delete
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save template'}
          </button>
        </div>
      </div>
    </div>
  );
}
