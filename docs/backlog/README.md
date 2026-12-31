# Backlog

The work still queued for this site, most of it ported from the Stockport league site
(`~/league-site`). The top level is what is still open. Landed briefs move to `done/`, so a
glance at the directory answers "what is left".

**Most rows here do not have a brief of their own.** Where Stockport already wrote one, the
row links to it (paths are as of league-site `64d8758`) and records only what is different
for us. Copying their brief would give us a second version that drifts away from theirs.
A brief lives here only when nothing upstream covers the work.

This list used to exist only in the assistant's memory, which nobody else could see and git
did not track. Keep it here, and keep it current: when something lands, move its brief to
`done/` or delete the row.

Took 15 Dec 2026, from league-site `1d95af2`: `f70fa7d` (browser errors to our own
`/client-error`, browser Sentry out; ours inline in the header and with a per-instance log
budget, as we have no rate limiter) and `80d8369` (`worker-src` without `blob:`; same PostHog
project, so their check holds), and `27f5a4f` (PostHog gives up quietly when a blocker
serves an empty `array.js`, which would otherwise be a client-error per such visit). Not
ours: `4b5078d`/`5379903` (HARD-50, Bootstrap 4 to 5), `1d95af2` (their card's rule number).

Took 16 Dec 2026: Stockport's per-club pages (`/clubs/:slug`, `sportsClub` JSON-LD, sitemap
and llms.txt entries). Ours add this season's fixtures and results, take the club night's
day from the text rather than the column, and cross-link to the club's Stockport page for
the nine clubs in both leagues (`utils/siblingLeague.js`); see CLAUDE.md, Club pages.

