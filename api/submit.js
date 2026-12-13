// Form receiver (Vercel Node function). Every site form posts here as multipart/form-data.
// Sends the request (with attachments) to the company inbox and a confirmation to the visitor.
//
// Environment variables (Vercel → Project → Settings → Environment Variables):
//   SMTP_HOST   mail server of the info@stl-gf.com mailbox
//   SMTP_PORT   465 (SSL, default) or 587 (STARTTLS)
//   SMTP_USER   usually info@stl-gf.com
//   SMTP_PASS   the mailbox password / app password
//   MAIL_TO     optional, defaults to info@stl-gf.com
//   MAIL_FROM   optional, defaults to SMTP_USER
import Busboy from 'busboy';
import nodemailer from 'nodemailer';

const MAX_BYTES = 4 * 1024 * 1024; // Vercel rejects request bodies above ~4.5 MB
const MAX_FILES = 5;
const ALLOWED_FILE = /\.(pdf|docx?|xlsx?|jpe?g|png)$/i;
const KINDS = {
  quote: { ar: 'طلب عرض سعر', en: 'Quote request' },
  contact: { ar: 'رسالة من الموقع', en: 'Website message' },
  careers: { ar: 'طلب توظيف', en: 'Job application' },
  newsletter: { ar: 'اشتراك في النشرة البريدية', en: 'Newsletter subscription' },
};
const EMAIL_RE = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]{2,}$/;

