// Regression coverage for Sentry TAMESIDE-NODE-4:
//   PostgresError: relation "lewisnull" does not exist   (GET /lewis-shield/null)
//
// /lewis-shield/:season appends the name to build `lewis<season>` and `team<season>`.
// getLewis guarded with `if (!searchTerms.season)`, which the *string* "null" passes —
// so the name went straight into the identifier and Postgres answered with a missing
// relation, surfacing as a 500. A well-formed name with no archived draw
// (e.g. 20102011 — snapshots only start at 2023-24) failed the same way.
//
// Both are bad URLs rather than server faults, so both must 404. The season model is
// mocked here so these run without a DB; models/season.isValidName is exercised
// directly in test/season-name.test.js.
const { describe, it, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app, setModel, clearModels } = require('../helpers/app');
const seasonModel = require('../../models/season');
const Team = require('../../models/teams');

afterEach(() => { clearModels(); mock.restoreAll(); });

// A season that exists and has a draw. hasLewis is the DB probe, so stub it rather
// than reaching for information_schema.
function stubSeason({ hasLewis }) {
  mock.method(seasonModel, 'hasLewis', async () => hasLewis);
}

// One bracket row, shaped as getLewis returns them. lewisPrelims is the season's
// comma-separated j-values as *text* (real values: "1,9", "3,9,13,15") — the view does
// prelims.split(","), so a number here fails the render rather than the route.
const LEWIS_ROWS = [{
  drawPos: 1, homeTeamName: 'Hyde A', awayTeamName: 'Hyde B',
  homeScore: 5, awayScore: 4, lewisPrelims: '1,9',
}];

// The current season's draw also reads the bracket and the flagged fixtures, to say when
// each tie is (teamController.lewisTies). Stubbed so nothing opens a connection.
function stubTies({ bracket = [], fixtures = [] } = {}) {
  setModel('Team', 'getLewisBracket', cb => cb(null, bracket));
  setModel('Team', 'getLewisMeta', cb => cb(null, { jValues: [1, 9], prelimCount: 2 }));
  setModel('Team', 'getLewisFixtures', async () => fixtures);
}

describe('GET /lewis-shield/:season — rejects names it cannot build a table from', () => {
  // The exact URL from the Sentry event, plus the neighbouring shapes a crawler or a
  // broken client-side link would produce.
  for (const season of ['null', 'undefined', 'NaN', 'lewis', '0', '20242025x', '2024', '9999']) {
    it(`404s on /lewis-shield/${season} without touching the model`, async () => {
      let called = false;
      setModel('Team', 'getLewis', (s, cb) => { called = true; cb(null, LEWIS_ROWS); });

      const res = await request(app).get(`/lewis-shield/${season}`);

      assert.strictEqual(res.status, 404, `expected 404 for season "${season}"`);
      assert.strictEqual(called, false, 'getLewis must not be reached with an invalid name');
    });
  }

  it('404s on a well-formed season that has no archived draw', async () => {
    // 20102011 is a valid name but predates the snapshots, so lewis20102011 is absent.
    stubSeason({ hasLewis: false });
    let called = false;
    setModel('Team', 'getLewis', (s, cb) => { called = true; cb(null, LEWIS_ROWS); });

    const res = await request(app).get('/lewis-shield/20102011');

    assert.strictEqual(res.status, 404);
    assert.strictEqual(called, false, 'no point querying a table we know is absent');
  });

  it('sets no-store on the 404 so Firebase edge cannot pin it to the URL', async () => {
    // The domain fronts Cloud Run through Firebase Hosting, which caches cookie-less
    // responses for 10 minutes by default — a cached 404 would outlive the fix.
    const res = await request(app).get('/lewis-shield/null');

    assert.strictEqual(res.status, 404);
    assert.match(res.headers['cache-control'] || '', /no-store/);
  });

  it('still renders a season that does have a draw', async () => {
    stubSeason({ hasLewis: true });
    stubTies();
    let seen = null;
    setModel('Team', 'getLewis', (s, cb) => { seen = s; cb(null, LEWIS_ROWS); });

    const res = await request(app).get('/lewis-shield/20242025');

    assert.strictEqual(res.status, 200);
    assert.strictEqual(seen.season, '20242025', 'the validated name should reach the model');
  });

  it('still renders the current season when no name is given', async () => {
    let seen = 'unset';
    stubTies();
    setModel('Team', 'getLewis', (s, cb) => { seen = s; cb(null, LEWIS_ROWS); });

    const res = await request(app).get('/lewis-shield');

    assert.strictEqual(res.status, 200);
    assert.strictEqual(seen.season, undefined, 'no season key means "use the live tables"');
  });
});

