# Job Board Capture (personal Chrome extension)

Sends the job listings a careers page loads to this job board, for employers
whose sites block automated collection (Tesla) or that we haven't
wired a collector for yet. Generic: no per-company code. It recognizes job
lists by shape in the JSON the page fetches, plus schema.org `JobPosting`
data embedded in the page.

The extension can also fill the current application step on any job site
(Workday, Greenhouse, Lever, Ashby, iCIMS, Taleo, SuccessFactors, company
career sites, …) from your private profile, tagged resumes and saved answers,
sign you in or create the account with your one job-site login, and fill the
codes those sites email (see [Fill an application](#fill-an-application)). It
submits an application only with [Auto-apply](#auto-apply-126), and only one
you read and approved on the job board's Queue page.

**It only captures pages you open.** There is no background crawling by
design: the sites this exists for block automated traffic, and quietly
loading them from your browser on a timer would be exactly that. "Open my
boards" opens your saved list as ordinary tabs, like a bookmark folder.

## Install

One command puts it in `~/Downloads/job-board-extension` and copies that path
(Mac: `curl -fsSL https://job-two-xi.vercel.app/install-extension.sh | bash`,
Windows: `irm https://job-two-xi.vercel.app/install-extension.ps1 | iex`). Then:

1. `chrome://extensions` → turn on **Developer mode** (top right).
2. **Load unpacked** → paste the path (Mac: Cmd+Shift+G), or select this
   `extension/` folder.
3. The board's Autofill page opens by itself (1.32.0; from 1.32.1 on the board
   the command came from, named in `board.json`) and connects the
   extension if you're signed in there (from 1.32.2 any visit to the Autofill
   page connects a copy that has no key yet, on the main board or a local one); otherwise press **Connect this
   browser** on it, or **Connect to the job board** in the side panel. No key
   to copy. Then, in the side panel:
   - **Share job listings I browse**: on, so captured listings reach the board.
   - **My boards**: one careers URL per line, e.g.
     `https://www.tesla.com/careers/search/?country=US`
4. **Save**.

## Updates (1.24.1)

When the board ships a newer version, the extension says so three ways: a
Chrome notification (once per version; click it for the command), **NEW** on
its icon with the command in the popup, and a banner on the board's own pages
(`board-version.js` puts the installed version on `<html>` there, and only
there). The command is one line, `curl -fsSL <board>/update-extension.sh | bash`
on a Mac or `irm <board>/update-extension.ps1 | iex` in PowerShell; it copies
the new files over the folder Chrome loads, and the extension reloads itself.

A copy loaded from a git checkout (this `extension/` folder) is never
overwritten by the command: `git pull` updates it, and the next check (every
6 hours, or when the popup opens) reloads into the new files. Load only one
copy at a time: two copies both fill the page, and only the one with ID
`deleknoaeibijjmfngfobapnpbekhcel` can reach the Tailor bridge.

## Daily use

Click **Open my boards**, wait for the pages to load, close the tabs. The
badge on the icon shows how many jobs each page sent (red `!` = error; the
popup log says why). Rows land in the board under source `extension`, after
the same US / software / level / sponsorship / ITAR filters as every other
source.

## The job card and Tailor resume (1.23.0)

**What's on the page.** Every frame of an https page reports what it shows
(`job-page.js`): a job posting, an application form, both, or neither. It
also reports Greenhouse and other ATS forms embedded from another site. The
worker keeps this per tab (`page-state.js`), so the side panel is right
after a tab switch and after in-page navigation. It no longer reads the
tab's address, which it can't see without the "tabs" permission. A tab
opened from a posting (LinkedIn's Apply → the company's ATS) remembers that
posting. A page opened before the extension updated shows **Reload this
page**.

**Job card.** On a posting, the panel shows the job and an instant match
score: your portal resumes against it, from `POST /api/autofill/match`, which
needs migration 011. The description is read from the page by
`job-extract.js`. It tries, in order: JSON-LD, the site's own description
block, the ATS's public job API (application pages), the job board's copy,
and the page's most job-like text. You can also use selected text, or paste
the description.

**Tailor resume.** This runs your `tailor-resume` skill through Claude Code
on this Mac, in the background, using the bridge in `../bridge/` (a
native-messaging host; install it once with `zsh bridge/install.sh`). The
panel shows each step, then:
- keywords found, check results, interview chances and flags;
- the items that need your OK;
- Resume, Cover letter, Report and Folder buttons, plus **Review in Claude**.

The PDFs stay on this computer. The bridge serves only files whose checks
passed.

**Autofill with the tailored files.** The in-page panel lists "Tailored:
Company — Role" first, picked when it matches this company. It attaches
the tailored resume and, where the form has a slot, the cover letter: one
upload of each kind, the required one first. A cover-letter text box gets
**Insert cover letter**. Free-text questions get **Draft with Claude**: one
short read-only run drafts them from your master resume's facts and this
job. Each draft is shown first, and you insert it yourself. There are no
drafts for authorization, sponsorship, EEO, salary or consent questions.
Nothing is ever submitted.

**Your Resumes for Job folder.** Each application's checked
`form_answers.md` fills the questions it covers (why this company, a project
you're proud of, a hard problem, graduation), but only when your answer bank
has nothing for that question. These fields are marked "check it". After
you submit a form that Autofill attached a tailored resume to, the
confirmation page marks that application **Applied**. That runs
`tools/track.py`, then a commit of only that folder and `tracker.md`. The
panel's result card also has "I applied: mark it in my tracker". A
**Tailored, not applied yet** card lists the rest, soonest deadline first,
and opens each posting in one click.

**LinkedIn, Indeed, Glassdoor.** The job is recognized from the address
only. Its text is read only when you press Tailor or Read from page. It goes
only to the bridge on this Mac, never to the job board or the matcher.
Autofill doesn't run there.

## Tailored resumes on the job board (1.33.0)

Resumes tailored on the board (Tailor resume) are kept on the job board's
server, one per company. Nothing is copied to this computer and the board page
no longer hands a copy to the extension. The worker reads them with your
autofill connection: the list (`autofill:tailored`, from
`/api/autofill/tailored`) and one PDF by company key (`autofill:tailoredFile`,
from `/api/autofill/tailored/{companyKey}/file`). Autofill lists them as
"Tailored for Company · on the job board" and picks the one for the page's
company. Auto-apply attaches the company's own copy to a tailored queue item;
when there is none, the item stops as Needs you and another resume is never
put in its place. Ids are `local:<company key>`, as before. Preview opens the
same PDF.

## Fill an application

Autofill works by itself on every job application (1.22.0). On Workday,
Greenhouse, Lever and Ashby, including forms embedded in an employer's own site
(Stripe, for one, shows Greenhouse inside its careers page; the button then
sits just above the form), it is there as soon as the page loads. Anywhere
else (iCIMS, Taleo, SuccessFactors, Oracle, SmartRecruiters, Tesla, Amazon,
company-built career sites) it appears once the page holds what looks like an
application: see "Other sites" below. A small tab with an arrow sits on the
right edge; click it to open the Autofill panel, and › to tuck it back.
**Autofill this page** in the side panel opens it on a form the tab missed.

### Set up

1. On the board's **Autofill** page press **Connect this browser** (or
   **Connect to the job board** in the side panel, which opens that page).
   The page makes an autofill key and hands it to the extension through
   `board-version.js`; the worker checks it with the board before keeping it,
   and only the board's own top frame (the `portalUrl` origin) may hand one
   over. The key is never shown, and the one it replaced is turned off. The
   side panel then shows your email.
2. Another browser profile, or a board the page can't reach: **Paste a key
   instead** (side panel) with a key from **Make a key** on the Autofill page.
   If the panel says the board turned the connection off, connect again.
3. Optionally pick the **Resume** that breaks ties (the eye previews it).

The popup keeps only what filling needs: whether autofill is ready on the open
page, **Autofill this page**, and the resume. Sharing listings, the sites you
allowed and the owner's collection tools are behind the gear icon; Gmail
codes, the apply queue and the Workday login are managed on the job board.

The portal must be HTTPS (plain HTTP only on `localhost` / `127.0.0.1` for
development) and on a host listed in `host_permissions` (`*.vercel.app` and
loopback today; add a custom domain there if the portal moves).

### Use

1. On an application, click **Autofill** in the lower-right corner. Nothing is
   fetched or filled until you click. The resume picker puts the best match
   first: the portal ranks it when it supports `GET /api/autofill/resumes?title=`;
   otherwise resume tags are matched against the job title and page here, with
   your default breaking ties. Choose **Leave resume empty** to attach a file
   yourself.

   The list follows your Resumes page by itself (1.32.3): upload, rename,
   replace, delete or change the default there and an open Autofill panel and
   the side panel redraw at once (the board page tells the extension; changes
   made on another device show within 30 seconds). If the resume you picked
   was deleted, the best match for the job takes its place; a Fill always
   reads the current list first. Nothing to reconnect or reload.
2. Click **Fill this page** (Workday: **Fill this step**). The resume is
   attached first and the ATS's own resume parser gets a few seconds to
   settle; then the empty fields are filled. Afterwards every filled value is
   read back, and anything the form did not keep moves to **Needs you**.
   On a Lever form you already started, attach the resume yourself: Lever can
   parse a file back into the contact fields.
3. Review **Filled**, **Needs you** and **Skipped**. Filled sponsorship,
   work-authorization, visa and EEO answers are marked "check it". Required
   fields left empty get an orange outline.
4. On Workday, move to the next step yourself and click **Fill this step**
   again; the panel notices the new step and never carries a fill over.
5. Custom questions with no saved answer are listed under **Needs you**.
   After the site confirms submission, **Remember my answers for future
   applications** saves eligible answers you entered to your account. Switch
   it off to review answers before saving. AI drafts always need your review.
   You can edit or delete answers in Settings. The next form asking the
   same question fills it from your answer bank, in the same wording or another
   ("Why are you interested in this role?" also answers "…this position?"), as
   long as every number, negation, technology and employer named is the same.
   An answer saved "only for" a company is used only there.

Employer-specific widgets, conditional legal names and location searches
without an exact selection can still need manual entry.

**Reworded questions.** Autofill first checks your profile and saved answers
locally. For unresolved questions, the portal can match the prompt and its
available choices to existing facts. The matcher can return a saved value
or a listed option. Open-ended essays use a separate drafting step.
The local rules reduce each label to
concepts (need/require → need, sponsor/sponsorship → sponsor, U.S./United
States → us, moving/relocating → relocate), and a question counts as
sponsorship, work authorization, relocation, age, "how did you hear" or an EEO
question only when it names that subject and every other word is one the
subject allows. A negation, a second country, "assistance", "explain" or a
second question joined by "and" leaves it for you. Saved answers match the
same way: synonyms (compensation/pay → salary, background → experience),
whole phrases ("what draws you to" → why interested) and light stemming, while
numbers, negations, C++/C# and names must still agree exactly.

**Phone and country (1.24.0).** The profile's phone is read however it was
typed ("+1 (617) 555-0100", "6175550100", "+91 98765 43210"), with its country
code from **Country code**, else the number's own "+…", else your country (a
US state counts as the US), else +1 for a 10-digit number. Country pickers are
matched in every common spelling: "United States +1" (Greenhouse), "United
States of America (+1)" (Workday's Country Phone Code, typed into its search),
"USA", "US", a flag, a bare "+1", or an option whose value is "US" when two
options both read "+1"; Canada, "United States Minor Outlying Islands" and
other +1 countries never match. intl-tel-input flags are switched to your
country, and SmartRecruiters' fields (inside web components) are filled too.
Next to its own country picker a phone gets the national number; a plain
phone field gets the number as you typed it (with "+code" outside the US, or
when its label asks for the country code), and a field too short or with a
pattern gets the digits it accepts. A country the page chose for you that
isn't yours is listed under **Needs you**, never changed. Long country lists
that show only a few options are narrowed by typing the country's name.

