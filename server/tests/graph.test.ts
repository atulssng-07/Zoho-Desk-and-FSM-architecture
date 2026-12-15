/** Microsoft 365 (Graph) mail sender, against a fake Microsoft. */
import { describe, expect, it } from 'vitest';
import { createGraphSender, parseAddress } from '../src/communications/graph.js';
import type { MailMessage } from '../src/communications/comms.service.js';

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function fakeMicrosoft(opts: { tokenStatus?: number; sendStatus?: number } = {}) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const raw = init?.body;
    const body = raw instanceof URLSearchParams ? Object.fromEntries(raw) : typeof raw === 'string' ? JSON.parse(raw) : raw ? { bytes: (raw as Buffer).length } : undefined;
    calls.push({ method: init?.method ?? 'GET', url, headers, body });
    const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('login.microsoftonline.com'))
      return opts.tokenStatus ? json(opts.tokenStatus, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace ID: x' }) : json(200, { access_token: 'tok-1', expires_in: 3600 });
    if (url.endsWith('/sendMail')) return opts.sendStatus ? json(opts.sendStatus, { error: { code: 'ErrorAccessDenied', message: 'Access is denied.' } }) : new Response(null, { status: 202 });
    if (url.endsWith('/messages')) return json(201, { id: 'MSG/1', internetMessageId: '<abc@dreamzcraft.net>' });
    if (url.endsWith('/createUploadSession')) return json(201, { uploadUrl: 'https://outlook.office.com/upload/xyz' });
    if (url.includes('/upload/')) return new Response(null, { status: 200 });
    if (url.endsWith('/attachments')) return json(201, { id: 'att' });
    if (url.endsWith('/send')) return new Response(null, { status: 202 });
    return json(404, { error: { code: 'NotFound', message: url } });
  }) as typeof fetch;
  return { fetch, calls };
}

const base: MailMessage = {
  from: 'Dreamzcraft IT Helpdesk <it.helpdesk@dreamzcraft.net>',
  to: ['rawat@welham.test'],
  cc: ['principal@welham.test'],
  bcc: ['me@dreamzcraft.net'],
  replyTo: 'nitin.jain@dreamzcraft.net',
  subject: 'AMC renewal',
  html: '<p>Dear Sir</p>',
  text: 'Dear Sir',
  headers: { 'Disposition-Notification-To': 'it.helpdesk@dreamzcraft.net' },
  attachments: [{ filename: 'Quote.pdf', content: Buffer.from('%PDF-1.7'), contentType: 'application/pdf' }],
};
const settings = { tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'secret-1' };

describe('Microsoft 365 sender', () => {
  it('parses From', () => {
    expect(parseAddress('Dreamzcraft IT Helpdesk <it.helpdesk@dreamzcraft.net>')).toEqual({ name: 'Dreamzcraft IT Helpdesk', address: 'it.helpdesk@dreamzcraft.net' });
    expect(parseAddress('it.helpdesk@dreamzcraft.net')).toEqual({ name: '', address: 'it.helpdesk@dreamzcraft.net' });
  });

  it('small mail: app sign-in, then one sendMail from the mailbox; token reused', async () => {
    const ms = fakeMicrosoft();
    const send = createGraphSender(settings, ms.fetch);
    await send(base);
    await send(base);
    const [login, mail] = ms.calls;
    expect(login!.url).toBe('https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token');
    expect(login!.body).toMatchObject({ client_id: 'client-1', client_secret: 'secret-1', grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' });
    expect(mail!.url).toBe('https://graph.microsoft.com/v1.0/users/it.helpdesk%40dreamzcraft.net/sendMail');
    expect(mail!.headers.Authorization).toBe('Bearer tok-1');
    const msg = (mail!.body as { message: Record<string, unknown>; saveToSentItems: boolean });
    expect(msg.saveToSentItems).toBe(true);
    expect(msg.message).toMatchObject({
      subject: 'AMC renewal',
      body: { contentType: 'HTML', content: '<p>Dear Sir</p>' },
      toRecipients: [{ emailAddress: { name: '', address: 'rawat@welham.test' } }],
      ccRecipients: [{ emailAddress: { address: 'principal@welham.test' } }],
      bccRecipients: [{ emailAddress: { address: 'me@dreamzcraft.net' } }],
      replyTo: [{ emailAddress: { address: 'nitin.jain@dreamzcraft.net' } }],
      isReadReceiptRequested: true,
      attachments: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: 'Quote.pdf', contentBytes: Buffer.from('%PDF-1.7').toString('base64') }],
    });
    expect(ms.calls.filter((c) => c.url.includes('login'))).toHaveLength(1);
  });

  it('big attachment: draft, upload session in pieces, small file attached, then send', async () => {
    const ms = fakeMicrosoft();
    const big = Buffer.alloc(7 * 1024 * 1024, 1);
    const r = await createGraphSender(settings, ms.fetch)({ ...base, attachments: [...base.attachments, { filename: 'Drawings.pdf', content: big }] });
    expect(r.messageId).toBe('<abc@dreamzcraft.net>');
    const steps = ms.calls.slice(1).map((c) => `${c.method} ${c.url.replace('https://graph.microsoft.com/v1.0/users/it.helpdesk%40dreamzcraft.net', '')}`);
    expect(steps[0]).toBe('POST /messages');
    expect(steps[1]).toBe('POST /messages/MSG%2F1/attachments');
    expect(steps[2]).toBe('POST /messages/MSG%2F1/attachments/createUploadSession');
    const puts = ms.calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(3); // 3.125 MB pieces
    expect(puts[0]!.headers['Content-Range']).toBe(`bytes 0-${320 * 1024 * 10 - 1}/${big.length}`);
    expect(puts[2]!.headers['Content-Range']).toMatch(new RegExp(`/${big.length}$`));
    expect(puts[0]!.headers.Authorization).toBeUndefined();
    expect(steps.at(-1)).toBe('POST /messages/MSG%2F1/send');
  });

  it('clear errors: bad secret, no permission', async () => {
    await expect(createGraphSender(settings, fakeMicrosoft({ tokenStatus: 401 }).fetch)(base)).rejects.toThrow(/sign-in failed \(401 invalid_client\): AADSTS7000215: Invalid client secret provided\. Check MS_TENANT_ID/);
    await expect(createGraphSender(settings, fakeMicrosoft({ sendStatus: 403 }).fetch)(base)).rejects.toThrow(/send failed \(403 ErrorAccessDenied\): Access is denied\. The app needs the Mail\.Send/);
  });
});
