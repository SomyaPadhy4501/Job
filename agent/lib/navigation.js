// Gemini may nominate a visible control. Only these non-final actions can
// become clicks, never coordinates, selectors, URLs or text from the model.
import { createHash } from 'node:crypto';
import { FORBIDDEN } from './assist.js';

const OPEN = /^(?:(?:open|view|begin|start|continue|resume|access|go to|proceed to|continue to|return to|fill out) (?:(?:my|your|the|this|a|an|new|online|job|employment) ){0,3}application(?: form| process)?|application form|continue as (?:a )?guest|continue without (?:an account|registering)|enter candidate portal)$/i;
const STEP = /^(?:(?:save (?:and|&) )?(?:next|continue|proceed|go)(?:(?:\s*(?:to|:|>|-)\s*|\s+)(?:the )?(?:next (?:step|page|section)|step \d{1,2}|personal (?:details|information)|contact (?:details|information)|experience|work history|education|qualifications|questions|application questions|attachments|documents|voluntary disclosures|self.identification|review(?: (?:your |my )?application)?))|review (?:your |my )?application|next (?:page|section)|save & next)$/i;
const DISMISS = /^(?:close(?: (?:dialog|popup|notice))?|dismiss(?: (?:dialog|popup|notice))?|not now|maybe later|no thanks|skip tour|hide chat|continue without accepting)$/i;
const forbiddenTarget = /(?:^|[\/?#&=._-])(?:submit|send|finish|withdraw|delete|logout|oauth|sso|confirm|authorize|purchase|payment)(?:$|[\/?#&=._-])/i;
const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
export function actionFor(c, phase, origin) {
  const text = normalize(c.text);
  if (!text || text.length > 80 || FORBIDDEN.test(text) || c.disabled || c.submit || c.download || c.unsafe) return '';
  if (c.href) {
    try {
      const u = new URL(c.href);
      if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password ||
          forbiddenTarget.test(decodeURIComponent(u.pathname + u.search + u.hash))) return '';
    } catch { return ''; }
  }
  if (c.dialog && DISMISS.test(text) && !c.href) return 'dismiss';
  if (phase === 'entry' && !c.inForm && !c.hasFields) {
    if (OPEN.test(text)) return 'entry';
    // A short label is meaningful only inside the existing-draft dialog.
    if (c.dialog && c.draft && /^(?:continue|resume|return to draft|continue draft|resume draft)$/i.test(text)) return 'entry';
  }
  if (phase === 'step' && STEP.test(text) && !c.newTab) return 'step';
  return '';
}

export function routeKey(itemId, phase, signature, actions) {
  return createHash('sha256').update(JSON.stringify([itemId, phase, signature,
    actions.map(({ text, kind, href, frameUrl }) => [text, kind, href, frameUrl])])).digest('hex');
}

// Runs in a frame. Ignore unrelated navigation, ambiguous accessible names,
// implicit submit buttons, form overrides and login/verification surfaces.
function inspect(el) {
  const visible = (e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible';
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const label = clean(el.getAttribute('aria-label'));
  const title = clean(el.innerText || el.value);
  const form = el.form || el.closest('form,[role=form]');
  const a = el.closest('a[href]');
  const dialog = el.closest('dialog,[role=dialog],[aria-modal=true],[role=alertdialog]');
  return {
    text: title || label, inForm: !!form, dialog: !!dialog,
    draft: !!dialog && /\b(?:application (?:is |already )?in progress|unfinished application|saved (?:application|draft)|application draft|continue (?:your |the )?application)\b/i.test(clean(dialog.innerText)) &&
      !/\b(?:submit|certify|consent|withdraw|final review|sign in|verify)\b/i.test(clean(dialog.innerText)),
    href: a?.href || '', newTab: a?.target === '_blank',
    disabled: !visible(el) || el.matches(':disabled,[aria-disabled=true]'),
    download: !!a?.hasAttribute('download'),
    submit: !!(form && ['submit','reset','image'].includes(el.type)) || el.hasAttribute('formaction'),
    unsafe: !!(label && title && label.toLowerCase() !== title.toLowerCase()) ||
      !!el.closest('[contenteditable=true],[role=menu],[role=listbox],label') ||
      /submit|withdraw|delete|oauth|signout|linkedin|facebook|google|apple|microsoft/i.test(
        [el.id, el.name, el.getAttribute('data-action'), el.getAttribute('onclick'), el.getAttribute('title')].join(' ')),
    hasFields: [...document.querySelectorAll('textarea,select,input:not([type=hidden],[type=search],[type=button]),[role=combobox]')].some(visible),
  };
}

export async function controls(page, phase) {
  const origin = new URL(page.url()).origin;
  const found = [];
  const modal = phase === 'entry' && await page.locator('dialog:visible,[role=dialog]:visible,[aria-modal=true]:visible,[role=alertdialog]:visible').count();
  for (const frame of page.frames()) {
    if (!frame.url().startsWith(origin + '/')) continue;
    const candidates = frame.locator('button:visible,a[href]:visible,[role=button]:visible,input[type=button]:visible');
    const count = await candidates.count();
    if (count > 250) continue;
    // Filter in the page to keep long postings cheap. Handles pin the
    // exact control while the model is thinking, even if React redraws it.
    const elements = await candidates.filter({ hasText: /application|guest|without|portal|next|proceed|continue|resume|draft|review|close|dismiss|not now|later|thanks|tour|chat|^$/i }).elementHandles();
    for (const handle of elements) {
      const c = await handle.evaluate(inspect).catch(() => null);
      const kind = c && (!modal || c.dialog) && actionFor(c, phase, origin);
      if (kind) found.push({ ...c, kind, handle, frameUrl: frame.url() });
      else await handle.dispose().catch(() => {});
    }
  }
  return found;
}

export async function clickControl(page, action, phase) {
  const c = await action.handle.evaluate(inspect).catch(() => null);
  if (!c || c.text !== action.text || c.href !== action.href ||
      actionFor(c, phase, new URL(page.url()).origin) !== action.kind) return false;
  await action.handle.click({ timeout: 4500 });
  return true;
}