When something on a page fails, that one field moves to **Needs you** and the
rest still fill; the panel says what to do ("Reload this page…") instead of
showing a script error.

**Working in the office.** Yes/no questions like "Are you willing to work
in-office 5 days a week?" or "Are you open to a hybrid schedule (3 days
on-site)?" are answered from the profile: full-time ones from "Willing to work
in the office full-time", hybrid ones from "Open to working on-site or hybrid"
(No if you chose remote only). Anything your answers don't settle, or a question
that also asks about relocation, travel, pay or eligibility, stays for you.

**AI drafts (1.25.0).** After a Fill, open questions that are still empty
("Why do you want to work here?", "Describe a project you're proud of", "What
interests you about this role?") are drafted by AI (the portal asks Groq's
Qwen first, then Google Gemini) and typed in, listed first under **AI drafts**
with "AI draft, read before submitting", or "AI draft: Check the number …" when
a draft names a figure your resume and story don't. Drafts also use **Your
story** from the portal's Profile page (your plans, voice and true stories;
the extension never receives it). A box the page re-rendered since the fill is
found again by its question before the draft is typed.
- One request per form: the portal (`POST /api/autofill/draft`, its own
  server key; the extension never holds one) sends Gemini the job (the board's
  copy when it knows the page's address, else the posting read from the page
  or its ATS's public API), the resume picked in the panel with contact details
  removed, your education, experience and skills, and up to five related saved
  answers. Never your name, contact details, address, links, work
  authorization, EEO answers or preferences.
- Only free-text questions: a text area, or a one-line box that asks
  something open. Never work authorization, sponsorship, citizenship, EEO, pay,
  dates, relocation, "how did you hear", years of experience, degree yes/no,
  yes/no questions about you, contact details, certifications or "anything
  else" (`draftCandidates` in `autofill-fields.js`; the portal refuses the same
  questions itself). Cover letters have their own request, below.