const clean = (s, n = 300) => String(s ?? '').replace(/[\u0000-\u001f⁦-⁩‎‏]+/g, ' ').trim().slice(0, n);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const json = (res, code, body) => {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

function parse(req) {
  return new Promise((resolve, reject) => {
    const fields = {};
    const files = [];
    let size = 0;
    let tooBig = false;
    const bb = Busboy({ headers: req.headers, limits: { files: MAX_FILES, fileSize: MAX_BYTES, fields: 80, fieldSize: 20000 } });
    bb.on('field', (name, value) => { if (!(name in fields)) fields[name] = value; });
    bb.on('file', (name, stream, info) => {
      const chunks = [];
      stream.on('data', (c) => { size += c.length; if (size <= MAX_BYTES) chunks.push(c); });
      stream.on('limit', () => { tooBig = true; });
      stream.on('end', () => {
        if (!info.filename) return; // empty file input
        files.push({ filename: clean(info.filename, 120), content: Buffer.concat(chunks), contentType: info.mimeType });
      });
    });
    bb.on('close', () => resolve({ fields, files, tooBig: tooBig || size > MAX_BYTES }));
    bb.on('error', reject);
    req.pipe(bb);
  });
}

const rows = (summary, rtl) =>
  summary
    .map((r) => `<tr><td style="padding:6px 12px;color:#586579;white-space:nowrap;vertical-align:top;text-align:${rtl ? 'right' : 'left'}">${esc(r.l)}</td><td style="padding:6px 12px;font-weight:600;text-align:${rtl ? 'right' : 'left'}">${esc(r.v).replace(/\n/g, '<br>')}</td></tr>`)
    .join('');

const shell = (rtl, inner) =>
  `<div dir="${rtl ? 'rtl' : 'ltr'}" style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.7;color:#0E1A2E;max-width:620px">${inner}</div>`;

function companyMail({ kind, ar, ref, fields, summary, files, page }) {
  const who = clean(fields.name) || clean(fields.email);
  const company = clean(fields.company);
  const label = `${KINDS[kind].ar} | ${KINDS[kind].en}`;
  const subject = `${label}${ref ? ` — ${ref}` : ''} — ${who}${company ? ` (${company})` : ''}`;
  const text = [
    label, ref ? `Reference: ${ref}` : '', '',
    ...summary.map((r) => `${r.l}: ${r.v}`), '',
    files.length ? `Attachments: ${files.map((f) => f.filename).join(', ')}` : '',
    page ? `Page: ${page}` : '', `Language: ${ar ? 'ar' : 'en'}`,
  ].filter((l, i, a) => l || (a[i - 1] && a[i + 1])).join('\n');
  const html = shell(false, `<h2 style="margin:0 0 4px;color:#245091">${esc(label)}</h2>${ref ? `<p style="margin:0 0 12px;color:#586579">Reference: <b>${esc(ref)}</b></p>` : ''}<table style="border-collapse:collapse;width:100%;border-top:1px solid #E3E8F0">${rows(summary, false)}</table>${files.length ? `<p>Attachments: ${esc(files.map((f) => f.filename).join(', '))}</p>` : ''}<p style="color:#586579;font-size:13px">${page ? `Sent from: ${esc(page)}<br>` : ''}Language: ${ar ? 'Arabic' : 'English'}</p>`);
  return { subject, text, html };
}

function visitorMail({ kind, ar, ref, fields, summary, hours }) {
  const name = clean(fields.name);
  const L = (a, e) => (ar ? a : e);
  const hi = name ? L(`مرحبًا ${name}،`, `Hello ${name},`) : L('مرحبًا،', 'Hello,');
  const body = {
    quote: L(`وصلنا طلب عرض السعر${ref ? ` برقم ${ref}` : ''}، وسيتواصل معك أحد مختصينا خلال ${hours} ساعة عمل.`, `We have received your quote request${ref ? `, reference ${ref}` : ''}. One of our specialists will contact you within ${hours} business hours.`),
    contact: L('وصلتنا رسالتك وسنرد عليك قريبًا.', 'We have received your message and will reply soon.'),
    careers: L('وصلنا طلب التوظيف، وسنتواصل معك عند توفر فرصة مناسبة.', 'We have received your application and will contact you when a suitable role opens.'),
    newsletter: L('تم اشتراكك في نشرتنا البريدية، شكرًا لك.', 'You are subscribed to our newsletter. Thank you.'),
  }[kind];
  const subject = {
    quote: L(`وصلنا طلب عرض السعر${ref ? ` ${ref}` : ''}`, `We received your quote request${ref ? ` ${ref}` : ''}`),
    contact: L('وصلتنا رسالتك', 'We received your message'),
    careers: L('وصلنا طلب التوظيف', 'We received your application'),
    newsletter: L('تم الاشتراك في النشرة البريدية', 'Newsletter subscription confirmed'),
  }[kind];
  const sign = L('STL Global Forwarding — جدة، المملكة العربية السعودية', 'STL Global Forwarding — Jeddah, Saudi Arabia');
  const detail = kind === 'quote' && summary.length ? `<p style="margin:16px 0 4px;color:#586579">${L('ملخص طلبك:', 'Your request:')}</p><table style="border-collapse:collapse;width:100%;border-top:1px solid #E3E8F0">${rows(summary, ar)}</table>` : '';
  const html = shell(ar, `<p>${esc(hi)}</p><p>${esc(body)}</p>${detail}<p style="margin-top:20px;color:#586579;font-size:13px">${esc(sign)}</p>`);
  const text = [hi, '', body, '', ...(kind === 'quote' ? summary.map((r) => `${r.l}: ${r.v}`) : []), '', sign].join('\n');
  return { subject, html, text };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'method' });
  if (Number(req.headers['content-length'] || 0) > MAX_BYTES + 200 * 1024) return json(res, 413, { ok: false, error: 'too_large' });

  let parsed;
  try {
    parsed = await parse(req);
  } catch {
    return json(res, 400, { ok: false, error: 'bad_request' });
  }
  const { fields, files, tooBig } = parsed;
  if (tooBig) return json(res, 413, { ok: false, error: 'too_large' });

  // Spam traps: the hidden field must stay empty and a human takes more than 2 s to fill a form.
  // Bots get a normal "ok" so they do not learn what blocked them.
  const elapsed = Number(fields._elapsed);
  if (clean(fields.hp_website) || !Number.isFinite(elapsed) || elapsed < 2000) return json(res, 200, { ok: true });

  const kind = clean(fields._form, 20);
  if (!KINDS[kind]) return json(res, 400, { ok: false, error: 'bad_request' });
  const email = clean(fields.email, 200);
  if (!EMAIL_RE.test(email)) return json(res, 400, { ok: false, error: 'bad_email' });
  if (kind === 'careers' && !files.length) return json(res, 400, { ok: false, error: 'missing_cv' });
  for (const f of files) if (!ALLOWED_FILE.test(f.filename)) return json(res, 400, { ok: false, error: 'bad_file' });

  let summary = [];
  try {
    const raw = JSON.parse(fields._summary || '[]');
    if (Array.isArray(raw)) summary = raw.slice(0, 60).map((r) => ({ l: clean(r?.l, 80), v: String(r?.v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f⁦-⁩]/g, '').trim().slice(0, 3000) })).filter((r) => r.l && r.v);
  } catch { /* summary stays empty */ }
  if (!summary.length) return json(res, 400, { ok: false, error: 'bad_request' });

  const ar = clean(fields._lang, 5).startsWith('ar');
  const hoursRaw = parseInt(fields._hours, 10);
  const hours = hoursRaw >= 1 && hoursRaw <= 72 ? hoursRaw : 24;
  const refIn = clean(fields.reference, 24);
  const ref = /^[A-Za-z0-9-]{4,24}$/.test(refIn) ? refIn : '';
  const page = clean(fields._page, 300);

  const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    console.error('submit: SMTP_HOST / SMTP_USER / SMTP_PASS are not set');
    return json(res, 500, { ok: false, error: 'not_configured' });
  }
  const port = Number(process.env.SMTP_PORT || 465);
  const transport = nodemailer.createTransport({ host: SMTP_HOST, port, secure: port === 465, auth: { user: SMTP_USER, pass: SMTP_PASS }, connectionTimeout: 10000, socketTimeout: 20000 });
  const from = process.env.MAIL_FROM || SMTP_USER;
  const to = process.env.MAIL_TO || 'info@stl-gf.com';

  try {
    const c = companyMail({ kind, ar, ref, fields, summary, files, page });
    await transport.sendMail({ from: `"STL Website" <${from}>`, to, replyTo: email, subject: c.subject, text: c.text, html: c.html, attachments: files });
  } catch (e) {
    console.error('submit: company mail failed', e?.message);
    return json(res, 502, { ok: false, error: 'send_failed' });
  }
  // The request is already safely delivered; a failed confirmation must not turn it into an error.
  try {
    const v = visitorMail({ kind, ar, ref, fields, summary, hours });
    await transport.sendMail({ from: `"STL Global Forwarding" <${from}>`, to: email, replyTo: to, subject: v.subject, text: v.text, html: v.html });
  } catch (e) {
    console.error('submit: confirmation mail failed', e?.message);
  }
  return json(res, 200, { ok: true, reference: ref || undefined });
}
