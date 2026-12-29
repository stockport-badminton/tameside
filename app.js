// Deploys run automatically on push to main (Cloud Build trigger → cloudbuild.yaml).
// To re-run the same build+deploy pipeline by hand, see Readme.md.

// Sentry instrumentation — must load before express and other modules so Sentry
// can auto-instrument them. No-op unless SENTRY_DSN is set (see instrument.js).
require('./instrument');
const Sentry = require('@sentry/node');
// Every log line goes through this (REARCH-09 part B): JSON with a severity and the
// request's trace on Cloud Run, one readable line in a terminal.
const log = require('./utils/log');

// Registered straight after Sentry so an unhandled rejection from one of the many
// unguarded async model callbacks fails that request instead of killing the container.
// Production already survives these, but only because Sentry's own listener happens to
// be registered — see utils/processGuards.js for the measurements.
require('./utils/processGuards').install();

require('dotenv').config()
const express = require('express')
const session = require('express-session');
const passport = require('passport');
const Auth0Strategy = require('passport-auth0');
const bodyParser = require('body-parser');
const compression = require('compression');
const {check, validationResult} = require('express-validator')
let sassMiddleware = require('express-dart-sass')
let path = require('path')
const {
  PutObjectCommand,
} = require ("@aws-sdk/client-s3");
const { getSignedUrl } = require ("@aws-sdk/s3-request-presigner");
// One place that knows which credentials actually work — see utils/s3.js.
const { s3Client } = require('./utils/s3');
// The site's own public address. Never req.headers.host — see utils/siteUrl.js.
const { siteUrl } = require('./utils/siteUrl');
const { title } = require('process');
const { appendFile } = require('fs/promises');

if (!process.env.AUTH0_DOMAIN) {
    throw 'Make sure you have AUTH0_DOMAIN in your .env file';
}


const app = express()
const port = 8080

// First, so every line logged while handling a request carries its id and, on Cloud Run,
// the trace field that files it under the request in Cloud Logging (utils/log.js).
app.use(log.requestIds);

// ---------------------------------------------------------------------------
// Security response headers
// ---------------------------------------------------------------------------
//
// Mounted first, above the static handlers and /health. The requirement is that every
// response carries them, and a header missing from the one response an attacker cares
// about is no control at all. utils/securityHeaders.js has the policy and the reasons.
const helmet = require('helmet');
const securityHeaders = require('./utils/securityHeaders');

app.use(helmet({
  // Set explicitly below. It is a baseline only: the resource allowlist is still to come.
  contentSecurityPolicy: false,

  // helmet defaults to no-referrer, which also strips the referrer from links out to
  // the clubs' own websites. strict-origin-when-cross-origin keeps the full path for
  // same-origin requests and sends only the origin outward. It is also the modern
  // browser default.
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },

  strictTransportSecurity: securityHeaders.strictTransportSecurity(),

  // Our images are meant to be shown elsewhere: the result cards in emails, og:image in
  // link previews, the social cards. With helmet's same-origin default, browsers would
  // render them only on our own pages.
  crossOriginResourcePolicy: { policy: 'cross-origin' },

  // Keeps window.opener for popups we open. Login is a redirect flow, so nothing
  // depends on it today. Same choice as Stockport.
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },

  // Off, which is also helmet's default. Requiring CORP on every cross-origin
  // subresource would block Cloudinary, Google Maps tiles and Auth0 avatars, none of
  // which send it.
  crossOriginEmbedderPolicy: false,
}));

// Chrome no longer honours report-uri; it wants a named group declared in this header.
// Firefox and Safari have it the other way round, so both go out.
app.use(function (req, res, next) {
  const endpoints = securityHeaders.reportingEndpointsHeader();
  if (endpoints) res.setHeader('Reporting-Endpoints', endpoints);
  next();
});

// Two CSP headers: the enforced baseline, and the resource allowlist report-only until
// CSP_ENFORCE=true merges it into the first. See utils/securityHeaders.js.
app.use(helmet.contentSecurityPolicy({
  useDefaults: false,
  directives: securityHeaders.enforcedDirectives(),
}));

if (securityHeaders.observedDirectives()) {
  app.use(helmet.contentSecurityPolicy({
    useDefaults: false,
    reportOnly: true,
    directives: securityHeaders.observedDirectives(),
  }));
}

// Whether views/pwa-head.ejs registers the service worker.
//
// Off outside production on purpose. sw.js caches /static/** cache-first, keyed on
// CACHE_VERSION = 'tameside-static-' + K_REVISION (see the /sw.js route below).
// K_REVISION only exists on Cloud Run, so locally the key is the constant 'dev-local'
// and nothing ever invalidates it — edited CSS/JS keeps serving from the worker's cache
// across restarts until you hard-refresh every page. Production is unaffected: each
// deploy is a new revision, so the key changes and `activate` drops the old caches.
//
// Set SW_ENABLE=true to exercise the PWA (offline page, precaching) locally.
app.locals.serviceWorkerEnabled =
  process.env.NODE_ENV === 'production' || process.env.SW_ENABLE === 'true';

// assetUrl('/static/css/style.css') -> '/static/css/style.css?v=<content hash>', and the
// cache policy that makes that hash worth having (a year when it matches, an hour
// unversioned). Both live in utils/assets.js — read its header before touching either.
const assets = require('./utils/assets');
app.locals.assetUrl = assets.assetUrl;

// icon('trophy') -> inline SVG. Replaced the Font Awesome webfont; see utils/icons.js.
app.locals.icon = require('./utils/icons').icon;

// Resolve the current/previous season from the DB (cached) at boot so every
// season-scoped query agrees on which season is "current", and cache the list
// of past seasons (those with history, team_season) for the
// History nav / archive page. Falls back to date-based derivation if the DB
// lookup fails (see models/season.js).
const seasonModel = require('./models/season');
const filterState = require('./middleware/filterState');

// Authorization: the player table is the source of truth, resolved at login by the
// Auth0Strategy verify callback below into a SessionUser (utils/sessionUser.js), which
// utils/authz.js reads.
const Player = require('./models/players');
const SessionUser = require('./utils/sessionUser');
// Who may call each route: every registration below starts with one of these (REARCH-04).
// docs/routes.md is the resulting table.
const access = require('./middleware/access');

// Say so at boot when this process is on the local copy (BL-06, LOCAL_DATABASE_URL), so
// nobody has to wonder which database a dev server is writing to. Production says nothing.
const { IS_LOCAL: DB_IS_LOCAL, DB_TARGET } = require('./utils/db_connect');
if (DB_IS_LOCAL) log.info({ target: DB_TARGET }, '[db] using the LOCAL database');

app.locals.pastSeasons = [];
seasonModel.init()
  .then(function (resolved) {
    log.info({ season: resolved.current, previous: resolved.previous }, 'Season resolved: ' + resolved.current);
    return seasonModel.getAll();
  })
  .then(function (rows) {
    const current = seasonModel.current();
    app.locals.pastSeasons = rows.filter(function (s) { return s.name !== current; });
  })
  .then(function () {
    // Division/season option lists for the filter toolbar. Runs after
    // season.init() because the current season decides which seasons are
    // offerable (see middleware/filterState.js).
    //
    // Skipped under test for the same reason spamControls.refresh is below, but the
    // consequence here is worse than an extra connection. test/helpers/app.js sets
    // PGPASSWORD to a placeholder, and season.init() is stubbed there while this was
    // not — so every test file that required app.js opened a connection to the real
    // Supabase pooler and FAILED AUTHENTICATION. One run is ~15 failures. Enough runs
    // in quick succession and Supavisor trips its circuit breaker
    // (ECIRCUITBREAKER: "too many authentication failures, new connections are
    // temporarily blocked"), which blocks new connections for everything sharing that
    // pooler — including a cold-starting Cloud Run instance. Running the suite in a
    // loop is normal; taking the site's connection budget with it is not.
    if (process.env.NODE_ENV === 'test') return null;
    return filterState.init();
  })
  .then(function (counts) {
    if (counts) log.info({ divisions: counts.divisions, seasons: counts.seasons }, 'Filter options loaded');
  })
  .catch(function (err) {
    log.error({ err }, 'Season init/getAll failed');
  });

// Warm the blocklist cache, because the sitewide IP check below reads it synchronously on
// every request and cannot await. A failure here leaves the lists empty rather than failing
// closed — the captcha, honeypot and timing floor all still apply — and the timer picks it
// up on the next tick.
const spamControls = require('./models/spamControls');

