// The browser error reporter in views/header.ejs: what it sends to POST /client-error,
// and the gate that keeps it to pages we are actually serving. It replaced Sentry's
// browser SDK in Dec 2026 (Stockport f70fa7d); the collector is
// test/integration/client-error.test.js.
//
// These run the script THE HEADER ACTUALLY EMITS, in a vm, against fake locations: a test
// restating the logic could only ever agree with itself. (Stockport JAVASCRIPT-1VF: a
// saved page on a file:// share reported as production, which is why the host gate.)
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const vm = require('vm');
const ejs = require('ejs');

function render(user) {
  return ejs.renderFile(path.join(__dirname, '../views/header.ejs'), {
    user, siteHostname: 'tameside-badminton.co.uk',
    static_path: '/static', title: 't', pageDescription: 'd',
    assetUrl: p => p, absoluteUrl: p => 'https://tameside-badminton.co.uk' + p,
    pastSeasons: [], jsonForScript: JSON.stringify,
  }, { async: false });
}

let html;
let anonHtml;
before(async () => {
  process.env.K_SERVICE = 'tameside-site';     // what makes the header render the block
  html = await render({ id: 'auth0|test', role: null, club: null });
  anonHtml = await render(undefined);
});
after(() => { delete process.env.K_SERVICE; });

// The host gate and the reporter, as emitted, run together against a fake browser.
function browser(page, href = 'https://tameside-badminton.co.uk' + page) {
  const source = (page && page.source) || html;
  const g = source.match(/window\.tblServedByUs = \(function \(l\) \{[\s\S]*?\}\)\(window\.location\);/);
  const r = source.match(/\(function \(\) \{\s*if \(!window\.tblServedByUs\) return;\s*var ENV[\s\S]*?\n {6}\}\)\(\);/);
  assert.ok(g, 'the host check is in the rendered header');
  assert.ok(r, 'the reporter is in the rendered header');
  const u = new URL(href);
  const listeners = {};
  const beacons = [];
  const logged = [];
  const window = {
    location: { protocol: u.protocol, hostname: u.hostname, pathname: u.pathname },
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const context = {
    window,
    location: window.location,
    navigator: { sendBeacon: (url, body) => { beacons.push({ url, body: JSON.parse(body) }); return true; } },
    fetch: () => { throw new Error('sendBeacon should have been enough'); },
    console: { error: (...a) => logged.push(a) },
    JSON, String, Error,
  };
  vm.runInNewContext(g[0] + '\n' + r[0], context);
  return {
    beacons, logged, servedByUs: window.tblServedByUs,
    fire: (type, event) => listeners[type] && listeners[type](event),
    consoleError: (...a) => context.console.error(...a),
  };
}

function errorEvent(message, filename = 'https://tameside-badminton.co.uk/static/js/x.js', line = 12) {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at f (${filename}:${line}:3)`;
  return { message: 'Uncaught Error: ' + message, filename, lineno: line, colno: 3, error };
}

describe('the browser error reporter', () => {
  it('sends an uncaught error to /client-error, with the page and the account', () => {
    const b = browser('/results/All');
    b.fire('error', errorEvent('boom'));
    assert.strictEqual(b.beacons.length, 1);
    assert.strictEqual(b.beacons[0].url, '/client-error');
    const body = b.beacons[0].body;
    assert.strictEqual(body.kind, 'error');
    assert.strictEqual(body.message, 'Uncaught Error: boom');
    assert.strictEqual(body.source, 'https://tameside-badminton.co.uk/static/js/x.js');
    assert.strictEqual(body.line, 12);
    assert.strictEqual(body.page, '/results/All');
    assert.strictEqual(body.environment, 'production');
    assert.strictEqual(body.account, 'auth0|test');
    assert.match(body.stack, /at f \(/);
  });

  it('reports for anonymous visitors too, with no account', () => {
    const b = browser({ source: anonHtml }, 'https://tameside-badminton.co.uk/');
    b.fire('error', errorEvent('boom'));
    assert.strictEqual(b.beacons.length, 1);
    assert.strictEqual(b.beacons[0].body.account, undefined);
  });

  it('sends an unhandled rejection and a console.error, and still logs the latter', () => {
    const b = browser('/email-scorecard');
    b.fire('unhandledrejection', { reason: new Error('nope') });
    b.consoleError('scorecard photo could not be stored:', new Error('S3 said no'));
    assert.deepStrictEqual(b.beacons.map(x => x.body.kind), ['rejection', 'console']);
    assert.strictEqual(b.beacons[1].body.message, 'scorecard photo could not be stored: S3 said no');
    assert.strictEqual(b.logged.length, 1, 'the real console.error still runs');
  });

  it('sends each report once, and at most ten a page', () => {
    const b = browser('/');
    for (let i = 0; i < 5; i++) b.fire('error', errorEvent('same'));
    assert.strictEqual(b.beacons.length, 1);
    for (let i = 0; i < 30; i++) b.fire('error', errorEvent('different ' + i));
    assert.strictEqual(b.beacons.length, 10);
  });

  it("ignores an extension's script and a bare cross-origin Script error", () => {
    const b = browser('/');
    b.fire('error', errorEvent('x', 'chrome-extension://abc/content.js'));
    b.fire('error', { message: 'Script error.', filename: '', lineno: 0, colno: 0 });
    assert.strictEqual(b.beacons.length, 0);
  });

  it('runs on the live site, www, and our run.app host', () => {
    for (const href of ['https://tameside-badminton.co.uk/', 'https://www.tameside-badminton.co.uk/',
      'https://tameside-site-p6gfjwl72q-nw.a.run.app/populated-scorecard-beta/1']) {
      const b = browser('/', href);
      b.fire('error', errorEvent('boom'));
      assert.strictEqual(b.beacons.length, 1, href);
    }
  });

  it('does nothing from a saved copy, plain http, or a lookalike host', () => {
    for (const href of ['file://server/Data/tameside-badminton.co.uk/email-scorecard.html',
      'http://tameside-badminton.co.uk/', 'https://tameside-badminton.co.uk.evil.example/',
      'https://eviltameside-badminton.co.uk/', 'https://other-site-abc-nw.a.run.app/']) {
      const b = browser('/', href);
      b.fire('error', errorEvent('boom'));
      b.consoleError('x');
      assert.strictEqual(b.beacons.length, 0, href);
      assert.ok(!b.servedByUs, href);
    }
  });

  it('Sentry is gone from the browser: no loader, no DSN, no sentryOnLoad', () => {
    assert.doesNotMatch(html, /sentry-cdn\.com|ingest\.de\.sentry\.io|sentryOnLoad|Sentry\.init/);
  });
});

describe('outside production', () => {
  it('the header emits no reporter at all', async () => {
    delete process.env.K_SERVICE;
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'test';
    try {
      const dev = await render({ id: 'auth0|test', role: null, club: null });
      assert.doesNotMatch(dev, /\/client-error/);
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.K_SERVICE = 'tameside-site';
    }
  });
});
