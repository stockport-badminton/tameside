# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Badminton league management website for the Tameside Badminton League (tameside-badminton.co.uk). Manages fixtures, results, player statistics, club info, and league tables. Hosted on Google Cloud Run.

## Commands

```bash
npm run dev        # Start with nodemon (auto-reload), PORT 8080. Refuses production: see below
npm start          # Production start (node server.js)
```

```bash
npm test           # Unit/integration tests (node:test + supertest), no browser
npm run test:e2e    # Playwright — the scorecard wizard and the roster editor (see below)
```

`test.js` in the root is an unrelated manual scratch file (not part of either suite).

```bash
tools/local-db.sh up && tools/local-db.sh load   # a scrubbed local copy of production (BL-06)
npm run dev:local                                 # the site on it, as a dev-mode superadmin
tools/local-db.sh site                            # or the production image on it, :8081
node -r ./utils/localEnv tools/run-migration.js <file.sql> --commit   # a migration, locally first
```

**`npm run dev:local` reads `local.env` (committed, no secrets) through the preload
`utils/localEnv.js`, which blanks every `.env` key that `local.env` doesn't list in
`LOCAL_ENV_INHERIT`.** dotenv is loaded from twenty-odd files and never overrides, so without
that, `.env` would quietly supply the production database password, S3 and Auth0 secrets and
anything added later. Inherited: Mailjet, Contentful, Maps, reCAPTCHA, the VAPID public key.
Auth0 is dummy values: the dev-mode mock is the login, and every Management API call fails
instead of reaching the shared tenant. The shell still wins (`DEV_ROLE=admin npm run dev:local`).

**`tools/local-db.sh site` is the production `Dockerfile` against the copy** (the `site`
service in `docker-compose.local.yml`, profile `site`, on `127.0.0.1:8081`), configured by
the same preload with `local.env` and `.env` mounted read-only, never built in. It rebuilds
every time (~45s cached). Use it for what only the container has: the card fonts, ffmpeg,
sharp's linux binaries. `down` stops it with the database.

**A development server refuses to start on production** (BL-06 task 6, Stockport's
HARD-13): `server.js` runs `utils/devDatabaseGuard.js` before `app.js` loads, so a plain
`npm run dev` now exits with directions to `dev:local`. "Production" means "not the local
copy" (`utils/localDatabase.js`, shared with `db_connect`). The override is
`ALLOW_PRODUCTION_DB=i-know-what-i-am-doing`, announced in a banner; the demo-video
recorder passes it, since filming the real league is its point. The tools are not guarded:
they start no server and exist to work on production.

**Outside production, `utils/mailer.js` sends only to the results mailbox and its
`+aliases`** (`LOCAL_RECIPIENT`); any other recipient, Bcc and forwards included, is refused
with the address named. Off under `NODE_ENV=production` and `test`; an unset `NODE_ENV`
counts as local, so a plain `npm run dev` against production can't mail real people either.
The scrubbed copy's addresses are all aliases and the dev-mode mock logs in as
`+devuser`, so local mail arrives in the results inbox saying who it was for.
`test/local-mail-guard.test.js`.