// Skipped under test: every test file that requires app.js would otherwise open its own DB
// connection here, on top of the one real-DB test in the suite. That extra connection per
// file was enough to make the suite intermittently fail against the Supabase pooler. The
// spam tests install lists through spamControls._setCacheForTests instead.
if (process.env.NODE_ENV !== 'test') {
  // Through refreshIfStale, so a request arriving during boot shares this load rather than
  // starting a second one. It never rejects; a failure is logged there.
  spamControls.refreshIfStale();

  // There is no refresh timer any more: the IP middleware below refreshes a stale cache
  // from inside a request, so an admin change on /admin/spam still lands within a minute
  // on every instance that is serving. See spamControls.refreshIfStale for why.
}

app.set('view engine', 'ejs');
app.set('views', __dirname + '/views');

/* ------------------------------------------------------------------ *
 * Liveness probe. Registered FIRST — ahead of compression, the body parsers, the
 * static mounts, the blocklist check and the session — so that what it reports on is
 * the database pool and nothing else, and so that a wedged instance can still answer
 * it. Cloud Run calls it; see the --liveness-probe flag in cloudbuild.yaml.
 *
 * utils/dbHealth.js has the why. The short version: a poisoned pool connection hangs
 * forever because postgres.js has no client-side query timeout, and without this the
 * instance stays wedged for the ~10-15 minutes TCP takes to give up, receiving
 * traffic the whole time.
 *
 * no-store because a cached 200 here would keep a dead instance alive. The probe
 * arrives straight at the container rather than through Firebase, but Firebase
 * applies its own max-age=600 to any response that sets no cache header, so setting
 * one is the habit worth keeping (see utils/render404.js for the same note).
 *
 * ⚠️ **The probe points at `/health`, and that spelling is load-bearing.** Google's
 * frontend intercepts the exact literal path `/healthz` in front of Cloud Run and
 * answers its own "Error 404 (Not Found)!!1" page, so that request never reaches the
 * container and nothing routed in here can serve it. Measured on this service
 * 2026-09-17, on the run.app host and through the custom domain:
 *
 *   /healthz                     404, Google's page, absent from our request logs
 *   /rules                       200, reaches the container
 *   /health                      200, reaches the container
 *
 * Stockport hit this first (their HARD-04, 31 Aug 2026) and found /healthz/ and
 * /HEALTHZ both answer 200 — it is that one literal string. Their endpoint shipped
 * tested, documented and monitored at the only spelling production could not reach.
 *
 * Nothing local catches it: it passes in tests and against a real local server, and
 * fails only once there is a Google frontend in front. So the rule is to point the
 * probe at a path that can be curled from outside, and then to curl it.
 *
 * /healthz stays registered because it works everywhere except through that frontend,
 * and because removing a health endpoint someone may already be pointed at is worse
 * than keeping a second alias.
 *
 * NOTE the deliberate difference from Stockport's copy, which returns 503 when the
 * database errors: this one drives a LIVENESS PROBE that kills the container, so a
 * fast error is reported healthy and only silence is not. utils/dbHealth.js says why.
 * Do not harmonise the two.
 * ------------------------------------------------------------------ */
const dbHealth = require('./utils/dbHealth');
function healthCheck(req, res) {
  dbHealth.check().then(function (result) {
    res.set('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : 503).json(result);
  });
}
app.get('/health', access.public, healthCheck);
app.get('/healthz', access.public, healthCheck);

// Where the CSP sends its violations (controllers/cspReportController.js). Up here, above
// compression and the global JSON parser, with a parser of its own: browsers send
// application/csp-report or application/reports+json, which the global one ignores.
app.post(securityHeaders.REPORT_PATH, access.public,
  express.json({
    type: ['application/csp-report', 'application/reports+json', 'application/json'],
    limit: '32kb',
  }),
  require('./controllers/cspReportController').receive);

// Browser errors from the listener in header.ejs (controllers/clientErrorController.js),
// which replaced Sentry's browser SDK in Dec 2026. Sent by sendBeacon, which posts a
// string as text/plain, so this has its own parser too.
app.post('/client-error', access.public,
  express.json({ type: ['application/json', 'text/plain'], limit: '16kb' }),
  require('./controllers/clientErrorController').receive);


// Compress text responses. Registered ahead of the static mounts and all routes so
// it covers both the served assets and the rendered HTML — nothing was compressed
// before this, so static/css/style.css went out as ~407KB of plain text on every
// uncached visit (it gzips to ~57KB). Cloud Run does not compress for you.
app.use(compression());

// The Resend webhook is verified against the exact bytes Resend signed, so its body is
// read raw HERE, ahead of the JSON parser below; that parser then sees it already read and
// leaves it alone. Parsed and re-serialised, it would not verify. The route is further down.
app.use('/webhooks/resend', express.raw({ type: () => true, limit: '1mb' }));

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({extended:false}));

// Must be registered before the `rootfiles` static mount below, or that
// mount shadows this route and the service worker never gets a fresh
// per-deploy cache version.
app.get('/sw.js', access.public, function(req, res) {
  res.set('Content-Type', 'application/javascript');
  res.set('Cache-Control', 'no-cache');
  res.render('sw', { cacheVersion: process.env.K_REVISION || 'dev-local' });
});

// robots.txt, sitemap.xml and llms.txt are generated (controllers/crawlerController.js) —
// robots.txt from the route table, so anything behind a login is disallowed without a
// hand-kept list. Registered above the `rootfiles` mount so a stray file there can't
// shadow them.
const crawler_controller = require(__dirname + '/controllers/crawlerController');
app.get('/robots.txt', access.public, crawler_controller.robots);
app.get('/sitemap.xml', access.public, crawler_controller.sitemap);
app.get('/llms.txt', access.public, crawler_controller.llms);

app.use(express.static('rootfiles'));
// Cache-Control for everything below comes from assets.cacheHeaders, so the mounts set
// none of their own (`cacheControl: false`). Firebase's CDN applies max-age=600 to any
// response that sets none — which is what a file outside these mounts would get.
app.use(['/static', '/scripts'], assets.cacheHeaders);
app.use('/static', express.static(path.join(__dirname,'/static'), { cacheControl: false }));
assets.VENDOR_DIRS.forEach(function(dir) {
  app.use('/scripts/' + dir, express.static(path.join(__dirname, 'node_modules', dir), { cacheControl: false }));
});

// Fallback only. The `/static` mount above is registered first, so whenever
// static/css/style.css exists this middleware is never reached — which is the normal
// case, because `npm run build:css` generates it (in the Docker build, and via the
// `dev` script). It matters only if that file is missing, where it compiles on the
// first request rather than serving no CSS at all.
//
// Consequence worth knowing: editing bootstrap/style.scss has NO effect until you
// re-run `npm run build:css`, because the already-generated file keeps winning here.
app.use(sassMiddleware({
    src: path.join(__dirname, 'bootstrap'),
    dest: path.join(__dirname, 'static/css'),
    indentedSyntax: false, // true = .sass and false = .scss
     // debug:true,
     // force:true,
    prefix:'/static/css'
}))
// app.use('/public', express.static(path.join(__dirname, '/public')));

/* ------------------------------------------------------------------ *
 * Spam controls. Registered here deliberately — BELOW the static mounts above, so
 * neither of these runs for stylesheets, scripts or images. One page view would
 * otherwise mean a dozen HMACs and a dozen blocklist checks.
 * See migrations/spam-controls.sql and middleware/spamGate.js.
 * ------------------------------------------------------------------ */

// Blocked addresses come from the blocked_entry table via models/spamControls, so blocking
// someone is a form submission on /admin/spam rather than an edit to this file followed by
// a deploy. Read from the in-memory cache synchronously: this runs on every request, and
// awaiting a query here would put a DB round trip in front of every page.
//
// It also starts the cache's reload when it is over a minute old, without waiting for it
// (spamControls.refreshIfStale). Not under test, where a request must not open a real
// connection: the suite installs lists with _setCacheForTests.
const { clientIp: resolveClientIp } = require('./utils/clientIp');
const REFRESH_BLOCKLISTS = process.env.NODE_ENV !== 'test';
app.use(function (req, res, next) {
  if (REFRESH_BLOCKLISTS) spamControls.refreshIfStale();
  if (spamControls.isBlockedIpSync(resolveClientIp(req))) {
    return res.status(403).send('Forbidden');
  }
  next();
});

