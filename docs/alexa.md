# Alexa: setting up the Job Board skill (owner only)

The board's Alexa page is for everyone who uses the skill: it only says how to
enable it and link their own board account. Making the skill is done once, by
the board's owner, here. The secret below is never shown on the board.

Code: `crates/api/src/alexa.rs` (linking and the skill), `alexa_verify.rs`
(Amazon's signature), migration `025_alexa.sql`.

## 1. The board (once)

1. Apply `migrations/025_alexa.sql` (GitHub → Actions → migrate → verify, then
   apply).
2. Make a long random secret, without showing it, straight to the clipboard:

   ```bash
   openssl rand -hex 32 | tr -d '\n' | pbcopy
   ```

3. Vercel → the project → Settings → Environment Variables: add
   `ALEXA_CLIENT_SECRET` (Production) and paste it. Keep it in your password
   manager too: you paste the same value into Amazon below.
4. Redeploy (Vercel → Deployments → the latest → Redeploy): environment
   variables apply to new deployments only.

Without `ALEXA_CLIENT_SECRET`, Amazon's token requests are refused and the
Alexa page says linking isn't set up yet.

## 2. The skill (once, about 10 minutes)

In the [Alexa developer console](https://developer.amazon.com/alexa/console/ask),
signed in with the Amazon account of your own Alexa app (free; accept the
developer terms the first time):

1. **Create Skill**: name `Job Board`, locale **English (US)**. Choose
   **Other** → **Custom** → **Provision your own** → **Start from Scratch**.
2. **Interaction Model → JSON Editor**: replace everything with the contents of
   [`docs/alexa/interaction-model.json`](alexa/interaction-model.json) →
   **Save** → **Build skill**.
3. **Endpoint** → **HTTPS**. Default Region:
   `https://job-two-xi.vercel.app/api/alexa`. Certificate: **My development
   endpoint is a sub-domain of a domain that has a wildcard certificate from a
   certificate authority**. **Save**.
4. **Tools → Account linking**: turn on *Do you allow users to create an
   account or link to an existing account with you?*; leave *Allow users to
   enable skill without account linking* off. Then:

   | Field | Value |
   |---|---|
   | Authorization Grant Type | Auth Code Grant |
   | Web Authorization URI | `https://job-two-xi.vercel.app/alexa/authorize` |
   | Access Token URI | `https://job-two-xi.vercel.app/api/alexa/token` |
   | Your Client ID | `job-board-alexa` (or `ALEXA_CLIENT_ID` if you set one) |
   | Your Secret | the `ALEXA_CLIENT_SECRET` from step 1 |
   | Your Authentication Scheme | HTTP Basic (Recommended) |
   | Scope | `alexa` |
   | Domain List | `accounts.google.com` |
   | Default Access Token Expiration Time | leave empty |

   **Save**.
5. **Test** tab: *Skill testing is enabled in* → **Development**.
6. Optional: copy the skill's ID (`amzn1.ask.skill.…`, under its name in the
   console) into Vercel as `ALEXA_SKILL_ID` and redeploy, so the board answers
   no other skill.

Try it yourself: Alexa app → **More** → **Skills & Games** → **Your Skills** →
**Dev** → **Job Board** → **Enable to use** → **Allow** on the board's page →
"Alexa, open Job Board".

## 3. Other people: beta test (no Amazon review)

1. **Distribution** tab → **Skill Preview**: public name `Job Board`, a one-line
   and a full description, example phrases ("Alexa, open Job Board", "Alexa,
   ask Job Board to show me the jobs from the past hour"), icons 108×108 and
   512×512 PNG, a category (Productivity), Privacy Policy URL
   `https://job-two-xi.vercel.app/privacy`. **Save**.
2. **Privacy & Compliance**: answer the questions (no purchases, no ads, not
   for children, doesn't collect personal information through the skill
   itself). **Save**.
3. **Availability** → **Beta Test**: add each tester's email (the one their
   Alexa app uses), up to 500. They get Amazon's invite.
4. Each tester needs a board account. If sign-ups are closed, open them
   (`SIGNUPS_OPEN`) or add them to `SIGNUP_ALLOWLIST`.

A tester accepts the invite, enables Job Board in their Alexa app and taps
**Link Account**: the board's linking page signs them in as themselves, so
their Alexa reaches only their own board account. The board's Alexa page walks
them through it. A beta runs up to 90 days; after that start a new one or
publish the skill (Amazon reviews it, a few days).

## If something doesn't work

- Vercel logs `alexa: refused a request: …`: Amazon's signature check failed
  (the reason follows). `ALEXA_VERIFY_REQUESTS=0` turns the check off while
  debugging only.
- Linking ends on Amazon's page with an error: the secret in Amazon and in
  Vercel differ, or Vercel wasn't redeployed after setting it.
- "This link request isn't from the Job Board skill": the Client ID in Amazon
  isn't `job-board-alexa`.
