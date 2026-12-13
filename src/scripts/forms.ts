/**
 * Shared form submission. Every form posts as multipart/form-data to
 * <body data-endpoint> (site.integrations.formEndpoint = /api/submit, a Vercel function that
 * emails the company inbox and sends the visitor a confirmation).
 * If no endpoint is set (local development) a pre-filled email is opened instead.
 */

const MAX_UPLOAD = 4 * 1024 * 1024; // the server accepts at most ~4 MB per request
const BIDI = /[⁦-⁩‎‏]/g;

/** Adds the hidden spam-trap field to every form. Real visitors never see or fill it. */
export function armForms() {
  document.querySelectorAll<HTMLFormElement>('form[data-form]').forEach((form) => {
    if (form.querySelector('[name="hp_website"]')) return;
    const wrap = document.createElement('div');
    wrap.setAttribute('aria-hidden', 'true');
    wrap.style.cssText = 'position:absolute;left:-9999px;top:auto;width:1px;height:1px;overflow:hidden';
    const input = document.createElement('input');
    input.type = 'text';
    input.name = 'hp_website';
    input.tabIndex = -1;
    input.autocomplete = 'off';
    wrap.append(input);
    form.append(wrap);
  });
}

function labelOf(el: HTMLElement, form: HTMLFormElement): string {
  const holder = el.closest('.field');
  const lab = holder?.querySelector<HTMLElement>(':scope > label, :scope > .label');
  if (lab) {
    const c = lab.cloneNode(true) as HTMLElement;
    c.querySelectorAll('small').forEach((s) => s.remove());
    return c.textContent!.trim();
  }
  const legend = el.closest('fieldset')?.querySelector('legend');
  if (legend) return legend.textContent!.trim();
  const ar = document.documentElement.lang === 'ar';
  if ((el as HTMLInputElement).name === 'position') return ar ? 'الوظيفة' : 'Position';
  return (el as HTMLInputElement).name || form.dataset.form || '';
}

/** Readable "label → value" list of what the visitor filled in (only fields that are visible and enabled). */
function summarize(form: HTMLFormElement): { l: string; v: string }[] {
  const out: { l: string; v: string }[] = [];
  const seen = new Set<string>();
  for (const el of Array.from(form.elements) as HTMLInputElement[]) {
    const name = el.name;
    if (!name || el.disabled || name.startsWith('_') || name.startsWith('hp_') || name === 'reference') continue;
    const type = el.type;
    if (['file', 'checkbox', 'submit', 'button'].includes(type)) continue;
    if (type === 'hidden' && name !== 'position') continue;
    if (type === 'radio') {
      if (!el.checked || seen.has(name)) continue;
      seen.add(name);
      const txt = el.closest('label')?.textContent?.trim() || el.value;
      out.push({ l: labelOf(el, form), v: txt.replace(BIDI, '') });
      continue;
    }
    let v = el.value;
    if (el.tagName === 'SELECT') v = (el as unknown as HTMLSelectElement).selectedOptions[0]?.textContent || v;
    v = v.replace(BIDI, '').trim();
    if (v) out.push({ l: labelOf(el, form), v });
  }
  return out;
}

export async function submitForm(form: HTMLFormElement, extra: Record<string, string> = {}): Promise<false | { reference?: string }> {
  const endpoint = document.body.dataset.endpoint || '';
  const data = new FormData(form);
  data.append('_form', form.dataset.form || 'form');
  data.append('_lang', document.documentElement.lang);
  data.append('_page', location.href);
  data.append('_hours', document.body.dataset.quoteHours || '24');
  data.append('_elapsed', String(Math.round(performance.now())));
  data.append('_summary', JSON.stringify(summarize(form)));
  for (const [k, v] of Object.entries(extra)) data.append(k, v);

  let total = 0;
  for (const v of data.values()) if (v instanceof File) total += v.size;
  if (total > MAX_UPLOAD) throw new Error('too_large');

  if (!endpoint) {
    // Local development without a form service: open a pre-filled email to the company inbox
    const to = document.body.dataset.email || '';
    const ar = document.documentElement.lang === 'ar';
    const subjects: Record<string, [string, string]> = {
      quote: ['طلب عرض سعر', 'Quote request'],
      contact: ['رسالة من الموقع', 'Website message'],
      careers: ['طلب توظيف', 'Job application'],
      newsletter: ['اشتراك في النشرة البريدية', 'Newsletter subscription'],
    };
    const [sa, se] = subjects[form.dataset.form || ''] || ['رسالة من الموقع', 'Website message'];
    const lines = summarize(form).map((r) => `${r.l}: ${r.v}`);
    if (extra.reference) lines.unshift(`${ar ? 'رقم الطلب' : 'Reference'}: ${extra.reference}`);
    if (form.querySelector('input[type=file]')) lines.push('', ar ? '(يرجى إرفاق الملفات في هذه الرسالة)' : '(Please attach your files to this email)');
    const subject = `${ar ? sa : se}${extra.reference ? ` — ${extra.reference}` : ''}`;
    window.location.href = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\n'))}`;
    return {};
  }
  const res = await fetch(endpoint, { method: 'POST', body: data, headers: { Accept: 'application/json' } });
  if (res.status === 413) throw new Error('too_large');
  if (!res.ok) return false;
  const body = await res.json().catch(() => null);
  if (!body?.ok) return false;
  return { reference: body.reference };
}

/** Message to show for a failed submit */
export function submitErrorText(e: unknown): string {
  return e instanceof Error && e.message === 'too_large'
    ? document.body.dataset.fileTooBig || 'Attachments are too large (4 MB maximum).'
    : document.body.dataset.formError || 'Error';
}

/** Generic handler for simple forms marked with data-form and a sibling [data-msg] */
export function bindSimpleForms() {
  armForms();
  document.querySelectorAll<HTMLFormElement>('form[data-form]:not([data-custom])').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      const btn = form.querySelector<HTMLButtonElement>('[type=submit]');
      const msg = form.parentElement?.querySelector<HTMLElement>('[data-msg]');
      const label = btn?.textContent;
      if (btn) { btn.disabled = true; btn.textContent = document.body.dataset.sending || '...'; }
      try {
        const ok = await submitForm(form);
        if (!ok) throw new Error('bad status');
        if (msg) { msg.classList.remove('alert-error'); msg.textContent = form.dataset.success || ''; msg.className = msg.className + ' ok'; msg.hidden = false; }
        form.reset();
      } catch (err) {
        if (msg) { msg.textContent = submitErrorText(err); msg.hidden = false; msg.classList.add('alert-error'); }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = label ?? ''; }
      }
    });
  });
}