// Honeypot field name and a freshly signed render timestamp, for views/spam-fields.ejs.
// The stamp is per-request rather than app-wide because it has to be the time this page was
// rendered — that is the whole point of it. One HMAC per request is nothing.
const spamChecks = require('./utils/spamChecks');
// Available to every view so that a social image URL is built in one place. Interpolated
// by hand in a template it loses its percent-encoding, and a team name with a space in it
// produces a link Facebook rejects outright — see utils/socialPaths.js.
app.locals.resultImagePath = require(__dirname + '/utils/socialPaths').resultImagePath;

// Embedding a JSON value inside an inline <script>. `JSON.stringify` alone is not safe
// there — a string containing `</script>` closes the block early. See utils/jsonForScript.js.
app.locals.jsonForScript = require(__dirname + '/utils/jsonForScript');
// The superadmin Admin dropdown's shortlist (views/nav.ejs); the full list is /admin.
app.locals.adminNavShortlist = require(__dirname + '/utils/adminTools').shortlist;
// The site's own hostname, for the browser-Sentry runtime check in views/header.ejs —
// from SITE_URL, so it is not hardcoded a second time.
app.locals.siteHostname = new URL(require(__dirname + '/utils/siteUrl').siteUrl()).hostname;
// The canonical and og:url header.ejs renders on every page, always on the configured
// domain: the run.app host serves the whole site too, and this is what says which copy is
// the real one. A controller can still pass its own `canonical`, which wins.
const siteUrlHelpers = require(__dirname + '/utils/siteUrl');
app.locals.absoluteUrl = siteUrlHelpers.absoluteUrl;
app.locals.eventPath = siteUrlHelpers.eventPath;
// JSON-LD for the homepage's upcoming fixtures (views/header.ejs); the event pages build
// their own in the controller. See utils/structuredData.js.
const structuredData = require(__dirname + '/utils/structuredData');
app.locals.sportsEventJsonLd = f => structuredData.jsonLd(structuredData.sportsEvent(f));
// UK dates formatted by hand, for views (utils/ukDate.js).
app.locals.ukDate = require(__dirname + '/utils/ukDate');
app.use(function (req, res, next) {
  res.locals.canonical = siteUrlHelpers.canonicalFor(req);
  next();
});

app.locals.spamHoneypotField = spamChecks.HONEYPOT_FIELD;
app.use(function (req, res, next) {
  res.locals.spamFormStamp = spamChecks.formStamp();
  next();
});

var strategy = new Auth0Strategy(
    {
      domain: process.env.AUTH0_DOMAIN,
      clientID: process.env.AUTH0_CLIENTID,
      clientSecret: process.env.AUTH0_CLIENT_SECRET,
      callbackURL: process.env.AUTH0_CALLBACK_URL || 'http://127.0.0.1:8080/callback',
      state:true,
    },
    function (accessToken, refreshToken, extraParams, profile, done) {
      // req.user is our own SessionUser (utils/sessionUser.js), built here once per login
      // and kept in the session: roles from the player table, not Auth0 app_metadata
      // (migrations/player-auth-roles.sql), and which player this login is
      // (player_auth_account). One query each per login, not per request, so a role
      // change takes effect at the person's next login (decided 24 Dec 2026).
      //
      // The Auth0 tenant is shared with the Stockport league site, so app_metadata is one
      // blob read by both; a Stockport club admin could arrive holding admin over a
      // same-named Tameside club. Tameside's own player and club tables can't say that.
      var email = SessionUser.profileEmail(profile);

      // Its own catch: a failure here must cost the member link only, never the role
      // below — a missing table would otherwise strip every admin at login.
      var LOOKUP_FAILED = {};
      var linked = Player.getLinkedPlayerByAuthId(profile.id).catch(function (err) {
        log.error({ err }, '[authz] player link lookup failed at login');
        Sentry.captureException(err);
        return LOOKUP_FAILED;
      });

      Promise.all([Player.getAuthRoleByEmail(email), linked]).then(function (rows) {
        var authRow = rows[0], linkRow = rows[1];
        var lookupFailed = linkRow === LOOKUP_FAILED;
        if (lookupFailed) linkRow = null;
        // A role on the account-linked player counts too, so a role-holder linked by
        // account id alone is not dropped by the address match.
        if (!authRow && linkRow && linkRow.role) authRow = linkRow;
        // A failed link lookup is "unknown", not "unlinked": `member` refuses an unlinked
        // login, and a DB blip must not lock a captain out of result entry.
        return done(null, SessionUser.fromLogin(profile, { authRow: authRow, linkRow: linkRow, linkUnknown: lookupFailed }));
      }).catch(function (err) {
        // Failing the login on a DB blip would lock everyone out of a site that is
        // otherwise serving fine, so log it and continue with no role: the failure
        // direction is toward less privilege, never more. Same principle as
        // models/spamControls never failing closed.
        log.error({ err }, '[authz] role lookup failed at login');
        Sentry.captureException(err);
        // Unknown, not unlinked: see middleware/secured.js linkedGate.
        return done(null, SessionUser.fromLogin(profile, { authRow: null, linkUnknown: true }));
      });
    }
  );

  passport.use(strategy);
  // You can use this section to keep a smaller payload
  passport.serializeUser(function (user, done) {
    done(null, user);
  });

  // upgrade() turns a session stored before 24 Dec 2026 (the raw Auth0 Profile) into a
  // SessionUser, so nobody was logged out by the change. Remove it after 1 Jan 2027.
  passport.deserializeUser(function (user, done) {
    done(null, SessionUser.upgrade(user));
  });

  // config express-session
  var sess = {
    name:'__session',
    secret: process.env.SESSION_SECRET || 'ThisisMySecret',
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
    },
    resave: false,
    saveUninitialized: false
  };
  if (app.get('env') === 'production') {
    app.set('trust proxy', 1);
    sess.proxy = true;
    sess.cookie.secure = true;
  }

  // Sessions live in Postgres, not in the process.
  //
  // Without a `store` express-session uses its built-in MemoryStore — one object, per
  // Node process. This service runs with maxScale 4, session affinity OFF and minScale 0,
  // so a session was valid only on the instance that created it and every session died
  // when the service scaled to zero. The login round trip is three hops (/login, Auth0,
  // /callback) and any of them could land elsewhere: a lost OAuth state made
  // authentication fail, and a lost `returnTo` sent people to the homepage instead of the
  // page they clicked. See utils/sessionStore.js for the full account.
  //
  // Skipped under test, where MemoryStore is correct: the suite runs in one process, and
  // test/helpers/app.js deliberately has no working database credentials.
  if (process.env.NODE_ENV !== 'test') {
    const { PostgresSessionStore, startPruning } = require('./utils/sessionStore');
    sess.store = new PostgresSessionStore();
    startPruning();
  }

  app.use(session(sess));
  app.use(passport.initialize());
  app.use(passport.session());

  // Local-only superadmin injection (no-op unless DEV_MODE=true && not production).
  // Must come after passport.session() so it isn't overwritten.
  app.use(require('./middleware/devMode'));

let static_controller = require(__dirname + '/controllers/staticPagesController');
let team_controller = require(__dirname + '/controllers/teamController');
let fixture_controller = require(__dirname + '/controllers/fixtureController');
const fixturesApiController = require(__dirname + '/controllers/fixturesApiController');
let league_controller = require(__dirname + '/controllers/leagueController');
let club_controller = require(__dirname + '/controllers/club_controller');
let contactus_controller = require(__dirname + '/controllers/contactusController');
let spam_admin_controller = require(__dirname + '/controllers/spamAdminController');
let registration_reminder_controller = require(__dirname + '/controllers/registrationReminderController');
let missing_scorecards_controller = require(__dirname + '/controllers/missingScorecardsController');
const lewis_reminder_controller = require(__dirname + '/controllers/lewisReminderController');
let weekly_tables_controller = require(__dirname + '/controllers/weeklyTablesController');
let weekly_fixtures_controller = require(__dirname + '/controllers/weeklyFixturesController');
let weekly_video_controller = require(__dirname + '/controllers/weeklyVideoController');
let social_video_controller = require(__dirname + '/controllers/socialVideoController');
const requireCronCaller = require(__dirname + '/middleware/requireCronCaller');
let auth_link_controller = require(__dirname + '/controllers/authLinkController');
let auth_cull_controller = require(__dirname + '/controllers/authCullController');
const spamGate = require(__dirname + '/middleware/spamGate');
let player_controller = require(__dirname + '/controllers/playerController');
const roster_controller = require(__dirname + '/controllers/rosterController');
let userInViews = require(__dirname + '/models/userInViews');
var auth_controller = require(__dirname + '/models/auth.js');
let social_controller = require(__dirname + '/controllers/social_controller')
let fixture_gen_controller = require(__dirname + '/controllers/fixtureGenController')
let homepage_content_controller = require(__dirname + '/controllers/homepageContentController')
let site_settings_controller = require(__dirname + '/controllers/siteSettingsController')
const lewis_handicap_controller = require(__dirname + '/controllers/lewisHandicapController');
let documents_controller = require(__dirname + '/controllers/documentsController')
let team_registration_controller = require(__dirname + '/controllers/teamRegistrationController')
let mailjet_webhook_controller = require(__dirname + '/controllers/mailjetWebhookController')
const inbound_email_controller = require(__dirname + '/controllers/inboundEmailController')

