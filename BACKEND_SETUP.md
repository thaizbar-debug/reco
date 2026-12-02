# Backend setup notes

Steps that have to be done manually in the Firebase / external dashboards.
The repo only contains the code that *uses* these resources; the resources
themselves live in your Google Cloud / Firebase / Resend accounts.

## 1. Firestore

- **Database mode:** Standard (Native).
- **Location:** `southamerica-east1`.
- **Rules:** copy `firestore.rules` from the repo into Firestore → Rules → Publish.

## 2. Storage

- **Plan:** requires Blaze (pay-as-you-go). Free tier still applies; a
  budget alert is configured in Google Cloud Billing.
- **Bucket location:** `us-east1` (free tier).
- **Rules:** copy `storage.rules` from the repo into Storage → Rules → Publish.

## 3. Authentication

- **Providers enabled:** Email/Password and Google.
- For Google sign-in to work outside production, run the site from
  `localhost` (e.g. `python3 -m http.server 8080`); `file://` is not an
  authorized origin.
- **Email verification is enforced by the callables.** After PR #63 the
  `unlockProperty` and `publishProperty` Cloud Functions reject any
  caller whose `token.email_verified` is `false` with
  `failed-precondition`. Google sign-ins pass automatically because
  Firebase marks Google-provider emails as verified on first login;
  password sign-ups have to click the link Firebase sends before they
  can spend keys.
- **Verification and password-reset emails go through Resend.** Instead
  of Firebase Auth's built-in SMTP (which sends from
  `noreply@PROJECT.firebaseapp.com` and often lands in spam), the app
  uses two Cloud Functions — `sendVerificationViaResend` and
  `sendPasswordResetViaResend` — that generate Firebase Auth action
  links with the Admin SDK and queue branded emails through the `/mail`
  collection (→ Resend SMTP from `no-reply@recosac.com`). This ensures
  all transactional emails share the same verified domain with proper
  SPF/DKIM/DMARC and are monitored by the `onMailWrite` trigger.
- The Firebase Console email templates (Authentication → Templates) are
  no longer the primary delivery path. They remain as a fallback if a
  user triggers a password reset from a Firebase-hosted action page.
- The app has a "Reenviar link" button on the top-of-page banner
  (`resendVerificationEmail`), and a "Ya lo verifiqué" button
  (`refreshVerificationStatus`) that forces a token refresh so the new
  `email_verified: true` reaches the callables without a full re-login.

### 3.1 Fix email deliverability (verification & password reset)

By default Firebase sends auth emails from `noreply@<project>.firebaseapp.com`.
This generic domain has no SPF/DKIM/DMARC alignment with your app, so
Gmail, Outlook, and corporate filters send them to spam or block them
entirely. To fix this, configure a custom SMTP provider in Firebase
Console so auth emails are sent from your own verified domain:

1. Open Firebase Console → Authentication → Templates.
2. Click on "Email address verification" (or "Password reset").
3. Click the pencil icon → **Customize action URL** is optional; the
   important part is the SMTP settings below.
4. Click **SMTP Settings** (at the bottom of the template editor).
5. Fill in the Resend SMTP credentials (same ones used for the Trigger
   Email extension):
   - **Sender email:** `no-reply@recosac.com` (must be a verified sender
     in Resend, or use `onboarding@resend.dev` for sandbox testing).
   - **Sender name:** `Reco`
   - **SMTP host:** `smtp.resend.com`
   - **SMTP port:** `465`
   - **Username:** `resend`
   - **Password:** your `re_xxxxx...` API key from Resend.
   - **Security mode:** SSL
6. Click **Save**. This applies to ALL auth email templates (verification,
   password reset, email change).

After configuring, also verify `recosac.com` in Resend (Resend dashboard →
Domains → Add domain) and add the SPF, DKIM, and DMARC DNS records Resend
provides. This ensures emails from `@recosac.com` pass authentication
checks and land in the inbox, not spam.

## 4. Email notifications (Phase 5)

Approval / rejection emails are sent by the official Firebase extension
**"Trigger Email from Firestore"**. The app writes a document to the
`/mail` collection and the extension dispatches it via SMTP.

### 4.1 Resend account

1. Sign up at https://resend.com (no card needed).
2. Verify the sending domain you want to use (e.g. `recosac.com`). For
   testing you can skip and use the sandbox `onboarding@resend.dev`.
3. Go to API Keys → create one with "Sending access" → copy the
   `re_xxxxx...` value.