Last reviewed 9 Dec 2026, against league-site `d1984a3`. Nothing to take now. Already ours:
`71d3535` (an event id that isn't a number 404s; our route has been `/event/:id(\d+)` all
along). Not ours: `d1984a3` (void fixtures in the orphan-drafts check; we have no such check
and nothing sets `void`), `5a240d2` (REARCH-07 step 6, already the off-season row below), and
**HARD-51** (`b36e54b`, one player on two ids). We do have 101 names on two ids, but every
pair splits at the 2023/24 archive, which is a registration snapshot with **no games**:
games start in Sep 2024 and none of the 6,246 use an old id, so ratings and history lose
nothing. Folded into the off-season ratings row: `20f5735` and `417fe4b` (the "rarely
playing" list). Left for now: Stockport's gap finder (`2091926`, then `563a726`). Theirs reads
our database for cross-league clashes, so ours would need the reverse: the read-only
Stockport credential the off-season ratings row also needs. `/admin/rearrangements`
already flags clashes within our league.

Reviewed 2 Dec 2026, against league-site `2ec10da`. Took `5164365` (homepage
upcoming fixtures, and our Sunday fixtures post too, as an `outstanding` allowlist; nothing
sets `void` here, so it changes no rows today). Not ours: `2ec10da`/`8634dd9` (withdrawals),
`8dcb154` (Messer); `5469200` (regional trigger) we did on 27 Nov.

Reviewed 26 Nov 2026, against league-site `c625675`. That pass took `7a336ba`
(undeclared variables leaking as globals; ours had more, see CLAUDE.md), `7b4d36e` (the
blocklist refresh on requests; the pg client-error half doesn't apply, postgres.js) and
`1796ff6` (misread scorecard years). Left for later: `e14dd97` (REARCH-07 step 6; now an
off-season row, below) and `73855ed` (watch progress on the walkthrough video). Not ours: `93d4674` (our
homepage has no gallery and makes no Cloudinary call, `test/homepage-no-gallery-fetch.test.js`)
and HARD-50 (Bootstrap 4 to 5, which we already are).

Reviewed 24 Nov 2026, against league-site `7ce4dca` and its open HARD and REARCH briefs.
That pass took HARD-46 (event-page map on tap) and the 404 half of `7ce4dca` (no service
worker from a 404); the withdrawn-team half doesn't apply, as we have no withdrawn teams.
The 23 Nov review covered Stockport's ratings, predictions, event-page and route lockdown
commits from 2 to 22 Nov (league-site `b3ff421`). The 2 Nov review covered about
110 commits from 3 Oct plus their open HARD and REARCH briefs.

**Built 31 Dec 2026: a lady in an Open slot** (ours; the need is recorded in league-site
`c37cb4d`, REARCH-03's format descriptors, which would replace it when the sites merge). See
CLAUDE.md, Scorecard Validation. **After the deploy**: merge the three second registrations
(`node tools/merge-players.js --propose`, untick Paul Taylor, `--rehearse`, `--apply`), then
`/players/eloBackfillAll` and `tools/strength-history.js`. Code first: the old stats queries
would label her Open games "Mixed". Delete this line once it is done.

**Landed 22 Dec 2026: social cards built from layers** ([BL-03](done/BL-03-social-card-layers.md),
Stockport's HARD-37). Background, de-identified player, dark panel and numeral are separate
and placed per card; both layers rebuilt from the original photos with `tools/artwork/`. The
2024 flattened files stay as the fallback.

Reviewed 17 Dec 2026, against league-site `b41ffbd`. Took HARD-54 (`ecd91bf`) in our
card's terms: an unread event-row label is placed where it is printed (`fitEventRows`; 9 of
313 cards, 22 of 126 games right before, 78 after). Not ours: HARD-52 (`00f77d2`, our
tolerances scale with the row pitch, not pixels) and HARD-53 (`eb35421`, we refuse no card
for an unread corner word; Home/Away misses cost nothing, measured). `b41ffbd` is their half
of the club-page cross-links.

**Landed 17 Dec 2026: weekly rating snapshots** (Stockport's `88de0ee`, `3dbfd9e`,
`f9e1ac0`, `d02a3c0`, their migration 038 as `migrations/strength-week.sql`). The points
rating each Monday, charted beside the ELO and shown on the stats pages for a superadmin, and
"About these ratings" with our own backtest figures. `tools/strength-history.js` takes
`--commit`, not their `--apply`. See `docs/team-strength.md`, Weekly snapshots.

**Landed 16 Dec 2026: a local database** ([BL-06](done/BL-06-local-database.md), with
Stockport's HARD-13 as its last task). `npm run dev:local` and `tools/local-db.sh site` run on a
scrubbed copy, Playwright runs there, local mail reaches only the results mailbox's aliases,
and a development server refuses to start on production without
`ALLOW_PRODUCTION_DB=i-know-what-i-am-doing`.

**Landed 1 Dec 2026: CSP enforced** (row 2, Stockport's HARD-12). `CSP_ENFORCE=true` from
revision `tameside-site-00389-wt6`, after a report-only week from 24 Nov: 17 reports, none
from our own code (one Sentry `blob:` worker, allowed 24 Nov; two sourceless `wasm-eval`
from an extension; the rest a superadmin's browser extension fetching admin links with a
`cb22=` cache-buster and no cookie, redirected to Auth0). 8 real photo uploads named no
bucket, and the page walk (fixture-gen, weekly video, PDF upload, club page, event page)
reported nothing. Roll back with `--remove-env-vars=CSP_ENFORCE`. Removing inline script
is still Stockport's HARD-15 (absorbed by REARCH-07), not queued here.

## Open, in order

| # | What | Brief | Different here |
|---|---|---|---|
| — | OCR for the v2 scorecard | [BL-05](BL-05-ocr-scorecard-v2.md) | Ours alone. Waits on the committee adopting the card (sent to captains 16 Nov 2026). The A/B write-in box is done (v2.1); a printed version mark is still worth asking for before printing — see the brief. |
| — | `/sign-s3` lets the client choose the key | [BL-02](BL-02-sign-s3-server-keys.md) | Parked 30 Oct 2026. |

## Off-season (before the June 2027 rollover)

| What | Brief | Different here |
|---|---|---|
| Season history: the June 2027 rollover, then dropping the archives | league-site `docs/hardening/2728-rearch/REARCH-02-season-history.md` steps 7 and 8 | Steps 2–6 landed 17 Dec 2026 (CLAUDE.md, *Season history*). Left: run `node tools/season-archive.js 20262027` before 2027/28 starts (the daily email warns 14 days ahead), and also take one old-style archive by hand that time, to compare. Then a migration drops the 16 `<table><season>` tables and `clone_season()`, a season after nothing reads them: not before Sep 2028. |
| Drop `player_id_key` / `team_id_key` | — | Ours alone. Each duplicates its `_pkey`, but six FKs are bound to them (four to player's, the two `tameside_draft_fixture` team FKs to team's; see `migrations/drop-redundant-indexes.sql`). One migration: recreate those six against the pkeys (`NOT VALID`, then `VALIDATE`), then drop both keys, **never with CASCADE**. Small gain (a few kB, a duplicate btree write); off-season because `player` is read by every page. Raised 2 Nov 2026. |
| Other league's games in the ratings | league-site `63504e2`, migration 033, `utils/externalLeagues.js` | Optional. Row 7 has landed; check it with `tools/strength-backtest.js`. Stockport already reads **our** DB read-only for this (`TAMESIDE_DATABASE_URL`). The reverse needs a read-only Stockport credential. Players are linked only on a unique exact name match with compatible gender, never by id. Since `20f5735` a name on several ids links to the one registered in that game's season. That commit and `417fe4b` also add a "rarely playing" list (registered, 3 or fewer of our matches in four seasons, played elsewhere or not) to the team-strength page and the roster. It rides on the payload's `quiet` block, which ours doesn't have. Our games only go back to Sep 2024. |
| Captains publish results: home enters, away confirms | — | Ours alone; no brief yet. Aim: take the results secretary out of routine publishing. Today a captain's `/email-scorecard` submission is a draft in `scorecardstore` and a superadmin publishes it from `/populated-scorecard-beta/:id`. The idea is that the home captain enters, the away captain confirms, and it publishes without a superadmin. The admin grid's dead Enter/Confirm buttons (`/fixtures/edit/:id`, never built) were removed 11 Dec 2026. Raised 11 Dec 2026, for 2027/28. |
| One outbox for every side effect | league-site `docs/hardening/2728-rearch/REARCH-05-outbox.md` | Smaller here: we have `social_result_post` and `sendResultZap`'s swallow-and-log, no `afterCommit`, Threads queue or invoice run. Worth it mainly if a second queue appears. |
| Remove `SessionUser.upgrade`'s old-shape branch | league-site `docs/hardening/2728-rearch/REARCH-09-small-defaults.md` part A | After 1 Jan 2027: delete the branch in `utils/sessionUser.js` and its tests. REARCH-09 parts A and B (structured logs, `utils/log.js`) landed 24 Dec 2026; part C (tokenless drafts) doesn't apply: we have no draft tokens. |
| Inline script out of the views, then observe `script-src` without `'unsafe-inline'` | league-site `docs/hardening/2728-rearch/REARCH-07-frontend-build.md` steps 1–2, 5 (slices A, B, C) and 6; commits `b6cac62`, `8475103`, `6f10466`, `b39f344`, `dc70393`, `2a96fa3`, then `e14dd97` | Raised 2 Dec 2026, when CSP enforcement made `e14dd97` look next: it is the last of seven, not the first. Counted that day: 86 handlers and 40 inline blocks in 33 templates. 74 of the handlers and 5 of the blocks are in `email-scorecard`, `index-scorecard` and `populated-scorecard` (our three exempt templates; Stockport's list differs). The rest is **12 handlers and 35 blocks in 30 templates, four of the blocks in `header.ejs`**, so porting `e14dd97` first would report on every page view. Slice C (the header's Sentry/PostHog gate, `window.tblServedByUs`) is the delicate one; keep `test/browser-sentry-gate.test.js` and `test/browser-posthog.test.js` passing. |
| Per-season Elo rank | league-site commit `18d1067` | Accuracy, not speed. Deferred 2 Oct 2026. The backfill rates the past with each player's *current* team's division (see CLAUDE.md, Elo). |

## Skipped, and why

These are recorded so nobody proposes them again.

- **REARCH-01 typed queries.** Skipped in the 2 Nov 2026 review. The reason was not written
  down. Add it here if this is reopened.
- **REARCH-03 Part A.** We chose FK pointers for club officers instead
  (`project_club_contact_consolidation`, Sep 2026).
- **Messer items.** Stockport-only (Messer is their competition).
- **Officer contacts on `/club/:id` limited to own club.** Decided 23 Nov 2026 to keep
  them open to every linked player: a captain arranging or rearranging a match needs the
  other side's captain and match secretary. Stockport logins can't reach it (`member`).
- **HARD-29, PDF scorecards whose image is `/FlateDecode`.** Measured 2 Dec 2026 over all
  57 `tameside-` PDFs in the bucket: **one** is that shape (Aerospace A v Shell A, 2023),
  the same "about one a season" as Stockport. 32 extract; 21 are MRC layered scans
  (CLAUDE.md, Document scorecards), up from 11 in October, and every one since October is
  a Hyde B home match: one captain's scanner in "compact PDF" mode. Asking them to scan
  to plain PDF or JPEG fixes more than this would. Two `/ObjStm`, one CCITT-only.
- **Tournament posters.** Their content, down to the venue address (see CLAUDE.md).
