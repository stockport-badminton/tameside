// /admin/clubs/:id — the club edit form. Until Dec 2026 its venue dropdown was always empty
// (Venue.getAll answered `result.insertId`), it had no club-night fields, and saving posted
// venue '' into an integer column.
const { describe, it, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app, clearModels } = require('../helpers/app');
const Club = require('../../models/club');
const Venue = require('../../models/venue');
const { _clubFieldsFromBody } = require('../../controllers/club_controller');

afterEach(() => { clearModels(); mock.restoreAll(); });

function asSuperadmin(fn) {
  return async () => {
    const saved = { DEV_MODE: process.env.DEV_MODE, DEV_ROLE: process.env.DEV_ROLE };
    process.env.DEV_MODE = 'true'; process.env.DEV_ROLE = 'superadmin';
    try { await fn(); } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  };
}

const EDGELEY = {
  id: '41', name: 'Manchester Edgeley', venue: 30, matchVenue: 30, clubNight: 'Sun',
  clubNightText: 'Thursday 8pm', clubNightCourts: 2,
  clubWebsite: 'https://www.manchesteredgeleybadmintonclub.org/', instagram: null,
};

describe('GET /admin/clubs/:id', () => {
  it('lists the venues, selects the club\'s, and shows the club-night fields', asSuperadmin(async () => {
    mock.method(Club, 'getById', (id, done) => done(null, [EDGELEY]));
    mock.method(Venue, 'getAll', done => done(null, [{ id: 29, name: 'Elsewhere' }, { id: 30, name: 'Edgeley Park' }]));
    const res = await request(app).get('/admin/clubs/41');
    assert.strictEqual(res.status, 200);
    assert.match(res.text, /<select[^>]*id="venue"[\s\S]*?<option value="30" selected>Edgeley Park/);
    assert.match(res.text, /<select[^>]*id="matchVenue"[\s\S]*?<option value="30" selected>Edgeley Park/);
    assert.match(res.text, /id="clubNightText"[^>]*value="Thursday 8pm"/);
    assert.match(res.text, /<option value="Sun" selected>Sun/);
    assert.match(res.text, /id="clubNightCourts"[^>]*value="2"/);
    assert.match(res.text, /id="clubWebsite"[^>]*value="https:\/\/www.manchesteredgeleybadmintonclub.org\/"/);
  }));
});

describe('POST /admin/clubs/:id', () => {
  it('writes the form\'s fields, blanks as null', asSuperadmin(async () => {
    let wrote;
    mock.method(Club, 'updateFull', async (fields, id) => { wrote = { fields, id }; });
    const res = await request(app).post('/admin/clubs/41').type('form').send({
      name: ' Manchester Edgeley ', venue: '30', matchVenue: '', clubNight: 'Thu',
      clubNightText: 'Thursday 8pm', clubNightCourts: '2', clubWebsite: '', instagram: ' ',
      matchSec: '7', contactUs: 'x@example.com',
    });
    assert.strictEqual(res.status, 302);
    assert.strictEqual(wrote.id, '41');
    assert.deepStrictEqual(wrote.fields, {
      name: 'Manchester Edgeley', venue: 30, matchVenue: null, clubNight: 'Thu',
      clubNightText: 'Thursday 8pm', clubNightCourts: 2, clubWebsite: null,
      facebook: null, instagram: null, twitter: null,
    });
  }));

  it('refuses a blank name', asSuperadmin(async () => {
    const spy = mock.method(Club, 'updateFull', async () => {});
    const res = await request(app).post('/admin/clubs/41').type('form').send({ name: ' ' });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(spy.mock.callCount(), 0);
  }));
});

describe('clubFieldsFromBody', () => {
  it('drops junk numbers rather than writing them', () => {
    const f = _clubFieldsFromBody({ name: 'X', venue: '3; drop', clubNightCourts: '-1' });
    assert.strictEqual(f.venue, null);
    assert.strictEqual(f.clubNightCourts, null);
  });
  it('Club.updateFull writes only ADMIN_FIELDS', () => {
    assert.deepStrictEqual([...Club.ADMIN_FIELDS].sort(), Object.keys(_clubFieldsFromBody({ name: 'X' })).sort());
  });
});