app.use(userInViews())

// Parses the filter path segments (/player-stats/Division-1/gender-Male/...) into
// res.locals.filterBar, so views/filters.ejs can show what's applied and build
// links that add or drop one filter without losing the others.
app.use(filterState.middleware)

    

    // Mailjet event callbacks. Authenticated by the ?t= shared secret in the controller,
    // and mounted with its own JSON parser so the payload does not depend on where the
    // global body parsers sit. See controllers/mailjetWebhookController.js for why this
    // exists: a spam complaint silently and permanently suppresses an address, and there
    // is otherwise nothing to look at afterwards.
    app.post('/webhooks/mailjet', access.token('MAILJET_WEBHOOK_TOKEN'), express.json({ limit: '512kb' }), mailjet_webhook_controller.receive);

    // Mail to a league list address, from Resend (docs/backlog/done/BL-04-inbound-email-resend.md).
    // Svix-signed with RESEND_WEBHOOK_SECRET, checked in the controller against the raw body
    // read near the top of this file; unset or a bad signature 404s.
    app.post('/webhooks/resend', access.token('RESEND_WEBHOOK_SECRET'), inbound_email_controller.receive);

    // The daily registration digest, for Cloud Scheduler.
    //
    // NOT `secured`: a scheduler cannot log in through Auth0. It carries the same kind of
    // shared secret as the Mailjet callback above and 404s without one, so an unconfigured
    // or probed endpoint gives nothing away. GET because that is what Cloud Scheduler
    // sends by default, and it writes nothing — it reports.
    app.get('/tasks/registration-digest', access.token('REGISTRATION_DIGEST_TOKEN'), registration_reminder_controller.digestTask);

    // The daily missing-scorecards email, for Cloud Scheduler. Same rules as the digest:
    // not `secured` (a scheduler following the /login redirect records a green run), `?t=`
    // or a superadmin session, 404 otherwise. Unset MISSING_SCORECARDS_TOKEN means inert.
    app.get('/tasks/missing-scorecards',
      access.cron(requireCronCaller({ envVar: 'MISSING_SCORECARDS_TOKEN', callerProp: 'cronCaller' })),
      missing_scorecards_controller.run);

    // The Lewis Shield reminders to a tie's captains, a week before and on the morning
    // (controllers/lewisReminderController.js). Same gate as above. Unset
    // LEWIS_REMINDER_TOKEN means inert. Each send is claimed first, so a rerun is harmless.
    app.get('/tasks/lewis-reminders',
      access.cron(requireCronCaller({ envVar: 'LEWIS_REMINDER_TOKEN', callerProp: 'cronCaller' })),
      lewis_reminder_controller.run);

    // The monthly login cull: warns logins unused for a year (controllers/authCullController.js).
    // Same gate as above. Unset LOGIN_CULL_TOKEN means inert. It deletes nothing.
    app.get('/tasks/login-cull',
      access.cron(requireCronCaller({ envVar: 'LOGIN_CULL_TOKEN', callerProp: 'cronCaller' })),
      auth_cull_controller.run);

    // The keep link in the cull's warning. Public because the person may not be able to log
    // in; the token is the credential. The GET only shows a button: mail scanners prefetch.
    app.get('/keep-login/:token', access.token('keep-login link'), auth_cull_controller.keepGet);
    app.post('/keep-login/:token', access.token('keep-login link'), auth_cull_controller.keepPost);

    // `secured`, and no longer `ACL: 'public-read'`.
    //
    // This was an UNAUTHENTICATED endpoint that presigned a PUT with a caller-chosen key
    // and content type into a bucket shared with the Stockport league site — so anyone
    // could write any object anywhere in it, including over another league's scorecards,
    // and every object it minted was world-readable by its own ACL. Every caller is on a
    // `secured` page already (the entry wizard and the OCR panel, both in
    // views/email-scorecard.ejs), so the session requirement costs nothing; the service
    // worker never touches this path (EXCLUDED_PATH_PREFIXES in views/sw.ejs).
    //
    // Dropping the ACL is what makes the private read path durable. Stockport's sweep
    // over the bucket root is one-off; while this line stayed, the bucket would drift
    // back to world-readable one scorecard at a time and nobody would notice.
    // Objects already in the bucket keep the ACL they were written with — that half is
    // the sweep's job, on their side, and nothing here depends on which way it has gone:
    // GET /scorecard-photo/:id reads with credentials either way.
    app.get('/sign-s3', access.member, async (req, res, next) => {
      const fileName = req.query['file-name'];
      const fileType = req.query['file-type'];
      // Our own objects only. `secured` stopped strangers, but any logged-in member could
      // still presign a PUT over ANY key — including the other league's scorecards, at the
      // root of a bucket they own. Every uploader here writes `tameside-…` at the root, and
      // that prefix is already the ownership test on the read side (utils/scorecardPhoto.js).
      if (typeof fileName !== 'string' || !/^tameside-[^/]+$/.test(fileName)) {
        return res.status(400).json({ error: 'Bad file name' });
      }
      const s3Params = {
          Bucket: process.env.S3_BUCKET_NAME,
          Key: fileName,
          ContentType: fileType,
      };
      // Prefer the S3_LOGS_STORAGE key pair: the default AWS_ACCESS_KEY_ID env
      // credential was rotated out at some point, so URLs presigned with it get
      // 403 InvalidAccessKeyId from S3 — which silently broke ALL scorecard
      // photo uploads until the OCR wizard surfaced it. utils/s3.js owns that choice
      // now, because three copies of it is how one gets missed at the next rotation.
      const s3 = s3Client()
      const command = new PutObjectCommand(s3Params);
  
      try {
          const signedUrl = await getSignedUrl(s3, command, { expiresIn: 60 });
          // Not the URL: it carries the access key id and a live write signature, and
          // stdout is Cloud Logging. The key is all a log reader needs.
          log.info({ key: fileName }, '[sign-s3] presigned PUT');
          res.json({ signedUrl })
      } catch (err) {
          next(err);
      }
  });

  app.post('/new-users-v2', access.public, contactus_controller.new_user)

  // Approving a signup grants login access and can grant a site role, so both halves
  // are `secured` plus a superadmin check in the handler. The GET was previously open
  // to anyone who knew an Auth0 user_id — and, being a GET with side effects, to any
  // scanner that prefetched the link in the notification email. The GET now only
  // renders; the POST does the work.
  app.get('/approve-user/:userId', access.superadmin, auth_controller.approve_signup_get);
  app.post('/approve-user/:userId', access.superadmin, auth_controller.approve_signup_post);


// The social images. Public and unauthenticated on purpose: **Meta fetches these URLs
// itself, from its own servers, minutes after we hand them over**, so anything behind
// `secured` can never work. See controllers/social_controller.js.
app.get('/resultImage/:homeTeam/:awayTeam/:homeScore/:awayScore/:division', access.public, social_controller.social_get_result)
// The 9:16 Instagram Story card. Six segments, so it can never match the five-segment route above.
app.get('/resultImage/:homeTeam/:awayTeam/:homeScore/:awayScore/:division/story.jpg', access.public, social_controller.social_get_result_story)
app.get('/league-table-image/:division', access.public, social_controller.league_table_image)
app.get('/fixtures-image/:division', access.public, social_controller.fixtures_image)
// /tables-social is gone (Nov 2026, as Stockport's efbac93): Make.com's file-writing
// original, public, writing PNGs to the container's disk on every GET. Make is retired.

/* The weekly results video, streamed from S3 through our own domain.

   Unauthenticated for the same reason as the images above — Meta fetches it from Meta's
   servers — and the object itself stays PRIVATE in the bucket. `:aspect` is looked up in a
   fixed map and never used to build an S3 key: this bucket is shared with the Stockport
   league and holds its scorecards, so a route that streams any object anyone can name
   would have moved the problem rather than solved it. */
app.get('/social-video/:aspect', access.public, social_video_controller.serve)

