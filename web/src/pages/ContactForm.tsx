/** 1.2 Contact: add or edit, always inside its customer. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, type Contact, type Customer } from '../api';
import { useGoWithFlash } from '../App';

type Form = { contactName: string; designation: string; mobile: string; whatsapp: string; email: string; isPrimary: boolean };
const EMPTY: Form = { contactName: '', designation: '', mobile: '', whatsapp: '', email: '', isPrimary: false };

export function ContactForm() {
  const { customerId, contactId } = useParams();
  const editing = !!contactId;
  const go = useGoWithFlash();
  const detailUrl = `/customers/${customerId}`;

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ customer: Customer; contacts: Contact[] }>('GET', `/customers/${customerId}`)
      .then(({ customer, contacts }) => {
        setCustomer(customer);
        if (!editing) {
          setForm({ ...EMPTY, isPrimary: contacts.length === 0 }); // first contact = primary
          return;
        }
        const c = contacts.find((x) => String(x.id) === contactId);
        if (!c) return setError('Contact not found.');
        if (c.erpnextId) return go(detailUrl, { type: 'error', text: `${c.contactName} comes from ERPNext. Change it in ERPNext; it updates here on the next sync.` });
        setForm({ contactName: c.contactName, designation: c.designation, mobile: c.mobile, whatsapp: c.whatsapp, email: c.email, isPrimary: c.isPrimary });
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the customer.'));
  }, [customerId, contactId, editing, go, detailUrl]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    try {
      if (editing) await api('PUT', `/customers/${customerId}/contacts/${contactId}`, form);
      else await api('POST', `/customers/${customerId}/contacts`, form);
      go(detailUrl, { type: 'success', text: editing ? 'Contact updated.' : 'Contact added.' });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const field = (key: 'contactName' | 'designation' | 'mobile' | 'whatsapp' | 'email', label: string, opts: { required?: boolean; type?: string; placeholder?: string; inputMode?: 'numeric' } = {}) => (
    <div className="field">
      <label htmlFor={key}>
        {label} {opts.required && <span className="req">*</span>}
      </label>
      <input
        id={key}
        type={opts.type ?? 'text'}
        inputMode={opts.inputMode}
        maxLength={140}
        placeholder={opts.placeholder}
        value={form[key]}
        onChange={(e) => set(key, e.target.value)}
        className={fields[key] ? 'invalid' : undefined}
        aria-invalid={!!fields[key]}
        aria-describedby={fields[key] ? `${key}-error` : undefined}
      />
      {fields[key] && (
        <p className="error" id={`${key}-error`}>
          {fields[key]}
        </p>
      )}
    </div>
  );

  return (
    <>
      <p>
        <Link to={detailUrl} className="link">
          ← {customer?.customerName ?? 'Customer'}
        </Link>
      </p>
      <h1>{editing ? 'Edit contact' : 'Add contact'}</h1>
      {customer && (
        <p className="muted">
          Customer: <strong>{customer.customerName}</strong> ({customer.erpnextId})
        </p>
      )}

      {error && (
        <div className="alert alert-error" role="alert" style={{ marginTop: 16 }}>
          {error}
        </div>
      )}

      <form className="card form" style={{ marginTop: 16 }} onSubmit={submit} noValidate>
        {field('contactName', 'Contact Name', { required: true })}
        {field('designation', 'Designation', { placeholder: 'e.g. IT Head, Estate Officer' })}
        <div className="field-row">
          {field('mobile', 'Mobile', { required: true, type: 'tel', inputMode: 'numeric', placeholder: '10 digits' })}
          {field('whatsapp', 'WhatsApp Number', { type: 'tel', inputMode: 'numeric', placeholder: 'Same as mobile if empty' })}
        </div>
        {field('email', 'Email', { type: 'email' })}
        <div className="field check">
          <input id="isPrimary" type="checkbox" checked={form.isPrimary} onChange={(e) => set('isPrimary', e.target.checked)} />
          <label htmlFor="isPrimary">Primary contact for this customer</label>
        </div>
        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy || !customer}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add contact'}
          </button>
          <Link to={detailUrl} className="link">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
