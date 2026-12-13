import { Link } from '../router.jsx';

export default function Privacy() {
  return (
    <article className="card prose">
      <h2>Privacy</h2>
      <p>
        The job list is public and needs no account. An account is only for autofill: keeping your resumes, the details
        application forms ask for, and your saved answers, so the browser extension can fill forms for you.
      </p>
      <h3>What is stored</h3>
      <ul>
        <li>From Google sign-in: your name, email address and profile picture. Nothing else from your Google account.</li>
        <li>Your resume files, in a private storage bucket. They are only ever sent back to you.</li>
        <li>
          Your profile (including work authorization and the optional self-identification answers), what was read from
          your resumes, and your saved answers. These are encrypted before they reach the database.
        </li>
        <li>Resume titles, tags and file names, extension token names, and when things were created or last used.</li>
        <li>
          A short log of security events (sign-in, sign-out, token created or revoked, export, deletion) with no personal
          details, kept 90 days.
        </li>
      </ul>
      <h3>What isn't done with it</h3>
      <ul>
        <li>
          It isn't sold or shared. Resumes are read by rules running on this server. The only AI services that ever see
          any of it are Groq, Google Gemini and Cloudflare Workers AI, and only for AI drafts, AI resume match, resume
          tailoring and Siri &amp; voice (below), which you can turn off or never start.
        </li>
        <li>
          The extension sends your data only to this site, never to employers' sites except into the form you asked it to
          fill. It submits an application only with Auto-apply (below), and only one you approved on the Queue page; the
          optional apply agent below may submit one under its rules.
        </li>
        <li>No ads and no third-party trackers.</li>
      </ul>
      <h3>Optional features in the extension and editor</h3>
      <ul>
        <li>
          <strong>AI drafts (Groq, then Google Gemini).</strong> When you fill an application, open questions such as "Why do you
          want to work here?" are drafted for you to read and edit. This site sends Groq's API (an open model, Qwen) and,
          if Groq can't answer, Google's Gemini API, from its own server, the job (company, title and description),
          those questions, the text of the resume you picked with your email, phone, links, address and name removed,
          the education, experience and skills in your profile, up to five of your saved answers about the same
          questions, and the parts of "Your story" on your Profile page that fit (also with contact details removed).
          "Your story" is stored encrypted, only the drafting server reads it, and the extension never gets it. Never your work authorization, sponsorship,
          self-identification (EEO) answers, contact details or preferences, and questions about those are never sent
          or drafted. For "why us" questions this site also looks the company up: it reads the company's public careers page on a known job board, and if that says nothing, asks Gemini to search the web. Only the company's name, its careers site and the job title go into that search, never anything about you. Yes/No and dropdown questions no rule answers (like "Do you have relatives at this company?") go too, with their options, along with your work preferences (relocation, work mode) and the city you live in, so the AI can pick the option your profile supports; never questions about work authorization, sponsorship, self-identification, pay or terms. Drafts aren't stored here unless you save them as answers. While this site uses Gemini's free
          tier, Google's terms let it use what is sent to improve its products, and people at Google may review it;
          check Groq's own terms for how it handles requests. Turn this off with "Draft open questions with AI" in the
          extension's settings, and delete "Your story" any time by emptying it on Profile.
        </li>
        <li>
          <strong>Reused answers (Groq, then Google Gemini).</strong> When a fill leaves questions open, this site sends
          those questions (with their choices) and your saved answers that share words with them to Groq and, if Groq
          can't answer, Gemini, which only says which of your saved answers asks the same thing, or which choice means
          your answer. Your own answer is then typed, marked "From your answer to …" for you to check. This includes
          questions only you can answer, such as sponsorship, and your answers to them, and what your profile says:
          your work authorization (whether you're authorized to work in the US, need sponsorship now or later, your
          visa status and any security clearance), earliest start date, how you heard about jobs, relocation, work
          mode, in-office and travel preferences, notice period, salary expectation, age (18 or over), driver's
          license, languages, certifications, the city, state and country you live in, and your degrees, so a site's own
          wording of those questions is answered from your profile instead of being asked again. Never your
          self-identification answers, contact details or street address. "Have you been employed by …?" is
          answered from the work history in your profile without any AI. Turn the AI part off with "Draft open questions
          with AI" in the extension's settings.
        </li>
        <li>
          <strong>Stuck-page helper (Google Gemini).</strong> When the apply agent on your computer is stuck on a page of
          an application, it sends this site a screenshot of that page (which can show your name, email, address and
          answers) with the page's fields and buttons, and this site sends it to Google's Gemini API, a Gemini Live
          model first. Gemini names one step; the screenshot isn't stored here. While this site uses Gemini's free tier,
          Google's terms let it use what is sent to improve its products. Turn it off with <code>"assist": false</code> in
          the agent's config.json.
        </li>
        <li>
          <strong>AI resume match (Cloudflare Workers AI, Google Gemini, Groq).</strong> When you look at a job's match, this
          site sends Cloudflare's Workers AI (or, if this site isn't set up with Cloudflare, Google's Gemini API), from its
          own server, the job (title and description) and the text of your resumes with your email, phone, links, address
          and name removed, to turn each into an embedding (a list of numbers that stands for what the text is about) and
          score how close they are in meaning. A job's embedding is stored with the job; your resume's is
          stored encrypted with the resume and deleted when the resume changes or is deleted. Jobs that fit on Resumes
          compares that embedding with the jobs' in this site's database; nothing else is sent for it. The AI review also
          sends the job and your best three resumes (redacted the same way) to Google's Gemini API to judge how well each
          fits; if Gemini is busy or can't answer, the same goes to Groq's API, and if Groq can't either, to Cloudflare's
          Workers AI (an open model, Llama). The review is stored encrypted for that job until a resume changes, the job is
          gone or you delete your account. The review's Gemini use has the same free-tier terms as AI drafts. Turn it off with "Match my resumes to jobs with AI" on your
          Profile; the match then uses only this site's rules.
        </li>
        <li>
          <strong>Resume tailoring (Groq, then Google Gemini).</strong> Only when you press Tailor (or set the apply agent to
          tailor), this site sends Groq's API (GPT-OSS 120B, a model this site uses for tailoring only) and, if Groq can't
          answer, Google's Gemini API: the job, its keywords, your role titles at that company, your resume's bullet and
          skills text and, in Aggressive mode, the names of skills in your other materials. Never your name or contact
          details. Aggressive also reads the company's public GitHub organization and the public repositories of people who
          list themselves as its members, to see which technologies it uses; only how often each technology appears is
          kept, never a person's name or account. The tailored resume is compiled in your browser and, when you save it,
          kept only on your computer: in a folder you pick (or your browser's own storage), with a copy in the Job Board
          extension so Autofill can attach it. This site's server never stores it. Tailored resumes saved on the server
          before this change can be moved to your computer, which deletes them from the server, on the Resumes page.
        </li>
        <li>
          <strong>Siri &amp; voice (Groq).</strong> Only when you talk to the board through the Siri shortcut or the
          "Try it here" box, this site sends Groq's API (an open model this site uses for voice only), from its own
          server, what you said and the titles, companies and places of the jobs just read out to you, so it can tell
          what you meant. A question about a job ("does number 2 sponsor visas?") also sends that job's posting. Never
          your profile, resumes, saved answers or contact details. If Groq can't answer, this site's own rules read what
          you said instead. What you say isn't kept, except your answers to the apply agent's questions, which go into
          your saved answers as they do from Telegram. Check Groq's own terms for how it handles requests.
        </li>
        <li>
          <strong>Alexa (Amazon).</strong> Only if you make and link the Job Board skill: Amazon turns what you say to
          Alexa into text and sends it to this site, which answers the same way as for Siri (Groq included, above).
          Amazon sees what you say and the answers read back, under Amazon's own terms. Linking keeps, on this site,
          only ids, hashes and times: the Alexa token shows in Settings, and unlinking (on the Alexa page or by
          revoking that token) ends it. To tell what "today" means, this site asks Amazon for your Alexa device's time
          zone (not its location).
        </li>
        <li>
          <strong>Auto-apply.</strong> When you press Auto-apply, the extension in your
          browser opens the application in a background window and fills it like Fill this page (AI drafts included).
          What it filled is stored here encrypted, as a summary for you to read on the Queue page, and deleted 30 days after
          the job is finished (or with your account). Only when you press Submit there does your browser send the
          application, exactly as you read it, ticking only the required agreements the summary listed. If the form changed,
          asks for a CAPTCHA or shows an error, it stops and leaves it to you. When a site asks you to sign in, it uses your
          job-site email and password (below) and, with no account there yet, creates one with them, accepting that site's
          account terms (listed in the summary); codes the site emails are read from Gmail. Never with Google or LinkedIn. Turn
          that off with "Let auto-apply sign in and create accounts", or all of it with "Run auto-apply in this browser", in the
          extension's settings.
        </li>
        <li>
          <strong>AI resume scores (Groq, then Google Gemini).</strong> When you open a job on the board, the job (title,
          company and description) and the text of each of your resumes, with your email, phone, links, address and name
          removed, are sent in one request to score each resume against the job. The scores and what the AI said about them
          are stored encrypted, shown only to you, and deleted after 30 days; a job is scored again only when your resumes
          change or you press Score again.
        </li>
        <li>
          <strong>Workday login.</strong> If you set a Workday email and password on the Autofill page, they're stored
          encrypted on this site and sent only to your connected extension, which uses them on Workday sign-in and
          create-account pages. This site's pages never show the password again; Remove (or deleting your account)
          deletes it.
        </li>
        <li>
          <strong>Codes from Gmail.</strong> If you connect Gmail in Alerts & Connectors, Google's own consent screen
          asks you to allow read-only Gmail access. You can connect up to five Gmail accounts, one consent each. This
          site then keeps each permission (a Google refresh token, encrypted) so the extension can ask for the security
          code or Workday verification link a job site just emailed you. Every connected account is read the same way:
          only mail from Workday and Greenhouse received in the last 15 minutes is looked at, and only the code or link
          is used; no email is stored or sent anywhere else. Disconnecting an account (or deleting your account) revokes
          that permission at Google and deletes it here. You can also remove it any time from your Google account's
          third-party access page.
        </li>
        <li>
          <strong>Apply agent (Auto-apply).</strong> If you set it up, it runs on your own computer with an agent
          token: as a background program that needs no AI, and optionally in Claude Code. It (and Muse, below) works
          only the jobs Auto-apply in your browser can't: those on Greenhouse, Lever, Ashby and the other systems
          Auto-apply is ready for are never given to it. Through that token this site gives it your apply queue, each job's match scores and description, and the text of the resume that best
          matches the job. In Claude Code these go to Claude as part of your conversation, under Anthropic's terms. The
          token can't read your profile, answers or resume files. The agent fills forms with the extension in its own
          browser window. If you turn on job-site accounts, the extension signs in or creates the account with your
          job-site login; the agent itself never sees the password. Everything it fills (every field and its value)
          is stored encrypted on the queue item for you to read on the Queue page, and it sends an application only
          after you approve it there, exactly as approved. The questions it couldn't answer (the form's labels, not
          your answers) are stored encrypted on the queue item and sent to your linked Telegram chat; what you reply is
          saved to your answer bank. Each move it makes is in the queue's history.
          Revoke the token in Settings to stop it.
        </li>
        <li>
          <strong>Muse (optional, Auto-apply).</strong> If you create a Muse token and connect Meta's Muse agent, Muse
          works your apply queue from its own cloud computer while the agent on your computer is off. Through this
          site's MCP server it gets each queued job (company, title and link), the values for the form fields it asks
          about (only the ones you already answered in your profile or saved answers), and the resume file the match
          picks for that job, through a link that works for 15 minutes. That goes to Meta's servers, under Meta's terms.
          It can't read your whole profile or answer bank. When a job site asks it to sign in or make an account, it
          gets the job-site email and password you saved on the Autofill page, and the code or verification link that
          site emailed you, read from your connected Gmail (only that site's mail from the last 15 minutes); those go
          to Meta too. It reports every field it filled, which you read on the
          Queue page; only after you approve it does Muse get your approved values back to send that application. The
          board can't see Muse's browser, so typing exactly what you approved is up to Muse. Each step it takes is in
          the queue's history. Revoke the "Muse" token
          in Settings to stop it.
        </li>
        <li>
          <strong>LaTeX editor.</strong> Your LaTeX is compiled in your browser. The compiler and TeX's package files come
          from Siglum's public package service (packages.siglum.org); your resume's text is never sent there. What you
          save is stored like any other resume, with the source encrypted.
        </li>
      </ul>
      <h3>Your controls</h3>
      <ul>
        <li>
          Edit or delete anything on the <Link to="/resumes">Resumes</Link>, <Link to="/profile">Profile</Link> and{' '}
          <Link to="/settings">Settings</Link> pages.
        </li>
        <li>Download all of it from Settings.</li>
        <li>
          Delete your account from Settings. Everything goes at once, files included. Backups of the database roll off
          within the hosting provider's retention window.
        </li>
      </ul>
      <h3>Cookies</h3>
      <p>
        One cookie keeps you signed in, one tells this page you're signed in, and a short-lived one protects the Google
        sign-in step. There are no tracking cookies.
      </p>
    </article>
  );
}