app.get('/', access.public, fixture_controller.fixture_get_summary)
app.get('/contact-us', access.public, contactus_controller.contactus_get)
// spamGate runs the honeypot and timing-floor checks before validation, and answers a
// bland success to anything it rejects (see middleware/spamGate.js for why). Any new
// public form needs this on its POST route *and* views/spam-fields.ejs inside its <form>.
app.post('/contact-us', access.public, spamGate({ endpoint: '/contact-us' }), contactus_controller.validateContactUs, contactus_controller.contactus);
app.get('/info/clubs', access.public, club_controller.club_list_detail)
app.get('/clubs/:slug', access.public, club_controller.club_public_page)
app.get('/rules', access.public, static_controller.rules)
app.get('/history', access.public, static_controller.history)
app.get('/privacy-policy', access.public, static_controller.privacy_policy)
// GET /mailjet deleted: the Mailjet getting-started sample, unauthenticated, sending a
// hardcoded message to the league results mailbox. A curl loop was a mail bomb and
// nothing ever linked to it. Same shape as the /SESemail endpoint Stockport removed.
app.get('/event/:id(\\d+)/:date-:homeTeam-:awayTeam', access.public, fixture_controller.fixture_event_detail);

// Superadmin only, which is all the results grid has ever offered the Rearrange link to.
// It was any logged-in member, so anyone could rearrange any outstanding fixture by POST.
app.post('/fixture/rearrangement', access.superadmin, fixture_controller.fixture_rearrange_by_team_name);

// Filters are path segments in the shared grammar (season positional, everything
// else `key-value`) that views/filtersJs.ejs and middleware/filterState.js both
// emit. Take the whole tail and let the middleware parse it, the way every other
// filtered page works — /player-stats/*, /pair-stats/*, /results/*.
//
// This used to be six hand-written shapes in an older grammar that put the season
// *after* the club (`/fixture-players/club-Hyde/20252026`). The shared builder
// emits season first, so applying any two filters at once produced
// `/fixture-players/20252026/club-Hyde` and 404'd. Those legacy URLs still work:
// filterState's parser reads `club-`, `team-`, `season-` and a bare 8-digit season
// in any order.
//
// Every named line-up in order, so a superadmin sees every club and a login linked to a
// player its own club only (authz.scopeStats). It was public until Nov 2026 (Stockport's
// 9949f8c / 1ecec18: no line-up rebuildable without a sign-in).
app.get('/fixture-players', access.memberThen('own club, or superadmin'), fixture_controller.get_fixture_players_details);
app.get('/fixture-players/*', access.memberThen('own club, or superadmin'), fixture_controller.get_fixture_players_details);
// Sends to addresses taken from the request body, so it was an open mail relay until
// 2026-10-02: no session, no token, caller-chosen recipients and subject text, sent as the
// league. The only UI is the superadmin Send Reminder button on the results grid, so the
// handler also checks the role — see fixture_reminder_post.
app.post('/fixture/reminder', access.superadmin, fixture_controller.fixture_reminder_post);


// /fixtures/* is the public JSON feed club websites read (Hyde's site, the Remnants
// calendars): fixtures and results, no player fields, any season we hold. See
// controllers/fixturesApiController.js. Bare /fixtures is the old homepage link and goes
// to the results page.
app.get('/fixtures', access.public, (req, res) => {
  const rest = req.originalUrl.slice('/fixtures'.length);
  res.redirect(301, '/results/All' + rest);
});
app.get('/fixtures/*', access.public, fixturesApiController.fixtures_json);
// The spaced spelling of a division 301s to the hyphenated one (utils/siteUrl.js).
function redirectSpacedDivision(req, res, next) {
  const target = siteUrlHelpers.hyphenatedDivisionPath(req.originalUrl);
  if (target) return res.redirect(301, target);
  next();
}
app.get('/results/*', access.public, redirectSpacedDivision, fixture_controller.fixture_detail_byDivision);
app.get('/calendars/*', access.public, fixture_controller.fixture_calendars);
app.get('/results-grid/*', access.public, fixture_controller.fixture_detail_byDivision);

/* GET request for list of all League items. */
app.get('/tables/All', access.public, league_controller.all_league_tables);
app.get('/tables/All/:season', access.public, league_controller.all_league_tables);

/* GET request for list of all League items. */
app.get('/tables/:division', access.public, redirectSpacedDivision, league_controller.league_table);
app.get('/tables/:division/:season', access.public, redirectSpacedDivision, league_controller.league_table);

// /team/:id (raw SELECT * of one team, nothing called it) deleted Nov 2026, as Stockport's 239e5e3.

/* GET request for list of all Team items.
    router.get('/teams/:clubid/:venue/:matchDay', team_controller.team_list); */

/* GET request for list of all Team items. */
app.get('/teams', access.public, team_controller.team_list);
// id, name and venue only: this was SELECT *, officer player ids included (Nov 2026).
app.get('/clubs', access.public, club_controller.club_list);

/* GET request for list of all Team items. */
app.post('/teams', access.public, team_controller.team_search);

/* A team's eligible players, for the scorecard forms' selects. Names, so a login; not
   club-scoped, because a captain entering a result needs the other side's players too. */
app.get('/eligiblePlayers/:id(\\d+)/:gender', access.memberApi, player_controller.eligible_players_list);

/* ELO ratings: chart page and its two JSON APIs, scoped like the stats pages (a
   superadmin sees every club, a linked login its own; Stockport's c8db046); admin
   backfill; DEV_MODE-only diagnostics. The APIs were public until Nov 2026. */
app.get('/elo-chart', access.memberThen('own club, or superadmin'), player_controller.player_elo_chart);
app.get('/api/player-elo', access.memberApi, player_controller.player_elo_history_api);
app.get('/api/players/search', access.memberApi, player_controller.player_search_api);
app.get('/api/seasons', access.public, player_controller.get_seasons_api);
app.get('/players/eloBackfillAdmin', access.superadmin, player_controller.player_elo_backfill_admin);
app.get('/players/eloBackfillAll', access.superadmin, player_controller.player_elo_backfill_all);
app.get('/players/eloFullRecalc', access.superadmin, player_controller.player_elo_full_recalc);
app.get('/dev/elo-audit', access.devOnly, player_controller.player_elo_audit);
app.get('/dev/elo-raw/:playerId(\\d+)', access.devOnly, player_controller.player_elo_raw);

/* GET request to update Player. */
// `secured` because this form shows decrypted contact details (email and phone) and
// now the site-role controls too. It had no auth gate of any kind: the page was
// readable by anyone who guessed a player id.
app.get('/player/:id(\\d+)/update', access.memberThen('own club\'s player, or superadmin'), player_controller.player_update_get);

// GET /player/:id is gone (Nov 2026). It answered SELECT * FROM player to anyone: site
// role, statsAccess and the encrypted contact columns, by sequential id, with nothing
// linking to it. Stockport deleted theirs in ca7ee51. POST /player/:id stays.

/* One player's games this season: own club's players, or superadmin. Was public. */
app.get('/playerStats/:id(\\d+)/:fullName', access.memberThen('own club\'s player, or superadmin'), player_controller.player_game_data);

/* player stats routes and filters. */



/* GET request for one Player. */
// app.get('/player-stats', access.public, player_controller.all_player_stats);
app.get('/lewis-shield', access.public, team_controller.lewis_draw);
// Lewis Shield handicaps (controllers/lewisHandicapController.js). Above /:season, which
// would take "handicap" for a season name and 404 it.
app.get('/lewis-shield/handicap', access.memberThen('own ties; shown from 21:30 on the night'), lewis_handicap_controller.officer);
app.get('/lewis-shield/handicaps', access.memberThen('Lewis secretary or superadmin'), lewis_handicap_controller.list);
app.post('/lewis-shield/handicaps/:id(\\d+)', access.memberThen('Lewis secretary or superadmin'), lewis_handicap_controller.set);
app.get('/lewis-shield/handicaps/:id(\\d+)/squads', access.memberThen('Lewis secretary or superadmin'), lewis_handicap_controller.squads);
app.get('/lewis-shield/:season', access.public, team_controller.lewis_draw);