describe('Team.getLewis — refuses to build an identifier from a bad name', () => {
  // Defence in depth. The controller 404s first, but the model is what concatenates
  // into the SQL identifier, so it must not depend on its caller having checked.
  it('errors instead of querying lewisnull', async () => {
    const err = await new Promise((resolve) => {
      Team.getLewis({ season: 'null' }, (e) => resolve(e));
    });

    assert.ok(err instanceof Error, 'expected an Error for season "null"');
    assert.match(err.message, /Invalid season name/);
  });
});

describe('GET /lewis-shield — when each tie is', () => {
  // Prelim 1 (Syddal 61 v Hyde A 55) is decided; slot 3 is GHAP A (22) v its winner.
  const X = 52;
  const BRACKET = [
    { drawPos: 1, homeTeam: 61, awayTeam: 55 },
    { drawPos: 2, homeTeam: 26, awayTeam: 29 },
    { drawPos: 3, homeTeam: 22, awayTeam: X },
  ];
  const fx = (id, round, homeTeam, homeName, awayTeam, awayName, date) =>
    ({ id, round, homeTeam, homeName, awayTeam, awayName, date: new Date(date) });
  const FIXTURES = [
    fx(6028, 1, 61, 'Syddal Park A', 55, 'Hyde A', '2027-01-03T00:00:00Z'),
    fx(6108, 2, 22, 'GHAP A', 55, 'Hyde A', '2027-01-12T00:00:00Z'),
    fx(6034, 2, 22, 'GHAP A', 61, 'Syddal Park A', '2027-01-19T00:00:00Z'),
  ];
  const ROWS = [
    { drawPos: 1, homeTeamName: 'Syddal Park A', awayTeamName: 'Hyde A', homeScore: null, awayScore: null, lewisPrelims: '1,9' },
    { drawPos: 3, homeTeamName: 'GHAP A', awayTeamName: 'No Team', homeScore: null, awayScore: null, lewisPrelims: '1,9' },
  ];

  it("shows a decided tie's date and an undecided one's possible dates", async () => {
    stubTies({ bracket: BRACKET, fixtures: FIXTURES });
    setModel('Team', 'getLewis', (s, cb) => cb(null, ROWS));

    const res = await request(app).get('/lewis-shield');

    assert.strictEqual(res.status, 200);
    assert.match(res.text, /href="\/event\/6028\/[^"]*">Sun 3 Jan 2027</, 'the prelim links its event page');
    assert.match(res.text, /Possible dates \(2\)/);
    assert.match(res.text, /Tue 12 Jan 2027<\/span> GHAP A v Hyde A/);
    assert.match(res.text, /Tue 19 Jan 2027<\/span> GHAP A v Syddal Park A/);
  });

  it('still renders the draw when the fixtures cannot be read', async () => {
    stubTies();
    setModel('Team', 'getLewisFixtures', async () => { throw new Error('db down'); });
    setModel('Team', 'getLewis', (s, cb) => cb(null, ROWS));
    mock.method(console, 'error', () => {});

    const res = await request(app).get('/lewis-shield');

    assert.strictEqual(res.status, 200);
    assert.doesNotMatch(res.text, /Possible dates/);
  });

  it('an archived season reads no fixtures', async () => {
    stubSeason({ hasLewis: true });
    let read = false;
    setModel('Team', 'getLewisFixtures', async () => { read = true; return []; });
    setModel('Team', 'getLewisBracket', cb => { read = true; cb(null, []); });
    setModel('Team', 'getLewisMeta', cb => cb(null, { jValues: [1, 9], prelimCount: 2 }));
    setModel('Team', 'getLewis', (s, cb) => cb(null, ROWS));

    // 20242025 is the current season under test (test/helpers/app.js), so an older one.
    const res = await request(app).get('/lewis-shield/20232024');

    assert.strictEqual(res.status, 200);
    assert.strictEqual(read, false);
  });
});

