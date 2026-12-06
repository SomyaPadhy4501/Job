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
          any of it are Groq and Google Gemini, and only for AI drafts (below), which you can turn off.
        </li>
        <li>
          The extension sends your data only to this site, never to employers' sites except into the form you asked it to
          fill. It submits an application only with Auto-apply (below), and only one you approved on the Queue page.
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
          asks you to allow read-only Gmail access. This site then keeps that permission (a Google refresh token,
          encrypted) so the extension can ask for the security code or Workday verification link a job site just emailed
          you. Only mail from Workday and Greenhouse received in the last 15 minutes is looked at, and only the code or
          link is used; no email is stored or sent anywhere else. Disconnect (or deleting your account) revokes the
          permission at Google and deletes it here. You can also remove it any time from your Google account's
          third-party access page.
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