app.get('/populated-scorecard/:division/:home_team/:away_team/:home_man_1/:home_man_2/:home_man_3/:home_man_4/:home_lady_1/:home_lady_2/:away_man_1/:away_man_2/:away_man_3/:away_man_4/:away_lady_1/:away_lady_2/:Game1homeScore/:Game1awayScore/:Game2homeScore/:Game2awayScore/:Game3homeScore/:Game3awayScore/:Game4homeScore/:Game4awayScore/:Game5homeScore/:Game5awayScore/:Game6homeScore/:Game6awayScore/:Game7homeScore/:Game7awayScore/:Game8homeScore/:Game8awayScore/:Game9homeScore/:Game9awayScore/:Game10homeScore/:Game10awayScore/:Game11homeScore/:Game11awayScore/:Game12homeScore/:Game12awayScore/:Game13homeScore/:Game13awayScore/:Game14homeScore/:Game14awayScore/:Game15homeScore/:Game15awayScore/:Game16homeScore/:Game16awayScore/:Game17homeScore/:Game17awayScore/:Game18homeScore/:Game18awayScore', access.member, (req,res,next) => {
  fixture_controller.fixture_populate_scorecard_fromUrl(req,res,next)
})

// Every game's four player names. Superadmin or someone from either club, checked before
// any player is read (Stockport's 6801d52). Was public until Nov 2026.
app.get('/scorecard/fixture/:id(\\d+)', access.memberThen('either club, or superadmin'), fixture_controller.getScorecard);




/* Homepage content management (announcements + site settings) — secured,
   with a superadmin check inside each controller handler. */
app.get('/admin/homepage-content', access.superadmin, homepage_content_controller.list);
app.get('/admin/homepage-content/create', access.superadmin, homepage_content_controller.createForm);
app.post('/admin/homepage-content', access.superadmin, homepage_content_controller.create);
app.get('/admin/homepage-content/:id', access.superadmin, homepage_content_controller.editForm);
app.post('/admin/homepage-content/:id', access.superadmin, homepage_content_controller.update);
app.post('/admin/homepage-content/:id/delete', access.superadmin, homepage_content_controller.remove);
app.get('/admin/site-settings', access.superadmin, site_settings_controller.form);
app.post('/admin/site-settings', access.superadmin, site_settings_controller.update);

// Blocklists and the submission log. `secured` proves someone is logged in; the controller
// checks superadmin, same as the other /admin screens.
// Which player each login is, and the monthly login cull's review (controllers/
// authLinkController.js, controllers/authCullController.js).
app.get('/admin/link-auth-accounts', access.superadmin, auth_link_controller.list);
app.post('/admin/link-auth-accounts', access.superadmin, auth_link_controller.link);
app.post('/admin/link-auth-accounts/unlink', access.superadmin, auth_link_controller.unlink);
app.post('/admin/link-auth-accounts/record-email-links', access.superadmin, auth_link_controller.recordEmailLinks);
app.post('/admin/link-auth-accounts/keep', access.superadmin, auth_cull_controller.adminKeep);
app.post('/admin/link-auth-accounts/delete-due', access.superadmin, auth_cull_controller.deleteDue);

/* Chasing clubs for their team registration forms. Superadmin check is in the
   controller, as with every other /admin page. Status is per season and resets itself —
   a new season simply has no club_registration rows. */
app.get('/admin/registration-reminders', access.superadmin, registration_reminder_controller.index);
app.post('/admin/registration-reminders/:club(\\d+)/received', access.superadmin, registration_reminder_controller.setReceived);
app.post('/admin/registration-reminders/:club(\\d+)/chase', access.superadmin, registration_reminder_controller.chase);

/* Missed three (rule 18) — superadmin. The notice is derived server-side from the player id
   alone; nothing in the POST body is read. See models/missedThree.js. */
/* The admin hub — every superadmin tool, grouped (utils/adminTools.js). */
app.get('/admin', access.superadmin, require(__dirname + '/controllers/adminHubController').hub);

const missed_three_controller = require(__dirname + '/controllers/missedThreeController');
app.get('/admin/missed-three', access.superadmin, missed_three_controller.list);
app.get('/admin/missed-three/:playerId(\\d+)/notice', access.superadmin, missed_three_controller.preview);
app.get('/admin/missed-three/:playerId(\\d+)/notice/email', access.superadmin, missed_three_controller.previewEmail);
app.post('/admin/missed-three/:playerId(\\d+)/notice', access.superadmin, missed_three_controller.send);

/* Team strength: a points-based rating, refitted nightly (controllers/teamStrengthController.js).
   The run is POST for Cloud Scheduler (STRENGTH_RUN_TOKEN, `?t=`) or the page's button; same
   gating rules as the social posts below. Unset token: only a superadmin can run it. */
const team_strength_controller = require(__dirname + '/controllers/teamStrengthController');
app.get('/admin/league-run-in', access.superadmin, league_controller.run_in);
app.get('/admin/team-strength', access.superadmin, team_strength_controller.page);
app.get('/admin/team-strength/compare', access.superadmin, team_strength_controller.compare);
app.post('/admin/team-strength/run',
  access.cron(requireCronCaller({ envVar: 'STRENGTH_RUN_TOKEN', callerProp: 'strengthCaller' })),
  team_strength_controller.run);
// Its weekly snapshots (migrations/strength-week.sql), charted beside the ELO on /elo-chart.
app.get('/api/player-strength', access.superadminApi, team_strength_controller.playerWeeksApi);

/* The weekly league-tables post to Facebook and Instagram.

   The GET is `secured` like every other /admin page. **The POST deliberately is NOT**:
   `secured` redirects an anonymous caller to /login, a scheduler's HTTP client follows the
   302, gets a 200 from Auth0, and records a successful run — so an endpoint that has been
   refusing every request looks green the whole time. `requireCronCaller` takes the shared
   secret in `?t=` or a superadmin session, and refuses with a 404 rather than a redirect.
   Unset SOCIAL_WEEKLY_TABLES_TOKEN means the scheduled half is inert. */
app.get('/admin/social/weekly-tables', access.superadmin, weekly_tables_controller.preview);
app.post('/admin/social/weekly-tables',
  access.cron(requireCronCaller({ envVar: 'SOCIAL_WEEKLY_TABLES_TOKEN', callerProp: 'socialCaller' })),
  weekly_tables_controller.run);

/* The weekly fixtures post — the coming week, one card per division. Same gating rules as
   the tables post above, on its own token so either half can be turned off alone. */
app.get('/admin/social/weekly-fixtures', access.superadmin, weekly_fixtures_controller.preview);
app.post('/admin/social/weekly-fixtures',
  access.cron(requireCronCaller({ envVar: 'SOCIAL_WEEKLY_FIXTURES_TOKEN', callerProp: 'socialCaller' })),
  weekly_fixtures_controller.run);

/* The weekly results video. TWO scheduled steps, not one: generate writes the mp4 to S3,
   post hands Meta the URL. They are separate because this service's request timeout is 60s
   and one request cannot both encode the video and then wait on Meta's transcode of it.
   `videoFreshness` in the post handler is what makes the split safe — it refuses anything
   older than two days rather than publishing last week's results as this week's.

   The generate route is a GET because Cloud Scheduler and a browser both drive it, and it
   is gated for the same reason the posts are: ungated it lets anyone on the internet start
   an ffmpeg encode on Cloud Run, repeatedly. */
app.get('/api/social/generate-weekly-video',
  access.cron(requireCronCaller({ envVar: 'SOCIAL_WEEKLY_VIDEO_TOKEN', callerProp: 'socialCaller' })),
  social_video_controller.generate);
app.get('/admin/social/weekly-video', access.superadmin, weekly_video_controller.preview);
app.post('/admin/social/weekly-video',
  access.cron(requireCronCaller({ envVar: 'SOCIAL_WEEKLY_VIDEO_TOKEN', callerProp: 'socialCaller' })),
  weekly_video_controller.run);

/* Published results, posted to Facebook and Instagram from the queue that publishing writes
   (controllers/metaResultsController.js). Called by `tbl-results-meta` every 15 minutes;
   unset SOCIAL_RESULTS_META_TOKEN means nothing posts the queue, and the daily
   missing-scorecards email reports the rows piling up. */
app.post('/admin/social/results/meta',
  access.cron(requireCronCaller({ envVar: 'SOCIAL_RESULTS_META_TOKEN', callerProp: 'socialCaller' })),
  require('./controllers/metaResultsController').run);

/* Web push notifications (docs/push.md, Stockport 1a5f9d2): the opt-in page, the subscription
   API it calls, the scheduled match reminders and the superadmin page. Results are sent from
   the publish request (full_fixture_post), so they have no route here.
   The API is public and called by fetch() from /notifications: no spamGate (no free text,
   only an allowlisted push-service endpoint, team ids checked against the league's teams and
   two type names), and the browser's same-origin headers are checked in the controller.
   Stockport also rate-limits it; this site has no rate limiting (CLAUDE.md, Spam). */
