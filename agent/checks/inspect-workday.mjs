// Opt-in diagnosis, not a test: node agent/checks/inspect-workday.mjs <posting url>
//
// Opens a live Workday application in the agent's own browser profile (its
// sign-ins), fills its first step with the extension and moves on, exactly
// as the runner does, then on the step with education rows records how the
// School and Field of Study pickers are built and what a search in each
// shows. Never presses Submit; types only a search word into each picker.
// Prints markup outlines (tags, automation ids, roles, labels), not your
// filled-in values.
import { loadConfig } from '../lib/config.js';
import { Browser } from '../lib/chrome.js';

const posting = process.argv[2];
if (!posting) throw new Error('Give the posting URL.');
const config = loadConfig();
const browser = new Browser(config, 'mcp');
const say = (...a) => console.log(...a);

function outline(root) {
  // Tags with their automation id, role, aria and type; text only for labels.
  const walk = (el, depth) => {
    if (depth > 9 || !el || el.nodeType !== 1) return '';
    const a = (n) => el.getAttribute(n);
    const bits = [
      el.tagName.toLowerCase(),
      a('data-automation-id') && `@${a('data-automation-id')}`,
      a('role') && `role=${a('role')}`,
      a('type') && `type=${a('type')}`,
      a('aria-haspopup') && `haspopup=${a('aria-haspopup')}`,
      a('aria-expanded') && `expanded=${a('aria-expanded')}`,
      a('data-uxi-widget-type') && `uxi=${a('data-uxi-widget-type')}`,
      el.id && `#${el.id.slice(0, 40)}`,
    ].filter(Boolean);
    const text = ['LABEL', 'LEGEND'].includes(el.tagName) ? ` "${el.innerText.trim().slice(0, 60)}"` : '';
    const kids = [...el.children].map((c) => walk(c, depth + 1)).filter(Boolean).join('');
    return `${'  '.repeat(depth)}${bits.join(' ')}${text}\n${kids}`;
  };
  return walk(root, 0);
}

try {
  const hosts = [new URL(posting).hostname];
  await browser.allowAccounts(hosts);
  await browser.open(posting, 'inspect');
  const reach = await browser.toForm({ postingUrl: posting, accounts: true, hosts, firstUrl: posting, signIn: 'try' });
  say('reach:', reach.ok ? 'form' : reach.stop);
  if (!reach.ok) process.exit(1);
  for (let n = 0; n < 4; n++) {
    const page = browser.current();
    const hasEdu = await page.evaluate(() => /school or university|field of study/i.test(document.body.innerText));
    if (hasEdu) break;
    const r = await browser.fill({ summary: false, page: n });
    say(`step ${n}: fill ${r?.ok ? 'ok' : r?.error}`);
    // What the extension did with each field it didn't fill (no values).
    for (const f of (r?.fields || []).filter((f) => f.group !== 'Filled'))
      say(`   ${f.required ? '*' : ' '} [${f.group}] ${f.type}/${f.kind} "${f.label.slice(0, 90)}" — ${f.reason}${f.options?.length ? ` (options: ${f.options.slice(0, 6).join(' | ')})` : ''}`);
    const next = await browser.nextButton();
    if (!next || next.submit) break;
    const moved = await browser.advance(next);
    say(`step ${n}: next ${moved.stop || 'moved'}`);
    if (moved.stop) break;
  }
  const page = browser.current();
  // A "Select One" dropdown on this step: how its question is tied to it.
  const sponsor = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /select one/i.test(b.innerText) && (b.offsetWidth || b.offsetHeight));
    const box = btn?.closest('[data-automation-id^="formField"]') || btn?.parentElement?.parentElement?.parentElement;
    if (!box) return null;
    box.setAttribute('data-inspect', 'select-one');
    const ids = (btn.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    return {
      button: { id: btn.id, name: btn.getAttribute('name'), aria: btn.getAttribute('aria-label'), labelledby: ids.map((id) => [id, document.getElementById(id)?.innerText?.slice(0, 90)]) , describedby: btn.getAttribute('aria-describedby') },
      labels: [...box.querySelectorAll('label,legend')].map((l) => ({ for: l.htmlFor, id: l.id, text: l.innerText.slice(0, 90) })),
    };
  });
  say('select-one:', JSON.stringify(sponsor, null, 1));
  if (sponsor) say(await page.evaluate(`(${outline.toString()})(document.querySelector('[data-inspect="select-one"]'))`));
  // Every education row: what each picker holds now.
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('[data-automation-id="formField-school"],[data-automation-id="formField-fieldOfStudy"],[data-automation-id="formField-degree"]')].map((box) => ({
      field: box.getAttribute('data-automation-id'),
      input: box.querySelector('input,button')?.id || '',
      holds: [...box.querySelectorAll('[data-automation-id="selectedItem"]')].map((p) => p.getAttribute('aria-label')?.replace(/, press delete.*$/, '')),
      button: box.querySelector('button')?.innerText?.trim().slice(0, 60) || '',
    }))
  );
  say('education fields:', JSON.stringify(rows, null, 1));
  // Why the step won't move on, as the page says it.
  say('field errors:', JSON.stringify(await browser.fieldErrors(), null, 1));
  say('errors:', JSON.stringify(await browser.errors()));
  // An empty School picker: what a search for "Pune" offers.
  const empty = rows.find((r) => r.field === 'formField-school' && !r.holds.length);
  for (const [field, word] of [
    ['school', 'Pune'],
    ['fieldOfStudy', 'Computer'],
  ]) {
    const target = rows.find((r) => r.field === `formField-${field}` && !r.holds.length);
    if (!target) {
      say(`no empty ${field} picker`);
      continue;
    }
    const input = page.locator(`#${target.input.replace(/([^a-zA-Z0-9_-])/g, '\\$1')}`);
    await input.scrollIntoViewIfNeeded().catch(() => {});
    await input.click({ timeout: 5000 }).catch(() => {});
    await input.fill(word).catch(() => {});
    await page.keyboard.press('Enter').catch(() => {});
    await page.waitForTimeout(4000);
    const offered = await page.evaluate(() =>
      [...document.querySelectorAll('[data-automation-id="promptOption"]')]
        .filter((el) => (el.offsetWidth || el.offsetHeight) && !el.closest('[data-automation-id="selectedItemList"]'))
        .slice(0, 25)
        .map((el) => el.getAttribute('data-automation-label') || el.innerText.trim())
    );
    say(`search "${word}" in ${target.input}:`, JSON.stringify(offered));
    await page.mouse.click(5, 5).catch(() => {});
    await page.waitForTimeout(800);
  }
  void empty;
} catch (err) {
  console.error('error:', err.message);
} finally {
  await browser.close();
  process.exit(0);
}
