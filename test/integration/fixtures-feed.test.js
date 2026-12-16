// /fixtures/* is the public JSON feed club websites read: Hyde's site and the Remnants
// calendars fetch /fixtures/club-Hyde daily. On 11 Dec 2026 it became a redirect on the
// belief that nothing read it, and both sites silently froze. These tests pin that it
// answers JSON, carries no player field, and serves past seasons by name.

const { describe, test, afterEach, before, after } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app, setModel, clearModels } = require('../helpers/app');
const seasonModel = require('../../models/season');

const ROW = {
  id: 9001, date: new Date('2026-12-02T00:00:00Z'), status: 'complete',
  homeMan1: 101, homeMan2: 102, homeMan3: 103, homeMan4: 104, homeLady1: 105, homeLady2: 106,
  awayMan1: 201, awayMan2: 202, awayMan3: 203, awayMan4: 204, awayLady1: 205, awayLady2: 206,
  homeTeam: 'Hyde A', homeClub: 'Hyde', homeClubId: 47, awayTeam: 'Shell A', awayClub: 'Shell',
  division: 8, divisionName: 'Division 1', rank: 1,
  venueName: 'Astley Sports College', venueLink: 'https://maps.example/h',
  homeScore: 13, awayScore: 5, hometeamid: 1, awayteamid: 2, lewis_round: null,
};
const ROW2 = { ...ROW, id: 9002, homeTeam: 'Hyde C', awayTeam: 'Mellor B', division: 9, divisionName: 'Division 2' };

let calls;
let realHasSnapshot;
before(() => { realHasSnapshot = seasonModel.hasSnapshot; seasonModel.hasSnapshot = async (s) => s === '20232024'; });
after(() => { seasonModel.hasSnapshot = realHasSnapshot; });
afterEach(() => clearModels());

function stub(rows = [ROW, ROW2]) {
  calls = [];
  setModel('Fixture', 'getFixtureDetails', (searchObj, done) => { calls.push(searchObj); done(null, rows); });
}

describe('GET /fixtures/* (public JSON feed)', () => {
  test('club filter answers JSON, with no player field anywhere', async () => {
    stub();
    const res = await request(app).get('/fixtures/club-Hyde');
    assert.strictEqual(res.status, 200);
    assert.match(res.headers['content-type'], /json/);
    assert.strictEqual(res.headers['access-control-allow-origin'], '*');
    assert.deepStrictEqual(calls, [{ season: '20242025', club: 'Hyde' }]);
    assert.strictEqual(res.body.length, 2);
    const first = res.body[0];
    assert.strictEqual(first.homeTeam, 'Hyde A');
    assert.strictEqual(first.homeScore, 13);
    assert.strictEqual(first.divisionName, 'Division 1');
    assert.strictEqual(first.date, '2026-12-02T00:00:00.000Z');
    for (const key of Object.keys(first)) {
      assert.doesNotMatch(key, /Man\d|Lady\d|player/i, `${key} must not be in the public feed`);
    }
    assert.doesNotMatch(res.text, /"(homeMan1|awayLady2|hometeamid|homeClubId)"/);
  });

  test('a past season by name, as a segment or a query', async () => {
    stub();
    for (const url of ['/fixtures/club-Hyde/season-20232024', '/fixtures/20232024/club-Hyde', '/fixtures/club-Hyde?season=20232024']) {
      calls = [];
      const res = await request(app).get(url);
      assert.strictEqual(res.status, 200, url);
      assert.deepStrictEqual(calls, [{ season: '20232024', club: 'Hyde' }], url);
    }
  });

  test('a season we hold no data for is a 404, never the current season', async () => {
    stub();
    for (const url of ['/fixtures/club-Hyde/season-20152016', '/fixtures/club-Hyde/season-null', '/fixtures/club-Hyde?season=x']) {
      const res = await request(app).get(url);
      assert.strictEqual(res.status, 404, url);
      assert.match(res.headers['content-type'], /json/);
    }
    assert.strictEqual(calls.length, 0);
  });

  test('an unknown segment is a 404', async () => {
    stub();
    const res = await request(app).get('/fixtures/bogus');
    assert.strictEqual(res.status, 404);
    assert.strictEqual(calls.length, 0);
  });

  test('division and team filters', async () => {
    stub();
    let res = await request(app).get('/fixtures/Division-2/club-Hyde');
    assert.deepStrictEqual(res.body.map((r) => r.id), [9002]);
    res = await request(app).get('/fixtures/team-Hyde%20A');
    assert.deepStrictEqual(calls.at(-1), { season: '20242025', team: 'Hyde A' });
    res = await request(app).get('/fixtures/All');
    assert.strictEqual(res.body.length, 2);
  });

  test('bare /fixtures still goes to the results page', async () => {
    const res = await request(app).get('/fixtures?club=Hyde');
    assert.strictEqual(res.status, 301);
    assert.strictEqual(res.headers.location, '/results/All?club=Hyde');
  });
});