const push_controller = require('./controllers/pushController');
app.get('/notifications', access.public, push_controller.notificationsPage);
app.post('/api/push/subscribe', access.public, push_controller.subscribe);
app.delete('/api/push/subscribe', access.public, push_controller.unsubscribe);
app.post('/api/push/subscription', access.public, push_controller.lookup);
// Cloud Scheduler: tbl-push-tonight (17:00) and tbl-push-tomorrow (18:00), Europe/London,
// `?t=` like the other jobs (Stockport's is a header). Unset PUSH_CRON_TOKEN means inert.
app.post('/admin/push/reminders',
  access.cron(requireCronCaller({ envVar: 'PUSH_CRON_TOKEN', callerProp: 'pushCaller' })),
  push_controller.reminders);
app.get('/admin/push', access.superadmin, push_controller.adminPage);
app.post('/admin/push/test', access.superadmin, push_controller.adminTest);

app.get('/admin/spam', access.superadmin, spam_admin_controller.form);
app.post('/admin/spam', access.superadmin, spam_admin_controller.add);
app.post('/admin/spam/:id/active', access.superadmin, spam_admin_controller.toggle);
app.get('/admin/inbound-email', access.superadmin, inbound_email_controller.adminList);
// registrations@, queued from the inbound mail above (controllers/playerRequestController.js).
// The page's writes go through the roster API (/api/roster/...), not through these routes.
const player_request_controller = require('./controllers/playerRequestController');
app.get('/admin/player-requests', access.superadmin, player_request_controller.list_page);
app.get('/admin/player-requests/match', access.superadmin, player_request_controller.api_match);
app.get('/admin/player-requests/:id', access.superadmin, player_request_controller.detail_page);
app.post('/admin/player-requests/:id/candidates/:index', access.superadmin, player_request_controller.api_set_candidate);
app.post('/admin/player-requests/:id/candidates', access.superadmin, player_request_controller.api_add_candidate);
app.post('/admin/player-requests/:id/status', access.superadmin, player_request_controller.set_status);
// rearrangements@, queued the same way (controllers/rearrangementRequestController.js).
// Apply is the one write, through Fixture.rearrangeById.
const rearrangement_request_controller = require('./controllers/rearrangementRequestController');
app.get('/admin/rearrangements', access.superadmin, rearrangement_request_controller.list_page);
app.get('/admin/rearrangements/:id', access.superadmin, rearrangement_request_controller.detail_page);
app.post('/admin/rearrangements/:id/apply', access.superadmin, rearrangement_request_controller.apply);
app.post('/admin/rearrangements/:id/status', access.superadmin, rearrangement_request_controller.set_status);

/* League structure admin (superadmin only — secured route + role check in the
   controller). Clubs, teams, and one-click promotion/relegation. */
app.get('/admin/clubs', access.superadmin, club_controller.admin_club_list);
app.get('/admin/clubs/create', access.superadmin, club_controller.admin_club_createForm);
app.post('/admin/clubs', access.superadmin, club_controller.admin_club_create);
app.get('/admin/clubs/:id(\\d+)', access.superadmin, club_controller.admin_club_editForm);
app.post('/admin/clubs/:id(\\d+)', access.superadmin, club_controller.admin_club_update);
app.get('/admin/teams', access.superadmin, team_controller.admin_team_list);
app.get('/admin/teams/create', access.superadmin, team_controller.admin_team_createForm);
app.post('/admin/teams', access.superadmin, team_controller.admin_team_create);
app.post('/admin/teams/:id(\\d+)/move', access.superadmin, team_controller.admin_team_move);
app.get('/admin/teams/:id(\\d+)', access.superadmin, team_controller.admin_team_editForm);
app.post('/admin/teams/:id(\\d+)', access.superadmin, team_controller.admin_team_update);
app.post('/admin/fixture/:id(\\d+)/date', access.superadmin, fixture_controller.admin_fixture_date_update);
app.post('/admin/fixture/:id(\\d+)/concede', access.superadmin, fixture_controller.admin_fixture_concede);
app.get('/admin/lewis', access.superadmin, team_controller.admin_lewis_form);
app.post('/admin/lewis/:drawPos(\\d+)/result', access.superadmin, team_controller.admin_lewis_result);

/* Scorecard OCR (superadmin): read an uploaded scorecard photo with Google
   Vision, match players against the rosters, review, then hand off into the
   existing prefilled-scorecard entry flow. */
let scorecard_ocr_controller = require(__dirname + '/controllers/scorecardOcrController');
app.get('/admin/scorecard-ocr', access.superadmin, scorecard_ocr_controller.list);
app.get('/admin/scorecard-ocr/review', access.superadmin, scorecard_ocr_controller.review);
app.get('/admin/scorecard-ocr/image', access.superadmin, scorecard_ocr_controller.image);
/* Entry-wizard integration: any logged-in user uploads a photo (sign-s3), then
   posts the key here to get the prefilled-form URL. */
app.post('/scorecard-ocr/analyse', access.member, scorecard_ocr_controller.analyse);
/* Pull the photo out of an uploaded pdf/docx and store it, WITHOUT reading the card.
   The plain photo box uses this; the auto-fill box gets the same conversion for free
   inside /scorecard-ocr/analyse. Both take an S3 key, because the browser has already
   PUT the file through the presigned url from /sign-s3. */
app.post('/scorecard-document/convert', access.member, scorecard_ocr_controller.convert_document);

/* Distribution lists (superadmin — role check in controller). */
app.get('/admin/distribution', access.superadmin, contactus_controller.admin_distribution_form);
app.post('/admin/distribution/preview', access.superadmin, contactus_controller.admin_distribution_preview);
app.post('/admin/distribution/send', access.superadmin, contactus_controller.admin_distribution_send);

// Publishing a result, and the draft confirmation page that leads to it, are the results
// secretary's job. Both were `secured` only — i.e. any of ~160 logged-in members could
// publish an invented result for any outstanding fixture (which then blocks the genuine
// one, because the fixture is no longer outstanding), or read any draft by walking the
// sequential ids. Both links are only ever handed out in the results-secretary email.
// Ported from Stockport's HARD-24, minus their per-draft token, which Tameside decided
// against on 2026-09-02. Mounted before validation so a refusal costs no lookups.
app.post('/scorecard-beta', access.superadmin, fixture_controller.validateScorecard, fixture_controller.full_fixture_post);