**A local database exists** (BL-06, Nov–Dec 2026). `utils/db_connect.js` honours
`LOCAL_DATABASE_URL` only when `NODE_ENV !== 'production'`; unset, a process talks to
production, which the tools mean to and a development server now refuses to (above).
Playwright (below) runs on the copy. `load` reads production with
`pg_dump` (through the container's own, via the session pooler) and rebuilds the copy from
scratch: mail, session, push and contact-form tables come across empty, and every address
becomes a plus-alias of the results mailbox (`tameside.badders.results+firstnamelastname@`,
`+ClubNameContactUs@`, `+draft<id>@`, as Stockport's), encrypted under a local key, so mail a
local run sends arrives in one inbox and says who it was for. Phones become 07700 900xxx and
scorecard photo URLs are cleared, so a local server never fetches production's bucket. `tools/local-db/check.sql` then scans every
`bytea` and text column, not just the known ones, and **a failed or interrupted load deletes
the whole volume**, because a dropped schema's rows are still in the WAL. Its first run caught
`club."contactUs"` and `club_registration.updated_by`, which nobody had listed.

Playwright (`test/e2e/`) covers the two pages whose behaviour lives in browser JS — the
email-scorecard entry wizard (step navigation, live score validation, OCR-photo reuse) and
the roster editor (drag on mouse and touch, keyboard, menu, Save/Discard) — not the whole
site. It boots the real server via `playwright.config.js`'s `webServer` (`DEV_MODE=true
NODE_ENV=development` on port 8199) and drives a real Chromium browser against it. **The
server runs on the local copy** (BL-06 task 5, Dec 2026), through the `dev:local` preload,
and starts the database itself (`tools/local-db.sh up`); the copy must have been loaded
once. It never reuses a server already on the port, which could be one on production.
Still reads only, by choice now rather than necessity: the roster spec's
`test/e2e/helpers/read-only.js` aborts every write the page attempts, and the tests that
exercise a write answer it themselves with `page.route`, so one run can't change what the
next sees. A spec that genuinely needs a real write can now make one, on the copy.

```bash
# Docker build & run locally
docker build . --tag IMAGE_NAME
docker run -p 8080:8080 -e PORT=8080 IMAGE_NAME

# Deploy: automatic on push to main (Cloud Build trigger → cloudbuild.yaml).
# Manual re-run of the same pipeline:
gcloud builds submit --region=europe-west2 --config cloudbuild.yaml
```

### Deploy pipeline

`cloudbuild.yaml` is the source of truth: build → push → `gcloud run services update`.
The trigger `tameside-site-main` on `push to ^main$` runs it (project
`avid-compound-429108-g9`, region `europe-west2`, service `tameside-site`). **The trigger
and its builds are regional** (2nd-gen GitHub connection `tameside-github`, 27 Nov 2026,
as Stockport's): the global trigger it replaced built in the global pool, so pulling the
`:latest` cache from europe-west2 Artifact Registry was billed as inter-region egress on
every build. Don't recreate a global trigger, and use `--region=europe-west2` with
`gcloud builds list`/`submit`. Keep the pipeline in that file rather
than in the trigger's inline config, so build changes are reviewable in git.

Build caching relies on the `:latest` tag: it is pushed on every build purely so the
*next* build can import it via `--cache-from` (with `BUILDKIT_INLINE_CACHE=1`). Never
add `--no-cache`, and don't stop pushing `:latest` — either one makes every deploy
recompile `npm ci` from cold.

The `Dockerfile` is deliberately single-stage: nothing is compiled at image-build time
(sharp ships prebuilt linux-x64 binaries, jimp is pure JS), so there are no build-only
deps to strip and a builder stage would only add slow `COPY --from` passes. It also has
no font/fontconfig packages — see Social Image Generation below.

## Subagents

**Use the globally-defined subagents by default for routine work**, rather than doing it by
hand in the main thread:

| Agent | For |
|---|---|
| `Explore` | read-only codebase search — finding files, symbols, call sites |
| `log-trawler` | logs, Sentry triage, Cloud Run queries |
| `test-runner` | running suites |
| `code-cartographer` | tracing an unfamiliar subsystem end to end |

This is written here on purpose. It was agreed 2026-09-15 and recorded only in the
assistant's memory, which is delivered as background context rather than as an
instruction — and the default is *not* to use the Agent tool unless the user, a CLAUDE.md
file, or a skill asks for it. So for months it had no effect and every search was done by
hand. A preference about how to work belongs in the repo.

Two caveats, both learned here:

- **Never run `test-runner` while another test run is in flight.** `npm test` contends on
  the real DB and two concurrent runs produce spurious failures in the integration tests —
  see *Connection pooling and its two ceilings*. Serial runs are green.
- **`test-runner` reports only failures and summarises hard, which hides the pass/fail
  counts** — exactly what you need when a failure might be intermittent. This suite
  genuinely does flake ~2 tests under connection pressure, so when a result surprises you,
  run the suite directly and keep the whole output. (Piping it through `tail` discards the
  failure detail; that cost a re-run on 2026-09-22.)

## Backlog

**`docs/backlog/README.md` is the list of what is still queued**, most of it ports from
`~/league-site`. Where Stockport already wrote a brief, a row links to it and records only
what is different here. Briefs of our own (`BL-nn`) exist only where nothing upstream covers
the work. When something lands, update the list in the same commit.

## Architecture

**Entry points**: `server.js` → `app.js` (Express setup, all route registration, middleware).

**Pattern**: Controller-Model with async/await models and callback-style controllers.

- `controllers/` — HTTP handlers. Import models, validate input with `express-validator`, render EJS views.
- `models/` — Database layer. Each function executes a SQL tagged-template query and returns results via a Node-style callback: `done(err, result)`.
- `views/` — EJS templates. `header.ejs`, `nav.ejs`, `footer.ejs` are included as partials. Several views have `-old.ejs` siblings (legacy versions, unused).

**Declare every variable.** These files are not strict mode, so `for (row of result)` or a
bare `zapObject = {…}` makes a global that outlives the request: concurrent requests share
it, and EJS resolves a name a template wasn't given against the globals, so a
`typeof filter !== 'undefined'` guard sees another request's value. Stockport's
`/player/create` 500'd that way (`7a336ba`); ours had ten such loops, plus a `zapObject`
that two overlapping publishes could have swapped in the "Result published" email.
`test/no-implicit-globals.test.js` catches the loop form; for the rest, an ESLint
`no-undef` pass over the server code was clean on 26 Nov 2026.

### Database

PostgreSQL via Supabase, accessed with the `postgres` (v3) library. All queries use tagged template literals — never string-concatenated SQL:

```javascript
const result = await sql`SELECT * FROM player WHERE id = ${playerId}`;
```

Sensitive columns (player phone, email) are PgP-encrypted in the DB; decrypted with the `DB_ENCODE` env var using `pgp_sym_decrypt`.

**`DB_ENCODE` was rotated on 2026-10-02.** It had been the same value as Stockport's original
`DB_PI_KEY`, which was written into Stockport's Cloud Logging and rotated there (league-site
HARD-31). `tools/rotate-db-encode.js` re-encrypts in-database — `player."playerEmail"`,
`"playerTel"`, `"authEmail"` and `player_auth_email.email`, 275 values — and has a
`--rehearse` mode that runs everything against production and rolls back, because there is
no local database to rehearse on. The `player<season>` archives' contact columns were
**cleared**, not re-encrypted: nothing decrypts from an archive, and `clone_season()` now
nulls them when it creates one. `DB_ENCODE` is a plain Cloud Run env var (not Secret
Manager, by choice); change it with `--update-env-vars`, never `--set-env-vars`.

### Authentication

- **Auth0** (`stockport-badminton.eu.auth0.com`) via `passport-auth0`. Login at `/login`, callback at `/callback`, logout at `/logout`.
- **Session**: `express-session` with cookie name `__session`.
- **Protected routes**: wrapped with `secured()` middleware — checks `req.isAuthenticated()`, redirects to `/login` if not.
- **Local dev bypass**: `middleware/devMode.js` injects a mock **superadmin** `req.user` when `DEV_MODE=true` and `NODE_ENV !== 'production'`, so admin/superadmin routes can be exercised locally without a real Auth0 login. No-op in the deployed image, which sets `ENV NODE_ENV=production` in the `Dockerfile` — note Cloud Run does **not** set `NODE_ENV` itself (only the buildpack path does, and this project builds from a Dockerfile), so that ENV line is what keeps the bypass off in production. Run locally with `npm run dev:local` (on the local copy; `DEV_MODE=true` is in `local.env`).
  `DEV_ROLE` / `DEV_CLUB` / `DEV_PLAYER` override the mock user —
  `DEV_ROLE=admin DEV_CLUB=Hyde` gives a club-scoped admin, `DEV_ROLE=none` an
  ordinary logged-in user. Use them: the admin branch is a materially different
  site and is the least-exercised one.
- **No JWT routes.** `PATCH`/`DELETE /club/:id` were guarded by an `express-jwt` check that
  verified the signature only — no audience, no issuer — against the tenant Stockport shares,
  so any token it issued could rename or delete a club. Uncalled for 90 days; removed with
  `express-jwt`/`jwks-rsa` in Nov 2026 (Stockport HARD-49 did the same). Club edits go
  through `/admin/clubs`. If a token-authenticated route is ever needed again, it must pin
  `audience` and `issuer`.
- **The Auth0 tenant is shared with the Stockport league site** (`~/league-site`) —
  same `AUTH0_DOMAIN`, two applications with different client IDs and audiences. So
  the user directory and `app_metadata` are *one set of records read by both sites*.
  Anything you change tenant-side affects both.
- **The login page is Classic Universal Login (Lock 11), and its HTML is in this repo** —
  `auth0/tameside-login-page.html`, deployed into Auth0 by `tools/auth0-login-page.js`.
  It is per-application (`custom_login_page` on the client), which is the only way to
  brand Tameside separately without a paid plan. `GET /api/v2/prompts` claims
  `universal_login_experience: "new"` and is misleading — the rendered page is Lock.
  Read `auth0/README.md` before touching any Auth0 setting; several are shared with
  Stockport.

### Emails

Twelve emails, one pipeline (plus `mailer.forward` for list mail, which has no template). `emails/*.mjml` → `npm run build:email` → committed
`views/emails/*.ejs` → sent by `utils/mailer.js`.

Before this there were nine send sites across three files: seven inline HTML string
literals, one from a **Mailjet-hosted** template (`TemplateID 6134550` — the layout of an
email this site sends lived outside version control), and two SendGrid exports. Three
files each built their own Mailjet client. Adding an email meant copying whichever block
looked closest.

Adding one now: write `emails/<name>.mjml`, run `npm run build:email`, call
`mailer.send({ template, subject, text, to, data })`, add a case to
`test/email-templates.test.js`.

**MJML is a devDependency and never ships.** The Dockerfile runs `npm ci --omit=dev`, so
the compiled `.ejs` is committed and production renders it with the `ejs` it already had —
the runtime path is unchanged. Compiling in the image (as `build:css` does) would make
mjml a production dependency for the sake of a build step.

Three MJML 5 traps, all of which fail **silently**:

- **The API is async.** `mjml2html()` returns a Promise; treating it as synchronous yields
  an object with no `html` and a template containing only the banner comment.
- **`mj-include` is off by default.** Passing `filePath` is not enough — without
  `ignoreIncludes: false` the partials are dropped with no error, and you get a template
  with no header, footer or theme. The CLI spelling is `--config.allowIncludes true`.
- **An EJS tag between two MJML components is discarded, and the content it guarded then
  renders unconditionally.** `<% if (photoUrl) { %>` around an `<mj-text>` produced a photo
  link that always showed. Inside a text node EJS survives; between components it does not.
  Wrap those in `<mj-raw>`. `tools/build-emails.js` counts EJS tags in the source (and its
  includes) against the output and **fails the build** if any were eaten — verified by
  reintroducing the bug on purpose.

Other things worth not rediscovering:

- **`utils/mailer.js` owns the one Mailjet client**, and both controllers re-export it as
  `_mailjetClientForTesting`. That export **must be `mailer.client`** — a separate instance
  would leave the test stub intercepting nothing while real mail went out.
- **Every email needs a plain-text part**; `send()` throws without one. Some senders had
  none, which scores worse with filters and renders as an empty body in a text-only client.
- **The footer's "why you are receiving this" line is per-email** (`whyReceiving`), because
  the audiences differ — a captain, a club secretary hearing from a stranger, a player on
  the mailing list. It is the main defence against a junk click, which in Mailjet
  permanently suppresses that address with no bounce. See `docs/email-deliverability.md`.
- **The score in a "scorecard received" email is counted from the submitted games.** At
  that point the row is a draft in `scorecardstore` and no `fixture.homeScore` exists yet.
  It is labelled "games", which was originally defensive — the convention could not be
  found in the code. **Confirmed 4 Sep 2026**: the photographed card for row 2176 reads
  `RESULT: 13 | 5`, and counting won games off the stored row gives exactly 13-5. So the
  league's match score *is* games won out of 18, and the count is right.
- **`GET /mailjet` is deleted.** The Mailjet getting-started sample, never removed: an
  unauthenticated endpoint that sent a hardcoded message to the league results mailbox, so
  a curl loop was a mail bomb. (An HTTP **HEAD** probe fires it too — Express routes HEAD to
  the GET handler.) Same shape as the `/SESemail` endpoint Stockport deleted.
- **Two more endpoints of that shape were closed 2026-10-02.** `POST /fixture/reminder`
  had no gate and took its recipients and subject from the body — an open relay sending
  as the league; it is now `secured` + superadmin, capped at ten validated addresses.
  `POST /new-users-v2` cannot be `secured` (the shared tenant's *Preapproval* post-login
  Action calls it on every unapproved login attempt), so it believes only what the
  Management API confirms: a real account, exact `user_id` match (the lookup is a Lucene
  search, so `*` matches somebody), no `betaAccess` yet, Auth0's address not the body's,
  throttled per id. Fixed without editing the Action, which Stockport shares. In the same
  pass `POST /scorecard-beta`, `GET /populated-scorecard-beta/:id` and `GET /club-api/:id`
  (decrypted officer emails) went from `secured` to superadmin-only.
  `test/integration/abuse-gating.test.js` asserts what reached Mailjet, not just status.
- **`describeFixtureFromBody` never rejects.** An email naming the match beats the old one;
  an email that fails to send because a team-name lookup timed out is worse than both, so a
  failed lookup degrades to the team id.
- Two pre-existing bugs fixed in passing: the "website updated" email fell back to
  **`stockport.badders.results@`** — the *other* league's mailbox — whenever the submitter's
  address was missing; and `POST /add-scorecard-photo` had no `.catch` on its send, so a
  Mailjet failure was an unhandled rejection and the request never got a response.
- The `scorecard received` send also sat **outside** its `else` (closed off early by a stray
  `};`, working only because `msg` was an implicit global), so on a create error it called
  `next(err)` and then sent anyway. It `return`s now.

### Inbound list email (Resend)

Mail to a list address (`division1@`, `hyde@`, `teamcaptains@`, `hydeteamcaptains@`,
`division1teamcaptains@`) reaches everyone on it. Built 7 Nov 2026 from
`docs/backlog/done/BL-04-inbound-email-resend.md`, which has the design and Gate 0. **Resend
receives; Mailjet still sends everything.**

Namecheap's catch-all forwards every address without its own forward to
`inbound@<id>.resend.app`; Resend calls `POST /webhooks/resend`;
`controllers/inboundEmailController.js` reads the message back, recovers the league address,
resolves the list with `Player.getEmails`, checks the sender, and forwards with
`mailer.forward`. `/admin/inbound-email` shows every arrival and its outcome.

- **The named mailboxes (`results@`, `dmarc@`, `info@`…) must keep explicit Namecheap
  forwards.** Explicit beats the catch-all; an address without one now goes to Resend, and
  Resend drops anything that isn't a list. **Never switch Namecheap's Mail Settings
  dropdown** away from Email Forwarding: every other option replaces it.
- **The list comes from the TOPMOST `X-Original-To`**, which Namecheap adds even for Bcc,
  and it must also be in `received_for`. A lower one was written by the sender. Resend's
  `headers` gives a repeated header as a JSON-array string, topmost first.
- **The local part must parse EXACTLY** (`utils/listAddress.js`): club, division and role,
  each at most once, any order, consuming the whole thing. Stockport's `indexOf` match lets
  `xhyde@` reach Hyde. No match is a drop, which is also what registrations@ is for now.
- **Nothing unrecognised is relayed through Mailjet**, not even to the results mailbox:
  spam relayed from our domain spends the sending reputation. Refusals are logged only.
- **A sender must be known AND authenticated.** Known: a `player_auth_email` login, or the
  contact address of a player at a real club (not No Club, where Stockport's seed rows are
  parked). Authenticated: DMARC pass, or DKIM pass where the domain has no DMARC policy.
  **SPF proves nothing** after a forward (it's checked against Namecheap, which our SPF
  includes), and DKIM with DMARC failing is somebody else's domain signing.
- **Each league address on a message is a separate Resend email.** A person on two of the
  lists is deduped by `Message-ID` + sha256(address) in `inbound_email_delivery`, never by
  `email_id`. A Mailjet failure releases its claims and answers 500 so Resend retries.
- **`getEmails({ inDivision: true })`**: without it a role-only list also reaches
  role-holders parked at No Team (63 addresses against 37, Nov 2026). The admin
  `/admin/distribution` page does not set it.
- **The Svix signature covers the raw bytes**, so `app.js` mounts `express.raw` on
  `/webhooks/resend` *above* the global JSON parser. Unset `RESEND_WEBHOOK_SECRET` or a bad
  signature 404s.
- **Resend's free plan receives 100 a day, spam included.** The admin page counts per day.
  An address that attracts spam gets its own Namecheap forward, out of the catch-all.
- **Mailjet refuses `List-Id` in `Headers`** (send-0011, the whole send fails) and has no
  property for it, so forwards carry `X-Tameside-List` instead, which the loop guard reads.
  Check a new header with Mailjet's `SandboxMode: true` before shipping it.
- `test` as a word in the subject sends only to the results mailbox, listing the recipients.
- `migrations/inbound-email.sql` must be applied before the webhook is enabled.
- **`registrations@` is a queue, not a list** (BL-04 step 6, Nov 2026; Stockport's
  `90cb07f`). `controllers/playerRequestController.js` stores the mail in
  `registration_request` with the names `utils/registrationEmail.js` (verbatim port) reads
  out of it, for `/admin/player-requests`, whose buttons write through the roster API. The
  `QUEUES` map in the inbound controller catches it **before** the list parser. Same sender
  gate as a list, unlike Stockport's allowlist + `dkim || spf`, so a secretary can write
  directly; a refusal is listed on the queue page, never forwarded (Stockport forwards it).
  `migrations/registration-request.sql` first.
- **`rearrangements@` is the same kind of queue** (Stockport's `679e460`):
  `controllers/rearrangementRequestController.js`, `rearrangement_request`,
  `/admin/rearrangements`. `utils/rearrangementEmail.js` (verbatim) reads the dates and
  clubs; the page proposes a fixture and new date, flags a non-home night, a clash, a
  past or out-of-season date, an already-moved fixture and a refusal, and **Apply** is the
  one write: `Fixture.rearrangeById`, row-locked, 409 for anything not
  outstanding/rearranging (a Lewis Shield tie's replacement keeps its `lewis_round` and
  handicap), with the request's outcome recorded in the same transaction. Unlike
  Stockport's queue, a captain can write directly, so an email may be a proposal rather
  than a settled change. `migrations/rearrangement-request.sql` first.
- **Write jsonb with `sql.json(value)`, never `${JSON.stringify(v)}::jsonb`.** postgres.js
  JSON-encodes a parameter the server types as jsonb, so the stringified form is stored as
  a jsonb *string*, and every mock-backed test still passes. Found by rehearsal.
- Rehearsal of the SQL (rolled back) and the real list sizes: see the BL-04 brief.

### Event pages (`/event/:id`)

A fixture's public page: a preview before the match (table places, form, how settled each
line-up is, previous meetings, the forecast) and a short report after. Ported from
Stockport's `6801d52` as backlog rows 3 and 4 (Nov 2026). The copy is
`utils/fixturePreview.js`, the JSON-LD `utils/structuredData.js`, the forecast the nightly
team-strength run's nameless `public` block (`TeamStrength.forecastFor`).

- **No player is ever named**, in the copy or the forecast. The scorecard link shows only to
  those `/scorecard/fixture/:id` admits (`authz.mayViewClubs`), and that page is then
  `private, no-store`.
- **JSON-LD is passed as `jsonLd`, never keyed off the title.** `header.ejs` used to emit
  the SportsEvent only when the title contained "Event" (with invented property names), so
  the page's new match-first `documentTitle` would have dropped it silently. The homepage's
  fixtures use the same builder (`app.locals.sportsEventJsonLd`).
- `header.ejs` takes `documentTitle`, `metaDescription` and `ogImage` overrides; a played
  match's `og:image` is its result card.
- **Our card is 8 men's, 2 ladies' and 8 mixed games**, so "the edge" in a type is 60% of
  that type's games, not Stockport's 3.6 of 6. A Lewis Shield tie is also a league match
  (below), so it gets table places and a forecast, with a line saying the cup is settled
  on points plus the handicap; the report never says who went through.
- Each extra (context, forecast, table) fails on its own and leaves its section out; a test
  that renders the page must stub `Fixture.getMatchContext`, `TeamStrength.forecastFor` and
  `League.getRunIn`, or it opens a DB connection.
- **The venue map loads on tap** (Stockport's HARD-46, 24 Nov 2026), like `/info/clubs`. The
  Maps loader in the page is a stub that fetches nothing until `initMap` runs from the button;
  eager, it was ~800 KB, the page's LCP and a Places lookup on every visit. **The Maps key
  refuses localhost** (Places 403s), so a local map always fails; check it by serving the
  local HTML at the production origin with Playwright's `page.route`.
- Dates are `utils/ukDate.js`: by hand, in Europe/London. `fixture.date` is UK midnight, so
  a summer fixture read with the server's clock is the evening before.

### Club pages (`/clubs/:slug`)

One public page per club (Dec 2026, ported from Stockport's `club_public_page`):
`controllers/club_controller.js` `club_public_page`, `views/club-page.ejs`. Venue, club
night, the club's teams here, this season's next fixtures and recent results (each to its
event page), a link to `/contact-us?club=<id>` (preselects the club) and the club's website.
`/info/clubs` links each name to it; the sitemap and `/llms.txt` list every one.

- **Why:** `/info/clubs` was our busiest page in search (1,522 impressions in 90 days,
  mostly "badminton clubs near me") at 3.2% click-through, and one URL can't answer twelve
  local intents. Club names are searched too.
- **Nine of our twelve clubs also have a page on Stockport's site**, which already ranks for
  their names, and two near-identical pages for one club means Google shows one. So ours is
  about the club **in this league** (fixtures and results, which theirs doesn't carry), and
  links to the club's Stockport page, which links back. The list is
  `utils/siblingLeague.js`, by slug (`clubSlug` is a port of theirs, so slugs match); a club
  joining or leaving the other league means editing it. Hyde, Manchester Edgeley and Medlock
  are ours alone, and are where the pages are a clear gain.
- **`clubPath()` (`utils/siteUrl.js`) is the one builder** of the URL, like `eventPath`.
  `Club.getPublicClubs` is the one list (clubs with a team in a division, minus No Club), read
  by the page, the sitemap and nothing else that could disagree.
- **The SportsClub JSON-LD is `utils/structuredData.js` `sportsClub`**, on the club page and
  once per club on `/info/clubs`. It replaced literal JSON in `header.ejs` that hardcoded
  "Cheshire", picked the town from a list of Stockport's towns, put the club's website in
  `url` and leaked `row` as a global. **The club night's day comes from the text, not the
  `clubNight` column** (Stockport's order is the other way): Edgeley's column says Sun and its
  text "Thursday 8pm", and markup must agree with what the page shows.
- Names no captain, secretary or player. No Lewis Shield label on fixtures: the cup's rows
  include ties that may never happen, and each is a league fixture anyway.
- `test/integration/club-pages.test.js`, `test/structured-data.test.js`.

### Absolute URLs — never from `req.headers.host`

`utils/siteUrl.js` owns the site's public address. Anything that must be absolute — links
in emails, the Auth0 logout `returnTo`, webhook payloads, `rel=canonical` — goes through
`siteUrl()` / `absoluteUrl(path)` / `canonicalFor(req)`, which read `SITE_URL` (default
`https://tameside-badminton.co.uk`).

**tameside-badminton.co.uk resolves to Firebase Hosting, which proxies to Cloud Run and
REWRITES the Host header.** Proven by experiment 2026-09-02: a request sent to
`https://tameside-badminton.co.uk/hostprobe-…` was recorded by Cloud Run as
`https://tameside-site-p6gfjwl72q-nw.a.run.app/hostprobe-…`. So in production
`req.headers.host` is **always** the run.app hostname and the domain the visitor typed
**cannot be recovered from the request at all**.

What that broke, and why it looked like a scorecard bug: the results-secretary email built
its links from `req.headers.host`, so it sent
`https://tameside-site-…a.run.app/populated-scorecard-beta/2164`. Clicking one puts the
browser on the run.app origin, and then

1. `secured` stores `returnTo` and sets `__session` — for `*.a.run.app`;
2. `/login` goes to Auth0, whose callback is (correctly) `…co.uk/callback`;
3. the browser returns to the **`.co.uk` origin — a different cookie jar** — which does not
   send that cookie;
4. no OAuth state and no `returnTo`, so `/callback`'s `|| '/'` fires and you land logged in
   on the homepage having asked for a scorecard.

**No session store can fix this** — two origins cannot share a cookie. The only fix is to
never emit a run.app link. `test/site-url.test.js` has a repo-wide source assertion that
fails if `req.headers.host` / `req.get('host')` reappears anywhere outside the helper: this
was one expression copy-pasted into seven files, and it is exactly what gets reintroduced
from an older handler.

- **The app cannot detect which origin the browser is on**, so a "redirect to the canonical
  host" middleware is NOT safe here — it would loop on every page. Don't add one.
- **Emails already sent still contain run.app links** and will still misbehave. Editing the
  host in the address bar is the workaround.
- The `.replace('.com', '.co.uk')` chains that used to decorate the canonical-url code were
  earlier attempts at the same problem; they could never work, because a run.app hostname
  contains no `.com` to replace.
- **`header.ejs` renders `rel=canonical` and `og:url` on every page** (Nov 2026), from
  `res.locals.canonical`, which `app.js` sets per request with `canonicalFor(req)` (tracking
  params stripped). Before that nothing rendered it and every page's `og:url` was the
  homepage. It matters more than it looks: the run.app host serves the whole site too.
- `AUTH0_CALLBACK_URL` is `https://tameside-badminton.co.uk/callback`, which is correct and
  should stay on the custom domain.

### Crawlers: robots.txt, sitemap.xml, llms.txt

All three are generated per request (`controllers/crawlerController.js`), cached an hour.
Built Nov 2026 to make the site findable by search engines and AI assistants, which answer
from the same indexes. **The rule: anything that needs a login is neither crawlable nor
indexable; everything public is both.**

- **robots.txt is derived from the route table** (`utils/robots.js`): every GET whose
  `access.*` declaration isn't `public` becomes a `Disallow`, so a new `member` route is
  blocked without anyone editing a list. Parameters become `*`, never a bare prefix —
  `/player/:id/update` needs a login but `/player/:id` is public. Public routes that are
  still not for crawlers (`/login`, `/api/`…) are in `EXTRA_DISALLOW` with a reason.
  `test/integration/crawlers.test.js` checks the real router both ways.
- **Every non-public access level also sends `X-Robots-Tag: noindex, nofollow`**
  (`declare()` in `middleware/access.js`), redirects to `/login` included.
- **It replaced a 3,548-line copied per-bot blocklist that disallowed CCBot** (Common Crawl,
  a main AI training corpus). The AI crawlers are now named in the one `*` group on
  purpose. Don't bring a blocklist back: the bots that matter ignore it.
- **The sitemap lists public HTML pages only**, club pages included. Not `/teams`, `/clubs` (JSON), `/team/:id`
  or `/player/:id` (they answer JSON, as does `/fixtures/*`, the club-site feed below), not player stats pages (a page per
  named person isn't something to push at crawlers), not past seasons' events (they 404).
  `Fixture.getForSitemap` uses the event page's own inner joins, so a listed event renders.
- **`eventPath()` (`utils/siteUrl.js`) is the one builder of `/event/…` URLs**: homepage
  link, SportsEvent markup, sitemap. Three spellings would be three URLs for one page.
- **`/llms.txt`** (llmstxt.org) is built from `Club.clubDetail`, the same query as
  `/info/clubs`, so club nights and venues can't drift. Keep it to facts the data holds.

### Public fixtures feed (`/fixtures/*`)

**Club websites read it**: Hyde's (`~/hydewebsite`, `scripts/scrape-fixtures.mjs`) and the
Remnants calendars (`~/remnants-badminton`, `scripts/build-calendars.mjs`) fetch
`/fixtures/club-Hyde` daily, as they do Stockport's. It is `controllers/fixturesApiController.js`:
filters `club-`, `team-`, a division, `season-YYYYYYYY` (or `?season=`) for any season with a
snapshot, CORS open, cached ten minutes. **The fields are an allowlist (`FIELDS`) and hold no
player**; it used to send whole rows with every line-up's player ids.

- **On 11 Dec 2026 it was turned into a redirect because "nothing read it"**, and both sites
  froze for five days. Their jobs log the failure and keep old data, so they stay green. Before
  changing a public JSON route, grep the sibling repos in `~` for its URL.
- An unknown season is a 404, never the current season's rows. `test/integration/fixtures-feed.test.js`.

### Static assets and caching

`utils/assets.js` owns both the versioned URL and the `Cache-Control` on `/static` and
`/scripts` (ported from Stockport's HARD-42, Oct 2026). Firebase's CDN honours our header
and **has no purge**, so a long cache is only safe on a URL that changes with the file:

- `assetUrl('/static/...')` appends `?v=<sha256, 12 hex>`. **That exact hash** gets a year,
  `immutable`; a *different* hash gets `no-cache` (two revisions overlap during a deploy, and
  the new page's URL must not pin the old bytes); no `?v=` gets an hour; generated images
  get `max-age=0`. **Use `assetUrl` for anything a view links**, or it revalidates hourly.
- **The header is set only when a mount will actually serve the file.** A public max-age
  on a missing URL is held by Firebase past the deploy that adds it (Stockport hit this).
- `/scripts` serves `VENDOR_DIRS` only (`bootstrap/dist`, `ejs`, `jquery/dist`), not all of
  `node_modules`. Add a directory there before a view links into it.
- **jQuery loads only where a page asks for it**: `include('footer.ejs', { useJQuery: true })`,
  self-hosted 3.7.1. It used to be on every page from `code.jquery.com`, parser-blocking,
  including the homepage that calls none of it. A page that uses `$` without opting in
  renders fine and throws `$ is not defined` in the browser — `test/jquery-opt-in.test.js`
  catches that, through the DataTables partials too. Prefer plain JS for a new page;
  `/info/clubs` and `/contact-us` were moved off it for a few lines each.
- It replaced a flat 30-day max-age on every file, versioned or not — so `main.js`, which
  wasn't versioned, could sit stale at the CDN for a month after a deploy.
- `test/integration/static-asset-caching.test.js` renders `/privacy-policy`, not `/rules`
  as Stockport's does: `/rules` calls Contentful. (It used to never answer at all when
  Contentful failed, `.catch(console.error)`; it 500s now, and `_contentfulClient` can be stubbed.)

**Icons are inline SVG — there is no icon font.** `<%- icon('trophy') %>` (`utils/icons.js`,
ported from Stockport's HARD-44) reads the Font Awesome package's `svgs/` at render time.
Font Awesome's CSS and webfonts are out of `style.css` (339 KB → 236 KB raw) and the
157 KB `fa-solid-900.woff2` is no longer fetched. So:

- **An `fa-` class renders as nothing**, silently. `test/icons.test.js` fails on one.
- Names are **Font Awesome 6 file names** (`xmark`, `circle-check`, `table-cells`), not v4
  aliases; an unknown name throws at render. `{ variant: 'regular' }` for the outline style.
- `icon('shuttlecock')` is the nav's brand mark: Free has no `shuttle-badminton` (Pro only),
  so the two places that asked for it had rendered **blank** until this.
- `icon-float` reproduces the old global `.fa` rule (30px, floated) for the `/results`
  header icons that relied on it. Style an icon with `.icon`, never `i`.
- Output is double-quoted, no newlines: safe inside a single-quoted JS string.

### Security headers

`helmet` is mounted first in `app.js`, so every response gets the headers: pages, static
assets, 404s and `/health`. The policy, its reasons and the enforcement checklist are in
`utils/securityHeaders.js`. Ported from Stockport's HARD-12 (baseline 4 Nov 2026,
allowlist 24 Nov 2026).

**Two CSP headers.** The enforced one is the baseline only (`frame-ancestors`,
`base-uri`, `object-src`, `form-action`), which names no source of scripts, styles or
images and so cannot blank a page. The resource allowlist goes out as
`Content-Security-Policy-Report-Only`; violations are POSTed to `/csp-report`
(`controllers/cspReportController.js`) and logged as `csp-report: <directive> <blocked>`
(structured, in Cloud Logging). `CSP_ENFORCE=true` merges the allowlist into the enforced
header; unset it to roll back. **Set in production since 1 Dec 2026.**

- **Enforced since 1 Dec 2026** (`CSP_ENFORCE=true`, revision `00389-wt6`), after all four
  checks in `utils/securityHeaders.js`. They are now the checklist for any change to the
  allowlist, since a wrong entry blocks rather than reports. Rollback:
  `--remove-env-vars=CSP_ENFORCE`.
- **`connect-src` reports naming our own pages with `?cb22=…`** come from a browser
  extension of a superadmin's, fetching admin links without the session cookie: each is
  redirected via `/login` to Auth0, and CSP reports the pre-redirect URL. Not a fault.
- **No templating in the browser.** The scorecard pages used to build their `<option>`
  lists with client-side EJS, which compiles with `new Function` and needs
  `'unsafe-eval'`: enforcing left every wizard dropdown empty (12 e2e failures).
  `static/js/form-options.js` (`FormOptions.fillTeams` / `fillPlayers`, Stockport's
  `9e6f2df` API) builds them with DOM calls, and `/scripts` no longer serves `ejs`. Its
  output is ours, not Stockport's: placeholder `value="" disabled selected`, "No Player"
  options last. Never add `'unsafe-eval'`. `test/form-options.test.js`.
- **`'unsafe-inline'` stays in `script-src`** (~86 inline handlers). The policy restricts
  where scripts load from, not inline script. Removing those is Stockport's HARD-15.
- **Ours, not Stockport's:** `frame-src blob:` (the PDF preview iframes),
  `img-src data: blob:` (photo and document previews), and `form-action` includes the
  Auth0 domain (Chrome checks it on every redirect a submission follows, so a POST from an
  expired session → `/login` → Auth0 would otherwise be blocked).
- **The photo upload is a browser PUT straight to S3**, so the bucket is in `connect-src`
  (both host spellings, derived from `S3_BUCKET_NAME`). Playwright never performs it;
  only a real upload proves it.
- **CSP checks every hop of a redirect and reports the pre-redirect URL**:
  `cdn.quilljs.com` 301s to `cdn.jsdelivr.net`, so a violation can name a host that is
  plainly on the list.
- A page with no reports may be clean or unvisited. Check the request log before reading
  anything into silence.
- Adding a CDN `<script src>` or stylesheet to a view: add its host to the allowlist with
  the template named. `test/security-headers.test.js` scans `views/` and fails otherwise;
  runtime-injected hosts only show up in the reports.
- CORP is `cross-origin` because our images are shown elsewhere (emails, link previews).
  HSTS is set without `includeSubDomains`. Firebase sends HSTS too, but only on the
  custom domain.
- `test/integration/security-headers.test.js`, `test/integration/csp-report.test.js`,
  `test/security-headers.test.js`. `CSP_ENFORCE=true npm run test:e2e` runs the browser
  suite enforcing.

### Route access declarations

**Every route's first middleware says who may call it** — `access.public`, `member`,
`memberThen('…')`, `superadmin`, `superadminApi`, `cron(requireCronCaller(…))`,
`token('…')`, `devOnly` (`middleware/access.js`, ported from Stockport's REARCH-04, Nov
2026). The gates themselves live in `middleware/secured.js`. **`docs/routes.md` is the
generated table** and the review signal: a route that opens shows up as a one-line diff.
After adding or changing a route, run
`UPDATE_ROUTE_TABLE=1 node --test test/integration/route-access.test.js` and read the diff.
`test/integration/route-shadowing.test.js` fails if one route hides another.

- **`memberThen('…')` enforces the login only.** The rest (own club, own scorecard) is
  still checked in the handler, and the label is there so the table doesn't overstate it.
- **The `/admin/*` routes moved from `secured` + an in-handler `isSuperAdmin` to
  `access.superadmin`**, with the handler checks left in as a second line. So a refusal
  is now the central handler's 403, before the handler runs. The exceptions are
  `/admin/results/*`, which captains use ("Results Detail"), and
  `/admin/team-registrations`, which is `memberThen('club access')`.
- Found and fixed by doing this: `/fixture-gen` and its publish action were `secured` only,
  and publish rewrites the live season's fixtures. A public route shadowing a `secured` one
  (`/players/club-…`) was deleted with its string-concatenated SQL. So were the unreachable
  duplicate `/admin/results/:division/:season` and `/admin/info/clubs`, a copy of
  `/info/clubs`.

### Sessions

`express-session`, cookie name `__session`, **stored in Postgres** —
`utils/sessionStore.js`, table from `migrations/session-store.sql` (applied to production
2026-09-02).

**There was no `store` at all until then**, so it used the built-in `MemoryStore`: one
object, per Node process. This service runs with `maxScale 4`, **session affinity OFF**
and `minScale 0`, so a session was valid only on the instance that created it and every
session died when the service scaled to zero. `Warning: connect.session() MemoryStore is
not designed for a production environment` was in the Cloud Run logs several times a day.

The symptom was the **login round trip**, which is three hops — `/login`, Auth0,
`/callback` — any of which can land on a different instance:

- **OAuth state lost** → `passport.authenticate` finds no user and `/callback` redirects
  back to `/login`. Reads as "the link just fails".
- **`returnTo` lost** → the callback's `|| '/'` fallback fires and you arrive at the
  homepage instead of the page you clicked.

It was always broken, and it became reachable far more often when
`GET /scorecard-photo/:id` replaced the public S3 URL in the results-secretary email,
because that turned a link needing no session into one that forces the whole round trip.
It had also silently broken the registration-import **review → apply** handover, which
parks the parsed document in the session — fine locally, where there is one process, and an
intermittent "that review has expired" in production.

> **This was not the cause of the "emailed link dumps me on the homepage" report**, though
> it looks identical. That was the Host rewrite putting a `*.a.run.app` link in the email —
> see **Absolute URLs** above. Both bugs are real and both had to be fixed; when a session
> appears to vanish across the Auth0 round trip, check which ORIGIN the browser is on before
> assuming the store.

- **Not `connect-pg-simple`.** It needs `pg`, and this app uses `postgres` (postgres.js).
  A second driver means a second pool, and `POOL_MAX` (5) × `_MAX_INSTANCES` (4) ≤ 60 is
  a hard ceiling that `test/db-pool.test.js` asserts. A store on the existing `sql` adds
  no dependency and opens no pool.
- **`touch` is not optional here.** The app runs `resave: false`, so a session that is
  read but not modified is never written back; without `touch` its `expire` never moves
  and an admin is logged out mid-session at a fixed time after logging in.
- **The cookie sets no `maxAge`**, so `session.cookie.expires` is null and the row would
  have no TTL at all — hence the 24h default in `expiryFor`. `test/session-store.test.js`
  fails if a `maxAge` appears, so the two can't drift apart silently.
- **Cost is paid by admins only.** express-session calls `get` only when the request
  carries a `__session` cookie, and `saveUninitialized: false` means anonymous visitors
  never get one. The public pages that carry the traffic touch the store not at all.
- **Apply the migration before deploying**: without the table every session read throws
  and nobody can log in.
- **A `secured` link in an email costs a full Auth0 login**, which is the intended
  security posture. Stockport avoids that with a signed per-draft token (their HARD-03) and
  Tameside has no equivalent — **decided 2026-09-02 not to build one**: in practice only
  the results secretary opens these photos and is normally already logged in, so the token
  would be machinery for a problem nobody has. Revisit only if photo review is ever shared
  out to captains.

> The browser error reporter (`views/header.ejs`) reports `console.error` too, so a stray
> one used as a debug log sends a `client-error` per page load. One in the scorecard upload
> path (logging the S3 URL) did exactly that under browser Sentry — JAVASCRIPT-1VD. Use
> `console.log` for debug output in the browser.

### Authorization

**Postgres is the single source of truth; Auth0 only proves identity.** Site-wide role
used to live in Auth0 `app_metadata` custom claims while club roles (`teamCaptain`,
`clubSecretary`, …) lived on the `player` table — two sources for one question. The
claims now come from the player table (`migrations/player-auth-roles.sql`), ported from
Stockport's `23a5cea` + `551b6e8`.

- `player.role` — `'admin'` (scoped to that row's own club) or `'superadmin'`; NULL
  means no site role. **Deliberately not derived** from the club-role flags: ticking
  "teamCaptain" must not silently grant site access.
- `player."statsAccess"` — read by nothing since the stats pages were scoped by player
  link (Nov 2026); no longer carried on the session user. `getAuthRoleByEmail` still
  matches on it.
- `player_auth_email` (`migrations/player-auth-email.sql`) — encrypted login addresses,
  **many per player**. This is the login→player link, and it is very often *not* the
  registered contact email: only 34 of 101 Tameside role-holders matched on
  `playerEmail` alone. Only `setAuthRole` writes here, only when given an address, and
  it **adds** rather than replaces — so an ordinary player edit can't remove the link
  the lookup depends on.
  - Several per player because one person genuinely has several Auth0 identities. The
    league results mailbox exists as both `stockport.badders.results@` and
    `tameside.badders.results@` and **both are superadmin**; the original single
    `player."authEmail"` column could hold one, so the other silently lost its role.
    Three further addresses in the tenant carry two Auth0 identities each (a password
    `auth0|…` login and a Google `google-oauth2|…` login).
  - `player."authEmail"` is superseded and no longer read or written. Left in place as
    the rollback path — drop it once this has been through a real cutover.

**`req.user` is our own `SessionUser`** (`utils/sessionUser.js`, `// @ts-check`;
Stockport's REARCH-09 A, `9485000`, ported 24 Dec 2026): `{ id, email, name, emailVerified,
role, club, player? }`. The Auth0Strategy verify callback in `app.js` builds it with
`SessionUser.fromLogin` from `Player.getAuthRoleByEmail()` and the account link, and the
session stores that. Until then `req.user` was the raw passport-auth0 Profile with our roles
written into Auth0's claim namespace (`_json['https://my-app.example.com/role']`, `/club`,
`/stats`) and read back by those keys, a Profile has no `email`, and `header.ejs` copied the
whole Profile (`_raw` included) into `localStorage` on every logged-in page so the scorecard
wizard could read one address from it. The wizard's address is rendered in now, and the
header clears the old item. Consequences worth knowing:

- **`utils/authz.js` asks every question** (`isSuperAdmin`, `isAdmin`, `role`, `userClub`,
  `hasClubAccess`, `scopeToAdminClub`, `memberClub`, `scopeStats`, `mayViewClubs`,
  `userEmail`); views read `user.role` / `user.club` directly. `middleware/devMode.js`
  builds its mock through `fromLogin`, so it can't drift. `test/session-user.test.js` fails
  on a claim URL or a Profile field (`_json`, `emails`, `displayName`, `nickname`,
  `user_id`, `tameside`) read off `req.user` in JS or `user` in a view.
- **Sessions stored before 24 Dec 2026 are upgraded in `deserializeUser`**
  (`SessionUser.upgrade`), so the deploy logged nobody out; checked against old-shaped
  rows in the local store (superadmin, club admin, unlinked, unknown). **Remove its
  old-shape branch and those tests after 1 Jan 2027.**
- **One query per login, not per request** — the user is serialised into the session.
  So **a role change only takes effect on that person's next login** (decided again
  24 Dec 2026, for both sites: roles change too rarely to pay for a per-request read).
- **A DB failure at login grants no role rather than failing the login.**
  Authentication now touches Postgres; blocking login on a DB blip would take the whole
  site down. Logged as `[authz] role lookup failed at login` and sent to Sentry.
- **A superadmin's `club` is null.** It was the string `'All'` until Dec 2026, which is not a
  club name: Stockport shipped `/manage-players/club-All` to its own superadmin that way
  (`ce6250d`). `club` is set for an admin only; a member's club is on `player`.
- **Roles moving to the DB puts far more people in the `admin` branch.** Stockport's
  127 club captains landed there and found a crash nobody had hit (`72f54fa`). Browse
  as `DEV_ROLE=admin` before believing a change is safe.
- **`app_metadata.betaAccess` looks dead and is not.** Nothing in either repo reads it;
  a separate Auth0 **Action gates real login on it**, and the tenant is shared. The
  PATCH in `models/auth.js` must stay.
- **The "add metadata" post-login Action is gone** (detached 5 Nov, deleted 1 Dec 2026). It
  copied `app_metadata` `role`/`club`/`stats`/`messeradmin` into the ID token; both sites
  set every claim they read from their own database at login (league-site `app.js` fails
  the login instead of falling back), and no other application in the tenant reads them.
  The tenant's Actions are now `Preapproval` and `league assignment` (post-login),
  `set site param` (pre-registration) and `email webmaster` (post-registration).
  **The stale `role`/`club`/`stats` keys are gone from `app_metadata` too** (1 Dec 2026,
  `tools/strip-auth0-claims.js --commit`, 101 of 120 accounts; old values in a gitignored
  `scripts/auth0-app-metadata-before-strip-*.json`). What is left in the tenant is
  `betaAccess` (113), `league` (48) and Stockport's `messeradmin`/`team` (1 each).

Approving a new signup and assigning a role are one step: `GET /approve-user/:userId`
renders `views/approve-signup.ejs` (superadmin only, pure display), and the POST does
everything. Both used to be a single **unauthenticated GET with side effects**, so a
mail scanner prefetching the link in the notification email could approve someone.

The central error handler in `app.js` honours `err.status` for 4xx: an expected 403/404
answers with that status and **no Sentry event**. Before this, every `next(...)`
rendered a 500 and spent an event — and several call sites passed a bare **string**,
which carries no status at all.

#### Migration ordering

`migrations/player-auth-roles.sql` **must be applied before this code is deployed**.
Without those columns, `getAuthRoleByEmail` throws on every login and the fail-safe
path grants nobody a role — i.e. every admin silently loses access. Additive and
idempotent, so it's safe to run first and safe to re-run.

Migrations have a runner now: `node tools/run-migration.js <file.sql>` (dry run by
default, `--commit` to apply, `--list` to see them). It sends the file whole via the
simple query protocol rather than splitting on semicolons — `player-auth-roles.sql`
contains a `DO $$ … $$` block whose body has its own semicolons, and splitting mangles
it. Applied to production 2026-08-30.

**The runner keeps a ledger**, `schema_migrations` (`migrations/schema-migrations.sql`,
Stockport's HARD-32): one row per file with a sha256 of its bytes, written **in the same
transaction** as the file, so a row means it applied. Re-running a recorded file is a no-op;
an edited one is **refused** — write a new migration for the difference. A database with no
ledger refuses everything but the ledger file. `--status` lists every file against the
record; `--record-only --commit` records a file without running it (a backfill, only on
evidence from the schema). `clone-season.sql` is the one `REPEATABLE` file: it is
`CREATE OR REPLACE FUNCTION`, so an edit re-runs it and updates its row.

When the ledger was built (2 Nov 2026), a read-only probe of each file's effect showed 18
of 19 on production — including `clone_season`'s body, byte-for-byte — and those were
backfilled. The 19th, **`validate-club-contact-fks.sql`, written 17 Sep "to be applied", had
never been run**: nothing could say so until now.

#### Which player is a login (Nov 2026)

**Stockport approving someone lets them log in here.** `betaAccess` is one flag in the
shared tenant, set by either site's approve page. Measured 5 Nov 2026: of 135 accounts able
to log in, 83 had no player row here, 46 of them Stockport's. So "logged in" says nothing
about being a Tameside player — which is why `member` no longer means "logged in" (below).

- **`player_auth_account`** (`migrations/player-auth-account.sql`) links an Auth0
  `user_id` to a player. Keyed by account because the address is encrypted and can't be
  indexed: matching every player by address would decrypt the table on every login (that
  is why `getAuthRoleByEmail` stays limited to role-holders). The role lookup is unchanged.
- **Login records the player as `req.user.player`** (`{ id, club }`; `tameside` with
  `playerId` before Dec 2026), NOT in `req.user.club` — `hasClubAccess` reads that, so a
  member carrying it would get a club admin's roster and form access. `club` is null at No
  Club. The link lookup has its own catch in `app.js`: a failure costs the link, never the
  role, and leaves `player` **absent** (unknown), never null (unlinked). Stockport's
  SessionUser has `playerId` only; ours keeps the club and the three states.
- **Stats pages: superadmin sees all, a linked member their own club, nobody else**
  (`authz.scopeStats`, `test/integration/stats-scoping.test.js`). The `statsAccess` flag is
  no longer read for them. When the link is unknown, a club admin's falls back to
  their own club.
- **Line-ups and player data follow the same rule (23 Nov 2026)**, after Stockport's
  lockdown: `/fixture-players`, `/playerStats/:id`, `/elo-chart` and its two APIs. A
  scorecard (`/scorecard/fixture/:id`) is the superadmin's or either club's
  (`authz.mayViewClubs`), checked before any player is read. All of them were public.
  `GET /player/:id` (`SELECT * FROM player`, site role included), `/team/:id` and
  `/tables-social` were deleted; `/clubs` answers id, name and venue only. `/players` (the registrations list) is own club only, superadmin all; another club in the URL is a 403. **Nothing public
  may name a player in a line-up or a game.** `/eligiblePlayers` is any login, not
  club-scoped: a captain entering a result needs the other side's players.
  `test/integration/line-up-gating.test.js`, which also checks `/eligiblePlayers` for any
  club's member.
- **A superadmin makes every link. No self-service claim, by decision**: anyone can pick
  "Dave Lee from Hyde", and a login address often says nothing about who someone is.
- **`member` means a Tameside login (23 Nov 2026): linked to a player, or holding a site
  role** (`linkedGate` in `middleware/secured.js`). Anything else gets the 403
  `views/not-linked.ejs` page (`memberApi`: 403 JSON). Measured first: of 112 accounts able
  to log in, 88 linked and 22 Stockport-only. Every logged-in account PostHog had seen in
  120 days was linked, and the one unlinked account to have filed a scorecard this season
  (a Mellor captain whose Auth0 claim said New Mills) was linked the same day. A role
  counts because the results mailboxes are superadmins, not players.
  - **`tameside` absent means unknown**: a session from before linking, or a lookup that
    failed at login. It gets one fresh login per session (`/login` re-runs the lookup), then
    is let through. A DB blip must not lock a captain out of result entry, and that state
    can't be reached by choosing it.
  - So **a new captain cannot enter a result until a superadmin links them** on the screen
    below. That is the cost, and the point. `test/member-gate.test.js`.

**Linking is a screen, not a spreadsheet**: `/admin/link-auth-accounts` (superadmin, "Link
Logins" on `/admin`) lists every account that can log in: needs a player, probably
Stockport's, no login in two years (deletion candidates — the tenant is shared, so deleting
one removes it from Stockport too), and linked. Hints are the contact-address match and
name matches; a match at No Club is labelled "parked", because the October seed clean-up
parked ~200 Stockport rows there, so a Stockport account matching one is usually a
namesake. Most accounts have no usable name at all: a password signup's `name` is its
address. Linking **never writes a role**, and the account comes from the tenant by id, not
from the form (`test/integration/auth-link.test.js`). Until Nov 2026 it was the August
role-migration worklist and copied roles from the frozen Auth0 claims.

**Unused logins are culled monthly** (`docs/login-cull.md`, Nov 2026). `GET /tasks/login-cull`
emails our logins unused for a year; logging in to either site or the email's keep link
keeps them; a month later the rest are listed on the Link Logins page for a superadmin to
delete, from the shared tenant and from their player link. **Nothing is deleted
automatically, by decision.** "Ours" is linked here, or unlinked and signed up here
(`league = 'tameside'`); Stockport culls the rest and must skip anything in
`player_auth_account`. The keep link is a GET showing a button and a POST doing it, because
mail scanners prefetch. **A warning that bounces is listed at once** ("warning bounced"):
the account id rides out as Mailjet's `EventPayload` and back on the `/webhooks/mailjet`
bounce, since Mailjet accepting a send is not delivery (Virgin refused 1 of the first 25).

The classification rules live in `utils/authMigration.js` — committed, unlike the
scripts, because the cross-league rule is the part worth keeping.

Backfill (one-off, `scripts/` is gitignored). `audit-auth-roles.js` is read-only and
runs on either side of the migration, reporting which mode it's in; `backfill` refuses
to run before it. Its **cutover gate has two conditions**, not one: an empty MISMATCHES
list alone is not a pass, because it only compares accounts the lookup already resolves
— before the backfill it's empty *because* nothing has been migrated.

```bash
node scripts/audit-auth-roles.js                     # 1. read-only. pre-migration: how many
                                                     #    role-holders match on playerEmail alone
# 2. apply migrations/player-auth-roles.sql
node scripts/audit-auth-roles.js --csv > roles.csv   # 3. now proposes dbPlayerId per account
# 4. review roles.csv: fill dbPlayerId where blank, delete stale/test accounts
node scripts/backfill-auth-roles.js roles.csv        # 5. dry run
node scripts/backfill-auth-roles.js roles.csv --commit
node scripts/audit-auth-roles.js                     # 6. check the CUTOVER GATE. Then deploy.
```

The **cutover gate has two conditions**, and an empty MISMATCHES list alone is not a
pass: MISMATCHES only compares accounts the lookup already resolves, so before the
backfill it is empty *because* nothing has been migrated. The gate also requires nothing
"unreviewed" — an account that is neither linked nor named in
`scripts/accepted-unlinked.txt`. Accounts are named rather than counted on purpose: a
count silently absorbs the *next* unlinked account, so someone signing up tomorrow would
keep the gate green while quietly having no role. `--write-accepted` generates that file
from the current unlinked set.

**MISMATCHES means someone's admin scope moves**, not that the wrong person is linked.
After cutover an admin's club comes from `player.club`, so an account whose Auth0 claim
named a different club changes scope. A player at the placeholder club **"No Club"** ends
up scoped to nothing.

#### What the audit actually found (2026-08-30)

203 accounts in the tenant; **155 carry `role`/`club`/`stats`** (150 `admin`, 2
`superadmin`, 3 club-only; only **3** have the `stats` flag). **54 of the 155 belong to
Stockport** — their `club` claim names a club Tameside has never heard of.

Of the 101 that are ours, only **34 matched a player row on `playerEmail` alone** — the
concrete argument for `player_auth_email`.

**`app_metadata.league` is not an authorization signal.** It records which site someone
signed up on (`stockport` | `tameside`, set on 51 of 203) and was an abandoned attempt
at differentiating the two experiences. The pre-user-registration Action that sets it never
runs for social signups, so Google accounts had none; a post-login Action added 5 Nov 2026
tags an account created in the last hour, i.e. at signup, never an old one. The login cull
uses it for unlinked accounts only (`docs/login-cull.md`). It was briefly used here as a second
cross-league test, which wrongly held back **8 genuine Tameside admins** whose accounts
happened to carry `league=stockport` (Alderley Park, College Green, Disley — all real
Tameside clubs). The club claim is the only signal;
`test/integration/auth-link.test.js` has a test that `league` is ignored.

Other keys, for reference: `betaAccess` (162 — the login gate), `messeradmin` (1,
Stockport's), `team` (1). Anything not `role`/`club`/`stats` belongs to the other site
or to Auth0 itself; leave it alone.

**Deduplicate by email, not by `user_id`.** Three addresses have two Auth0 identities
each, and the lookup matches the address — so one link covers both, and counting
identities overstates the work.

`roles.csv` is gitignored — it holds every role-holder's email address.

### Season Detection

Single source of truth: **`models/season.js`**. `season.init()` runs once at boot
(in `app.js`) and resolves the current season from the DB — the season whose
`startDate` most recently passed (`SELECT name FROM season WHERE "startDate" <= now()
ORDER BY "startDate" DESC`) — then caches it. Call sites use `season.current()` /
`season.previous()` (both synchronous, cached). A date-based fallback (rolls over
~1 July) is used only if the DB lookup fails.

```javascript
const seasonModel = require('./season');
const SEASON = seasonModel.current(); // e.g. "20242025"
```

`season.getAll()` lists past seasons that have history (`team_season` rows, plus a
`hasLewis` flag), used by the DB-driven History nav and `/history` archive page.

Three helpers in `models/season.js` for a season name from a URL:

- `season.isValidName(name)` — format only: two consecutive four-digit years from 2012 on.
  Note `"null"` and `"undefined"` are truthy strings, so a bare `if (!season)` does **not**
  catch them (that was Sentry TAMESIDE-NODE-4, `relation "lewisnull" does not exist`).
- `season.hasHistory(season)` — any `team_season` rows? Cached probe.
- `season.hasLewis(season)` — any `lewis_season` rows? Cached probe. Tracked
  separately because not every season ran the competition.

A well-formed name can still have no data, so pair the format check with the relevant
existence probe and render the 404 page (`utils/render404.js` — keep its no-store header,
or Firebase's edge pins the 404 to a URL that later becomes valid).

#### Season history (Dec 2026)

A past season's page shows its teams, clubs, divisions, squads and Lewis draw **as they were**
(team ids are reused), while `fixture`, `game` and `scorecardstore` hold every season already.
Ported from Stockport's REARCH-02 (`docs/hardening/2728-rearch/REARCH-02-season-history.md`
in `~/league-site`). `migrations/season-history.sql`:

- **One history table per entity, keyed `(season, id)`**: `team_season`, `club_season`,
  `division_season`, `player_season`, `venue_season`, `lewis_season`. They replaced the
  `<table><season>` copies (`team20252026` …) that `clone_season()` made, which had no key,
  drifted from the live schema, and could only be read by splicing the season into a table
  name. **No contact column** (`playerEmail`, `playerTel`, `authEmail`, `club."contactUs"`)
  and no site role: `NOT_KEPT` in `tools/season-history-backfill.js`.
- **Read through the `<entity>_at` views, with the season bound**: history for a past season,
  the live table for the current one (history rows for the current season are ignored, so an
  early snapshot can't count twice). `models/seasonAt.js` gives each as a fragment:
  `` join ${seasonAt.team(season)} "homeTeam" on … ``. **Never build a table name from a
  season**: `test/no-season-table-names.test.js` fails on one. A season with no history and
  not current is simply empty.
- **The rollover is `tools/season-archive.js <season>`** (dry by default, `--commit`),
  recorded in `season_archive_run`. Run it at the end of the season, after the last squad
  change and **before the next season's `startDate`**: from that date the old season's pages
  read history only, and are empty until it runs (they used to fall back to the live
  tables). The daily missing-scorecards email warns 14 days ahead, and daily once overdue
  (`season.rolloverDue`). **Do not run `clone_season()` any more.**
- The old archives stay, unread, until a later migration drops them with `clone_season()`,
  a season after nothing has read them (not before Sep 2028).
- **`npm run test:db`** (`test/db/*.db-test.js`) runs against the local copy only, each test
  in a rolled-back transaction; skipped on any other database. `npm test` has no database.

> Legacy note: older code inlined `new Date().getMonth()` math (and it had drifted
> — players.js rolled over on 1 Aug, everything else on 1 July). That's all been
> replaced by the shared model; don't reintroduce inlined season math.

### Error Tracking (Sentry)

Server-side errors report to Sentry via `instrument.js` (required first in `app.js`)
and the central 500 handler. It's a **no-op unless `SENTRY_DSN` is set**, and only
sends when `NODE_ENV=production` or `K_SERVICE` is present (so local/dev/test never
ship events). The central 500 handler in `app.js` **must** be a 4-arg function
(`err, req, res, next`) — Express only registers error middleware by arity.
Read-only triage: `tools/sentry/sentry-issues.js` (uses `SENTRY_AUTH_TOKEN`).
**There is no browser Sentry** (Dec 2026, Stockport `f70fa7d`). Browser errors go to our
own `POST /client-error` (`controllers/clientErrorController.js`) and land in Cloud Logging
as `client-error:` WARNING lines: `jsonPayload.message =~ "client-error:"`. The browser SDK
had reported into **Stockport's** `javascript` project, for logged-in users only, and loaded
after the page, so it missed load-time errors; Stockport measured 3 issues in 90 days for
33 KB gzipped a page.

- **The listener is inline in `<head>`** in `views/header.ejs`: uncaught errors, unhandled
  rejections and `console.error`, from every production visitor, at most ten a page and each
  once, with the account id when logged in. It moves to a file with REARCH-07.
- **Gated twice**: `monitoringEnabled` at render time, and `window.tblServedByUs` at run time
  (https and our own hostname / `www.` / this service's run.app host, exact matches, shared
  with PostHog), so a *saved copy* of a page (Stockport's JAVASCRIPT-1VF, a `file://` share)
  does not report. `test/browser-error-reporter.test.js` runs the emitted script in a vm.
- **The collector answers 204 to everything** and strips query strings, control characters
  and extension frames. **We have no rate limiter**, so it has a per-instance budget of log
  lines a minute (`LOG_BUDGET`) and logs how many it dropped. Body capped at 16kb.
- No session replay in Sentry either — its 50 a month, shared with Stockport, ran out within
  days. PostHog records the scorecard pages.
- **CSP**: the Sentry hosts and `worker-src blob:` went with it. **Turning on canvas
  recording in PostHog needs `blob:` back in `worker-src`**, or recording stops silently.

### Logging (`utils/log.js`)

Every server log line goes through `utils/log.js`, a pino logger (Stockport's REARCH-09
part B, `56a42e7`, ported 24 Dec 2026). **No `console.` in app code**:
`test/no-console.test.js` fails on one in `app.js`, `server.js`, `controllers/`, `models/`,
`utils/`, `middleware/` (views are browser code; `tools/` and `scripts/` talk to a
terminal). `log.info('msg')`, or fields first: `log.error({ err, fixtureId }, '[x] failed')`.

- **On Cloud Run each line is one JSON object**: `severity` and `message` are Cloud
  Logging's names, the rest is `jsonPayload`. Before this a `console.error` had no
  severity at all, a multi-line value became one entry per line, and nothing said which
  request wrote it. So **query `jsonPayload.message`, not `textPayload`**:
  `jsonPayload.message =~ "\[ocr\] read failed"`, `severity>=ERROR`. Bracket prefixes
  (`[ocr]`, `[db]`, `[authz]`, `[push]`…) were kept verbatim. Older lines are text.
- **Every line in a request carries its trace** (`log.requestIds`, first middleware in
  `app.js`, from `X-Cloud-Trace-Context`), so the console's request view shows a request's
  lines under it; `jsonPayload.requestId` groups them in a query.
- **`[timing]` lines also carry `jsonPayload.timing { stage, step, ms, outcome }`.**
- **An error goes in as `err`**, through `serializeErr`: type, message, code, status,
  stack, nothing else (an SDK error's own properties can hold request config and tokens).
- **`mixin` returns a copy of the request's context, never the store.** pino merges each
  line's fields INTO the object `mixin` returns, so returning the store made every line's
  fields (an `err` included) ride on each later line of the request. Stockport's copy has
  that bug; `test/log.test.js` pins ours.
- **Debug is dropped in production.** Request bodies, mail bodies and contact details go
  there or nowhere. `LOG_LEVEL=debug` turns it on.
- Silent under `NODE_ENV=test`: a test that cares about a line spies on the logger with
  `test/helpers/captureLog.js` (`lines()` renders each call as the production JSON).
  Locally it prints one readable line per call, with the stack under an error.
- Sentry breadcrumbs, which its console integration used to collect, are added by the
  logger's `logMethod` hook.

### PostHog (analytics and session recordings)

Ported from Stockport 10 Oct 2026; **the site's only analytics since 2 Nov 2026**, when
Google Analytics was removed (Stockport `fac4037`, same day). `header.ejs` loads PostHog on
**every page** in production, for everyone except superadmins and only when served by us,
**after the `load` event** so `array.js` doesn't compete with the stylesheets and the LCP
image — except on a recorded page, which starts at once. It **records
sessions only on `/email-scorecard` and `/populated-scorecard*`** for logged-in users,
with inputs unmasked so the scores are visible. **Unset `POSTHOG_KEY` loads nothing.**
`test/browser-posthog.test.js` runs the emitted block in a vm.

- **`cookieless_mode: 'always'` is what lets it run without a consent bar.** Nothing goes
  in cookies or storage. The costs: no `identify()`, so the account id goes on every event
  as `account_id` (with `role` — `admin`/`member` — and, for an admin, `club`); and a
  visitor returning on another day counts as new.
- **A recorded page is NOT cookieless — it inits with `persistence: 'memory'`.** The
  recorder needs a client-side session and cookieless mode keeps none (`$session_id` is
  assigned server-side), so with cookieless everywhere no recording was ever stored —
  events carried no `$window_id`. Memory still writes nothing to cookies or storage, so the
  no-consent position holds; each page load is its own recording. Found and fixed by
  Stockport (`9141840`), ported 12 Oct 2026.
- **The PostHog project is Stockport's too (same key).** Every event carries `league`
  (the hostname). Filter on it, or the numbers are both sites added together.
- **`window.tblTrack(name, props)`** sends named events (the scorecard wizard's steps and
  OCR, the homepage `section_view`). `scorecard_player_not_chosen` is a line-up list
  opened empty and left empty (`static/js/player-not-chosen.js`): a captain who can't find
  a player, usually one not registered yet (fixture 6080, Dec 2026). `tblTrack` is always
  defined, so callers never check, and
  **queues** anything fired before PostHog's async script is ready (bounded at 50), sent
  once it is. It used to drop them, which lost every homepage section already on screen at
  load — `outstanding` was never recorded. It matters more now PostHog starts after load.
  Stockport's is `sblTrack` (still drops; they track no sections, so left alone).
  `{ leaving: true }` sends at once, for an event right before a navigation (the filter
  toolbar's `filter_applied`). Stockport's `roster_change` was **not** ported: our roster
  editor is superadmin-only and PostHog never loads for a superadmin, so it could not fire.
- **PostHog drops events from automated browsers.** A Playwright check sees nothing unless
  it sets `opt_out_useragent_filter: true`.
- **Google Analytics is gone** (2 Nov 2026), so the site sets no analytics cookie and has
  no consent banner to build. **Don't add a tracker that sets one.** (A "Maps iframe on
  `/rules`" in older notes never rendered: it was gated on a title the page never has, and
  was deleted.) Google Maps on `/club/:id` and reCAPTCHA on the contact form remain.
  `test/browser-posthog.test.js` fails if `gtag` reappears in the header or the wizards.

`views/privacy.ejs` (`/privacy-policy`, footer) describes all of this. **Keep it in step
with the header**: a new tracker or processor needs a line there.

**`player.rating` is read back from the games** (`Player.refreshRatings`) after a result is
published, never written from the in-memory Elo calculation — a late scorecard is not the
player's latest match, so writing its value moved their rating backwards. Verified
2026-10-02: the read-back query matches all 375 stored ratings exactly.

**A published result then re-rates forward** (`utils/eloChain.js`, Stockport e32f745, Nov
2026): the fixture itself the way a backfill would, then every later fixture this season that
holds a player whose games came out different. Without it a late scorecard left every later
game its players had played rated as if it had never happened, and every live publish used
K=32 for everyone, because `getPrevRating` carries no games count. It shares
`rateFixtureGames` with `recalcSeasonElo` and must keep agreeing with it: same fixture order
(date, then id), lifetime games counts, Lewis Shield ties rated, latest 18 games of a re-entered
card. Capped at 40 fixtures (beyond that it writes nothing and says to backfill). A failure
never fails the publish. `node tools/elo-rerate.js` dry-runs it; **`--rehearse` is the proof**
(re-rate the season, then a chain from every fixture must find nothing to change; rolled
back) — run it after touching either side.

- **The backfill rates the past with each player's CURRENT team's division**, so a team
  change rewrites history at the next backfill. That is why fixtures nobody re-entered can
  still differ from a fresh re-rate. Per-season rank was deferred on 2026-10-02.

### Team strength (points rating)

`/admin/team-strength` (superadmin) shows a second rating beside the ELO: every rally of
every league game since Sep 2024, fitted all at once, refitted nightly by
`POST /admin/team-strength/run` (`STRENGTH_RUN_TOKEN`) and stored whole in `strength_run`.
Ported from Stockport (backlog row 7, Nov 2026); **`docs/team-strength.md` has the backtest
and the scheduler setup.** Row 8 (same day) added this week's predictions, projected
tables (places up and down from the `promotion_places` site setting, row 6's
`/admin/league-run-in`), team order checks and `/admin/team-strength/compare`.

- **`RUBBERS` is our 4+2 card, not Stockport's 3+3.** Open C and D cross one side's top pair
  with the other's bottom pair, so a rubber picks per side. `test/team-strength.test.js`
  checks every player gets exactly six games.
- **`tools/strength-backtest.js` is the proof**, read-only, ~15s. Tuned on 2025/26,
  reported on 2026/27: 79.0% of game winners against the ELO's 76.4%, with better log loss
  everywhere. Re-run it after touching `utils/teamStrength.js`, and update the doc's table.
  A settings search that "won" on 2025/26 lost on 2026/27; the settings stay Stockport's.
- A player's starting point is the division they were registered in **that season**, from
  season history (`player_at`), unlike the ELO backfill, which uses today's team.
- **Order checks compare card tiers** (`ORDER_TIERS`: men 1-2, 3-4, 5+; ladies 1-2, 3+),
  not every pair as Stockport's do: men 1 and 2 play the same level games here.
- The payload names players. **A public page reads only the `public` block, through
  `TeamStrength.forecastFor`**, which holds no names or player ids (tests assert both).
- **Weekly snapshots** (`strength_week`, Dec 2026, Stockport's `88de0ee` and three after it):
  the fit each Monday to the games before it, so the rating can be charted beside the ELO.
  The nightly run refreshes the last four Mondays; `tools/strength-history.js` backfills.
  **Superadmin only**: the points line on `/elo-chart` (`/api/player-strength`) and
  `/playerStats/:id`, the column on `/player-stats`, the division bands in "About these
  ratings" (`views/ratings-explainer.ejs`, whose ELO half everyone sees). Those pages go
  `private, no-store` when it is there. A test that renders them as a superadmin must stub
  `TeamStrength.playerWeeks` / `ratingsAt` / `divisionBands`, or it opens a DB connection.

### Push notifications (`/notifications`)

Results when published and match reminders at 18:00 the evening before and 17:00 on the day,
to browsers that opted in per team. Ported from Stockport's `1a5f9d2` (24 Nov 2026);
**`docs/push.md` has the design, the differences and the production setup.**

- **Every send is claimed in `push_send` first**, so a republished result or a repeated
  scheduler run sends nothing twice. **No `VAPID_PRIVATE_KEY` = nothing sent**, the kill
  switch, and checked before the claim.
- **The result push runs inside the publish request and is awaited before the page renders**
  (CPU is throttled after the response), and never fails the publish; the confirmation page
  says what happened.
- **Lewis Shield ties get reminders**, labelled "Lewis Shield": each Lewis row is a real match.
- Replacing the VAPID pair orphans every subscription. `tools/rehearse-push.js` runs the SQL
  against production and rolls back. Local testing needs `SW_ENABLE=true`.
- **The walkthrough video** (`static/video/notifications-mobile.mp4`, banner on `/results/…`)
  is re-recorded with `node tools/demo-video/record-notifications.js`: real pages, anonymous,
  push stubbed in the browser, nothing written. Watch a take before committing it.

### Lewis Shield handicaps

**Every Lewis tie is also a league fixture**: one of the two league meetings between its
teams, flagged with `fixture.lewis_round`. Its games-won result counts in the tables, the
run-in, ELO, team strength, form and meetings like any other; only who goes through in the
cup is decided differently (total points plus the handicap, entered on `/admin/lewis`).
Until Dec 2026 all of those filtered `lewis_round IS NULL` (from `fc3107d`, which took them
for cup-only matches); no tie had been played, so nothing stored needed re-rating.
`test/integration/league-tables.test.js` and `test/elo-chain.test.js` fail if the filter
comes back. Filter on `lewis_round` only for what is genuinely the cup: the draw, the
handicap, the "Lewis Shield" label.

The Lewis Shield is played as a normal match and decided on **total points** over the 18
games, with a handicap of points added to one side (Edgeley A beat College Green A 13-5 and
351-285 on 2 Sep 2026; 70 to College Green would have won it for them). Built 23 Nov 2026:
the Lewis secretary sets each tie's handicap in advance, and the tie's officers see it on the
night. `controllers/lewisHandicapController.js`, `models/lewisHandicap.js`,
`migrations/lewis-handicap.sql` (table `lewis_handicap`, keyed by **fixture**: the bracket
row has no date).

- **The secretary is the player named by the `lewis_secretary` site setting**
  (`/admin/site-settings`), or any superadmin, read per request. Their login must be linked.
  `/lewis-shield/handicaps` lists every tie with a suggestion; **Squads** works one out for
  named players. The fixture list holds every pairing a round could produce, so only the
  ties that are on need one.
- **Officers are by pointer only**: `team.captain` of either team, `club."clubSec"` /
  `"matchSec"` of either club. They see `/lewis-shield/handicap` (linked from the draw).
- **Released from 21:30 UK on the fixture's date** (`REVEAL_TIME`), decided in SQL so the
  pages can't disagree, and an unreleased figure never reaches the view model.
  `test/integration/lewis-handicap.test.js` asserts it is absent from the HTML.
- **The suggestion is the team-strength rating's** (`utils/lewisHandicap.js`), read from the
  latest `strength_run` payload, never a refit: points per game follow exactly from the
  per-rally model. Measured: ~28 points off with the actual players, ~48 with usual sides;
  `--points` on the backtest, table in `docs/team-strength.md`. Advice, never applied.
- `team.handicap` ('Scr', '-7', '-2H') is a per-team column copied with Stockport's schema
  and read by nothing. Not this.
- `DEV_PLAYER=<id>` makes the dev-mode mock that player, e.g. a captain.
- **The draw page says when each tie is** (Dec 2026), from `utils/lewisBracket.js`: a slot is
  matched to fixtures by round and **unordered** team pair (the generator picks the home
  side, not the draw), so a decided slot shows its date and an undecided one its possible
  dates. **Every flagged fixture is also one leg of a real league meeting**, so saving a
  result on `/admin/lewis` runs `Team.reconcileLewisFlags`: ties the draw now rules out get
  `lewis_round` cleared and become plain league fixtures; `lewis_unflagged` remembers their
  round so a corrected result puts them back. Unplayed fixtures only.
  `migrations/lewis-unflagged.sql` first; `node tools/rehearse-lewis-flags.js [drawPos]`
  rehearses it against production and rolls back.
- **Captains get a reminder email a week before and on the morning** (Dec 2026,
  `controllers/lewisReminderController.js`, `emails/lewis-reminder.mjml`): how the cup works,
  the handicap link, where the winner goes next. `GET /tasks/lewis-reminders?t=` daily
  (`LEWIS_REMINDER_TOKEN`); setup in `docs/lewis-reminders.md`. **Only a tie the draw has
  decided is mailed** (one fixture, both teams known): before a prelim is played both of the
  next round's possible fixtures are flagged, and one pair of captains would be told wrongly.
  To: both captains (a club's secretaries if its captain has no address); Bcc the results
  mailbox and the `lewis_secretary` player's **contact address**, which Jonny Butler's row
  did not have in Dec 2026 (the run says `secretaryCopied: false`). Claimed in
  `lewis_reminder_send` before sending (`migrations/lewis-reminder.sql` first).
  `test/lewis-reminder.test.js`.
- **The homepage's Upcoming Fixtures flags ties** (Dec 2026, `lewisBracket.fixtureLabels`):
  "Lewis Shield" for a slot's only fixture once the draw has decided it, a dashed "Possible
  Lewis tie" for a fixture that is one only if an earlier result goes its way, nothing once
  the draw rules it out. The draw is read only when a listed fixture has `lewis_round`, and
  a failure costs the labels, never the page. `test/homepage-lewis.test.js`.
- **The daily missing-scorecards email lists ties in the next 3 days with no handicap**
  (`LewisHandicap.unsetSoon`), with a "Set handicaps" link. It goes to the results mailbox,
  not to the Lewis secretary.
- Not done: semi-final and final ties have no fixture rows (the generator writes R1, R2 and
  QF only), so they can't get a handicap until they do; `/admin/lewis` doesn't show it.

### Superadmin Admin UI

Superadmin-gated pages under `/admin/*` (session-`secured()` route + in-controller
`isSuperAdmin(req)` check — `req.user.role === 'superadmin'`, from the player table):
homepage content, site settings, and league structure — **clubs** and **teams**
(`/admin/clubs`, `/admin/teams`) with add/edit and one-click promotion/relegation
(moves `team.division` to the adjacent-rank division in the same league). Superadmins
can also edit a fixture's date inline on the admin results grid, and **concede** a fixture
there (`POST /admin/fixture/:id/concede`, `Fixture.setConceded`): status `conceded`, 18-0
to the side that didn't concede, no game rows — the shape the hand-entered ones always had;
the table reads only the scores. Only `outstanding`/`rearranging` qualify, enforced in the
UPDATE's WHERE: a **`rearranged` row is the superseded original** of a rearranged match
(a fresh `outstanding` row was inserted beside it), so conceding one counts the match twice.

**The superadmin Admin menu is a shortlist; `/admin` is the full list.** `utils/adminTools.js`
holds every tool, grouped — add a new one THERE, not in `views/nav.ejs`. The dropdown shows
`NAV_SHORTLIST` (picked from 30 days of request logs, 2 Oct 2026 — re-measure mid-season;
registration pages were high because it was the start of one) and "All admin tools…".
`test/admin-tools.test.js` checks every href against Express's real router and that nothing
the old 23-item menu linked to was dropped. The hub's counts fail soft (a null shows
nothing). Ported from Stockport `566234b`, minus its registration-requests badge — we have
no such queue.

### Spam and abuse controls

Four layers on `/contact-us`, deliberately independent, because each covers what the
others can't. Ported from the Stockport league site 2026-07-31.

| Layer | Where | Notes |
|---|---|---|
| reCAPTCHA | `validCaptcha` in `contactusController` | Pre-existing |
| Blocklists | `blocked_entry` table, `models/spamControls.js` | ip / email / phrase / word |
| Honeypot + timing | `views/spam-fields.ejs`, `utils/spamChecks.js` | Catches bots we've never seen |
| Submission log | `submission_log` table | The only way to tell whether any of it works |

There is **no rate limiting** on this site — that's Stockport's fifth layer and was not
ported. Schema lives in `migrations/spam-controls.sql` (additive, safe to re-run).

**Blocking someone is a form submission, not a deploy** — `/admin/spam` (superadmin, in
the Admin nav). It used to be a source edit: 26 spammer addresses and ~180 phrases were
hardcoded in `contactusController.js`. Don't put lists back in code.

Rules worth not rediscovering:

- **The blocklist validators must `throw`, not `return false`.** express-validator 7
  fails a *synchronous* validator that returns falsy, but judges an async one on whether
  its promise **rejects** — resolving to `false` is a silent pass. Reading the lists from
  the DB makes them async, so returning false turns both blocklists into no-ops that let
  everything reach Mailjet. `test/integration/spam-gate.test.js` guards this.
- **Mount the spam middlewares below the static handlers** (they are, in `app.js`). Above
  them, one page view means a dozen HMACs and a dozen blocklist lookups.
- **A new public form must include `views/spam-fields.ejs`** inside its `<form>`, and its
  POST route must carry `spamGate()`. The shared partial exists so the honeypot and the
  timing floor can't drift apart or be forgotten.
- **A rejection is deliberately indistinguishable from a success.** Naming the check that
  fired is how a spammer tunes a payload. The cost is that a false positive silently eats
  a real message — which is why only the two checks with negligible false-positive rates
  behave this way. **Watch the `validation` count on `/admin/spam`:** rising means real
  people are failing the form.
- **A missing timing stamp is not spam.** Caches, autofill and any form rendered before
  the field existed would all be caught. Only the floor is enforced, so a stale tab still
  submits.
- **`models/spamControls` never fails closed.** A DB hiccup means empty lists, not
  rejecting every submission. The cache is warmed at boot in `app.js` because the IP check
  reads it synchronously on every request — skipped under `NODE_ENV=test` so every test
  file doesn't open its own connection.
- **The lists are refreshed from requests, not a timer** (`spamControls.refreshIfStale`,
  Stockport's `7b4d36e`, Nov 2026): the IP middleware starts a reload, un-awaited, when the
  cache is over a minute old, one at a time. The 60s `setInterval` it replaced failed 14
  times in the 30 days to 26 Nov 2026 (ECONNRESET and CONNECT_TIMEOUT), 12 of them on an
  instance that had served nothing for 30s: it was the only thing touching the DB on an
  idle instance. Don't bring back a timer; Cloud Run gives no CPU between requests.
- **`SESSION_SECRET` signs the timing stamp** and `app.js` falls back to a hardcoded
  string if it is unset. With a known key a stamp can be forged, which downgrades that
  check. It is **still unset in Cloud Run, and deliberately parked until the end of the
  2026/27 season (June 2027)** — setting it invalidates every live session, so it wants a
  quiet moment rather than mid-season. Don't re-raise it before then; the honeypot and the
  two blocklists are unaffected.
- The profanity list was **not** carried over: politeness policing rather than spam
  defence, and it cost real messages ("ass", "sex", "gay", "hell" as bare substrings).
  `Christ` and `God` were in the *spam* half as substrings and blocked Christine,
  Christopher, Goddard and Godfrey. That's why `phrase` (substring) and `word`
  (whole-word) are separate kinds — prefer `word` for anything short or ordinary.

### Connection pooling and its two ceilings

`utils/db_connect.js` holds one shared `sql` pool on the Supabase **transaction** pooler
(port 6543, `prepare: false`). Two numbers there are coupled to things outside the file,
and `test/db-pool.test.js` asserts both:

- **`IDLE_TIMEOUT` (180s) must stay above `spamControls.CACHE_TTL_MS` (60s).** The blocklist
  refresh runs at most that often (from requests since Nov 2026; a timer before); if the
  pool closes idle connections sooner, every refresh reconnects. That pairing (30s vs 60s) was costing **1,800 connection
  opens/day on zero traffic** — at ~3.6ms per open that is ~6.5 s/day, several times more
  DB time than every application query combined (~1 s/day). Verified after the fix: **0
  opens over 4 minutes**, with the refresh still ticking once a minute. `app.js` reads the
  interval from `spamControls` rather than restating it, so the two can't drift.
- **`POOL_MAX` (5) × `_MAX_INSTANCES` (4, in `cloudbuild.yaml`) must stay ≤ 60**, the
  backend limit. `--max-instances` was unset (Cloud Run defaults to **100**) until
  2026-08-05, i.e. up to 1,000 clients for 60 slots. Stockport took exactly that outage
  in session mode (`EMAXCONNSESSION`, Sentry NODE-V). Raise either number and you must
  check the other. `PG_POOL_MAX` overrides the pool cap without a deploy.
- **`max_pipeline` must stay 0.** By default postgres.js writes a query onto a connection
  still answering another one once the pool is full, and Supavisor's transaction mode
  drops the second query's Parse/Describe/Flush. That connection then hangs forever, and
  so does everything queued behind it. So **a burst of ~25 concurrent page loads wedged a
  whole instance** (2 Nov 2026): `/health` reports `db-timeout`, CPU and DB are idle, and
  `DataRow … reading 'length'` shows up in stderr. It was blamed on the OCR analyse
  request that happened to be in the burst. It reproduces locally, and it is likely the
  real cause of the 17 Sep "pooler stall". See the addendum in
  `docs/incident-2026-09-17-pooler-stall.md`.
- **A connect timeout is an outage, not a wedge** (`utils/dbHealth.js`). On 8 Nov 2026 the
  pooler stopped completing NEW connections for ten minutes (Supabase's own eu-west-2
  Supavisor incident, posted afterwards). The 10s `connect_timeout`
  outlasts the probe's 4s deadline, so `/health` read it as a hang and liveness killed five
  instances in turn. Once the probe's own query has failed `CONNECT_TIMEOUT`, a timeout now
  answers 200 `db-unreachable` for 60s. In a `CONNECT_TIMEOUT` message, `undefined:undefined`
  as the host means TCP connected and TLS or auth stalled. Addendum in the incident doc.
- **`sql.begin` is ours, not postgres.js's** (`beginOnReserved`, same file). postgres.js
  reserves a transaction's connection from a hook it skips at `max_pipeline` 0, so its own
  `begin` failed every transaction with `UNSAFE_TRANSACTION` for the hours between the two
  fixes on 2 Nov 2026. Don't restore it, and don't "fix" it by setting `max_pipeline` to 1.

#### Retrying a read whose connection died

`withRetry()` (same file) re-runs a query **once** when it fails with a connection-class
error. A pooled connection can be dead by the time it is used — fine when it went into
the pool, closed by the far side before the next query — and nothing on this side
prevents that. Without a retry the visitor gets the 500 page.

This is a platform behaviour, not a pooling bug of ours: on 2026-08-06 Tameside got
`read ECONNRESET` on the homepage (Sentry TAMESIDE-NODE-5) 12 minutes into a container's
life, and Stockport got `Connection terminated unexpectedly` (NODE-X) the same day, on a
container up for a week, through a different driver (`pg`) against a different Supabase
project. postgres.js won't retry it — its only retry path is `retryRoutines` on a server
`ErrorResponse` for prepared statements.

- **Reads only, and always pass a thunk**: `withRetry(() => sql\`...\`)`. Re-awaiting an
  already-built Query just replays its settled rejection, and the `/tables` queries
  interpolate nested `` sql`` `` fragments that belong to a single build. An `INSERT`
  that timed out may well have committed, so retrying a write would double it.
- **`PostgresError` is never retried.** The server received the query and rejected it;
  re-sending gets the same answer.
- **Once, then give up.** Sized for a stale socket, which the next connection fixes. If
  the DB is genuinely away, more attempts just hold the request open.
- Applied to the three pages judged worth protecting — `/`, `/info/clubs`, `/tables/*` —
  across 8 model functions. `test/db-retry.test.js` asserts the behaviour *and* that
  those 8 still use it, so it can't be dropped by a later edit to one of the queries.
- The original 9 (incl. `siteSettings.get`, which `/` no longer calls) were also moved from the `.catch(err => done(err))` idiom to `try`/`catch`.
  The old idiom called `done(err)` and then fell through to `done(null, undefined)`, so
  the controller rendered on top of a 500 already in flight — and being outside the
  request chain, the resulting throw killed the process. `try`/`catch` removes the path
  rather than guarding it, and is what lets `withRetry`'s rejection be caught at all.
- A retry that succeeds produces **no Sentry event**, so `[db] connection failed
  mid-query` in the Cloud Run logs is the only trace. Grep for it to judge the rate.

> Diagnosing DB resource warnings: query load is almost never the answer here — measured
> 2026-08-05, all application SQL was ~1 s/day. Supabase's own dashboard introspection cost
> more DB time than the entire site. The real cause of "exhausting multiple resources" was
> the **old PG 15.6 platform image**, which preloaded `timescaledb` and `pg_stat_monitor`
> into every backend on a ~1GB instance; upgrading to 17.6 dropped both. Compare against
> the Stockport project (`~/league-site`) before assuming a workload problem.

> Known issue: the DB-backed integration tests are flaky under connection pressure
> (`npm test` intermittently fails 2 of the email-scorecard tests). Pre-existing, and
> reproducible with these changes reverted; `node --test` runs files in parallel and the
> one real-DB test contends. Serialising the runner or mocking that test's models fixes it.
>
> **Never run two `npm test` invocations at once.** Measured 2026-09-15: two overlapping
> runs fail a *different* integration test each time (`team-registration-import`, then
> `auth-gating`), each of which passes in isolation — and that looks exactly like a
> regression in whatever you just changed. Four consecutive serial runs were green. If a
> suite result surprises you, check nothing else is running before believing it.

### Key Dependencies

| Purpose | Package |
|---|---|
| Database | `postgres` v3 |
| Templates | `ejs` |
| Auth | `passport`, `passport-auth0` |
| Image processing | `sharp` (scorecard OCR pre-enhance), `jimp` |
| Email | `node-mailjet` |
| S3 uploads | `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` |
| Fuzzy matching | `fastest-levenshtein` |
| Calendar export | `ical.js` |
| CMS content | `contentful` |
| SCSS | `express-dart-sass` (Bootstrap source in `/bootstrap/`) |

### S3 Scorecard Photos

Client uploads scorecard images directly to S3 (`badmintontemp` bucket, `eu-west-1`) using
presigned URLs generated by the `GET /sign-s3` route in `app.js`. Reads go through
**`GET /scorecard-photo/:id`** (`secured`), never straight from the bucket.

**The bucket is shared with the Stockport league site (`~/league-site`), which owns it.**
Nobody planned that; it was found while auditing the bucket, and it is the reason for
everything below. Their handover note is `~/league-site/docs/handover/tameside-s3-bucket.md`.

Every object at the bucket root was world-readable — not from a bucket policy but from the
per-object `ACL: public-read` that `/sign-s3` set at upload time. Our photos were rendered
straight from the bucket with the public URL stored in `scorecardstore."scoresheet-url"`
and pasted into the results-secretary email, so the authorization on a photo of a match
was "know the URL", forever, for anyone that email was forwarded to. Stockport is stripping
those ACLs over the root, which is where our photos live, so a public `<img src>` would
have turned into a broken image on the day they swept.

- **`GET /scorecard-photo/:id` is keyed by row id, never by an object key from the
  request.** A proxy that streams any object anyone can name has moved the problem, not
  solved it — and this bucket holds another league's scorecards. `utils/scorecardPhoto.js`
  derives the key from the row; `fixtureController.scorecard_photo` streams it.
- **817 of the 1,139 photo rows in `scorecardstore` are not ours.** The table was cloned
  from Stockport's database when this site was built: ids 878–1757 point at *their*
  un-prefixed objects at the shared root (their teams are Canute, Dome, Cheadle Hulme,
  Tatton, Parrswood… clubs that exist nowhere in this database, and only 9 of the 817 join
  a real fixture). Ours are ids 1758–2087, all keyed `tameside-…`. **So ownership is an
  allowlist on the `tameside-` prefix, not a denylist of the other prefixes** — a denylist
  would have let `/scorecard-photo/1545` serve another league's scorecard out of our own
  origin. Those 817 rows 404, which is correct; nothing has ever rendered a photo for them.
- **`+` in a stored URL is a space in the real key.** The upload widget rebuilds the object
  URL from the presigned one and rewrites `%20` as `+` (`views/email-scorecard.ejs`). Those
  URLs work in a browser because S3's REST endpoint decodes `+` in a path as a space — so
  both spellings answer 200 over HTTPS and it looks like two objects when it is one.
  `GetObject` does **not**: it takes the key literally. Without that translation 314 rows
  ask for a key that has never existed. Confirmed with `HeadObject`: the `+` form is
  `NotFound`, the space form is found.
- **Two host spellings, and the majority is the one you would not write today**: 808 rows
  use `badmintontemp.s3-eu-west-1.amazonaws.com` (dashed), 325 the dotted
  `s3.eu-west-1`. A reader built only for what the current uploader writes would 404 two
  thirds of the archive, silently.
- **Never echo S3's `ContentType` back.** These objects were uploaded through a `/sign-s3`
  that was unauthenticated and stored the caller's content type, so a legacy object can
  claim `text/html` — and reflecting that serves attacker-chosen HTML from *our* origin,
  same-origin with the `__session` cookie, which is strictly worse than serving it from the
  bucket. The extension decides, and an unrecognised one is a 404. This applied to
  `/admin/scorecard-ocr/image` too, which did echo it.
- **PDFs are 40 of our 322 photos** and go out as `Content-Disposition: attachment`, never
  inline: an inline PDF renders in our origin and PDFs can carry script.
- **`/sign-s3` signs `tameside-…` root keys only** (Oct 2026). `secured` stopped strangers,
  but any member could still presign a PUT over any key — the other league's scorecards
  included. It does not stop one of *our* keys being overwritten; they are guessable
  (`tameside-<season>-<home>-<away>.<ext>`), and a server-chosen key would fix that.
- **`POST /add-scorecard-photo/:id` is owner-or-superadmin** (Oct 2026; it was `secured`
  and nothing else, so any member could repoint any scorecard's photo). The url must pass
  `photoKeyFromStored`; a captain may only fill an EMPTY photo on a row whose `email` is
  their login (exactly the `/email-scorecard` list); a superadmin may replace any, and is
  not mailed about it. **Replacing a photo is the "Scorecard photo" panel on
  `/populated-scorecard-beta/:id`** — no more blanking the column in the DB. The new file
  gets its own key (`tameside-scorecard-<id>-<ts>`), so the old object survives.
  `test/integration/scorecard-photo-replace.test.js`.
- **The `/email-scorecard` "add scorecard photos" list shows a superadmin every row**
  missing a photo (`getMissingScorecardPhotos(email, seeAll)`). It used to key that on
  the login being `stockport.badders.results@` — the other league's mailbox.
- **`/sign-s3` is `secured` and no longer sets an ACL.** It was unauthenticated, presigning
  a PUT with a caller-chosen key into a bucket shared with the other league — anyone could
  write any object anywhere in it. Dropping the ACL is what makes the lockdown durable:
  Stockport's sweep is one-off, so while that line stayed the bucket would drift back to
  world-readable one scorecard at a time.
- **A `secured` link in an email needs a working session**, and sessions used to live in
  a per-process MemoryStore — so replacing the public URL here is what exposed that bug.
  See **Sessions** above; the fix is `utils/sessionStore.js`.
- **Preview an upload from the local file, not the bucket.** `views/email-scorecard.ejs`
  uses `URL.createObjectURL(file)`: at upload time there is no `scorecardstore` row yet,
  so `/scorecard-photo/:id` does not exist for it, and an `<img>` aimed at S3 breaks the
  day the ACLs come off.
- **The bucket no longer accepts ACLs (Stockport's HARD-22, 2 Nov 2026).** Object
  Ownership is "bucket owner enforced" and Block Public Access is on. Any upload that
  carries an ACL — a presigned PUT with `x-amz-acl`, or `ACL:` on a `PutObjectCommand` —
  fails outright with `AccessControlListNotSupported`. Never add one back; serve through
  a credentialed proxy instead.
- `utils/s3.js` owns the credential choice. The default `AWS_ACCESS_KEY_ID` pair was
  rotated out at some point and everything presigned with it gets 403
  `InvalidAccessKeyId`; `S3_LOGS_STORAGE_*` is the live pair. That selection used to be
  copy-pasted in three places, which is how one of them gets missed at the next rotation.

The reply telling Stockport we took option A is
`docs/handover/s3-bucket-reply-to-stockport.md`, **sent 2026-09-02** — so they are clear to
sweep the whole bucket root with no `tameside-*` carve-out, and the Object Ownership
sequencing ask in that note is with them.

Verified against production 2026-09-01: 322 rows claimed as ours, 321 resolve via
credentialed `HeadObject`, 817 correctly refused. The one miss (id 1767) is a pre-existing
dead link and 404s. `test/scorecard-photo.test.js` pins the key derivation against the real
URL shapes; `test/integration/scorecard-photo.test.js` pins the route's gating and headers.

### Social Image Generation

`social_controller.js` draws three cards — the result card (`GET /resultImage/*`), the
per-division league table (`GET /league-table-image/:division`) and the coming week's
fixtures (`GET /fixtures-image/:division`) — with **sharp and SVG text**, in **Poppins**
(headings) and **Inter** (body), the site's own typefaces. `utils/cardRender.js` holds the
primitives. `utils/socialVideo.js` letterboxes video slides with sharp too; **`jimp` is
gone from the dependency list.**

**The division cards are layers** (BL-03, Dec 2026, Stockport's HARD-37):
`utils/socialCard.js` picks a clean background (`static/images/bg/divisions/`), the
de-identified player (`…/subjects/`), and draws a dark panel and the numeral, in that order.
The 2024 flattened `social-Division-n.png` files are the fallback only. Rebuilding either layer
is `tools/artwork/` (its README), and **the players are de-identified on purpose**: sharper is
the wrong direction, and the original photos (`tools/artwork/source/`) never go in git.
- **White text on the dark panel, never dark text on the art.** The old cards relied on a
  fade to white the clean backgrounds don't have; `test/social-card-layers.test.js` measures
  the contrast off the rendered pixels.
- **Look at a change with `tools/artwork/preview-cards.js`, in the container** (its header
  has the `docker run`): result, story, a quiet and a busy fixtures week, per background.

This was Jimp and pre-baked bitmap fonts until 22 Sep 2026. The old rule here — "porting
Stockport's sharp+SVG drawing renders every label blank, because this image has no
fontconfig and no font" — stopped being true when ffmpeg was added (it pulled in fontconfig,
freetype, pango and DejaVu). The Dockerfile now installs the fonts **explicitly** rather
than relying on that accident.

> **A MISSING FONT DOES NOT RENDER BLANK.** fontconfig falls back to a default face and
> draws perfectly legible text in the wrong typeface, reporting nothing at all. Measured:
> `font-family="Poppins"` and `font-family="NoSuchFontXYZ"` produce byte-identical output
> where Poppins is absent. Every check in this area follows from that.

- **The guarantee is in the Dockerfile.** `fc-list : family | grep -qx Poppins` runs at
  BUILD time, so a missing or misnamed font fails the build and cannot ship. `fontconfig`
  is named explicitly alongside `ffmpeg`. `test/card-fonts.test.js` pins that, and
  deliberately does **not** assert the fonts resolve — that would fail on every dev machine,
  which is worse than no test.
- **`cardRender.fontsResolve()` is the runtime check**, and it compares against a nonsense
  family **at the same weight**. An early version compared bold against normal and read
  synthetic bolding as a resolved font.
- **Cards rendered outside the container are in the wrong typeface.** sharp's bundled
  libvips ignores `FONTCONFIG_PATH` and `FONTCONFIG_FILE` on macOS, and librsvg ignores
  `@font-face` with a data URI — both tried, both dead ends. **Build and run the image to
  look at a card**; `docker build --platform linux/amd64` matches production.
- **librsvg ignores `textLength`.** Do not reach for it to stop a long name overflowing:
  measured in the image, a string renders identically with and without it. `maxWidth` in
  `cardRender.text()` shrinks the type via `fitSize` instead, and `widthOf` deliberately
  over-estimates so it errs towards shrinking rather than colliding.
- **Fonts are Regular and Bold only.** A static SemiBold reports its family as "Poppins
  SemiBold", not weight 600 of "Poppins", so `font-weight="600"` synthesises a fake bold.
  Read a font's name table before adding a weight — `fonts/vendor/README.md`.
- `fonts/Arial.ttf` was **proprietary Monotype Arial** and has been removed along with the
  `.fnt` bitmap sheets. Do not put it back.

**What only shows up by looking at the picture** — none of these failed a test:

- The result card's score was right-aligned on the away team's baseline, which works for
  "Hyde C" and collides for "Manchester Edgeley B". It is a vertical flow now, and the panel
  height is derived from that flow rather than estimated beside it.
- The league table stepped a fixed 115px per number column, so digits went ragged the moment
  a value reached two — and the games-won column reaches three. Right-aligned now.
- The Avg. column read **`NaN`** for every team with no result yet — `(0 / 0).toFixed(1)`.
  `tableRowValues` is exported so the test checks what the image draws rather than a copy of
  the arithmetic.

**The images are served on demand, as JPEG, and both halves are load-bearing:**

- **On demand** because `static/images/generated/` is a *container's own disk*. On Cloud Run
  it belongs to one instance, does not outlive it, and is invisible to every other one — so
  "generate, then fetch" only works when the same instance answers both requests. It never
  does when **Meta** is the one fetching.
- **JPEG** because Meta documents Instagram publishing as JPEG-only. **The stronger version
  of that claim did not reproduce**: measured against v21.0 on 15 Sep 2026, PNG and WebP
  containers all reached `FINISHED`. See `docs/social-posting.md` §2.

`utils/socialPaths.js` builds the URLs, and **every segment is percent-encoded** — almost
every team name in this league contains a space, and interpolated raw Facebook answers
`Missing or invalid image file (324, OAuthException)` for a route that is fine throughout.
The **`.jpg` on the end is not decoration**: it is what lets `metaPublisher`'s format guard
stay strict. The routes strip it, so old links still resolve.

Cache headers matter here more than usual: **Firebase Hosting applies its own
`max-age=600` to any response that sets none, 404s included.** Meta fetches these URLs and
retries, so a transient 404 during a deploy gets cached and the retry never sees the fix.
The miss path sets `no-store`.

### Posting to Facebook and Instagram

`utils/metaPublisher.js` posts to Meta directly, replacing Make.com scenarios. Full setup,
the cutover order and the measurements are in `docs/social-posting.md`; the Stockport
handover it came from is `~/league-site/docs/handover/tameside-social-posting.md`. The parts
that bite:

- **Tameside has its OWN Instagram account since 15 Sep 2026** — `tameside.badminton`
  (`17841424897459443`), linked to the Tameside Page. The Stockport handover states as a hard
  constraint that Meta refused a second account and both leagues must share
  `stockport.badders.results`; **that premise is gone**, and it underpinned most of the
  cutover sequencing. The existing Page token reaches the new account with no re-minting.
- **The atomic cutover is still required, but for FACEBOOK.** Make's route 3 posts Tameside's
  tables to the same Tameside *Page* this does, and it is schedule-triggered — it fires every
  Saturday whatever either site does. **The cutover was done 15 Sep 2026**: every Make.com
  scenario is now inactive and `tbl-weekly-tables-post` (Sat 12:00) and Stockport's
  `sbl-weekly-tables-post` (Sat 13:00) are both ENABLED. Two things from doing it:
  **`gcloud scheduler jobs create http` has no `--pause` flag** — the job is created ENABLED
  and counting down, so create and pause are two commands with a live job in between; and
  **the Make scenario's `isActive` must be checked over the API before unpausing**, never
  inferred, because the request came in while `League Tables` was still live an hour after
  our slot. Disabling that shared scenario also ends Stockport's tables post, so its job had
  to be unpaused in the same breath — one ask, two unpauses.
- **Results are a clean switch.** Make's Instagram module is unfiltered and has been putting
  Tameside results on the *Stockport-branded* account; `SOCIAL_POST_DIRECT=true` stops our
  webhook, that route stops firing, and ours go to Tameside's own account instead.
- **Tameside's tables have never been on Instagram.** Make posts them to Facebook only.
  Turning this on is a new post, not a reproduction — and **leaving `META_IG_USER_ID` unset
  is the supported one-variable way to stay Facebook-only**.
- **No targets is a failure, not a quiet success.** `SOCIAL_POST_DIRECT` lives in the service
  config and the credentials in `.env`, which is never deployed; setting one without the
  other gave Stockport a service that posted nowhere and returned `ok: true`. Both entry
  points throw. **There is deliberately no fallback to Make** — a fallback hides the
  misconfiguration until it bites somewhere less convenient.
- **One token covers both targets here.** Measured 15 Sep 2026: `META_TAMESIDE_PAGE_TOKEN`
  is `type: PAGE`, `expires_at: 0`, and reaches the shared Instagram account with
  `instagram_content_publish`. Stockport pairs Instagram with its *own* page token; copying
  that split would leave Instagram unconfigured whenever `META_PAGE_TOKEN` was absent.
- **A Page token does not expire on a clock.** Code `190` means a person changed a password
  or lost a role on the Page, and needs a human with a browser. `describeFailure` says that
  in English, because a bare `OAuthException` sends you hunting a code bug that is not there.
- **A dry run's `ok: true` means "Meta could fetch these", not "Instagram will publish
  these".** `validateImages` *is* the container step, and the container step does not check
  the format — so it cannot have proved the JPEG diagnosis it is credited with. It does
  catch what actually recurs: a 404, a private URL, a host Meta cannot reach. Treating it as
  a format check would make it another rejection that looks like an acceptance.
- **`publishEverywhere` collects per-target outcomes and does not throw.** A post that
  reached Facebook and not Instagram has still reached Facebook; throwing on the first
  failure would lose that, or make a retry double-post the half that worked. The route
  answers **207** for a partial success, because reporting only success makes a half failure
  indistinguishable from a whole one.
- **`fetch`, not axios** — this repo has neither and needs neither. Note `fetch` does not
  throw on a 4xx and Meta puts its error in the *body*, not the status; missing that branch
  turns every refusal into a silent success.
- **A published result is QUEUED, not posted** (Stockport HARD-47, Nov 2026): one
  `social_result_post` row per target, posted by the `tbl-results-meta` job through
  `POST /admin/social/results/meta`. Publishes took a median 24 s and up to 48 s inline.
  Never post from the publish request, including after the response: Cloud Run throttles
  the CPU once it is sent. The job works to a 25 s budget, not a batch size, because of our
  60 s ceiling. Failed or stuck rows are in the daily missing-scorecards email. Setup and
  rules: `docs/social-posting.md`, last section.
- **`sendResultZap` never calls back with an error, deliberately.** The result is already
  committed, and its caller in `fixtureController` is a nest of `if (err) res.send(err)` with
  no `return` — an error there sent a body and then carried on to `res.render`, which throws
  `ERR_HTTP_HEADERS_SENT` from inside a callback and kills the process. A social-post failure
  is loud in the logs and Sentry, and silent in the response. Stockport reaches the same
  place via `utils/afterCommit.js`; this repo has no equivalent.
- **`POST /admin/social/weekly-tables` must not be `secured`.** `secured` redirects an
  anonymous caller to `/login`; a scheduler's HTTP client follows the 302, gets a 200 from
  Auth0 and records a successful run, so an endpoint refusing every request looks green for
  a year. `middleware/requireCronCaller.js` takes `?t=` or a superadmin session and refuses
  with a **404, never a redirect**. (Stockport's copy answers 403; 404 matches this repo's
  other two scheduler endpoints.)
- **Captions are built from the database**, never hardcoded — Make's carried
  `@manor_badminton_club` where the stored handle was `manorbadmintonclubwilmslow`. **No
  Tameside club has a handle stored yet**, so captions currently carry no mentions; fill in
  `club.instagram`, don't hardcode. Facebook page mentions are omitted rather than faked:
  they need the Pages API, and plain `@Club Name` text does nothing at all.
- Tournament posters are **not** ported. Stockport's five are its own content down to the
  venue address, and Tameside has neither the posters nor the background art.

#### Result Stories (9:16), behind `SOCIAL_POST_STORY`

Ported from Stockport `ed74712`. With `SOCIAL_POST_STORY=true` (and `SOCIAL_POST_DIRECT`), a
published result also goes to Instagram as a Story — a third target, `instagram-story`,
reported apart from the feed post. Unset posts no story. **Switched on 2 Oct 2026**
(revision `tameside-site-00296-pzp`), after a `media_type=STORIES` container of the live
story card was accepted on our Page token with no new permission.

- **The card is the result card at 1080x1920 with the panel lifted to end at 80%**, clear of
  Instagram's reply box; `GET /resultImage/.../:division/story.jpg`
  (`socialPaths.resultStoryImagePath`), drawn per request, written nowhere.
- **Clean artwork covers the 9:16 frame and the player is placed for it** (BL-03). Only the
  2024 flattened fallback is still INSET (`cardRender` `inset`), because covering cropped
  its baked-in numeral and second player.
- `publishInstagramStory` is the ordinary container flow with `media_type=STORIES` and no
  caption — a story shows none, so everything it says is in the pixels. A published story
  reads back as `media_type` IMAGE; only `media_product_type` says STORY.

#### Facebook Page stories, behind `SOCIAL_POST_FB_STORY`

Ported from Stockport `b79b221`, 11 Oct 2026. With `SOCIAL_POST_FB_STORY=true` **every Facebook
Page post also goes out as a Page story**: the result (its 9:16 story card — also when the
Instagram story is off), the weekly tables and fixtures (one frame per card, in division order;
those cards are 4:5, not 9:16) and the weekly video (`video_stories`). It is a fourth target,
`page-story`, reported apart from the feed post. **Unset posts none.**

- **`metaPublisher.pageStoryTarget()` is the one switch**, and it reaches all four posts because
  it is the last entry in `configuredTargets()`. **Last on purpose**: the targets run in order
  inside one request with a 60s ceiling, so a slow story can only ever cost itself (a 207 with the
  feed posted), never a feed post.
- **Switched on 11 Oct 2026 (revision `tameside-site-00313-jjn`) and confirmed working**: the
  first Page stories published, and the weekly fixtures post went out with its story frames as
  expected — the first real use of `photo_stories` on either site. There is still no dry run for
  the publish half. Not yet observed: the weekly tables post's duration with the story added (one
  publish call per card on the slowest of the three requests), and the first video story.
- The video story is three calls (`start`, then Meta fetches our `file_url` via the returned
  rupload URL, then `finish`). That upload has its own **25s** budget, so a slow fetch fails the
  story target rather than the request. It is `fetch`, not Stockport's axios, and checks the
  status itself — a refused upload would otherwise go on to `finish` a video Meta never received.
- `test/social-fb-story.test.js` runs it all against a fake Graph API.

#### The other two weekly posts: fixtures, and the results video

Added 21 Sep 2026. Three scheduled social posts now, all the same shape
(`configuredTargets()`, `?dry=1`, `requireCronCaller`, per-target reporting, 200/207/502).
Full setup and the scheduler commands are in `docs/social-posting.md`.

| Post | Route | Token |
|---|---|---|
| Tables | `POST /admin/social/weekly-tables` | `SOCIAL_WEEKLY_TABLES_TOKEN` |
| Fixtures | `POST /admin/social/weekly-fixtures` | `SOCIAL_WEEKLY_FIXTURES_TOKEN` |
| Results video | `GET /api/social/generate-weekly-video` then `POST /admin/social/weekly-video` | `SOCIAL_WEEKLY_VIDEO_TOKEN` |

A token per post rather than Stockport's single `SOCIAL_CRON_TOKEN`, so one post can be
turned off without taking the other two with it. Unset still means the route 404s, i.e.
that post is inert.

- **Neither is a replacement.** Make.com never posted fixtures on either account and its
  video route was never live, so unlike the tables cutover there is no scenario to disable
  and no atomic-day constraint.
- **The fixtures post's content can legitimately be empty, and then it must not post.**
  The league plays September to April. An empty week answers **200 with `skipped` set and
  `posted` empty** — 200 because nothing went wrong and a scheduler retrying a 4xx all
  summer is noise, `skipped` because it must never read as "the post went out". The
  division list is built from the fixtures that exist, filtered through
  `weeklyTablesController.DIVISIONS` so an unexpected division name can't add a third card.
- **Mentions go the opposite way in the two posts.** The fixtures post names only the clubs
  **playing that week** (a mention is a notification, and notifying a club about a week it
  isn't playing is how an account gets muted); the video post names **nobody**, because a
  results video names every club that played and mentioning all of them reads as spam.
- **The fixtures card is Jimp, like everything else here** — dark panel, white text,
  everything centred, matching what Stockport found works. A light panel was tried first
  and shipped for an hour: to be legible it has to be near-opaque, and then the division
  artwork under it may as well not be there, which defeats the only reason for using it.
- **The panel is sized to its contents and anchored to the bottom.** It was a fixed 880px
  box with the list centred in it, which laid out correctly and looked wrong: a
  one-fixture week — 20% of them — put two lines of copy in the middle of a large empty
  rectangle and read as a rendering fault rather than a quiet week.
- **Jimp cannot scale a bitmap font, so the card picks a LAYOUT rather than a size.**
  In white, `fonts/` has 30 and 60 and nothing else. Measured against the real database:
  every one of the 18 team names fits on its own line at 60 (widest 636px of 940), but
  58 of 249 pairings — 23% — overflow at 60 on ONE line. So `stacked` (home / v / away,
  three centred lines) is always width-safe and is what 1-3 fixtures get; `inline60` is a
  third the height but has to check its own width per card; `inline30` is the fallback.
  86% of division-weeks have 1-3 fixtures, so the compact form is a genuine edge case.
  `PANEL_MAX_H` is 1160 because at 1100 a three-fixture week overflowed the stacked
  layout by **seven pixels** and 29% of weeks silently landed in the fallback.

##### The video is two scheduler jobs, and the split runs deeper than it looks

Stockport left "two jobs or fold generation into the post?" explicitly undecided (HARD-21).
**Here it's decided by a constraint they don't have: `_REQUEST_TIMEOUT` is 60s**, lowered
from 600 after the 2026-09-17 pooler stall. One request can't both encode the video and
then wait on Meta's transcode of it, and being cut off by the platform *mid-publish* is the
one failure that could double-post on a retry. Generate at 12:25, post at 12:30.

**What makes the split safe is `videoFreshness`, not the wall clock.** The post reads the
stored object's `LastModified` and refuses anything older than two days with a **409**
naming the step that was missed — otherwise a generation that didn't happen publishes last
week's results under a caption saying they're this week's. The dry run is refused too.

**The Instagram transcode is also split out, and the obvious version of that is wrong.**
Measured 21 Sep 2026 on the first real post: a two-slide, 5.4-second video took **45.2s of
the 60s budget**, and the same video's transcode had taken 27.4s an hour earlier — Meta's
queue swings ~18s on identical input, so length isn't the main variable. Over the ceiling
the post answers **207 with Facebook posted and Instagram missing, and 207 is a 2xx, so
Cloud Scheduler records success.** Moving the wait into the generate job **just relocates
the timeout** (render ~24s + transcode 27-45s ≈ 69s). So generate **creates** the container
and returns; the ten-minute gap does the waiting; the post confirms `FINISHED` and
publishes, in ~5s.
- **The container must be NEWER than the video.** Meta fetches `video_url` at container
  *create* time, so it holds a snapshot — regenerate without re-preparing and the record
  still resolves, still looks fresh, and publishes the previous render.
- **No prepared container is a fallback, not a failure** — Instagram posts inline as
  before, so the worst case is unchanged. A fallback every week means prepare is broken.
- **The caption lives in `utils/socialVideo.js`** because `media_publish` takes only
  `creation_id`: the caption is fixed when the container is created, so both halves need it.

- **ffmpeg is now in the Dockerfile**, its only system package. **There is no ImageMagick
  and adding it would be a regression**: Stockport writes every frame to disk (25/sec, one
  `convert` per transition frame, ~36s), this crossfades in one `xfade` pass and pads in
  Jimp. Measured 21 Sep 2026: five slides in **3.8s**.
- **The crossfade offsets accumulate at `slide - transition`**, because a crossfade
  consumes that much of the running total rather than adding to it. Wrong offsets don't
  fail — the video freezes on one slide and skips another, visible only by watching it.
  Note the totals differ between the sites for that reason: ours is
  `n*slide - (n-1)*transition`, theirs `n*slide + (n-1)*transition`.
- **A JPEG decodes as FULL-range YUV**, so `-pix_fmt yuv420p` alone yields a stream tagged
  `yuvj420p` — 4:2:0 as asked, but full range, which renders washed out in any player that
  ignores the tag. The `scale=in_range=full:out_range=tv` filter is what converts it; the
  flag is belt and braces. Measured here before the filter existed.
- **4:5 only.** The cards are 1080x1350, so 4:5 is zero letterboxing. Stockport's 1:1
  survives only because it predates the question being answerable; nothing posts it.
- **`GET /social-video/:aspect` streams a PRIVATE object** — `uploadVideo` sets no ACL and
  must not get one. That is all of HARD-21: their generate endpoint handed out a bucket URL
  that 403'd for four months, Meta included. `aspect` is looked up in a fixed map and
  **never used to build a key**, because this bucket holds another league's scorecards, and
  the key carries the `tameside-` prefix that *is* the ownership test in
  `utils/scorecardPhoto.js`.
  - `test/integration/social-video.test.js` asserts **the key that reached S3**, not merely
    that a traversal 404s. A handler interpolating the parameter would 404 in a test too,
    because the mocked bucket holds nothing — that exact test passed against the vulnerable
    version on the Stockport side.
- **No S3 lock file.** Theirs recognised a stale lock without deleting it, and the
  `IfNoneMatch: '*'` create that followed then failed — so one interrupted encode wedged
  the feature permanently and reported a concurrent run that didn't exist. It answered 202
  for **115 days**. The real risk here is two instances encoding at once, which costs CPU
  and nothing else (identical bytes, same key), so it's an in-process `singleFlight` plus a
  ten-minute reuse window. Nothing to go stale, nothing to wedge.
- **A quiet week writes nothing.** Generating with no results is a 404 and leaves the
  stored object alone — overwriting it loses last week's, and merely *touching* it would
  tell the freshness check something was generated this cycle when nothing was.

### Team Registration Forms

Two directions, and they share one format contract:

**Out.** `/forms/team-registration/:club/prefilled` fills the PDF AcroForm
(`documentsController.js`, pdf-lib), and the team-admin page links a `.docx` generated by
`playerController.js`. Both are pre-filled from the club's current roster.

**Back in.** `/admin/team-registrations` (superadmin, or a club admin for their own club —
in the Admin nav) takes the file a club has edited and returned, diffs it against the
database, and applies the ticked changes in one go. Clubs return **both** formats, so both
are read. Comparing the two by eye was the job this replaces.

- `utils/registrationDoc.js` — reads either format into one shape. Dispatches on the
  file's **magic bytes, not its extension**: a `.docx` renamed `.pdf` is a normal thing to
  receive.
- `utils/registrationDiff.js` — pure. Turns that plus the current roster into typed
  changes: `order`, `team`, `reserve`, `new`, `reactivate`, `transfer`, `ambiguous`,
  `no-such-team`, `remove`, `unchanged`.
- `controllers/teamRegistrationController.js` — the three routes.

**The letter column is the data model.** `A`/`B`/`C` means nominated for that team, `R`
means reserve. That maps onto `player.team` plus `player.rank` (99 = reserve, otherwise
position within team+gender), and **row order within a block IS the rank order** — there is
no rank column on the form, so "changes in order" means "the rows moved".

Things that will bite anyone editing this:

- **The `.docx` and the PDF encode reserves differently.** The `.docx` writes `R` in the
  letter column. The PDF does **not** — `documentsController.reserveRows()` writes the
  player's *current team letter* there, and reserve-ness comes from **which table** the row
  is in. Reading the PDF's letter as nominated silently promotes every reserve in the club.
  The two dynamic PDF tables are told apart by their Men column x-position (373.2 for
  reserves, 321.4 for nominated overflow), because the `Dyn_<n>` field names carry only a
  counter whose meaning depends on how many rows the generator happened to draw.
- **A reserve's team comes from the block heading**, not the letter column, because the
  `.docx` doesn't record it anywhere else and the database does keep a team for reserves.
- **Ownership of a name is decided by searching everyone, not the roster.** 486 of 1,138
  players sit at the placeholder club `No Club` and 196 have no club row, against 456
  actually registered — so a name missing from the roster is far more often a dormant
  player (`reactivate`) than a new one. Concluding `new` without the wider search would
  mint duplicate rows as a matter of routine.
- **Names are not unique and the collisions are live.** 8 display names are duplicated in
  the player table; Hyde holds two `Richard Jakeman` rows and two `Dave Lee` rows, and both
  names are on a returned form. `ambiguous` is a first-class outcome — and an ambiguous
  entry's candidates are **held back from the removal sweep**, or ticking them would park
  the real player at `No Club` on the strength of a duplicate nobody had noticed.
- **`remove` parks, it never deletes** — club/team set to the `No Club` / `No Team`
  placeholders, rank 99, exactly what the team-admin remove button already writes. `No
  Club` is the league's archive, not a bin. Removals are never pre-ticked, and >5 of them
  raises a warning: a club omitting a page looks identical to a club dropping players.
- **Transfers are flagged, never applied.** A name resolving to another club's player is a
  `transfer` and is not in `APPLICABLE_KINDS`; a tampered payload that ticks one is skipped.
- **The client never says what a change means.** The review page posts back change **keys**
  only. `apply` re-parses the stored document from the session, re-reads the database,
  re-runs the diff, and looks each key up in its own fresh result — so a payload can only
  select from what the server proposed, and the write reflects the DB as it is now.
- **The upload is the raw request body** (`express.raw` on that one route), not multipart:
  this repo has no multipart parser and doesn't need one for a single file.
- Club naming is inconsistent and the diff has to tolerate it: the club row is `G.H.A.P`
  while its teams are `GHAP A`/`GHAP B` (comparison normalises punctuation away), and
  `Hyde High` is a document name with no club row at all — which raises the
  "document says X, you are importing Y" warning rather than being applied silently.

Verified against production 2026-09-01: all seven returned `.docx` files parse with zero
warnings, and feeding a freshly generated PDF back produces **zero** spurious changes.
`test/registration-doc.test.js` builds its fixture with the same `docx` package the real
generator uses, so it can't drift from it.

#### Chasing clubs for the form

`/admin/registration-reminders` (superadmin, in the Admin nav) is the worklist: every club
with a fixture this season, ordered by how soon it is, with a one-click "send the club its
pre-filled form" and a tick for "received". A daily digest goes to the results mailbox.
Full setup, including the Cloud Scheduler job, is in `docs/registration-reminders.md`.

- **The status is keyed by season and resets itself.** `club_registration` has one row per
  `(season, club)`, created lazily; absence means "nothing received, nothing chased". So a
  new season simply has no rows — nothing to clear in July, no cron to remember, and last
  season's record survives. A `received` boolean on `club` would have needed exactly the
  annual wipe nobody would run.
- **`club.registrations` already exists as a boolean, is read by NOTHING in either repo,
  and carries five stale `true`s** from an earlier attempt. It is not this feature's state.
  Leave it alone; using it would reintroduce the reset problem.
- **`GET /tasks/registration-digest` is not `secured`** — Cloud Scheduler cannot log in
  through Auth0 — so it carries a `?t=` shared secret and **404s** without one, exactly
  like `POST /webhooks/mailjet`. Unset `REGISTRATION_DIGEST_TOKEN` means the route is
  inert. This is an endpoint that sends mail and needs no session, which is the shape of
  the deleted `GET /mailjet` mail bomb; `test/integration/registration-reminders.test.js`
  asserts a rejected request sends nothing.
- **Nothing is sent on a quiet day.** Ten months of "nothing to do" is how a daily report
  becomes a filter rule. The cost is that silence and a broken scheduler look the same
  from the inbox, so the run still answers with what it decided for anyone who curls it.
- **A club id from a POST is checked against the worklist before anything is written.**
  The `club` table holds ids belonging to the other league, and a club with no fixture has
  no deadline; neither should get a row from a hand-made POST.
- **The chase is recorded only after Mailjet accepts.** Ticking first would leave a club
  looking chased when nothing reached it — worse than looking un-chased, because the
  digest would then stop reporting it as due.
- **10 of the league's 14 officers hold BOTH the club- and match-secretary flags**, and
  the query is one row per player, so the role label has to be built from both flags —
  a plain `CASE WHEN "clubSecretary" THEN … ELSE …` labels that person "club secretary"
  and silently drops the other half. Recipients are also de-duplicated by address, for
  the separate case of two player rows sharing one (there are eight duplicated display
  names in that table).
- **Dates are formatted by hand, not by `toLocaleDateString`.** They are Postgres `DATE`s,
  which arrive as JS Dates at UTC midnight — local formatting slips them a day west of
  Greenwich, the same trap as reading `fixture.date` through a local Date. And `en-GB`'s
  own answer depends on the ICU data in the running Node: current versions render
  "Wed, 2 Sept 2026". A date in an email should not change shape because the base image
  moved.
- `utils/mailer.js` **takes attachments now** — `[{ filename, contentType, content }]`,
  where `content` is a Buffer it base64-encodes. Mailjet v3.1 inlines them, so the whole
  message has to fit its 15MB request limit; anything near that belongs behind a link and
  `send()` refuses it rather than letting it become an opaque API error.

**The `.docx` is no longer written to disk.** `utils/registrationDocx.js` returns a
Buffer, and `GET /forms/team-registration/:club/docx` (`secured`) streams it. It used to be
built as a side effect of rendering the team-admin page and `fs.writeFileSync`'d into
`static/docs/`, so the Download link 404'd unless that page had already been served *on
that container* — and it was named after the first **team** (`GHAP`) while the club is
`G.H.A.P`, so for two clubs the link and the file disagreed. The seven committed
`static/docs/*.docx` are dead weight. Note the widths in that document all carried
`type: undefined`: the constant is `docx.WidthType.PERCENTAGE`, and the original used
`docx.percentage` and `docx.PERCENTAGE`, neither of which exists.

#### POST /player/batch-update — gone

Once an unauthenticated *UPDATE any table SET any column WHERE id = any id*, then narrowed
to the team-admin page's four columns, it was **deleted in Oct 2026** with that page (see
**Club rosters**). `POST /player/:id` is constrained to `\d+` so the old URL 404s rather
than landing there with `batch-update` as the id. `Player.updateBulk` stays: the
registration import writes through it directly.

### Club rosters (team management)

`/manage-players` → `controllers/rosterController.js` + `models/roster.js` +
`views/roster*.ejs` + `static/js/roster-edit.js` + `static/css/roster.css`. **Ported from
Stockport in Oct 2026** (league-site `fe39772`, with their later fixes `06824a0`, `499a87a`,
`b5a99744`), replacing `views/team-admin.ejs`, `AddCreatePlayerModal.ejs` and
`POST /player/batch-update`. The DOM contract (`data-team` / `data-gender` / `data-section`)
and most of the code are kept close to theirs on purpose, so their fixes apply here.

**Access is narrower than Stockport's — decided 11 Oct 2026:**

| Who | Sees | Changes |
|---|---|---|
| club admin | own club's roster at `/manage-players/club-:club`, **phone and email included** | nothing — "contact the results secretary" |
| superadmin | the club picker, any roster, the editor (`…/edit`) | everything: reorder, move, remove, add, create, transfer |

Every `/api/teams|players|roster/…` write carries `requireSuperAdmin` in `app.js`, so the
controller does no club-scope check for writes. With no club-admin writes there are no
transfer *requests*: Stockport's transfer email is not ported, and a superadmin's transfer is
simply applied (as a reserve). Don't add club-admin write paths "for parity". The privacy page
says that club officers can see their members' contact details.

**Ranks** (`utils/rosterRank.js`): `1..n` nominated per (team, **gender**); reserves are
**`>= 99`**, numbered 99, 100, 101… so their order can be saved; NULL is unplaced, treated as
nominated. Test `isReserve(rank)`, never `rank == 99`: before the port every reserve was a flat
99 and every reader compared with 99. Those readers were switched first, in their own deploy
(`6a62ea5b`). The registration import still writes 99 for a reserve and doesn't record reserve
order; the editor's next save of that team renumbers it.

- **Rank planning is pure** (`planGender` / `planSection` / `appendRank`) and unit-tested in
  `test/roster-model.test.js`; `applyRanks` writes the plan in one `unnest` UPDATE, guarded by
  team and gender. **Section membership comes from the payload**, never the stored rank: deriving
  it from the rank was Stockport's promoted-reserve bug (a save that wrote nothing and said ok).
- **There is no local database, so the SQL is rehearsed against production and rolled back**:
  `node tools/rehearse-roster.js [teamId]` runs reorder, promote, idempotent re-save, move,
  release and create in one transaction, checks every list is left contiguous, and always
  throws to roll back. Run it after changing `models/roster.js`. (It consumes two player-id
  sequence values; nothing else persists.)
- `/api/*` errors answer JSON (`app.js` central handler): a 4xx carries its message, a 5xx a
  generic one plus Sentry. `securedApi` answers **401 JSON** rather than `secured`'s redirect —
  fetch would follow that silently into the login page's HTML.

Fixed rather than ported. All but the auto-scroll one were faults in Stockport's copy too,
and they fixed them on their side in Oct 2026; the auto-scroll one is ours alone (Bootstrap 5):

- **Drag moves are heard on `window`, not the handle.** Moving a row in the DOM releases pointer
  capture, so after the first swap the handle only hears the pointer while it is over it. At the
  foot of the window the Save bar appears under the finger, the moves stop, and the drag freezes;
  a release over the bar never ended it.
- **Auto-scroll uses `scrollBy({behavior: 'instant'})`.** Bootstrap 5 sets
  `scroll-behavior: smooth` on `:root` (their Bootstrap 4 doesn't), and a smooth scroll hasn't
  moved `pageYOffset` when the editor reads it back. Same reason the e2e helpers scroll instantly.
- Create and place are **one transaction** (theirs: two, so a failure between left a player on a
  team with no rank); the player and team are resolved **inside** each write's transaction; a
  placement always renumbers the destination, so NULL-ranked players can't share a rank.

Smaller divergences: Bootstrap 5 markup and `bootstrap.Modal` (no jQuery in the editor at all);
no `withdrawn` teams or `junior` column here; player 0 ("No Player") is excluded from every list
read; the secretary roles share **one** flag because 10 of 14 officers hold both, and three flags
squeezed the name out of a half-width card; the registration-form buttons use our own
`/forms/team-registration/:club/docx` and `/prefilled`.

Coverage: `test/roster-model.test.js` (planning), `test/integration/roster.test.js` (the access
matrix, asserting a refused write never reached the model, plus the retired routes 404ing),
`test/e2e/roster-edit.spec.js` (20 browser tests incl. a real touch drag and the edge auto-scroll),
`test/roster-rank.test.js` (every reader with a reserve at 100).

### Missed three (rule 18)

`/admin/missed-three` (superadmin, Admin nav) lists nominated players — `rank` NULL or not
99 — with no appearance in their team's last three completed matches this season, and sends
the club's secretaries a notice after a preview. Ported from Stockport (league-site
`30df345`, `15a3e88`, `3fde4a5`); same rule, which is **rule 18 here and 19(b) there** —
`RULE` in `utils/missedThreeEmail.js`.

- **Sized for a Tameside side: 4 men + 2 ladies.** Both the slots read and the exemption —
  a team that fielded a full side of its *own* players across those matches had no gap, so
  it is not listed — use `SIDE` in `models/missedThree.js`. Stockport's is 3 + 3.
- **Not listed:** a club's lowest team (nobody below to promote, so the notice could not
  name one), single-team clubs, No Club, and any team with fewer than three results.
- **Officers resolve pointer first, flag second**, like the club contact page, and are
  merged by address — most clubs have one person in both roles.
- **The notice is derived from the player id alone.** The POST reads nothing from its body;
  a player who has dropped off the list since the page loaded is a 404, a club with no
  address on file a 422. The preview's iframe is rendered by `mailer.renderTemplate` from
  the same object the send uses.

### Fuzzy Player Matching

**`utils/nameMatch.js` is "is this person already registered?"** — order-, typo-, accent- and
nickname-tolerant, with a per-word edit allowance (none for 3 letters or fewer, one up to 6,
two from 7). Ported verbatim from Stockport (`90cb07f`), where it was tuned on their table;
checked on ours 2026-10-02: across 1,162 players it pairs **11** names, every one plausibly
the same person entered twice (Ed/Edward Higton, Wahab Siddiqi/Siddiqui, Lilly/Lily Tai…),
plus **25** exact same-name pairs. Those existing duplicates are not cleaned up — a separate
decision.

- The roster editor's add search (`GET /api/roster/club-:club/candidates`) ranks the whole
  table with it, split into own club / no club / another club. (It replaced the public
  `/players/matching`, which kept only names starting with the query's first LETTER.)
- `GET /api/players/search` ranks with it too; still limited to players on a team in a
  division, which is what the ELO chart wants.
- **Creating a player answers 409 with the likely matches** unless `confirmNew` is sent;
  the editor asks first (`POST /api/roster/club-:club/players`).
- `utils/scorecardMatch.js` (OCR and the registration import) is a different matcher for a
  different problem — noisy OCR text — and is untouched.

### Document scorecards (pdf / docx)

**41 of our 324 scorecard objects are PDFs — an eighth of the archive.** A captain
scanning the card rather than photographing it is ordinary behaviour, and until now cost
them two things: the browser will not preview a PDF inline, so `GET /scorecard-photo/:id`
serves it as a download; and Vision cannot read one, so the OCR wizard was unusable with a
scanned card.

Every document scorecard is a *picture with a wrapper around it* — a PDF is one page whose
only content is one image XObject with zero fonts; a `.docx` is `word/media/image1.*` and
zero words. So the job is **byte extraction, not rendering**: no Ghostscript, no pdf.js, no
new dependency. `utils/documentImage.js` (ported from Stockport's HARD-25) does it,
`utils/scorecardDocument.js` is the Tameside glue, and the row ends up pointing at the
extracted jpeg while the original document stays in the bucket untouched.

- **It takes an S3 KEY, not bytes, and that is the whole architectural difference from
  Stockport.** They POST the file to a multer endpoint, because their `/sign-s3` allows
  images only so a document can never reach their bucket. Ours takes the client's content
  type, which is how those 41 PDFs got there — so the browser has already PUT the file by
  the time anything runs, and reading it back costs one GET. No multer, no new dependency,
  no path where the app proxies a large upload.
- **`POST /scorecard-document/convert` never calls Vision, and there is a test asserting
  it.** The wizard has two upload boxes and the split is a promise made to captains: the
  auto-fill box reads the card, the plain photo box does not. A document upload must not
  quietly become an OCR run.

#### The MRC trap — do not "fix" the multi-image guard

`documentImage` declines a PDF that declares more than one image. **15 of the 41 decline;
11 of those declare between 32 and 89 images.** That looks exactly like a keyword count
fooled by binary stream data, and "fixing" it is a few lines and takes extraction from
**63% to 90%**. It was written, measured, and reverted.

Those files are **Mixed Raster Content** — what a photocopier means by "compact PDF": one
large `[/FlateDecode /DCTDecode]` background *plus* 31–88 small `/CCITTFaxDecode` bitonal
masks composited over it, **and the masks are where the sharp text lives**. Take the
background alone and you get a real, plausible-looking scorecard with its text layer
missing — verified by extracting one and looking at it: the grid and some handwriting
survive, the printed team names are grey smudges. The row would then point at that instead
of the complete PDF the captain filed. Silently losing information is worse than declining.

`test/document-image.test.js` has a fixture (`scorecard-pdf-mrc-layered.pdf`) that fails
loudly if the guard is loosened. Stockport's copy has the same guard and their HARD-25
describes these as "strips, one scan sliced up" — same numbers, and almost certainly the
same shape described slightly wrong; **the fix worth sending them is the diagnosis, not a
loosened guard.**

The other four: three are two-page (picking one is a guess) and one has its image dict
inside a PDF 1.5 `/ObjStm`, where a byte-level walk cannot see it.

#### Other things worth not rediscovering

- **The upload box previews a document from the conversion's answer.** An `<img>` cannot
  draw a pdf, so for two seasons a document upload showed nothing — and in Oct 2026 a
  captain filed the card from a previous match without being able to tell.
  `/scorecard-document/convert` now returns `preview`, a ≤900px jpeg data url of the
  extracted photo, and the box always names the file. **Not a route serving the stored
  jpeg by key**: those keys are `tameside-<season>-<home>-<away>`, i.e. guessable. The OCR
  box converts *before* analysing, so a card Vision fails still records the jpeg.
  **That alone did not cover the card that prompted it**: a Konica Minolta "compact PDF"
  (MRC, 84 CCITT masks), which extraction declines. So a declined pdf is shown by the
  browser's **own pdf viewer** from the local file (`navigator.pdfViewerEnabled`; desktop
  browsers yes, Android Chrome no — there it's the file name only). Checked by eye in real
  Chrome with the real card; Playwright's bundled Chromium has no viewer, so the spec fakes
  the flag. `test/e2e/document-preview.spec.js`.
- **A failed extraction is not a failed upload.** The document is already in the bucket and
  still attached; declining leaves it exactly as those files have been for two seasons.
  This differs from Stockport, where a refusal is the only option because nothing can store
  a document at all.
- **The extracted photo's key is the document's key plus `-photo.<ext>`**, keeping the
  `tameside-` prefix — that prefix *is* the ownership test in `utils/scorecardPhoto.js`,
  and this bucket holds another league's scorecards. A photo that lost it would 404.
- **`ContentType` comes from the sniffed bytes, never from anything the client said**, and
  no ACL is set. These objects are served same-origin with the `__session` cookie.
- **The size cap is checked from the GetObject response headers, before the body is
  buffered.** `/sign-s3` presigns a PUT with no size limit of its own, so this is the only
  bound on what a logged-in captain can make the server hold.
- **`utils/scorecardVision` and `utils/scorecardDocument` are required as MODULES and
  called through, not destructured.** Destructuring captures the function at require time,
  so a test stub on the module object never intercepts — and the "never calls Vision" test
  would then pass whether it were true or not, which is worse than no test.
- **The `.replaceAll('%20','+')` rewrite is gone from all three upload paths.** It is why
  314 existing rows name a key that has never existed: S3's REST endpoint decodes `+` in a
  path as a space so both spellings answer 200 over HTTPS, but `GetObject` takes the key
  literally. `utils/scorecardPhoto.js` still translates it for the old rows.
- **Both photo upload handlers ended `catch (error) { console.error(error.message) }`**, so
  a captain whose upload failed saw nothing at all — no alert, no message, an empty
  `scoresheet-url`, and a filed scorecard with no photo. That is the shape of the
  "scorecard came in with no photo" reports. They alert now, via `console.log` not
  `console.error`, because the browser error reporter reports `console.error`.
- **Without an `accept` attribute the file dialog never offered a PDF**, so the whole
  server-side conversion was unreachable from the UI. All the file inputs carry one now.
- **Fixtures are generated** (`test/fixtures/documents/make-document-fixtures.js`), one
  structural shape each, named after the shape. Real scorecards are not usable: a filled
  card carries twelve players' names and both captains' signatures.

### Scorecard OCR (superadmin)

`/admin/scorecard-ocr` reads an uploaded scorecard photo from S3 and prefills the
normal entry flow. Pipeline: `sharp` pre-enhance → **Google Vision REST**
(`images:annotate`, `DOCUMENT_TEXT_DETECTION`, authenticated with the plain
`VISION_API_KEY` — no service account) → `utils/scorecardExtraction.js` (pure:
orientation auto-correct on text-block coordinates, printed-label anchors, merged
digit-token splitting disambiguated by the scoring rules) →
`utils/scorecardMatch.js` (fuzzy-match names against each team's eligible roster,
gender-constrained per event) → review page → handoff link into the existing
`/populated-scorecard/...` prefilled form. **Nothing is saved by the OCR flow
itself** — submission goes through the normal validated entry path. Extraction and
matching are unit-tested against cached Vision responses in `test/fixtures/` (no
API calls). The 9 card events map 1:1 onto `Game1..Game18`
(`GAME_MAP` in scorecardExtraction).

**The key.** `VISION_API_KEY` is a server-only key in Tameside's own project
(`avid-compound-429108-g9`), restricted to the Vision API, created 1 Oct 2026. Before
that this borrowed `GMAPSAPIKEY`, which belongs to **Stockport's** project
`stockport-badminton-map`, carries **no restrictions at all**, and is printed into the club
and event pages for Maps, so anyone reading page source could spend Vision on it. That is
also why Tameside's own Vision quota page showed no traffic. `GMAPSAPIKEY` is the fallback
only until `VISION_API_KEY` is set everywhere. An API key is always billed to the project
that created it; there is no "quota project" to point elsewhere, unlike Stockport's
`@google-cloud/vision` client on service-account credentials.

**`RESOURCE_EXHAUSTED` (code 8) is usually Google, not us.** On 1 Oct 2026 Vision refused
7-10 of every 10 calls with "Resource has been exhausted (e.g. check quota)" while the
quotas were untouched. It did the same from both projects and both billing accounts, with
an API key and with OAuth, on the global, `eu-` and `us-` endpoints, and for every feature,
and the status page showed no incident. Stockport's "fixed it by changing the billing
project" was almost certainly timing. Successes came interleaved with refusals, so
`annotateScorecard` retries code 8 / 429 / 503 three times (1s, 2s, 4s, sized for the 60s
request timeout) and then tells the captain Google is busy, not quoting the quota message.
Before blaming config, call the API from a second project: if both fail, it's Google.

**Failures are typed, logged, and kept away from captains and Sentry** (ported from
Stockport's HARD-36 thinking, 3 Oct 2026). Every expected failure is an `OcrFailure`
(`utils/ocrFailure.js`) whose `kind` — `not-a-card`, `hand-drawn`, `blank-card`, `no-text`,
`unreadable-image`, `busy`, `unavailable`, `photo-missing` — picks the status and the
captain's message;
`message` keeps the technical detail. Before this, `analyse` answered every failure 422
with `err.message`, so captains read `Vision API HTTP 400: {...}` or sharp's own errors,
and nothing was logged.

- **Anything that is not an `OcrFailure` is a bug**: 500, generic message, Sentry. A 401/403
  from Vision is deliberately a plain Error — that's our key, not their card.
- **`[ocr] read failed {key, kind, detail}` / `[ocr] read ok {...}`** — one line per read.
  The photo stays in the bucket under that key (and Vision's answer in
  `scorecard-ocr-cache/`), so a failure is reproducible from the exact file. Grep the ok
  and failed lines for a success rate.
- **If sharp can't decode the upload, the original bytes go to Vision** rather than failing
  the read; Vision's own refusal then becomes `unreadable-image`.
- **The Vision call has a 40s budget** (`VISION_BUDGET_MS`) covering every attempt and wait,
  so a hung call answers before the 60s platform timeout — whose HTML 504 the wizard
  couldn't parse. A timeout or network failure is not retried.
- S3/cache access lives in `utils/scorecardOcrSource.js`, held as a module so route tests
  stub it. Cache read/write failures are logged, never thrown.

**What actually fails, measured 3 Oct 2026** over all 340 `tameside-` uploads (Sep 2024 on):
307 read; 15 PDFs declined by extraction; **11 HEIC**; 4 hand-drawn sheets; 2 poor photos;
1 blank template. **No captain has ever uploaded a Stockport, Monkhouse or spreadsheet
card** — Stockport's `recogniseCard` rules were not ported for that reason.

- **HEIC is converted like a document** (`utils/heicImage.js`, `heic-decode` = libheif in
  wasm): the prebuilt sharp has no HEVC decoder and **Vision refuses HEIC too** (`Bad image
  data`), so the sharp fallback above does not rescue it. `-photo.jpg` is stored beside the
  original and the row points at it, which also lets non-Safari browsers show it. ~1.2s and
  ~400MB peak for 12MP (the service has 2GB). libheif refuses tiny images with a spurious
  "security limit" error — the test fixture is 64x48 for that reason.
- **`hand-drawn` vs `not-a-card`** is decided only after the anchors fail, by whether any
  printed word (`Played`, `Register`, `Captain…`, `Players`) was read. Every printed card
  that failed still had one; no hand-drawn sheet did.
- **`blank-card`**: layout found, zero score cells. No real card in the corpus read zero.
- **Stockport has never rendered PDFs** — same byte extraction as ours plus a CCITT→TIFF
  rewrap. Rendered by macOS, 13 of our 14 declined real-card PDFs read 30-36 cells, so
  rendering would be new work on both sides, not a port.

**Accuracy is measured, not guessed** (Oct 2026). `tools/ocr-accuracy/` replays the
wizard's pipeline over 273 filed cards against what captains submitted, from cached Vision
responses, in ~5s: `TEAMS=fixture MODES=live node tools/ocr-accuracy/eval.js`. Run it before
and after any change to extraction or matching; every number below came from it. The
scripts are committed (Dec 2026, as Stockport's `tools/scorecard-bench/`); their data is in
the gitignored `generated/`, because it holds player names. Its README says how to rebuild it.

| | Oct 2026 before | after | Dec 2026 (row labels) |
|---|---|---|---|
| games right / filled in wrong but valid | 63% / 906 | 74% / 606 | 75.3% / 573 |
| both teams right (live / rosters at the time) | 63% / 69% | 79% / 86% | unchanged |
| players per event right / wrong | 5239 / 2093 | 6449 / 987 | 6489 / 957 |
| date right | 226 | 242 | unchanged |

- **Score lines are aligned over the whole Points column** (`alignScoreLines`), not cut
  per printed label: handwriting sits ±¼ row from its label and whole columns drift up to
  0.8 row, so per-label bands caught the next event's game. That was 55% of the
  plausible-but-wrong scores.
- **An unread event-row label is placed where it is printed** (`fitEventRows`, Stockport's
  HARD-54 in our card's terms, Dec 2026). Events go to rows in reading order, so one missing
  label shifted every later event, and a stray one the other way: 9 of 313 cards, 22 of 126
  games right. The grid is fitted from the labels read, by spacing and type order; those
  cards now get 78, and no other card changes. Their HARD-52/53 don't apply: our tolerances
  scale with the row pitch, and no card is refused for an unread corner word. Unread
  Home/Away headers (85 cards) cost nothing: the midpoint fallback is within 4% of the split.
- **Slots are chosen by every event, then ordered to reproduce the card's pairings**
  (`SLOT_EVENTS` mirrors the form's step list — home and away differ for Open C/D). The
  form records events FROM the slots, so a right player in the wrong slot is recorded in
  the wrong events. `SLOT_MIN_SCORE` 0.55: blank beats wrong.
- **Mixed pairings the card shows** (`mixedPicks`) go back as `mixed` and are applied in
  `goToStep(4)` after the per-event selects are rebuilt — only 323 of 570 sides used the
  default pairing.
- **Teams are read as a pair against outstanding fixtures** (`matchFixturePair`, Stockport
  2a6c9b4, `Fixture.getScorecardCandidates`), and a club-only header that ties two sibling
  teams resolves to null. The sibling rule needs `team.club`: rows without one never tie
  (an `undefined === undefined` bug caught by an old test).
- **The card year is inferred** from day/month (`cardDateNear`): the year is what Vision
  misreads. It can override a fixture-date fallback that was right — net +16, but 2 fewer
  than the fixture matching alone gave.
- **Then the fixture checks it** (`chooseCardDate`, Stockport's `1796ff6`, Nov 2026): with
  a matched fixture, the written date stands only from 14 days before it to today, else
  the fixture's date; never a future date. Dates right 242 → 245, wrong 12 → 9, nothing
  made worse (each was a misread month). The fallback also stopped using `toISOString()`
  on `fixture.date`, which put every BST fixture a day early. `[ocr] read ok` logs
  `dateRaw`, the date box as Vision read it, since the form may now show something else.
- **A handwritten 0 is often read as a LETTER** — Latin `O`, or Cyrillic `О` (U+041E) —
  which `\d` never matches, so the line became `"21"` and split as 2-1 (row 2369, Dec 2026:
  four 0-21 games). `scoreDigits` reads short digit/O-shape tokens as digits, and a
  two-digit line with no valid split is now blank, never 2-1 (239 such games on the corpus,
  none right). Zero games are still the weak spot: 36 of 154 right, mostly a 0 Vision did
  not see at all. Tried and declined: placing a lone 21 on its side by position (43 of 165
  wrong), and preferring a games-won pair in fused lines (`21020`; +9 games, -16).
- scorecardstore dates dump as London midnight; never `toISOString()` them in analysis
  (it cost the first pass 89 false "wrong dates").
Finding which project owns a key needs no credentials: call an API it hasn't enabled, and
the error names `consumer: projects/<number>`.

## Required Environment Variables

```
DATABASE_URL / PGHOST / PGPORT / PGDATABASE / PGUSERNAME / PGPASSWORD
AUTH0_DOMAIN / AUTH0_CLIENTID / AUTH0_CLIENT_SECRET / AUTH0_CALLBACK_URL / AUTH0_AUDIENCE
S3_BUCKET_NAME / AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
MAILJET_KEY / MAILJET_SECRET
GMAPSAPIKEY / RECAPTCHA / RECAPTCHA_SECRET   # GMAPSAPIKEY is rendered into pages (Maps)
VISION_API_KEY     # Server-only, Vision-restricted key for scorecard OCR. Never render it.
CONTENTFUL_KEY / CONTENTFUL_SPACE
DB_ENCODE          # PgP key for decrypting player contact data
SENTRY_DSN         # Server-side error reporting (instrument.js). Dormant unless set;
                   # only sends when NODE_ENV=production or K_SERVICE is set (Cloud Run).
POSTHOG_KEY        # PostHog project key (phc_..., EU). Public, printed into pages; shared
                   # with Stockport's project. Unset loads no PostHog. See ### PostHog.
SENTRY_AUTH_TOKEN  # Read-only token for the tools/sentry/sentry-issues.js triage helper
SITE_URL           # The site's own public address for absolute links (emails, canonical,
                   # logout returnTo). Defaults to https://tameside-badminton.co.uk.
                   # NEVER derive one from req.headers.host — Firebase rewrites Host to the
                   # Cloud Run hostname. See utils/siteUrl.js.
REGISTRATION_DIGEST_TOKEN  # Shared secret in the registration digest's scheduler URL
                   # (/tasks/registration-digest?t=...). Unset means the route 404s, i.e.
                   # the daily digest is inert. See docs/registration-reminders.md.
REGISTRATION_DIGEST_TO     # Who the digest goes to. Defaults to the results mailbox.
MISSING_SCORECARDS_TOKEN   # Shared secret for the daily missing-scorecards email
                   # (/tasks/missing-scorecards?t=...). Unset means the route 404s.
                   # See docs/missing-scorecards.md.
MISSING_SCORECARDS_TO      # Comma-separated recipients. Defaults to the results mailbox.
MAILJET_WEBHOOK_TOKEN  # Shared secret in the Mailjet event-callback URL
                   # (/webhooks/mailjet?t=...). Unset means the route 404s, i.e. inert.
                   # See docs/email-deliverability.md.
RESEND_API_KEY     # Reads received mail back from Resend (receiving only). See Inbound list email.
RESEND_WEBHOOK_SECRET  # whsec_… signing secret of the email.received webhook. Unset: 404s.
RESEND_INBOUND_DOMAIN  # <id>.resend.app, the catch-all's target; used by the loop guard.
SOCIAL_WEEKLY_FIXTURES_TOKEN  # Shared secret for the weekly fixtures post's scheduler job.
SOCIAL_POST_FB_STORY  # 'true' also posts every Facebook Page post as a Page story. Unset
                   # posts none. See "Facebook Page stories" above.
LOGIN_CULL_TOKEN   # Shared secret for the monthly login cull (/tasks/login-cull?t=...).
                   # Unset means the route 404s. See docs/login-cull.md.
STRENGTH_RUN_TOKEN # Shared secret for the nightly team-strength run
                   # (POST /admin/team-strength/run?t=...). Unset: only a superadmin runs it.
VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY  # Web push key pair (npx web-push generate-vapid-keys).
                   # Public is printed into /notifications; private signs sends. Unset
                   # private = nothing sent. Replacing the pair orphans every subscription.
PUSH_CRON_TOKEN    # Shared secret for the match reminders (POST /admin/push/reminders?t=...).
                   # Unset means the route 404s for the scheduler. See docs/push.md.
CSP_ENFORCE        # 'true' enforces the CSP resource allowlist; unset it is report-only.
                   # Read the checklist in utils/securityHeaders.js before setting it.
CSP_REPORT_URI     # Where CSP violations go. Unset: /csp-report. '' : no reporting.
LEWIS_REMINDER_TOKEN  # Shared secret for the Lewis Shield reminder emails
                   # (/tasks/lewis-reminders?t=...). Unset means the route 404s.
SOCIAL_WEEKLY_VIDEO_TOKEN     # Shared secret for BOTH weekly-video routes (generate and
                   # post). Unset means that post is inert. One token per post rather than
                   # a shared one, so a post can be turned off on its own.
```

## Scorecard Validation

**`0` is a player id meaning "nobody".** It is the `No Player Home Team` /
`No Player Away Team` option, which is how a captain records a side that turned up short,
and several slots can legitimately hold it in one match. `noDuplicatePlayerValidator`
therefore **skips** the duplicate check for `0` — it used to `return false`, which failed
validation with "can't use the same player more than once" and made the documented
workflow impossible on `/email-scorecard`.

That was the first link in a three-bug chain that put a captain in an unrecoverable 500
loop on 3 Sep 2026 (three `POST /email-scorecard` 500s in 18 seconds). Worth understanding
as a whole, because each part looks harmless alone:

1. Picking `No Player` failed validation, with a message that pointed at the wrong thing.
2. The rejection re-renders the form, and on that render the first option was
   `<option>Choose Lady 2</option>` — **no `value`, not `disabled`, so submittable**. The
   options partial also marked a row selected only where `row[ordinalKey] == 1`, which
   nothing satisfies when the previous choice was `0`. So the captain's choice vanished,
   the select fell back to the placeholder, and **the label was posted as the player id**.
3. The error branch of `fixture_populate_scorecard_errors` feeds those values into
   `getEligiblePlayersP` → a `bigint` column. So the page whose entire job is to show the
   validation message crashed on the bad value instead
   (`invalid input syntax for type bigint: "Choose Lady 2"`), and every retry did the same.

**The duplicate message names the player and both slots** — "Away Man 2: Dave Lee is
already down as Away Man 1" — and how it does that is the interesting part, because the
obvious way is wrong twice over.

The validator stays **synchronous**. It writes the message with the slots named and the
literal placeholder `that player`, and `namePlayersInErrors` substitutes the real name at
render time from the roster rows the error branch **already fetches for the selects**. So
naming a player costs no queries at all.

Looking the name up inside the validator was the first attempt, and it fails two ways:

- **An async validator that returns `false` is a SILENT PASS.** express-validator judges an
  async validator on whether its promise *rejects*, so the natural
  `return !group.some(...)` shape stops rejecting anything the moment it becomes async.
  Same trap as the spam blocklists (see the note under Spam and abuse controls).
- **Validation would open a DB connection on every duplicate**, including under test, where
  `PGPASSWORD` is a placeholder and repeated auth failures trip Supavisor's circuit breaker
  for everything sharing the pooler. That is how it was caught: an existing regression test
  went red.

Two details that keep it honest: the placeholder is real English, so an id that cannot be
resolved degrades to "that player is already down as Home Man 1" rather than leaking a
token; and there is no `.withMessage()` after the `.custom()`, because that would overwrite
the thrown per-field message with a static string again.
`test/scorecard-duplicate-message.test.js` pins all of it, including that the validator is
not async and that the naming step touches no model.

Rules that follow, all pinned by `test/scorecard-no-player.test.js`:

- **No `<option>` on a form may lack a `value`.** Without one the browser posts the
  option's own label, so a placeholder becomes a fake data value. Placeholders are
  `value="" disabled`.
- **The error branch must never query with unvalidated input.** It coerces every player
  field with `parseInt`, falling back to `0`. Bug 3 predates the rest and is reachable by
  anyone: the same crash hit revision 00235 on 19 Aug 2026 with `"lmdkqrfp"` and
  `"gkuhrrew"`, i.e. a scanner posting junk.
- **Every field the form carries forward needs `value=` on the error render, not just the
  selects.** The hidden `scoresheet-url` had none, so an error re-render discarded the
  photo a captain had already uploaded and a resubmission saved an empty string, leaving
  the object in S3 with nothing pointing at it.
- **A stored `0` must be shown as "No Player", and that means marking the option
  `selected`.** `views/populated-scorecard.ejs` never did, across all 28 player selects, so
  a stored 0 matched no option — and with nothing selected a single-select displays the
  first NON-DISABLED option, i.e. a real player. The confirmation form for row 2176 showed
  Claire DeWeever, Sophie Yates, Catherine Tann and Kay Wilkinson for six fields all stored
  `0`, and `full_fixture_post` validates with `isInt()`, which a real player id passes — so
  confirming it would have **silently recorded four women as playing events the scorecard
  photo shows dashed out**. Worse than a crash: no error, just invented results.
  - **The disabled placeholder is what hid it.** `<option disabled>Choose Lady 2</option>`
    is skipped by the browser rather than displayed, so the field looks legitimately filled
    in. The mixed selects have no placeholder at all. Judge a select by the first
    *non-disabled* option, never the first option.
  - The helper tolerates both key styles because the two routes differ:
    `/populated-scorecard-beta/:id` renders the `scorecardstore` row (camelCase columns),
    `/populated-scorecard/:division/...` renders URL params (snake_case), and only the
    former carries the mixed-event fields at all.
  - `test/integration/confirmation-no-player.test.js` pins it. Its mock computes the
    ordinal flags from the ids it is passed, exactly as the real query does
    (`case when player.id = ${second} then 1 else 0 end`) — a mock with hardcoded flags
    passes while the form is still wrong.
- **Never offer a photo link without checking there is a photo.** The "scorecard received"
  email built `/scorecard-photo/:id` unconditionally, so a submission with no photo emailed
  a link that correctly 404s. The email and the thank-you page now gate on
  `photoKeyFromStored` — the same authority the route uses — so the two cannot disagree.
- **`views/partials/scorecard-player-options.ejs` re-selects what was actually posted**
  (`selectedValue`), not what the ordinal columns say, so a `No Player` choice survives a
  validation error. `side` picks the matching home/away label — cosmetic, since both carry
  `0`, but showing "No Player Home Team" in an away dropdown reads like a bug.
- The happy path builds these selects client-side with `static/js/form-options.js`
  (formerly `static/playerFormOptions.ejs`), whose placeholder is already `disabled`. Only the **error re-render** used the server
  partial, which is why this went unnoticed for so long: it needs a first failure to reach.

**No Player on one side of an event fills it 21-0 to the other side** (Dec 2026,
`static/js/conceded-events.js`, on each event step and on every player change there).
Measured: 40 of 40 such games since Sep 2024 were exactly that. It is also where OCR is
weakest, since Vision loses handwritten zeros. Only an empty or invalid game is filled;
a valid score is kept and the note asks the captain to check the card; a box the
captain typed in (or the server re-rendered after a failed submit) is never touched;
putting the player back undoes the fill. **No Player on BOTH sides does nothing**: 44
stored games are recorded that way (captains blanking a whole conceded event), and they
say nothing about who conceded. Fills are counted in PostHog as
`scorecard_conceded_filled`. `test/conceded-events.test.js`,
`test/e2e/conceded-events.spec.js`.

**A lady can play in an Open (Man 1-4) slot** (Dec 2026), and then plays her side's Open and
"man's half" mixed games there, no Ladies event. Before this the lists were `gender = 'Male'`
only, so she was registered a second time as a Male reserve, splitting her record in two.
Never do that again.

- **A tick box per side, not ladies in every list**: it is rare (8 player-matches in 345
  fixtures) and GHAP A's list would go from 36 names to 59. `static/js/open-ladies.js` adds a
  "Ladies" group to the four lists, copied from that side's Lady 1 list;
  `FormOptions.fillPlayers` calls it after every refill. The box is never posted. The server
  renders the group itself (`views/partials/scorecard-open-ladies-group.ejs`) when a stored or
  re-posted slot holds a lady, or the select would show somebody else.
- **The card reader suggests, never fills** (`openLadies`, `utils/scorecardMatch.js`): on the
  filed cards it finds 3 of the 4 real cases and is wrong on 15 of the other sides.
- **One duplicate check across all twelve slots**, so she can't be in Open and Ladies at once.
- **Player and pair stats label a game by its `gameType`**, not by genders. They used the HOME
  pair's genders for all four players, so a lady at home made everyone's Open game "Mixed".
- **Team strength rates her Open games as a separate man**, under her negated id
  (`ratedPlayers`): the men's and ladies' scales are separate. The negated id never leaves the
  fit. ELO has one scale and one rating per person, so hers covers both.
- `tools/merge-players.js` has a `stand-in` line for the old second registrations: the Female
  row's registration wins. `--propose` also offers the two Paul Taylors, who are different
  people: untick them.
- `test/e2e/open-ladies.spec.js`.

**The match date must be in the season and not after tomorrow** (`matchDateIsPlausible`,
Stockport's `1796ff6`): `season.matchDateWindow()`, which `season.init()` builds from the
season table and stretches back into last season during the June/July overlap. Null under
test, where `init` is stubbed, so only the future check applies there.

Badminton scoring rules enforced in `fixtureController.validateScorecard`:

- Each game score: 0–30 points
- Winner must score ≥ 21; winning margin ≥ 2 (except at 30)
- Applied across all 18 games in a fixture
