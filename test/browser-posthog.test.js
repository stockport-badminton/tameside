// PostHog loads site-wide for analytics without cookies, and records only the
// results-entry pages. Ported from Stockport's __tests__/unit/browser-posthog.test.js.
//
// It replaced Sentry's replay because the 50-a-month quota ran out within days, mostly on
// the stats pages, and it replaced Google Analytics in Nov 2026 after a month side by side. What matters is the gate: production, served by us, not a superadmin, nothing
// stored in the browser, and recording only where captains enter results. As in
// browser-error-reporter.test.js, this runs the block THE TEMPLATE ACTUALLY EMITS against a
// fake `location`, rather than a copy of it written here.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const ejs = require('ejs');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const jsonForScript = require('../utils/jsonForScript');

const HEADER = path.join(__dirname, '..', 'views', 'header.ejs');
const KEY = 'phc_test_not_a_real_project';

function renderHeader(env, user) {
  const keys = ['NODE_ENV', 'K_SERVICE', 'POSTHOG_KEY'];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try {
    return ejs.render(fs.readFileSync(HEADER, 'utf8'), {
      static_path: '/static', title: 't', pageDescription: 'd',
      assetUrl: (p) => p, absoluteUrl: (p) => 'https://tameside-badminton.co.uk' + p,
      pastSeasons: [], jsonForScript,
      siteHostname: 'tameside-badminton.co.uk',
      ...(user ? { user } : {}),
    }, { filename: HEADER });
  } finally {
    for (const k of keys) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
}

// Run the emitted PostHog block against a fake browser. Returns null if it did not load
// PostHog, otherwise the config it passed to init() and the properties it registered.
//
// `readyState` is the document's at the time the block runs. The header runs before the
// page has loaded, so it is 'loading' unless a test says otherwise, and PostHog is only
// fetched once `fireLoad` is true (the default) and the load event is dispatched.
function runPostHog(html, { pathname, servedByUs = true, queued, readyState = 'loading', fireLoad = true, blocked = false, out = {} }) {
  const m = html.match(/\(function \(\) \{\s*var RECORD_PATHS[\s\S]*?\}\)\(\);/);
  if (!m) throw new Error('PostHog block not found in rendered header');
  const injected = [];
  const onLoad = [];
  const sandbox = {
    window: {
      tblServedByUs: servedByUs, ...(queued ? { tblTrack: { queue: queued } } : {}),
      addEventListener: (type, fn) => { if (type === 'load') onLoad.push(fn); },
    },
    location: { pathname, hostname: 'www.tameside-badminton.co.uk' },
    document: {
      readyState,
      createElement: () => ({}),
      head: { appendChild: (el) => injected.push(el) },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(m[0], sandbox);
  out.injectedBeforeLoad = injected.length;
  out.waitedForLoad = onLoad.length > 0;
  if (fireLoad) onLoad.forEach((fn) => fn());
  const script = injected.find((el) => /posthog\.com\/static\/array\.js$/.test(el.src));
  if (!script) return null;
  // A content blocker serving an empty array.js: onload fires, window.posthog never exists.
  if (blocked) { script.onload(); return 'blocked'; }
  const seen = { calls: [] };
  sandbox.window.posthog = {
    init: (key, config) => { seen.key = key; seen.config = config; },
    register: (props) => { seen.registered = props; seen.calls.push('register'); },
    capture: (name, props) => { seen.calls.push(['capture', name, props]); },
  };
  script.onload();
  return seen;
}

const PROD = { NODE_ENV: 'production', POSTHOG_KEY: KEY };
const CAPTAIN = { user_id: 'auth0|captain' };
const SUPERADMIN = { user_id: 'auth0|admin', _json: { 'https://my-app.example.com/role': 'superadmin' } };

describe('PostHog', () => {
  const captain = renderHeader(PROD, CAPTAIN);
  const anon = renderHeader(PROD, undefined);

  it('loads on every page, logged in or not', () => {
    assert.ok(runPostHog(captain, { pathname: '/player-stats' }));
    assert.ok(runPostHog(anon, { pathname: '/' }));
    assert.ok(runPostHog(anon, { pathname: '/tables/Division-1' }));
  });

  // The whole reason it can replace GA without a consent bar.
  it('stores nothing in the browser, and builds no person profiles', () => {
    const { key, config } = runPostHog(anon, { pathname: '/' });
    assert.strictEqual(key, KEY);
    assert.strictEqual(config.cookieless_mode, 'always');
    assert.strictEqual(config.person_profiles, 'never');
    assert.strictEqual(config.api_host, 'https://eu.i.posthog.com');
  });

  it('records the results-entry pages for a logged-in captain, with the scores visible', () => {
    for (const pathname of ['/email-scorecard', '/populated-scorecard-beta/2176', '/populated-scorecard/Division-1/1/2']) {
      const { config } = runPostHog(captain, { pathname });
      assert.strictEqual(config.disable_session_recording, false, pathname);
      assert.strictEqual(config.session_recording.maskAllInputs, false);
    }
  });

  // The recorder cannot run cookieless: that mode keeps no session in the browser, so it
  // never starts, and nothing was stored while it was on everywhere (Stockport 9141840).
  // A recorded page keeps its session in memory instead — still nothing written to the browser.
  it('keeps a recorded page out of cookieless mode, in memory rather than storage', () => {
    const { config } = runPostHog(captain, { pathname: '/email-scorecard' });
    assert.strictEqual(config.cookieless_mode, undefined);
    assert.strictEqual(config.persistence, 'memory');
    assert.strictEqual(config.person_profiles, 'never');
    assert.strictEqual(runPostHog(captain, { pathname: '/player-stats' }).config.cookieless_mode, 'always');
  });

  it('records nowhere else — the stats pages are what emptied Sentry\'s quota', () => {
    for (const pathname of ['/player-stats', '/pair-stats', '/', '/admin/scorecard-ocr']) {
      assert.strictEqual(runPostHog(captain, { pathname }).config.disable_session_recording, true, pathname);
    }
    // A secured page cannot render for an anonymous visitor, but the gate should not rely on that.
    assert.strictEqual(runPostHog(anon, { pathname: '/email-scorecard' }).config.disable_session_recording, true);
  });

  // The project is shared with Stockport, so `league` is what tells the two apart.
  it('tags events with the league and the account, not identify(), which cookieless mode does not support', () => {
    assert.deepStrictEqual({ ...runPostHog(captain, { pathname: '/' }).registered }, {
      league: 'tameside-badminton.co.uk', logged_in: true, account_id: 'auth0|captain',
      role: 'member', club: null,
    });
    assert.deepStrictEqual({ ...runPostHog(anon, { pathname: '/' }).registered }, {
      league: 'tameside-badminton.co.uk', logged_in: false, account_id: null,
      role: null, club: null,
    });
    assert.doesNotMatch(captain, /posthog\.identify/);
  });

  it('cannot be broken out of by an account id', () => {
    const html = renderHeader(PROD, { user_id: 'auth0|</script><script>alert(1)//' });
    assert.strictEqual(runPostHog(html, { pathname: '/' }).registered.account_id, 'auth0|</script><script>alert(1)//');
    assert.doesNotMatch(html, /account_id: "auth0\|<\/script>/);
  });

  // So "how many club admins used X" is one query. The club is a string from the
  // database printed into a <script>, so it must not be able to close the tag.
  it('tags a club admin with their role and club', () => {
    const admin = {
      user_id: 'auth0|sec',
      _json: {
        'https://my-app.example.com/role': 'admin',
        'https://my-app.example.com/club': 'Hyde</script><script>alert(1)',
      },
    };
    const html = renderHeader(PROD, admin);
    assert.doesNotMatch(html, /Hyde<\/script>/);
    const { registered } = runPostHog(html, { pathname: '/' });
    assert.strictEqual(registered.role, 'admin');
    assert.strictEqual(registered.club, 'Hyde</script><script>alert(1)');
  });

  // Stockport 27f5a4f. Thrown, it would be a client-error for every visitor with a blocker.
  it('gives up quietly when a blocker serves an empty array.js', () => {
    assert.strictEqual(runPostHog(anon, { pathname: '/', blocked: true }), 'blocked');
  });

  it('turns on web vitals attribution', () => {
    assert.deepStrictEqual({ ...runPostHog(anon, { pathname: '/' }).config.capture_performance }, { web_vitals_attribution: true });
  });

  it('does not load for a superadmin, or on a page not served by us', () => {
    assert.strictEqual(runPostHog(renderHeader(PROD, SUPERADMIN), { pathname: '/email-scorecard' }), null);
    assert.strictEqual(runPostHog(anon, { pathname: '/', servedByUs: false }), null);
  });

  it('emits no PostHog without a key, or outside production', () => {
    assert.doesNotMatch(renderHeader({ NODE_ENV: 'production' }, CAPTAIN), /RECORD_PATHS/);
    assert.doesNotMatch(renderHeader({ NODE_ENV: 'development', POSTHOG_KEY: KEY }, CAPTAIN), /RECORD_PATHS/);
  });

  // tblTrack is called unconditionally by the scorecard wizard and the homepage, so it must
  // exist on every render — dev included — or they throw where PostHog is absent.
  it('always defines tblTrack, as a no-op where PostHog is not loaded', () => {
    for (const html of [renderHeader({ NODE_ENV: 'development' }, CAPTAIN), renderHeader({ NODE_ENV: 'development' })]) {
      const m = html.match(/window\.tblTrack = function[\s\S]*?window\.tblTrack\.queue = \[\];/);
      assert.ok(m);
      const sandbox = { window: {} };
      vm.createContext(sandbox);
      vm.runInContext(m[0], sandbox);
      assert.doesNotThrow(() => sandbox.window.tblTrack('x', {}));
    }
  });

  // The homepage reports sections already on screen the moment it loads, which is before
  // PostHog's async script is ready. Dropping those lost every above-the-fold section.
  it('queues events fired before PostHog is ready, and sends them after register()', () => {
    const html = renderHeader(PROD);
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(html.match(/window\.tblTrack = function[\s\S]*?window\.tblTrack\.queue = \[\];/)[0], sandbox);
    sandbox.window.tblTrack('section_view', { section: 'outstanding' });
    const queued = sandbox.window.tblTrack.queue;
    assert.strictEqual(queued.length, 1);

    const { calls } = runPostHog(html, { pathname: '/', queued });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [
      'register',
      ['capture', 'section_view', { section: 'outstanding' }],
    ]);
    assert.strictEqual(queued.length, 0, 'drained, so nothing is sent twice');
  });

  // A filter Apply or a roster save is followed by a navigation, which can cut off a
  // batched event.
  it('sends an event immediately when the caller is about to navigate away', () => {
    const html = renderHeader({ NODE_ENV: 'development' }, CAPTAIN);
    const calls = [];
    const sandbox = { window: { posthog: { __loaded: true, capture: (...a) => calls.push(a) } } };
    vm.createContext(sandbox);
    vm.runInContext(html.match(/window\.tblTrack = function[\s\S]*?window\.tblTrack\.queue = \[\];/)[0], sandbox);
    sandbox.window.tblTrack('filter_applied', { page: '/results' }, { leaving: true });
    sandbox.window.tblTrack('scorecard_step', { step: 2 });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [
      ['filter_applied', { page: '/results' }, { send_instantly: true }],
      ['scorecard_step', { step: 2 }],
    ]);
  });

  it('bounds the queue where PostHog never loads', () => {
    const html = renderHeader({ NODE_ENV: 'development' });
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(html.match(/window\.tblTrack = function[\s\S]*?window\.tblTrack\.queue = \[\];/)[0], sandbox);
    for (let i = 0; i < 200; i++) sandbox.window.tblTrack('x');
    assert.strictEqual(sandbox.window.tblTrack.queue.length, 50);
  });

  // gtag.js was the largest download on every page. Now PostHog's array.js waits for the
  // load event, so it does not compete with the stylesheets and the LCP image.
  describe('starts after the page has loaded', () => {
    it('on an ordinary page, waits for the load event', () => {
      const out = {};
      assert.ok(runPostHog(anon, { pathname: '/tables/All', out }));
      assert.strictEqual(out.injectedBeforeLoad, 0, 'array.js was fetched before the load event');
      assert.strictEqual(out.waitedForLoad, true);
    });

    it('and is never fetched if the page has not finished loading', () => {
      assert.strictEqual(runPostHog(anon, { pathname: '/tables/All', fireLoad: false }), null);
    });

    it('starts at once if the page had already loaded', () => {
      const out = {};
      assert.ok(runPostHog(anon, { pathname: '/', readyState: 'complete', out }));
      assert.strictEqual(out.injectedBeforeLoad, 1);
      assert.strictEqual(out.waitedForLoad, false);
    });

    it('starts at once on a recorded page, so the recording has the start of the session', () => {
      const out = {};
      assert.ok(runPostHog(captain, { pathname: '/email-scorecard', fireLoad: false, out }));
      assert.strictEqual(out.injectedBeforeLoad, 1);
    });
  });
});

// Removed in Nov 2026. Left behind, any of these would throw `gtag is not defined` on the
// page — and the homepage's `typeof gtag` guard would quietly switch off its PostHog
// section tracking too.
describe('Google Analytics is gone', () => {
  const VIEWS = path.join(__dirname, '..', 'views');
  for (const file of ['header.ejs', 'homepage.ejs', 'email-scorecard.ejs', 'populated-scorecard.ejs']) {
    it(`${file} has no gtag, dataLayer or Google tag`, () => {
      const src = fs.readFileSync(path.join(VIEWS, file), 'utf8');
      assert.doesNotMatch(src, /gtag|dataLayer|googletagmanager|G-01JJPR11B6/);
    });
  }

  it('the rendered header loads nothing from Google', () => {
    for (const html of [renderHeader(PROD, CAPTAIN), renderHeader(PROD, undefined)]) {
      assert.doesNotMatch(html, /googletagmanager|google-analytics|gtag\(/);
    }
  });

  it('the privacy page no longer names it', () => {
    const src = fs.readFileSync(path.join(VIEWS, 'privacy.ejs'), 'utf8')
      .replace(/<%#[\s\S]*?%>/g, '');
    assert.doesNotMatch(src, /Google Analytics/);
  });
});