app.get('/populated-scorecard-beta/:id(\\d+)', access.superadmin, fixture_controller.fixture_populate_scorecard_fromId)

  app.get('/login', access.public, function(req, res, next) {
    passport.authenticate('auth0', {
      scope: 'openid email profile'
    })(req, res, next);
  });

  app.get('/callback', access.public, function(req, res, next) {
    passport.authenticate('auth0', function(err, user, info) {
      // Never log `user`: it is the whole Auth0 profile — email, identities, role claims.
      // `info` is passport's reason for a refusal (e.g. a lost OAuth state), which is the
      // part worth having when a login bounces back to /login.
      if (err) { return next(err); }
      if (!user) {
        log.info({ reason: info && info.message ? info.message : info }, '[auth] callback without a user')
        /* res.render('failed-login', {
          static_path:'/static',
          theme:process.env.THEME || 'flatly',
          title : "Access Denied",
          pageDescription : "Access Denied",
          query:req.query
        }); */
        return res.redirect('/login')
      } else {
        const returnTo = req.session.returnTo;
        delete req.session.returnTo;
        req.logIn(user, function (err) {
          if (err) { return next(err); }
          // Only redirect to same-site paths (captured before logIn regenerates the session)
          const safePath = (returnTo && returnTo.startsWith('/')) ? returnTo : '/';
          res.redirect(safePath);
        });
      }
    })(req, res, next);
  });

  app.get('/logout', access.public, function(req, res, next) {
    req.logout(function(err) {
      if (err) { return next(err); }
      // returnTo must be the canonical domain: req.headers.host is the Cloud Run
    // hostname (Firebase rewrites it), so logging out used to land people on
    // *.a.run.app — a different origin, hence a different session cookie.
    res.redirect('https://'+ process.env.AUTH0_DOMAIN + '/v2/logout?clientid='+ process.env.AUTH0_CLIENTID +'&returnTo='+ encodeURIComponent(siteUrl()));
    });
  });

  app.get('/player-stats/*', access.member, player_controller.all_player_stats);
  app.get('/player-stats', access.member, player_controller.all_player_stats);

  app.get('/pair-stats/*', access.member, player_controller.all_pair_stats);
  app.get('/pair-stats', access.member, player_controller.all_pair_stats);

  app.get('/admin/results/*', access.member, fixture_controller.fixture_detail_byDivision);
  // Fixture generator (secured — admin only)
  // Superadmin only. These were `secured` alone, so any logged-in member could publish,
  // and publish targets the LIVE season: it deletes every unplayed fixture and
  // re-inserts the whole draft, played matches included. GET writes a draft too.
  app.get('/fixture-gen', access.superadmin, fixture_gen_controller.renderFixtures);
  app.post('/fixture-gen/regenerate', access.superadmin, fixture_gen_controller.regenerateFixtures);
  app.post('/fixture-gen/publish', access.superadmin, fixture_gen_controller.publishFixtures);

  app.get('/club/:id', access.member, club_controller.club_detail);
  
  app.get('/players/club-:club?/team-:team?/gender-:gender?', access.member, player_controller.player_list_clubs_teams);
  app.get('/players/club-:club?', access.member, player_controller.player_list_clubs_teams);
  app.get('/players/team-:team?', access.member, player_controller.player_list_clubs_teams);
  app.get('/players/gender-:gender?', access.member, player_controller.player_list_clubs_teams);
  app.get('/players', access.member, player_controller.player_list_clubs_teams);
  app.get('/played-up-counts', access.superadmin, player_controller.player_played_up_counts);
  // Team management (controllers/rosterController.js, ported from Stockport). A club admin
  // may VIEW their own club's roster; every change is superadmin only.
  app.get('/manage-players', access.memberThen('own club, or superadmin'), roster_controller.club_picker);
  app.get('/manage-players/club-:club', access.memberThen('club access'), roster_controller.club_roster);
  app.get('/manage-players/club-:club/edit', access.superadmin, roster_controller.club_roster_edit);
  app.post('/api/teams/:id/order', access.superadminApi, roster_controller.api_team_order);
  app.post('/api/players/:id/move', access.superadminApi, roster_controller.api_player_move);
  app.post('/api/players/:id/release', access.superadminApi, roster_controller.api_player_release);
  app.get('/api/roster/club-:club/candidates', access.superadminApi, roster_controller.api_candidates);
  app.post('/api/roster/club-:club/players', access.superadminApi, roster_controller.api_player_create);
  app.post('/api/roster/club-:club/attach', access.superadminApi, roster_controller.api_player_attach);
  app.post('/api/roster/club-:club/transfer', access.superadminApi, roster_controller.api_transfer);
  // Team registration form, prefilled with a club's current registrations
  // (auth check in controller). Blank template is served statically from
  // /static/docs/Team Registration.pdf.
  app.get('/forms/team-registration/:club/prefilled', access.memberThen('club access'), documents_controller.teamRegistrationFormPrefilled);
  // The same form as a .docx, which is the format most clubs actually edit and return.
  // Generated on demand — it used to be written into static/docs as a side effect of
  // rendering the team-admin page, so the link 404'd unless that page had been served on
  // this container first.
  app.get('/forms/team-registration/:club/docx', access.memberThen('club access'), documents_controller.teamRegistrationFormDocx);
  app.get('/email-scorecard', access.member, fixture_controller.email_scorecard);
  app.post('/email-scorecard', access.member, fixture_controller.validateScorecard, fixture_controller.fixture_populate_scorecard_errors);
  app.post('/add-scorecard-photo/:id(\\d+)', access.memberThen('own scorecard, or superadmin'), fixture_controller.add_scorecard_photo)
  // Registration-form import: upload the .docx or PDF a club sent back, see it diffed
  // against the current roster, tick what to apply. Superadmin or a club admin for their
  // own club — checked in the controller, and the write path enforces club scope again
  // independently.
  //
  // The review route takes the file as the RAW request body rather than as multipart:
  // this app has no multipart parser and does not need one for a single file. The limit is
  // sized for the PDF, whose template alone is ~1MB before a club fills it in — the .docx
  // is about 8KB. express.raw is mounted on this one route, not globally, so nothing else
  // starts buffering bodies.
  app.get('/admin/team-registrations', access.memberThen('club access'), team_registration_controller.index);
  app.post('/admin/team-registrations/review', access.memberThen('club access'), express.raw({ type: () => true, limit: '12mb' }),
    team_registration_controller.review);
  app.post('/admin/team-registrations/apply', access.memberThen('club access'), team_registration_controller.apply);

  // The only way a scorecard photo is read. Keyed by scorecardstore id, never by object
  // key — see controllers/fixtureController.js and utils/scorecardPhoto.js for why that
  // matters when the bucket is shared with the other league. `(\\d+)` so a non-numeric id
  // is a routing 404 rather than a Postgres type error rendered as a 500.
  app.get('/scorecard-photo/:id(\\d+)', access.member, fixture_controller.scorecard_photo)


  // GET/POST /player/create deleted (Nov 2026): any member could create a player at any
  // club, and nothing linked to the form once the roster editor replaced it.
  // Numeric ids only. POST /player/batch-update (retired with the team-admin page, Oct 2026)
  // would otherwise land here with 'batch-update' as the id and reach a bigint query.
  app.post('/player/:id(\\d+)', access.memberThen('own club\'s player, or superadmin'), player_controller.player_update_post);
  app.get('/club-api/:id', access.superadmin, club_controller.club_detail_api);

app.use(function(req, res) {
  // Never let the CDN cache error pages: the domain fronts Cloud Run through
  // Firebase Hosting, whose edge applies a default 10-minute cache to any
  // cookie-less response with no Cache-Control header. Without this, a 404
  // served moments before a deploy lands keeps 404ing a brand-new route for
  // 10 minutes after it goes live (this actually happened).
  res.set('Cache-Control', 'private, no-store');
  res.status(404);
  res.render('404-error', {
      pageHeading: "404",
      title: "404",
      static_path: "/static",
      title : "Can't find the page your looking for",
      pageDescription : "Can't find the page your looking for",
      entry : "<p>Sorry can't find that page</p>"
 });
})

// Central 500 handler. MUST take 4 args (err, req, res, next) — Express only
// recognises error-handling middleware by arity, so a 3-arg version never fires.
// Report to Sentry before rendering: flush first so the event is sent while Cloud
// Run still has CPU allocated (post-response CPU is throttled), capped so the
// error page isn't held up if Sentry is slow/unreachable.
app.use(function(error, req, res, next) {
    // A 4xx carried on an Error is an *expected* condition someone chose to signal —
    // "you may not edit this player", "no such Auth0 account", "pick a player first".
    // Without this branch all three answered 500 and spent a Sentry event each, which
    // buries the real faults. Only 5xx is a fault.
    const status = Number(error && error.status) || 500;
    res.set('Cache-Control', 'private, no-store'); // never edge-cache error pages

    // /api/ callers are scripts: answer in JSON they can show. A 4xx message was written
    // for the user; a 5xx's message can carry SQL, so it stays in the log and Sentry.
    if (req.path.startsWith('/api/')) {
      if (status >= 400 && status < 500) {
        return res.status(status).json({ ok: false, error: error.message || 'That request was refused' });
      }
      log.error({ err: error, path: req.path }, 'unhandled error (api)');
      Sentry.captureException(error);
      return res.status(500).json({ ok: false, error: 'Something went wrong on our side. Nothing was changed.' });
    }

    if (status >= 400 && status < 500) {
      res.status(status);
      if (status === 404) {
        return res.render('404-error', {
          static_path: "/static",
          title: "Can't find the page your looking for",
          pageDescription: "Can't find the page your looking for",
          entry: "<p>Sorry can't find that page</p>"
        });
      }
      // 403/400 and friends. Reuses the 500 template purely as a generic message page
      // — it takes a heading and a body and has no 500-specific content.
      return res.render('500-error', {
        pageHeading: String(status),
        static_path: "/static",
        title: status === 403 ? "You don't have access to that" : "That request couldn't be processed",
        pageDescription: status === 403 ? "You don't have access to that" : "That request couldn't be processed",
        entry: "<p>" + (error.message || 'Sorry, that request could not be processed') + "</p>"
      });
    }

    log.error({ err: error, path: req.path }, 'unhandled error');
    Sentry.captureException(error);
    Sentry.flush(2000).catch(() => {}).finally(function() {
        res.status(500);
        res.render('500-error', {
            pageHeading: "500",
            static_path: "/static",
            title : "Sorry - theres been an error",
            pageDescription : "Sorry - theres been an error",
            entry : "<p>Sorry there's been an error</p>"
       });
    });
  })

module.exports = app