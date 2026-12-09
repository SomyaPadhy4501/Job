// The agent's browser: a Chrome profile of its own (config.profileDir) with
// the Job Board extension, shown on screen so you can watch it and step in.
// You sign in to job sites and connect the extension in this profile once;
// it stays that way between runs.
//
// The extension does the filling (agentFill in extension/agent-bridge.js);
// this file opens pages, reads what's on them, and presses Submit only when
// mcp.js says every rule passed and the run is allowed to submit.
import { mkdirSync, existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { log } from './config.js';
import { looksLikeCaptcha, atsOf } from './rules.js';

const SUBMIT_TEXT = /^(submit( my)?( application)?|apply|send application|apply now|submit & apply)$/i;
const CONFIRMED =
  /thank(s| you)[^.]{0,40}(appl|interest|submitt)|application (has been |was )?(submitted|received|sent)|we('ve| have) received your application|successfully (submitted|applied)/i;

function chromiumPath() {
  // Playwright's own Chromium (`npm run setup` in the agent folder installs
  // it; the repo's scraper install of the same version works too).
  try {
    return chromium.executablePath();
  } catch {
    return '';
  }
}

export class Browser {
  constructor(config) {
    this.config = config;
    this.context = null;
    this.page = null;
  }

  async start() {
    if (this.context) return this.context;
    const c = this.config;
    mkdirSync(c.profileDir, { recursive: true });
    if (!existsSync(c.extensionDir)) throw new Error(`No extension at ${c.extensionDir}.`);
    const options = { headless: !!c.headless, viewport: null, args: [] };
    if (c.browser === 'chrome') {
      // Installed Chrome ignores --load-extension: the extension is loaded
      // from the profile (Load unpacked once), so Playwright must not turn
      // extensions off.
      options.channel = c.chromePath ? undefined : 'chrome';
      if (c.chromePath) options.executablePath = c.chromePath;
      options.ignoreDefaultArgs = ['--disable-extensions', '--disable-component-extensions-with-background-pages'];
    } else {
      const exe = c.chromePath || chromiumPath();
      if (!exe || !existsSync(exe))
        throw new Error('The agent browser (Chromium) is not installed. In the agent folder run: npm run setup');
      options.executablePath = exe;
      options.args.push(`--disable-extensions-except=${c.extensionDir}`, `--load-extension=${c.extensionDir}`);
    }
    this.context = await chromium.launchPersistentContext(c.profileDir, options);
    this.context.on('close', () => {
      this.context = null;
      this.page = null;
    });
    log('browser started', c.browser);
    return this.context;
  }

  async worker() {
    const ctx = await this.start();
    const isOurs = (w) => w.url().endsWith('/background.js');
    let sw = ctx.serviceWorkers().find(isOurs);
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { predicate: isOurs, timeout: 15_000 }).catch(() => null);
    if (!sw)
      throw new Error(
        this.config.browser === 'chrome'
          ? 'The Job Board extension is not loaded in the agent profile. Open chrome://extensions there, turn on Developer mode and Load unpacked: ' + this.config.extensionDir
          : 'The Job Board extension did not start.'
      );
    return sw;
  }

  async status() {
    const sw = await this.worker();
    return sw.evaluate(() => globalThis.agentStatus());
  }

  // One tab for the agent's work; others (yours) are left alone.
  async open(url) {
    const ctx = await this.start();
    if (!this.page || this.page.isClosed()) this.page = await ctx.newPage();
    await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await this.page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await this.page.bringToFront().catch(() => {});
    return this.page;
  }

  current() {
    if (!this.page || this.page.isClosed()) throw new Error('No application is open. Call open_application first.');
    return this.page;
  }

  async fill({ resumeId = '', drafts = false } = {}) {
    const page = this.current();
    const sw = await this.worker();
    // A form drawn after load (Ashby, Lever) needs a moment to appear.
    let report = null;
    for (let i = 0; i < 5; i++) {
      await page.bringToFront().catch(() => {});
      report = await sw.evaluate((a) => globalThis.agentFill(a), { url: page.url(), resumeId, drafts });
      if (report?.ok || !['no_form', 'no_script'].includes(report?.error)) break;
      await page.waitForTimeout(2000);
    }
    // The report must come from this page (or a frame inside it).
    if (report?.ok) {
      const ours = new Set([page.url(), ...page.frames().map((f) => f.url())].map((u) => u.split('#')[0]));
      if (!ours.has(String(report.url).split('#')[0]))
        return { ok: false, error: 'wrong_tab', message: `The fill answered from ${report.url}, not the agent's page.` };
    }
    return report;
  }

  // What the controller itself sees: submit buttons, a CAPTCHA, password
  // boxes, a step indicator, and the visible fields (for Claude to review).
  async inspect() {
    const page = this.current();
    const frames = page.frames();
    let submitButtons = 0,
      captcha = false,
      passwordFields = 0,
      steps = 1;
    const fields = [];
    for (const frame of frames) {
      if (/recaptcha\/api2\/bframe|hcaptcha\.com\/.*challenge|challenges\.cloudflare\.com/.test(frame.url())) {
        const el = await frame.frameElement().catch(() => null);
        if (el && (await el.isVisible().catch(() => false))) captcha = true;
      }
      const seen = await frame
        .evaluate(
          ({ submitSrc }) => {
            const SUBMIT = new RegExp(submitSrc, 'i');
            const visible = (el) => {
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
            };
            const text = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
            const buttons = [...document.querySelectorAll('button,input[type=submit],[role=button]')].filter(
              (b) => visible(b) && !b.disabled && (b.type === 'submit' ? SUBMIT.test(text(b)) || /submit|apply/i.test(text(b)) : SUBMIT.test(text(b)))
            );
            const labelOf = (el) => {
              if (el.labels?.[0]) return el.labels[0].innerText;
              const by = el.getAttribute('aria-labelledby');
              if (by) return by.split(' ').map((id) => document.getElementById(id)?.innerText || '').join(' ');
              return el.getAttribute('aria-label') || el.placeholder || el.name || '';
            };
            const controls = [...document.querySelectorAll('input:not([type=hidden]),textarea,select')]
              .filter((el) => el.type === 'file' || visible(el))
              .slice(0, 150)
              .map((el) => ({
                label: labelOf(el).replace(/\s+/g, ' ').trim().slice(0, 200),
                type: el.type || el.tagName.toLowerCase(),
                required: el.required || el.getAttribute('aria-required') === 'true',
                value:
                  el.type === 'password'
                    ? (el.value ? '(set)' : '')
                    : el.type === 'file'
                      ? [...(el.files || [])].map((f) => f.name).join(', ')
                      : el.type === 'checkbox' || el.type === 'radio'
                        ? (el.checked ? 'checked' : '')
                        : String(el.value || '').slice(0, 200),
              }));
            const stepper = document.querySelectorAll('[role=tab],[aria-current=step],[data-automation-id^="progressBar"]').length;
            return {
              buttons: buttons.map(text),
              passwords: controls.filter((c) => c.type === 'password').length,
              controls,
              captchaWidget: !!document.querySelector('.g-recaptcha:not([data-size=invisible]),.h-captcha,.cf-turnstile'),
              bodyText: document.body?.innerText?.slice(0, 4000) || '',
              stepper,
            };
          },
          { submitSrc: SUBMIT_TEXT.source }
        )
        .catch(() => null);
      if (!seen) continue;
      submitButtons += seen.buttons.length;
      passwordFields += seen.passwords;
      if (seen.captchaWidget || (looksLikeCaptcha(seen.bodyText) && /robot|human/i.test(seen.bodyText))) captcha = true;
      if (seen.stepper > 2) steps = Math.max(steps, 2);
      fields.push(...seen.controls.map((c) => ({ ...c, frame: frame === page.mainFrame() ? 'main' : frame.url().slice(0, 120) })));
    }
    return { url: page.url(), ats: atsOf(page.url()), submitButtons, captcha, passwordFields, steps, fields };
  }

  // Types into a field found by its label, in any frame. For questions the
  // extension left, when the user told Claude the answer.
  async setField(label, value) {
    const page = this.current();
    for (const frame of page.frames()) {
      const box = frame.getByLabel(label, { exact: false }).first();
      if (!(await box.count().catch(() => 0))) continue;
      const tag = await box.evaluate((el) => el.tagName.toLowerCase() + ':' + (el.type || '')).catch(() => '');
      if (tag.startsWith('select')) await box.selectOption({ label: value });
      else if (/checkbox|radio/.test(tag)) {
        if (/^(yes|true|checked|on)$/i.test(value)) await box.check();
        else await box.uncheck();
      } else await box.fill(value);
      return true;
    }
    return false;
  }

  // Presses the page's one submit button and waits for the page to confirm.
  async submit() {
    const page = this.current();
    let target = null;
    for (const frame of page.frames()) {
      const b = frame.getByRole('button', { name: SUBMIT_TEXT }).filter({ visible: true });
      const n = await b.count().catch(() => 0);
      if (n === 1 && !target) target = b.first();
      else if (n > 1) return { pressed: false, confirmed: false, why: 'More than one submit button.' };
    }
    if (!target) {
      for (const frame of page.frames()) {
        const b = frame.locator('button[type=submit],input[type=submit]').filter({ visible: true });
        if ((await b.count().catch(() => 0)) === 1) {
          target = b.first();
          break;
        }
      }
    }
    if (!target) return { pressed: false, confirmed: false, why: 'No submit button found.' };
    const before = page.url();
    await target.scrollIntoViewIfNeeded().catch(() => {});
    await target.click({ timeout: 10_000 });
    log('submit pressed', before);
    // Up to 30 s for a confirmation: new text, a new address, or the form gone.
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      await page.waitForTimeout(1500);
      const check = await this.inspect().catch(() => null);
      if (check?.captcha) return { pressed: true, confirmed: false, why: 'A CAPTCHA appeared after Submit: complete it yourself.' };
      for (const frame of page.frames()) {
        const text = await frame.evaluate(() => document.body?.innerText?.slice(0, 6000) || '').catch(() => '');
        if (CONFIRMED.test(text)) return { pressed: true, confirmed: true, how: 'confirmation text', url: page.url() };
      }
      if (page.url() !== before && /thank|confirm|success|submitted/i.test(page.url()))
        return { pressed: true, confirmed: true, how: 'confirmation page', url: page.url() };
    }
    const errors = await page
      .locator('[aria-invalid=true], .error:visible, [role=alert]:visible')
      .allInnerTexts()
      .catch(() => []);
    return {
      pressed: true,
      confirmed: false,
      why: errors.length ? 'The form showed errors: ' + errors.join(' | ').slice(0, 300) : 'No confirmation seen within 30 s.',
    };
  }

  async close() {
    await this.context?.close().catch(() => {});
    this.context = null;
  }
}