### 4.2 Install the Firebase extension

1. Open https://console.firebase.google.com/project/reco-5a5dd/extensions
2. Browse extensions → search **"Trigger Email from Firestore"** by Firebase.
3. Click **Install in console**. Accept the APIs/permissions it requests.
4. Configuration:
   - **SMTP connection URI:** `smtps://resend:YOUR_RESEND_API_KEY@smtp.resend.com:465`
     (replace `YOUR_RESEND_API_KEY` with the `re_...` key from step 4.1.)
   - **Email documents collection:** `mail`
   - **Default FROM address:** `Reco <no-reply@recosac.com>` (or the
     verified sender from Resend; if using sandbox, use
     `onboarding@resend.dev`).
   - **Default REPLY-TO address:** `contacto@recosac.com` (optional).
   - Leave the rest at defaults.
5. **Save**. The extension provisions a Cloud Function under the hood
   (~3 minutes the first time).

### 4.3 Test

1. From the app, log in as admin → Moderación → approve any pending
   publication.
2. Check the publication's `userEmail` inbox — the approval email
   should arrive within ~30 seconds.
3. If it doesn't arrive: open the document the app wrote in the
   `/mail/{autoId}` collection. The extension appends a `delivery`
   subfield with status / error info.

### 4.4 Cost

Resend free tier: 3,000 emails/month. Reco at MVP scale is nowhere near
that. Firebase Functions execution time for the extension is also well
within the free tier.

## 5. Cloud Functions (Phase 6)

Server-side gate for premium data reads and key spending. The client
alone cannot be trusted: any user can open DevTools and set
`S.unlockedIds` to every property, so gating has to happen server-side.

### 5.1 Prerequisites

- **Firebase Blaze plan** — required for Cloud Functions. Free tier is
  generous (2M invocations / month, 400k GB-s / month), so at MVP scale
  the invoice should stay at $0. Set a low budget alert (e.g. $5) in
  Google Cloud Billing to be safe.
- **Node.js 22** locally (`node --version`).
- **Firebase CLI:** `npm install -g firebase-tools`.
- `firebase login` from the repo root.

### 5.2 First-time deploy

```
cd functions
npm install
cd ..
firebase deploy --only functions
```

The first deploy takes 2–4 minutes because Google Cloud provisions the
runtime and the callable endpoint. Later deploys are ~30–60 seconds.

Region for all functions is **southamerica-east1** (same as Firestore)
so writes stay local — cheaper and lower latency than us-central1.

### 5.3 Local emulator (for testing without a real deploy)

```
cd functions
npm run serve
```

This starts Firestore, Auth and Functions emulators on localhost.
Point the client at them by adding, before Firebase is used:

```
firebase.functions().useEmulator('localhost', 5001);
firebase.firestore().useEmulator('localhost', 8080);
firebase.auth().useEmulator('http://localhost:9099');
```

Only for local dev. Never commit those lines.

### 5.4 The functions we ship

- `unlockProperty` — takes `{ propertyId }`, checks the caller has ≥ 1
  key, decrements atomically, appends to `keyHistory`, and returns the
  premium fields for that property.
- `publishProperty` — takes the property fields (address, district,
  title, desc, price, area, …), checks the caller has ≥ 3 keys,
  decrements atomically, and creates a `/publications/{id}` doc with
  `status: 'pending'`. Returns `{ publicationId, keysLeft }`. Firestore
  rules now deny direct client writes to `/publications` — this
  callable is the sole creation path.
- `submitContactRequest` — takes the contactRequest fields
  (propertyId, kind, fromName, fromEmail, message, …), enforces the
  same "one contact per (uid, property, kind)" invariant the old
  Firestore rule enforced, PLUS a rolling per-user rate limit
  (`CONTACT_RATE_LIMIT_PER_HOUR = 15`). After creating the contact
  request, looks up the publication owner and queues a notification
  email via `/mail` (→ Resend) if the owner has an email. Firestore
  rules deny direct writes to `/contactRequests` — this callable is
  the sole creation path. Needs the composite index in
  `firestore.indexes.json` (auto-deployed on
  `firebase deploy --only firestore`).
- `sendPasswordResetViaResend` — takes `{ email }`, generates a
  Firebase Auth password-reset link with the Admin SDK, and queues a
  branded email via the `/mail` collection (→ Resend SMTP). Does NOT
  require authentication (the user forgot their password). Always
  returns `{ ok: true }` regardless of whether the email is registered
  (anti-enumeration). App Check is enforced.
