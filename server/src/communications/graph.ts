/**
 * Send email through Microsoft 365 (Microsoft Graph), with an app registration
 * (client id + secret, application permission Mail.Send). No password is stored and
 * it keeps working after Microsoft turns off basic SMTP login.
 *
 *  - small mails (attachments ≤ 3 MB): one call, POST /users/{from}/sendMail
 *  - bigger attachments (up to 20 MB): draft → attachments (upload session for big files) → send
 *  - a copy stays in the mailbox's Sent Items
 */
import type { MailMessage, MailSender } from './comms.service.js';

export type GraphSettings = { tenantId: string; clientId: string; clientSecret: string };
type Fetch = typeof fetch;

const GRAPH = 'https://graph.microsoft.com/v1.0';
const INLINE_LIMIT = 3 * 1024 * 1024; // Graph takes at most ~4 MB in one request
const CHUNK = 320 * 1024 * 10; // upload-session pieces must be multiples of 320 KB

/** "Name <a@b.c>" → { name, address } */
export const parseAddress = (s: string) => {
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1]!.trim(), address: m[2]!.trim() } : { name: '', address: s.trim() };
};
const rcpt = (xs: string[]) => xs.map((x) => ({ emailAddress: parseAddress(x) }));

/** Readable message from a Graph / login error, with what to fix. */
async function failure(res: Response, step: string) {
  let code = '';
  let msg = '';
  try {
    const j = (await res.json()) as { error?: { code?: string; message?: string } | string; error_description?: string };
    if (typeof j.error === 'string') {
      code = j.error;
      msg = (j.error_description ?? '').split('\r\n')[0]!;
    } else {
      code = j.error?.code ?? '';
      msg = j.error?.message ?? '';
    }
  } catch {
    /* not JSON */
  }
  const hint =
    res.status === 401 || code === 'invalid_client' || code === 'unauthorized_client'
      ? ' Check MS_TENANT_ID, MS_CLIENT_ID and MS_CLIENT_SECRET (the secret may have expired).'
      : res.status === 403 || code === 'ErrorAccessDenied'
        ? ' The app needs the Mail.Send application permission with admin consent, and must be allowed to send as this mailbox.'
        : code === 'ErrorInvalidUser' || code === 'MailboxNotEnabledForRESTAPI' || res.status === 404
          ? ' The From mailbox was not found in Microsoft 365 (check MAIL_FROM).'
          : '';
  return new Error(`Microsoft 365 ${step} failed (${res.status}${code ? ` ${code}` : ''})${msg ? `: ${msg.replace(/\.\s*$/, '')}` : ''}.${hint}`);
}

export function createGraphSender(s: GraphSettings, fetchImpl: Fetch = fetch): MailSender {
  let token: { value: string; until: number } | null = null;

  const getToken = async () => {
    if (token && token.until > Date.now()) return token.value;
    const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(s.tenantId)}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: s.clientId, client_secret: s.clientSecret, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw await failure(res, 'sign-in');
    const j = (await res.json()) as { access_token: string; expires_in: number };
    token = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
    return token.value;
  };

  const call = async (method: string, url: string, body: unknown, step: string) => {
    const res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${await getToken()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      if (res.status === 401) token = null; // try a fresh token next time
      throw await failure(res, step);
    }
    return res.status === 202 || res.status === 204 ? null : ((await res.json()) as Record<string, unknown>);
  };

  return async (m: MailMessage) => {
    const from = parseAddress(m.from);
    const box = `${GRAPH}/users/${encodeURIComponent(from.address)}`;
    const message = {
      subject: m.subject,
      body: { contentType: 'HTML', content: m.html },
      from: { emailAddress: from },
      toRecipients: rcpt(m.to),
      ccRecipients: rcpt(m.cc),
      bccRecipients: rcpt(m.bcc),
      replyTo: m.replyTo ? rcpt([m.replyTo]) : [],
      isReadReceiptRequested: !!m.headers?.['Disposition-Notification-To'],
    };
    const fileAtt = (a: MailMessage['attachments'][number]) => ({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: a.filename,
      contentType: a.contentType ?? 'application/octet-stream',
      contentBytes: a.content.toString('base64'),
    });
    const total = m.attachments.reduce((n, a) => n + a.content.length, 0);

    // Small: one call
    if (total <= INLINE_LIMIT) {
      await call('POST', `${box}/sendMail`, { message: { ...message, attachments: m.attachments.map(fileAtt) }, saveToSentItems: true }, 'send');
      return { messageId: '' };
    }

    // Big: draft, attachments one by one, then send
    const draft = (await call('POST', `${box}/messages`, message, 'draft'))!;
    const id = String(draft.id);
    const msgUrl = `${box}/messages/${encodeURIComponent(id)}`;
    for (const a of m.attachments) {
      if (a.content.length <= INLINE_LIMIT) {
        await call('POST', `${msgUrl}/attachments`, fileAtt(a), 'attachment');
        continue;
      }
      const session = (await call('POST', `${msgUrl}/attachments/createUploadSession`, { AttachmentItem: { attachmentType: 'file', name: a.filename, size: a.content.length, contentType: a.contentType ?? 'application/octet-stream' } }, 'upload'))!;
      const uploadUrl = String(session.uploadUrl);
      for (let start = 0; start < a.content.length; start += CHUNK) {
        const piece = a.content.subarray(start, Math.min(start + CHUNK, a.content.length));
        // The upload URL carries its own token: no Authorization header
        const res = await fetchImpl(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${start}-${start + piece.length - 1}/${a.content.length}` },
          body: piece,
          signal: AbortSignal.timeout(120_000),
        });
        if (!res.ok) throw await failure(res, 'upload');
      }
    }
    await call('POST', `${msgUrl}/send`, undefined, 'send');
    return { messageId: String(draft.internetMessageId ?? '') };
  };
}
