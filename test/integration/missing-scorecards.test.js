// GET /tasks/missing-scorecards — the daily email to the results secretary.
//
// It sends mail and is reachable without a session, which is the shape of the deleted
// GET /mailjet mail bomb. So the gate is pinned by what reached Mailjet, not just by status.

const { describe, it, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app, setModel, clearModels } = require('../helpers/app');
const mailer = require('../../utils/mailer');
const seasonModel = require('../../models/season');

// The result-post queue rides on this email (models/socialResultPost.js). Empty unless a
// test says otherwise, so nothing here reaches the database.
beforeEach(() => {
  setModel('SocialResultPost', 'needingAttention', async () => []);
  setModel('LewisHandicap', 'unsetSoon', async () => []);
});
afterEach(() => { clearModels(); mock.restoreAll(); });

function withEnv(vars, fn) {
  return async () => {
    const saved = {};
    for (const [k, v] of Object.entries(vars)) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    try { await fn(); } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  };
}

function captureMail() {
  const sent = [];
  mock.method(mailer.client, 'post', () => ({
    request: (payload) => { sent.push(payload.Messages[0]); return Promise.resolve({ body: {} }); },
  }));
  return sent;
}

const ROW = { id: 6054, dateLabel: 'Wed 30 Sep 2026', homeTeam: 'Manchester Edgeley A', awayTeam: 'GHAP B' };
const TOKEN = 'the-real-token';

describe('GET /tasks/missing-scorecards', () => {
  it('404s, and sends nothing, without the token', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    let queried = 0;
    setModel('Fixture', 'getCardsDueToday', async () => { queried++; return [ROW]; });
    for (const url of ['/tasks/missing-scorecards', '/tasks/missing-scorecards?t=guess']) {
      const res = await request(app).get(url);
      assert.strictEqual(res.status, 404, url);
      assert.strictEqual(res.headers.location, undefined, 'a refusal must never be a redirect');
    }
    assert.strictEqual(sent.length, 0);
    assert.strictEqual(queried, 0);
  }));

  it('an UNSET token closes the path rather than opening it',
    withEnv({ MISSING_SCORECARDS_TOKEN: undefined }, async () => {
      const sent = captureMail();
      setModel('Fixture', 'getCardsDueToday', async () => [ROW]);
      assert.strictEqual((await request(app).get('/tasks/missing-scorecards?t=')).status, 404);
      assert.strictEqual((await request(app).get('/tasks/missing-scorecards?t=undefined')).status, 404);
      assert.strictEqual(sent.length, 0);
    }));

  it('sends one email listing the fixtures, to the results mailbox by default',
    withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN, MISSING_SCORECARDS_TO: undefined }, async () => {
      const sent = captureMail();
      let askedFor;
      setModel('Fixture', 'getCardsDueToday', async (days) => { askedFor = days; return [ROW]; });
      const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(res.body, { sent: true, fixtures: 1, socialPosts: 0, rollover: null, handicaps: 0 });
      assert.strictEqual(askedFor, 6);
      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual(sent[0].To, [{ Email: mailer.RESULTS_MAILBOX }]);
      assert.strictEqual(sent[0].Subject, '1 missing scorecard');
      assert.match(sent[0].TextPart, /Wed 30 Sep 2026: Manchester Edgeley A v GHAP B/);
      assert.match(sent[0].HTMLPart, /Manchester Edgeley A v GHAP B/);
    }));

  it('MISSING_SCORECARDS_TO takes a comma-separated list',
    withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN, MISSING_SCORECARDS_TO: 'a@example.com, b@example.com' }, async () => {
      const sent = captureMail();
      setModel('Fixture', 'getCardsDueToday', async () => [ROW, ROW]);
      await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
      assert.deepStrictEqual(sent[0].To, [{ Email: 'a@example.com' }, { Email: 'b@example.com' }]);
      assert.strictEqual(sent[0].Subject, '2 missing scorecards');
    }));

  it('a day with nothing missing answers 200 and sends nothing', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => []);
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.sent, false);
    assert.strictEqual(sent.length, 0);
  }));

  it('reports result posts that did not reach Meta, and sends for them alone', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => []);
    setModel('SocialResultPost', 'needingAttention', async () => [
      { fixtureId: 7, homeTeam: 'Hyde A', awayTeam: 'Shell A', target: 'instagram', state: 'failed',
        problem: 'Meta refused the Instagram publish: nope' },
    ]);
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.deepStrictEqual(res.body, { sent: true, fixtures: 0, socialPosts: 1, rollover: null, handicaps: 0 });
    assert.strictEqual(sent[0].Subject, '1 result post to check');
    assert.match(sent[0].TextPart, /Hyde A v Shell A \(instagram\): Meta refused/);
    assert.match(sent[0].HTMLPart, /1 result post to check/);
    assert.doesNotMatch(sent[0].HTMLPart, /missing scorecard/, 'the empty half is left out');
  }));

  it('warns of a season rollover due, and sends for it alone', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => []);
    mock.method(seasonModel, 'rolloverDue', async () => ({ season: '20262027', overdue: false, startsOn: '2027-06-30' }));
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.strictEqual(res.body.sent, true);
    assert.match(res.body.rollover, /starts on 2027-06-30\. Archive 2026\/27/);
    assert.strictEqual(sent[0].Subject, 'season rollover');
    assert.match(sent[0].TextPart, /node tools\/season-archive\.js 20262027/);
    assert.match(sent[0].HTMLPart, /Season rollover/);
  }));

  it('says when last season was never archived, and a failed check costs only its section', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => []);
    const due = mock.method(seasonModel, 'rolloverDue', async () => ({ season: '20252026', overdue: true }));
    await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.match(sent[0].TextPart, /2025\/26 has no season history.*--late/s);
    due.mock.mockImplementation(async () => { throw new Error('relation does not exist'); });
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.strictEqual(res.body.sent, false);
  }));

  it('a broken queue read costs only its own section', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => [ROW]);
    setModel('SocialResultPost', 'needingAttention', async () => { throw new Error('relation does not exist'); });
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.deepStrictEqual(res.body, { sent: true, fixtures: 1, socialPosts: 0, rollover: null, handicaps: 0 });
    assert.strictEqual(sent[0].Subject, '1 missing scorecard');
  }));

  it('warns of a Lewis tie with no handicap in the next few days, and sends for it alone', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => []);
    let asked;
    setModel('LewisHandicap', 'unsetSoon', async (days) => {
      asked = days;
      return [{ dayLabel: 'Sun 3 Jan 2027', home: { name: 'Syddal Park A' }, away: { name: 'Hyde A' } }];
    });
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.strictEqual(asked, 3);
    assert.strictEqual(res.body.handicaps, 1);
    assert.strictEqual(sent[0].Subject, '1 Lewis handicap not set');
    assert.match(sent[0].TextPart, /Sun 3 Jan 2027: Syddal Park A v Hyde A/);
    assert.match(sent[0].HTMLPart, /\/lewis-shield\/handicaps/);
  }));

  it('a failed handicap check costs only its own section', withEnv({ MISSING_SCORECARDS_TOKEN: TOKEN }, async () => {
    const sent = captureMail();
    setModel('Fixture', 'getCardsDueToday', async () => [ROW]);
    setModel('LewisHandicap', 'unsetSoon', async () => { throw new Error('boom'); });
    const res = await request(app).get(`/tasks/missing-scorecards?t=${TOKEN}`);
    assert.strictEqual(res.body.handicaps, 0);
    assert.strictEqual(sent[0].Subject, '1 missing scorecard');
  }));
});