- `sendVerificationViaResend` — takes no params (uses the caller's
  auth token), generates a Firebase Auth email-verification link with
  the Admin SDK, and queues a branded email via `/mail` (→ Resend).
  Returns early with `alreadyVerified: true` if the email is already
  verified. Requires authentication.
- `onPublicationModerated` — Firestore trigger on
  `/publications/{pubId}`. When a publication's status transitions to
  `approved` or `rejected`, automatically queues a notification email
  to the publisher via `/mail` (→ Resend). Replaces the old client-
  side `_queueModerationEmail()` for reliability.
- `onMailWrite` — Firestore trigger on `/mail/{mailId}`. Watches the
  `delivery` subfield the Trigger Email extension writes as it
  processes each queued email. When `delivery.state` transitions to
  `ERROR` (or `RETRY` past 3 attempts), emits a structured
  `logger.warn` line with `mailId`, `to`, subject, error info. Set up
  a Cloud Logging alert on this WARN to get pinged when Resend / SMTP
  starts silently dropping mail (see § 8 below).
- `cleanupHistDetailAccess` — scheduled function that runs every 6
  hours (America/Lima) and deletes `/histDetailAccess` docs older
  than 2 hours. Those docs only exist to feed the per-user rate
  limit in `getHistoricoDetail`; past the 1-hour window they are
  storage overhead. Batches deletes at 500-per-round, capped at 200
  rounds per invocation so a runaway growth doesn't blow the
  Function timeout. First run happens automatically on schedule
  post-deploy (needs Cloud Scheduler API enabled — Firebase enables
  it during `firebase deploy` if this is the first scheduled
  function in the project).
- `updateTipoCambio` — scheduled function that runs every day at
  18:30 (America/Lima), after the FX market closes. Fetches the BCRP
  public API (series `PD04640PD`, interbank sell rate, daily average)
  and writes the latest business day to `/publicData/tipoCambio`
  (`{ valor, fecha, serie, fuente, actualizadoEn }`). The web uses it
  to convert soles to dollars in the publisher profile, falling back
  to the `ultimo` block of `data/tc_pen_usd_bcrp.json`; whichever has
  the newer `fecha` wins. Values outside 2.5–6 or jumping > 10% vs.
  the stored one are logged as WARN and not written. `/publicData` is
  world-readable and client-write-denied in `firestore.rules`.
  Deploy: `firebase deploy --only functions:updateTipoCambio,firestore:rules`.
  To populate it right away instead of waiting for 18:30, open Cloud
  Scheduler in the GCP console and hit **Force run** on
  `firebase-schedule-updateTipoCambio-southamerica-east1`.
- `setAdminClaim` — takes `{ email, admin: true|false }`, sets the
  `admin` custom claim on that user's Firebase Auth token. Only
  existing admins can call it (either via the claim or the seed
  email allowlist during migration). Newly-promoted admins need to
  refresh their ID token to see the moderation UI — the client
  helper `refreshAdminClaim()` does this on the next sign-in, or
  the caller can promote themselves and immediately call
  `firebase.auth().currentUser.getIdToken(true)`.

### 5.5 What is NOT yet in place