- **Cover letters** (`POST /api/autofill/cover`): when the form has a place for
  one, the board writes it for this job from the resume going with it, once per
  job and resume. It's typed into the form's text box, one the upload opens
  ("Enter manually") included; an upload that takes only a file gets the PDF.
  Your own letter goes first: one you typed for this job on the Queue page, or
  saved for this company. One saved for any company is never used, and a
  short reply ("yes") isn't a letter: the AI writes it. With no
  letter (AI busy, or turned off) a required one is left to you, with the
  reason. "New AI answers" on the Queue page has another one written.
- The portal asks the best Gemini model that answers: Pro first, then Flash,
  then Flash-Lite (`GEMINI_MODELS`), skipping for a few minutes a model that
  just ran out of quota or was too slow. The extension retries a busy or slow
  batch once by itself.
- For "why us" questions the portal first looks the company up: its own
  careers board's description (Rippling, Greenhouse, Lever, Ashby and other
  known boards), else a Google Search grounded Gemini call (needs a paid
  Gemini key; only the company's name, careers site and job title are sent).
- On company-built and Rippling forms, a question with no label is read from
  the text just above its box, and a date in three boxes (MM / DD / YYYY)
  takes its question from above and fills each part from your profile.
- If the page empties an AI draft right after it's typed, it's typed again
  once; Redraft never leaves a box empty.
- The portal drops a draft that names a number your resume and the job don't,
  claims something about you they don't say ("had never used", "from
  scratch", "quickly mastered"…), carries contact details or a link, or a
  placeholder like `[Company]`, and cuts each one to fit its box.
- The drafts are typed in when they arrive (a few seconds), only into boxes
  still empty and not being typed in, and only if the page, the step and the
  panel are where they were. **Redraft** asks again for one question and swaps
  the text only while it's still the AI's; once you edit it, it's yours.
- With a tailored application picked, Draft with Claude (above) is used
  instead. A Fill never submits. After you submit, drafted answers are
  offered for saving "only for" that company.
- Off with **Match questions and draft answers with AI** in Settings. The portal caps
  drafts per person per day (`DRAFTS_PER_USER_PER_DAY`, default 40) and for
  everyone (`DRAFTS_PER_DAY`, default 200, kept under the key's own Gemini
  limit).

### Auto-apply (1.26, any site since 1.27)

Any job link but LinkedIn, Indeed, Glassdoor, ZipRecruiter and Monster.
Precisely on Workday, Oracle, Greenhouse, Lever, Ashby, Workable, Rippling,
Recruitee, Pinpoint, Gem and SmartRecruiters (`apply-flows.js`); carefully
anywhere else: it presses only a button that plainly says Next or Continue,
stops at the page whose only way on is a submit-type button, and leaves the
job to you (Needs you) whenever it isn't sure.

When a site asks you to sign in, it signs in with your job-site email and
password (Autofill page); with no account there yet it creates one with the
same login (accepting that site's account terms, which the summary lists),
and an emailed code or verification link is read from Gmail. Off with **Let
auto-apply sign in and create accounts** in Settings. It never signs in with
Google or LinkedIn and never solves a CAPTCHA. Multi-step forms are walked
step by step, up to the last step, which waits for your approval; a step that
won't go on without an agreement gets it ticked (nothing is sent) and listed.

1. Press **Auto-apply** on a job (the board's job pane, a queued job on the
   Queue page, or a Greenhouse, Lever or Ashby link pasted there, even one
   that isn't on the board) and pick the resume to attach (or "Best match for
   this job").
   The job shows as **Pending**.
2. The extension opens the application in a background window of this
   browser and fills it like **Fill this page** (AI drafts included, the
   portal's best-matching resume attached). Agreements ("I certify…", "I
   acknowledge the privacy notice") are left unticked. The window closes and
   the job shows as **Approval needed**, with everything that was filled:
   AI-written answers first, then the rest, then the agreements.
   The window never takes over yours: it opens unfocused, and a search box
   that lists nothing while it's hidden comes back to you as a question.
   Tick **Open auto-apply windows in front** in Settings to have it open in
   front and come forward for those boxes instead.
3. Read it on the Queue page, change any answer with **Edit answers** (the
   AI's included), tick "I read all of it", and press **Submit**. Your
   changes go into the approved application itself.
4. The extension opens the application again, fills it, types your approved
   answers (your changes included), and checks every field holds what you
   approved. Then it ticks the
   required agreements the summary listed, presses the form's Submit button,
   and waits for the site's confirmation: **Submitted**.

It stops and leaves the job to you (**Needs you**, with the reason) when a
required question has no answer in your profile or saved answers (answer it
right there on the Queue page and press **Save and fill again**: the answer
is kept with that job and typed in by the next fill), the form
changed since you approved it, the page shows an "I'm not a robot" check or
an error, or no confirmation appears; after Submit, the window stays open
(with a notification) so you can finish there. It never solves a CAPTCHA,
signs in or creates an account, and the job board refuses a submission you
didn't approve. One job at a time; at most 20 auto-apply starts a day.

**Edit answers** on the approval page turns every answer into a box (or the
form's own menu): change what you like and press **Save … and fill again**;
the application is filled again with your answers in place of what it
chose, and comes back for your approval.

Filling a job again (Retry, Save and fill again, Fill again) keeps the AI
answers from its last fill and asks the AI only about questions without
one; **New AI answers** asks it again for all of them. "Resume: … · Change"
on the Queue page picks another resume and fills the job again with it.

**Open and fill** on the Queue page opens a job's application in a new tab
beside it, filled the same way (with your Queue-page answers); you check it,
tick the agreements, submit it yourself and mark it "I applied".

The extension asks the job board for work right after its Queue or board
page says there is some, in the apply agent's own browser right after the
agent says the board has auto-apply jobs waiting, and otherwise every 5
minutes (for a job approved on your phone). Off with **Run auto-apply in
this browser** in Settings.

### Other sites (iCIMS, Taleo, SuccessFactors, Tesla, Amazon, company-built forms)

The tab shows up by itself once the page holds an application: a resume
upload, a work-authorization or EEO question, or your name and email together
with something only a job application has (job words in the address, title or
heading, a known application system's host, or LinkedIn, GitHub, salary,
education or work-history fields). A checkout or newsletter form with a name
and an email gets no tab. Until then the script only counts form controls
every 1.5 s at most, and shows nothing. Single-page sites that build the form
after you press Apply are noticed when it appears.

Pick the resume, click **Fill this page**, and review, exactly as above. If the
tab doesn't appear on an application, click **Autofill this page** in the side
panel. On a page opened before the 1.22.0 update, reload it (or the side panel
falls back to asking Chrome for that site, as before).

On these forms the extension finds the application form by itself (the form
with the most fields, preferring one with a resume upload) and ignores
newsletter, search and sign-in forms and the page header and footer. Fields
are matched by their label, then the `autocomplete` hint, then the placeholder.
Labels are read past wording around the field name ("Please enter your first
name", "What is your phone number?", "Mobile phone (include country code)",
"LinkedIn profile URL"), but never for someone else's details (a referrer, a
reference, an emergency contact, a previous employer) or a second value
("if different than above", "alternate email"). States and the US are matched
in either spelling (MA ↔ Massachusetts, United States ↔ USA), and a plain Yes
or No picks the one option that only restates it ("Yes, I am authorized to
work in the US"), never one that qualifies it ("Yes, but only for 12 months").
The same safety rules apply. Company-built forms vary a lot, so expect more
under **Needs you** than on the four ATSs, especially custom dropdowns and
multi-step flows (fill each step after it appears).

Autofill is not loaded on Gmail, Google Docs/Drive/Calendar, Google Search,
YouTube, GitHub, LinkedIn, Indeed, Glassdoor and `*.vercel.app` (the job board
itself).

### Education and jobs

School, degree, field of study, GPA and dates come from your profile's
education and experience only: the entry in progress or that ended last
answers questions like "School" or "Graduation date", and "Highest level of
education" uses your highest degree. Degree options are matched by level
(B.S. → "Bachelor's Degree"), schools and majors only by the same name. Month
and year boxes, MM/YYYY fields and month inputs are filled in their own format;
day pickers only if your profile date has a day. Nothing in the profile means
the field is left for you.

### Workday sign-in (Workday accounts)

Set one **Workday email and password** on the job board (Autofill page →
Workday accounts; stored encrypted on the server, never shown back). The
worker reads them with the autofill token (`GET /api/autofill/workday-login`)
only for the top frame of a Workday page; nothing is kept in the browser
(1.21.0 deletes the password older versions kept in the popup). On a Workday
sign-in page the extension chooses "Sign in with email", fills that email (or
your profile email if none is set) and the password, and presses Sign In
once you've interacted with the page. If that fails it offers Create account
or Forgot password and stops trying until you change the password on the job board. On
**Create Account** it fills email and both password boxes, ticks "I agree" and
presses Create Account; Workday's "verify your email" link is then opened from
Gmail (Alerts & Connectors). With a CAPTCHA on the form it fills the boxes and
leaves the rest to you.

### Sign-in and sign-up on other job sites

The same job-site email and password (the "Workday accounts" login above) also
signs in and creates accounts elsewhere (`autofill-account.js`, top frame
only):

- **Known application systems** (iCIMS, Taleo, SuccessFactors, Oracle,
  SmartRecruiters, Jobvite, Workable, Phenom, Avature, Eightfold, UKG, ADP,
  Dayforce and others listed in `application-pages.js`): on a sign-in form the
  email and password are filled and **Sign in** is pressed once, after you've
  interacted with the page; a failed sign-in stops automatic attempts there
  until the password changes. On a create-account form (two password boxes,
  or "create account" / "register" wording) the email, both passwords and your
  first and last name are filled, and a notice offers **Create account**,
  which presses the site's button when you click it.
- **Any other job site** (a company's own career site): a notice asks first;
  nothing is filled until you press **Fill** on it.
- It never ticks a terms or privacy box (a required one is outlined for you),
  never touches a CAPTCHA, never fills a field you already typed in, and asks
  the worker for the password at most 3 times per site per 10 minutes.

### Codes from Gmail

**Connect Gmail** on the job board, in Alerts & Connectors (read-only,
Google's consent screen; authorization-code flow with PKCE and OpenID Connect,
run by the server). The extension then fills the security / verification codes
job sites email at sign-up or mid-application, on any job site (1.22.0:
Workday, Greenhouse, iCIMS, Taleo, SuccessFactors, company career sites, …),
and opens a site's "verify your email" link. It finds a code box by its label,
`autocomplete="one-time-code"`, one box per digit (4–8 side by side), or a
single short box under "Enter the 6-digit code we sent you". It asks Gmail at
once, then every 1.5 s for 45 s and every 4 s after that, for up to 3 minutes,
and the portal stops at the first fitting email, so a code usually fills within
seconds of arriving. Only on job pages (a known application system, or an
address or title about jobs).

The worker asks the portal (`POST /api/autofill/gmail/code`, `/verify-link`,
with the autofill token); the portal reads only mail from that site from the
last 15 minutes and answers one code or one link. Up to five Gmail accounts can
be connected: the portal reads each of them by the same rules and answers the
newest fitting email from any of them, so the extension asks the same way
whichever inbox the code went to. Which mail counts:

- Workday: `<company>@myworkday.com`, or any other Workday address
  (`myworkday.com`, `workday.com`) when the mail links to this company's own
  Workday site; Greenhouse: its senders, naming this
  company.
- Any other site (`site: "other"`): only mail sent from the page's own
  application system (`icims.com` for an iCIMS page, …), naming the company
  when the page shows one, or from the employer's own domain on a
  company-hosted page (`tesla.com` for `www.tesla.com/careers`). Free mail
  domains never count. So a code from your bank, or from another site, can't
  land in a job site's form.
- Verify links must be https, on the page's own system or domain, with a
  verify / activate / confirm path, and never an unsubscribe, opt-out,
  preferences, withdraw, decline, delete, remove or cancel link.

The extension holds no Google token and needs no `identity` permission
(removed in 1.20.0). It still checks the answer: a code must have the shape the
page asked for, a link must pass the rules above. Never presses submit. The
portal needs `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` (see HANDOFF.md).

### Safety rules (enforced in code and covered by tests)

- **Never submits or navigates.** It never clicks a submit button, an implicit
  submit (a `<button>` in a form without `type="button"`), a link, or any
  control labelled Submit, Apply, Next, Continue, Review, Save, Back, Finish,
  Send, Sign in, Register, Create account, Remove or Delete, even when one is
  rendered as a dropdown option. The exceptions are sign-in pages: Workday's
  own sign-in panel (`autofill-login.js`, below) may press **Sign in with
  email** and **Sign In**, and on the create-account form tick Workday's own
  **I agree** and press **Create Account** once; on other known application
  systems `autofill-account.js` may press **Sign in** once. Both only after
  you've interacted with the page, never with a CAPTCHA on the form, never
  again after a failure until the password changes. Elsewhere, Create account
  is pressed only when you click it on the notice.
- **Never touches CAPTCHAs** (reCAPTCHA, hCaptcha, Turnstile) and never ticks
  a checkbox: consent, acknowledgement, privacy, attestation, signature,
  background-check and "share my data" controls are always left to you.
- **Only on your click**, and only into empty, visible, enabled fields. A
  value already on the form, typed by you or by the ATS, is never replaced.
  Password fields, and any form containing one, are never filled by the form
  filler; only the sign-in modules (`autofill-login.js` on Workday,
  `autofill-account.js` elsewhere) fill your job-site password there.
  Bot-trap (honeypot) fields are never filled.
- **No guessing on immigration questions.** Sponsorship is filled only from
  your explicit "need sponsorship now" / "in the future" answers, matched to
  the question's timeframe ("now or in the future" needs both known unless one
  is Yes). "Are you legally authorized to work in the US?" uses only your
  explicit work-authorization answer, never citizenship or visa status. A
  blank (unknown) profile answer is never read as No. Negated, combined
  ("…and Canada", "without sponsorship"), non-US or otherwise ambiguous
  wording is always left blank, even with a saved answer.
- Qualification checks ("7+ years of…"), self-ratings, puzzles and essays fill
  only from a saved answer to the same question. EEO questions fill only from
  your explicit choices (including "decline").
- **Data goes only to your portal.** The service worker calls
  `<portal>/api/autofill/*` with `Authorization: Bearer <token>`, without
  cookies and refusing redirects. Employer pages never see the token, and an
  ATS tab can request profile data but cannot change the connection.

## The apply agent (1.26.0, accounts 1.27.0)

`agent/` is an MCP server for Claude Code that works your apply queue (see `agent/README.md`). It runs its own Chromium window with this extension loaded. To fill a form it calls `agentFill` in the extension's worker (`agent-bridge.js`), which runs the same Fill as the panel's button in the frame holding the form. It answers with every field: the group (Filled, Needs you, Skipped, AI drafts), the reason, the value, and whether the field is required. The agent asks for no AI drafts unless told to.

Only a program that already controls the browser can call these worker functions. They aren't message handlers, so no web page, content script or other extension can reach them. The extension itself still never presses submit. Under its own rules, the agent may press Submit on a full match, and leaves everything else to you.

**Job-site accounts (1.27.0).** `agentAccounts({hosts, minutes})` approves a few application hosts for a while (at most 2 hours), in session storage. A content script can only ask whether its own top page is approved (`autofill:agentAccounts`), and only over https. On an approved page the sign-in helpers act without a click: `autofill-login.js` (Workday) and `autofill-account.js` (everything else, including email-first logins like iCIMS) sign in once with the saved job-site login; when that fails they create the account once, ticking only the boxes the sign-up form requires, and when that fails they sign in once more. The ledger's limits still hold (3 grants per company per 10 minutes, none after a failure until the password changes). Emailed codes are filled from Gmail as before. `agentProbe` says which frame holds the form and which step a multi-page form is on.

## What listing capture sees

- Activates only on URLs whose path contains `career`, `jobs` or `job/`, and on
  the job-system hosts (Workday, Ashby, Greenhouse, Lever, Workable,
  SmartRecruiters, Avature, Eightfold, Oracle, Taleo, SuccessFactors, iCIMS and
  others — see `manifest.json`). Nothing else you browse is inspected.
- Reads responses; never sends requests to the careers site itself.
- Jobs without a location are dropped, since the server would otherwise keep
  them as "maybe US".
- Sites that render jobs as plain HTML with no JSON or JSON-LD (Greenhouse's
  hosted boards, SmartRecruiters) give 0 rows. Those are covered by the
  server-side collectors anyway.

Verified on 2026-10-31 against Workday (NVIDIA), Eightfold, Workable, Amazon,
Ashby (813 rows from one page load), Oracle Candidate Experience (American
Express, Nokia, AutoZone, Navy Federal), Phenom (Chewy, Cigna, Truist, Fiserv
and 11 more) and Jibe (Rivian). Most of those boards now run server-side, in
GitHub Actions with the computer off (2026-11-23): the Phenom sites through
their Workday boards, AmEx, Nokia and Navy Federal through `oracle_hcm`, Rivian
through the Jibe collector. On 2026-12-04 Wayfair, Yelp and Corning moved to
the `jsonld` collector and AutoZone to `oracle_hcm` with keyword searches. The
starter list in `background.js` keeps only what a server can't read: Tesla.
Updating to 1.23.1 removes the moved starter boards from an install's saved
list (`RETIRED_BOARDS`); boards added by hand stay.
**Tesla is untested**, because it blocks every
automated client, including the one used for these tests. If the badge shows
nothing on Tesla, the response shape needs a small adapter in `extract.js`.

Not yet supported: SAP
SuccessFactors and Taleo boards (plain HTML), IBM.

## Permissions and where it runs

The manifest matches every page, but a gate in `hook.js` / `content.js`
switches the scripts off immediately unless the host looks like a careers
site (`careers.`, `jobs.`, a known ATS) or the path mentions careers, jobs,
search results or openings. Chrome's match patterns can't express "host
starts with careers.", which is why this isn't done in the manifest.

The page reporter (`application-pages.js`, `job-extract.js`, `job-page.js`)
runs at document idle in every frame of every https page, including
LinkedIn, Indeed and Glassdoor, where it uses only the address until you
click. It sends only a short summary of the page to this extension's
worker. `nativeMessaging` (1.23.0) lets the worker talk to the tailoring
bridge on this Mac (`com.jobboard.bridge`, installed by `bridge/install.sh`).
Without the bridge, the Tailor card shows the install command.
`notifications` (1.24.1) shows the one-time "new version" notice.
`board-version.js` runs at document start on the board's own address (and
localhost) only, to tell the board which version is installed.

Autofill's isolated scripts (`application-pages.js`, `autofill-fields.js`,
`autofill-adapters.js`, `autofill.js`) and the code filler
(`autofill-codes.js`) run at document idle on every https page (1.22.0),
in all frames so embedded forms work; the sign-in module
(`autofill-account.js`) runs in the top frame of every https page but
Workday's (`autofill-login.js` has those). This needs no new permission: the
listing-capture scripts already match every page. Each script stays idle unless
the page is a job application, a job site's sign-in form or a code box. It has
no page-world script. The worker answers profile requests from any https tab,
never from plain http or another extension; the profile reaches the page only
after you click. Pages opened before an update, and the excluded sites, still
use the older route: `activeTab` and `scripting`, plus an optional host
permission that Chrome asks for one site at a time when you click **Autofill
this page**.

**Capture protections.** Listing capture must never pick up an applicant's own
data, so `application-pages.js` (and a copy of the same rules in `hook.js`,
which runs in the page world) marks private pages: any `/apply`,
`/application(s)`, `userHome`, `candidateHome`, `login` or `signin` path, every
Workday job, candidate or registration page, and on Greenhouse, Lever and Ashby
every page below the board itself (job pages embed the form). Then:

- `hook.js` never wraps `fetch` / `XMLHttpRequest` on a private page. On an ATS
  board page it forwards only that ATS's public listing endpoints (Workday
  `…/wday/cxs/…/jobs`, Ashby `ApiJobBoard*`, Lever `/v0/postings/…`, Greenhouse
  `/v1/boards/…/jobs`), and drops a response if the page moved to a private
  route while it was in flight.
- `content.js` does not start on a private page and re-checks the URL before
  sending. Without a collect token it makes no link-probe or description
  requests and forwards nothing.
- The worker ignores captured rows whose tab or page URL is private.

## LinkedIn, Indeed, Glassdoor

Off by default ("Capture LinkedIn / Indeed / Glassdoor pages I browse" in the
popup). Their terms ban automated collection and they restrict accounts for
it, so even when enabled the extension only reads job lists on pages you open
yourself: they can't be scheduled boards, and they never get link probes or
description requests.

## Scheduled run

Every 3 hours (configurable), or on the first check after the computer wakes
if a run was missed, the extension opens "My boards" in a background window —
one tab every 4 s, max 25. Each tab closes itself a few seconds after its jobs
are sent, and a 3-minute alarm closes anything left. For new jobs that will
plausibly be kept it also fetches the job's own page (≤ 25 per board per run,
1.2 s apart, 10 s timeout, never the same job twice) so the board can tag
years of experience and ITAR/clearance wording.
Chrome has to be running for this; on a Mac, add Chrome to System Settings →
General → Login Items so it starts with the machine.

## Workday employers (site owner)

The extension no longer collects Workday employers (removed in 1.21.2). The
server reads them from GitHub Actions again: Workday's Cloudflare refused
Node's `fetch`, not the server, and `src/collectors/http.js` now sends Workday
requests through Node's `https` module. The hand-configured employers run with
every collect; the ~1,250 found by `scripts/discover-workday.js` run twice a
day (`workday-wide.yml`), and that list is refreshed monthly
(`discover-workday.yml`). Updating removes the old Workday settings and alarm.

Listings shared while browsing a Workday careers page still go through
`/api/capture/jobs` and are stored as source `workday`.

## Privacy

The collect token and portal settings live in `chrome.storage.local`. The
autofill bearer token is separate and bound to the configured portal origin
in extension-owned IndexedDB. **Disconnect** clears that credential and the
profile cache. Revoke the token in the portal to disable it on other devices.

The worker fetches the profile and resume and posts selected answers to
`/api/autofill/*` on your portal, over HTTPS (or HTTP on loopback for local
testing). Authenticated requests reject redirects. The worker reuses a profile
in `chrome.storage.session` for up to ten minutes. Resume bytes stay in memory.
Opening the panel retrieves the profile. Clicking **Fill** places selected data
in the employer's form, where the ATS can process it, including uploading or
parsing the attached file before submission. Autofill has no analytics endpoint.

AI drafts send the open questions, the page's address, title and company, and
the posting's text to your portal (`/api/autofill/draft`); the portal, not the
extension, calls Google Gemini with them and your resume's text (contact
details removed). The extension holds no AI key. Off with **Draft open
questions with AI** in Settings.

## Verify locally

Run `npm ci` and `npm test` with Node 22. The linkedom fixtures exercise all
four adapters offline; `test/extension-autofill-api.test.js` checks the worker
against the `/api/autofill` contract, and `test/extension-capture-guard.test.js`
checks the capture protections. With the scraper's Playwright Chromium
installed, `node test/extension-autofill-live.cjs --live` (set
`PLAYWRIGHT_PACKAGE` to use another Playwright install) loads this folder
unpacked in a temporary headless profile and connects it to a loopback stub.
It uses public Greenhouse, Lever and Ashby postings plus a Workday fixture,
blocks page requests during fill, and checks the final form values, that no
submit event fired, and the answer-bank request. It never submits. Public
postings may close or change their questions.
