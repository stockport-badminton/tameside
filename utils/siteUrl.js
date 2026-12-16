// The site's own public address, for anything that has to be an ABSOLUTE url —
// links in emails, `rel=canonical`, the Auth0 logout returnTo, webhook payloads.
//
// NEVER build one of those from `req.headers.host` / `req.get('host')`.
//
// tameside-badminton.co.uk resolves to Firebase Hosting, which proxies to Cloud Run —
// and it REWRITES the Host header to the Cloud Run hostname on the way through. Verified
// by experiment: a request sent to `https://tameside-badminton.co.uk/hostprobe-…` was
// recorded by Cloud Run as `https://tameside-site-p6gfjwl72q-nw.a.run.app/hostprobe-…`.
// So in production `req.headers.host` is *always* `…a.run.app` and never the domain the
// visitor actually typed. There is no way to recover it from the request.
//
// WHAT THAT BROKE. The scorecard email built its links from req.headers.host, so the
// results secretary got `https://tameside-site-…a.run.app/populated-scorecard-beta/2164`
// and `…/scorecard-photo/2164`. Clicking one lands the browser on the run.app origin,
// and then:
//
//   1. `secured` stores `returnTo` and sets the `__session` cookie — for *.a.run.app.
//   2. /login sends you to Auth0, whose callback is configured (correctly) as
//      https://tameside-badminton.co.uk/callback.
//   3. Auth0 returns the browser to the .co.uk origin, which is a DIFFERENT COOKIE JAR.
//      The run.app session cookie is not sent, so passport finds no OAuth state and
//      `returnTo` is gone.
//   4. The callback's `|| '/'` fallback fires: you are logged in, on the homepage,
//      having asked for a scorecard.
//
// That is the "drops me on the homepage, or forces a login which then drops me on the
// homepage" report, and no session store can fix it — the two origins cannot share a
// cookie. The fix is to never emit a run.app link in the first place.
//
// The `.replace('.com', '.co.uk')` chains dotted around the canonical-url code were
// earlier attempts at patching the same thing, and they never worked on a run.app host
// because there is no `.com` in it to replace.

// Deliberately NOT derived from the request. `SITE_URL` lets it move without a code
// change (a staging host, or a domain change) and the default is the live domain, so
// forgetting to set it cannot produce a run.app link.
const DEFAULT_SITE_URL = 'https://tameside-badminton.co.uk';

function siteUrl() {
  const configured = String(process.env.SITE_URL || '').trim();
  if (!configured) return DEFAULT_SITE_URL;
  // Tolerate a trailing slash or a bare hostname in the env var.
  const withScheme = /^https?:\/\//i.test(configured) ? configured : 'https://' + configured;
  return withScheme.replace(/\/+$/, '');
}

// siteUrl() + path. Accepts a path with or without its leading slash, and refuses to
// build anything from an absolute url handed in by mistake.
function absoluteUrl(pathname) {
  const p = String(pathname == null ? '' : pathname);
  if (/^https?:\/\//i.test(p)) return p;
  return siteUrl() + (p.startsWith('/') ? p : '/' + p);
}

// Params that identify a click, not a page (Stockport's list). Left in the canonical they
// split one page into many URLs. Anything not listed is kept: the filter toolbar's params
// do change what a page shows.
const TRACKING_PARAMS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'gbraid', 'wbraid', 'msclkid', 'twclid', 'igshid',
  'mc_cid', 'mc_eid', 'ref', 'source',
];

// For `rel=canonical` and og:url, which header.ejs renders on every page (res.locals,
// set in app.js). Uses req.originalUrl for the PATH only — the host comes from the
// configuration, which is the whole point: the run.app host serves the whole site too,
// and the canonical is what tells a search engine which copy is the real one.
function canonicalFor(req) {
  const raw = (req && req.originalUrl) || '/';
  const cut = raw.indexOf('?');
  if (cut === -1) return absoluteUrl(raw);
  const params = new URLSearchParams(raw.slice(cut + 1));
  for (const p of TRACKING_PARAMS) params.delete(p);
  const kept = params.toString();
  return absoluteUrl(raw.slice(0, cut) + (kept ? '?' + kept : ''));
}

// /event/:id/DDMMYYYY-Home-Away (Stockport's utils/canonical.js eventPath). Only :id is
// read; the rest is decorative, which is exactly why it is built in one place — the
// homepage links it, the SportsEvent markup names it and the sitemap lists it, and three
// spellings of one page are three URLs. Local-time getters, like the old inline template
// code, so the date in the URL is the fixture's own day.
function eventPath(fixture) {
  const dt = new Date(fixture.date);
  const slug = ('0' + dt.getDate()).slice(-2) + ('0' + (dt.getMonth() + 1)).slice(-2) + dt.getFullYear()
    + '-' + fixture.homeTeam + '-' + fixture.awayTeam;
  return '/event/' + fixture.id + '/' + encodeURIComponent(slug).replace(/%2F/g, '-');
}

// A club's own public page, /clubs/<slug> (Stockport's utils/canonical.js clubSlug and
// clubPath). Punctuation is dropped rather than hyphenated, so "G.H.A.P" is `ghap`. Built
// in one place because the /info/clubs link, the sitemap entry, llms.txt and the `url` in
// the club's SportsClub markup must not disagree. The slugs match Stockport's for the clubs
// that play in both leagues, which is what lets utils/siblingLeague.js link across.
function clubSlug(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-');
}

function clubPath(club) {
  return '/clubs/' + clubSlug(club && club.name);
}

// A division's results and table pages: /results/Division-2, /tables/Division-2, and
// /tables/Division-2/20242025 for an archived season. The name with its spaces hyphenated,
// because that is what Division.getIdByURLParam and getLeagueTable turn back into a name.
// No name means every division, which is `All` on both routes. Built here so the social
// captions and the results page's table link cannot disagree. (Stockport c482fc3.)
function divisionSlug(name) {
  return encodeURIComponent(String(name || 'All').trim().replace(/ /g, '-'));
}

function divisionResultsPath(name, season) {
  return '/results/' + divisionSlug(name) + (season ? '/' + encodeURIComponent(season) : '');
}

function divisionTablePath(name, season) {
  return '/tables/' + divisionSlug(name) + (season ? '/' + encodeURIComponent(season) : '');
}

// /results/Division 1 and /results/Division-1 are the same page, and both used to answer
// 200 with themselves as canonical, i.e. two copies to a search engine. The nav linked the
// spaced form until Dec 2026 and old links keep it alive, so it 301s here instead. Only the
// division segment is hyphenated: later segments (club-Syddal Park) keep their spaces,
// which the results filters read back as names. Returns the target, or null to carry on.
function hyphenatedDivisionPath(originalUrl) {
  const m = /^\/(results|tables)\/([^/?#]+)(.*)$/.exec(originalUrl || '');
  if (!m) return null;
  let division;
  try { division = decodeURIComponent(m[2]); } catch (e) { return null; }
  if (!/ /.test(division)) return null;
  return '/' + m[1] + '/' + divisionSlug(division) + m[3];
}

module.exports = {
  siteUrl, absoluteUrl, canonicalFor, eventPath, divisionSlug, divisionResultsPath, divisionTablePath,
  hyphenatedDivisionPath, clubSlug, clubPath, DEFAULT_SITE_URL,
};