- `data/properties.json` still ships the `sun` object (histórico
  transaction details). Moving that behind `unlockProperty` requires
  refactoring the card / hover / area-modal price rendering to be
  async, which is a separate PR. Owner/phone, historical val series
  and partida PDFs are already premium (PR #59).
- Payment gateway is not wired. `simulatePay()` is still a no-op that
  shows "próximamente" (see PR #41). Buying keys will land with the
  Izipay integration PR — a new callable `grantKeys` triggered by the
  Izipay webhook.

## 6. Premium data migration (one-time)

> **Ya ejecutada.** `data/properties.json` ya no tiene los campos premium. El script se retiró del
> repo (PR #160); si alguna vez hace falta, está en el historial de git (`git show 1e07599:functions/scripts/migrate-premium-to-firestore.js`).

`functions/scripts/migrate-premium-to-firestore.js` extracts the
premium fields from `data/properties.json` and writes them to the
`/propertiesPremium/{id}` collection so `unlockProperty` has something
to return. Idempotent — re-running overwrites, does not duplicate.

### 6.1 Generate a service account key (one time)

1. Open https://console.firebase.google.com/project/reco-5a5dd/settings/serviceaccounts/adminsdk
2. **Node.js** is selected by default. Click **Generate new private key**.
3. Confirm on the prompt. A JSON file downloads. Rename it to
   `service-account-key.json` and move it into `functions/scripts/`.
4. Verify the path is `functions/scripts/service-account-key.json`.
   `.gitignore` covers it explicitly, plus broad patterns for any
   filename containing `service-account` or `firebase-adminsdk`.

**Do not commit this file.** Anyone with the JSON has admin write
access to your Firestore, Storage and every other Firebase resource.
If it ever leaks, revoke it immediately from the same page you
generated it on.

### 6.2 Run the migration

```
cd functions
node scripts/migrate-premium-to-firestore.js
```

Expected output (last few lines):

```
  ...committed 2663 / 2663

✓ Wrote 2663 docs to /propertiesPremium.
  with owner: <n>
  with phone: <n>
  with sun (histórico data): <n>
  with val (historical values): <n>
  with pdfs (partidas): <n>
```

Runtime is about 15–30 s over ~7 batches of 400 writes each.
Firestore write cost for the whole run is negligible (~US$0.005).

### 6.3 Verify

Call `unlockProperty` from the browser with an authenticated session
using a real property id — e.g. `885-RP4625-25`:

```
firebase.app().functions('southamerica-east1').httpsCallable('unlockProperty')({propertyId:'885-RP4625-25'}).then(r=>console.log('got premium:', Object.keys(r.data.premium || {})))
```

Expected: an object listing keys like `owner`, `phone`, `sun`. That
confirms the collection is populated and the callable is working end
to end.

Note: this call **actually spends a key** on the calling account.
Refund yourself from the Firestore data console afterwards if needed.

### 6.4 Delete the service account key when done

Once migration is complete you do not need the key on your laptop
until the next migration. Delete
`functions/scripts/service-account-key.json` to shrink the blast
radius if the laptop is ever compromised. Regenerating a fresh key
next time takes 30 seconds.

## 7. App Check (reCAPTCHA v3)

AppCheck proves that a request to our Cloud Functions, Firestore or
Storage came from the real Reco SPA running in a real browser — not
from `curl`, a script, or a bot farm. Without it, an attacker who
signs up (or steals an ID token) can hammer `unlockProperty` and
`publishProperty` and burn our monthly invocation quota. Even the
rejected calls cost a Function invocation.

### 7.1 Register the site with reCAPTCHA v3

1. Sign in to https://www.google.com/recaptcha/admin with the
   Google account that owns the reco-5a5dd Firebase project.
2. Click **+ Create** (top-right). Fill in:
   - **Label:** `Reco (AppCheck)`
   - **reCAPTCHA type:** `reCAPTCHA v3`
   - **Domains:** add each origin the app is served from, one per
     line:
     ```
     thaizbar-debug.github.io
     reco.pe
     www.reco.pe
     localhost
     ```
   - Accept the ToS. Click **Submit**.
3. Copy the **Site key** (public string starting with `6L...`) —
   you'll paste it into the client. Ignore the **Secret key** for
   AppCheck; only reCAPTCHA-direct integrations need it.

### 7.2 Wire the site key into the client

Open `index.html` and find the line:

```
const RECAPTCHA_V3_SITE_KEY = ''; // TODO: paste real site key after registering
```

Paste the site key inside the quotes, commit, deploy Pages.

### 7.3 Register the provider in Firebase AppCheck

1. Open
   https://console.firebase.google.com/project/reco-5a5dd/appcheck
2. Under **Apps** find `1:553146114942:web:3dcba5bb9bd1276c6b892f`
   (the web app). Click **Register**.
3. Provider: **reCAPTCHA v3**. Paste the same site key.
4. **Token time-to-live:** leave default (1 hour). Click **Save**.

At this point the client sends tokens on every Firebase call and
the Cloud Functions log whether each token was valid — nothing is
enforced yet. That is soft mode.

### 7.4 Verify soft mode is working

Open Cloud Logging for the functions and filter:

```
resource.type="cloud_run_revision"
resource.labels.service_name="unlockproperty"
```

You should see lines like:

```
INFO  [unlockProperty] appCheck ok   { appId: '1:5531...', uid: 'abc123' }
```

If instead you see `[unlockProperty] appCheck MISSING` for calls
you know came from the real SPA, the site key is wrong or the
domain is not registered in the reCAPTCHA console.

### 7.5 Enforce (final step)

Once you're confident the logs are clean, enable enforcement two
places:

1. **Cloud Functions.** In `functions/index.js`, both callables
   have `enforceAppCheck: false`. Flip both to `true`, redeploy:
   ```
   firebase deploy --only functions
   ```
2. **Firestore + Storage** (optional but recommended). Firebase
   Console → App Check → **Firestore** → Enforce. Same for
   Storage. This kicks in-browser hammering out of every Firebase
   surface, not just the two callables.

After enforcement, an unauthenticated curl to a callable now fails
with `unauthenticated` **before** the function code runs. That is
what protects the invocation quota.

### 7.6 What happens if I forget step 7.5

Nothing bad — the client keeps sending tokens, the server keeps
logging, and everything still works. AppCheck only shields the
quota when enforcement is on. Do not forget it, but the site is
not broken if you delay.

## 8. Mail failure alerts

The `onMailWrite` trigger (see § 5.4) emits a `WARN`-level log entry
every time the Trigger Email extension marks a `/mail` doc as
`delivery.state === 'ERROR'` or as retrying past 3 attempts. To turn
that into an actual notification:

1. Open https://console.cloud.google.com/monitoring/alerting?project=reco-5a5dd
2. **+ Create Policy**.
3. **Select a metric** → search **Log entries** → choose
   `logging.googleapis.com/user/log_entries` (or use the
   log-based-metric shortcut described below).
4. Filter:
   ```
   resource.type="cloud_run_revision"
   resource.labels.service_name="onmailwrite"
   severity="WARNING"
   ```
5. **Notification channels** → add your email (`webmaster@recosac.com`
   and `sebastiand@recosac.com` are the natural choices) or a Slack
   webhook if you have one.
6. Trigger condition: any occurrence, threshold `> 0`, alert on
   every incident.
7. Save.

You'll get an email within a few minutes of any mail failure — no
more silent bounces. Alerts cost nothing until you hit ~150 policies
per project.

If you prefer not to use Cloud Monitoring, the same info is always
visible at
https://console.cloud.google.com/logs/query?project=reco-5a5dd
with the filter above.

## 9. Admin custom claims (bootstrap + rotation)

Admins used to be a hardcoded email list mirrored in `firestore.rules`,
`functions/index.js` and `index.html`. Rotating an admin required a
code change and three-file edit in lockstep. Post PR-#XX, admin is a
Firebase custom claim (`token.admin === true`), managed by the
`setAdminClaim` callable.

### 9.1 Bootstrap on first deploy

The rules and the callable both accept the SEED_ADMIN_EMAILS list
(`webmaster@recosac.com`, `sebastiand@recosac.com`) as a fallback so
the very first invocation works before anyone has the claim.

1. Deploy Functions + rules.
2. Log in as `webmaster@recosac.com` (or `sebastiand@recosac.com`).
3. From the browser console, mint your own claim:
   ```js
   firebase.app().functions('southamerica-east1')
     .httpsCallable('setAdminClaim')({email: 'webmaster@recosac.com', admin: true})
     .then(r => console.log('claim set:', r.data))
     .then(() => firebase.auth().currentUser.getIdToken(true))
     .then(() => refreshAdminClaim())
     .then(v => console.log('local claim cache:', v));
   ```
4. Repeat for `sebastiand@recosac.com` (log in as them, or grant them
   from the same session; either works).
5. Verify from Cloud Logging that subsequent moderation actions carry
   `request.auth.token.admin === true`.

### 9.2 Adding a new admin

Existing admin, browser console:
```js
firebase.app().functions('southamerica-east1')
  .httpsCallable('setAdminClaim')({email: 'nuevo@equipo.com', admin: true})
  .then(r => console.log(r.data));
```
The new admin sees moderation UI on their next login (their token
refreshes and `refreshAdminClaim()` populates the cache).

### 9.3 Revoking

Same callable with `admin: false`. Firestore rules stop honouring the
claim immediately; the client hides the moderation UI on the next
`onAuthStateChanged` firing. Force-refresh a token with
`getIdToken(true)` if the change needs to be instant on their side.

### 9.4 Removing the hardcoded fallback (follow-up)

After both seed admins have `token.admin === true` for a few days
(check Cloud Logging), drop the `|| ... in ['webmaster@recosac.com'
...]` branch from `firestore.rules` and `SEED_ADMIN_EMAILS` from
`functions/index.js` and `index.html`. Small PR, one-line change per
file.