describe('POST /admin/lewis/:drawPos/result — clears the flags on ruled-out ties', () => {
  function asSuperadmin(fn) {
    return async () => {
      const saved = { DEV_MODE: process.env.DEV_MODE, DEV_ROLE: process.env.DEV_ROLE };
      process.env.DEV_MODE = 'true'; process.env.DEV_ROLE = 'superadmin';
      try { await fn(); } finally {
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      }
    };
  }
  const stubSave = () => {
    setModel('Team', 'getLewisMeta', cb => cb(null, { jValues: [1, 9], prelimCount: 2 }));
    setModel('Team', 'saveLewisResult', (d, h, a, pc, jv, cb) =>
      cb(null, { winningTeam: 55, advance: { advanced: true, targetDrawPos: 3, side: 'away' } }));
  };
  const tie = (id, homeName, awayName, date) => ({ id, homeName, awayName, date: new Date(date) });
  const message = res => decodeURIComponent(res.headers.location.split('msg=')[1] || '');

  it('runs the reconcile after the save and says what it changed', asSuperadmin(async () => {
    stubSave();
    let order = [];
    setModel('Team', 'saveLewisResult', (d, h, a, pc, jv, cb) => { order.push('save'); cb(null, { winningTeam: 55, advance: { advanced: false } }); });
    setModel('Team', 'reconcileLewisFlags', async () => {
      order.push('reconcile');
      return { unflagged: [tie(6034, 'GHAP A', 'Syddal Park A', '2027-01-19T00:00:00Z')], restored: [] };
    });

    const res = await request(app).post('/admin/lewis/1/result').type('form').send({ homeScore: 5, awayScore: 13 });

    assert.strictEqual(res.status, 302);
    assert.deepStrictEqual(order, ['save', 'reconcile']);
    assert.match(message(res), /no longer Lewis ties, league only: GHAP A v Syddal Park A \(Tue 19 Jan 2027\)/);
  }));

  it('a failed reconcile still reports the result as saved', asSuperadmin(async () => {
    stubSave();
    setModel('Team', 'reconcileLewisFlags', async () => { throw new Error('relation "lewis_unflagged" does not exist'); });
    mock.method(console, 'error', () => {});

    const res = await request(app).post('/admin/lewis/1/result').type('form').send({ homeScore: 5, awayScore: 13 });

    assert.match(res.headers.location, /msg=/);
    assert.match(message(res), /^Result saved.*could NOT update the fixture flags/);
  }));

  it('a refused save does not reconcile', asSuperadmin(async () => {
    setModel('Team', 'getLewisMeta', cb => cb(null, { jValues: [1, 9], prelimCount: 2 }));
    setModel('Team', 'saveLewisResult', (d, h, a, pc, jv, cb) => cb(new Error('A Lewis tie needs a winner')));
    let ran = false;
    setModel('Team', 'reconcileLewisFlags', async () => { ran = true; return { unflagged: [], restored: [] }; });

    const res = await request(app).post('/admin/lewis/1/result').type('form').send({ homeScore: 9, awayScore: 9 });

    assert.match(res.headers.location, /err=/);
    assert.strictEqual(ran, false);
  }));
});
