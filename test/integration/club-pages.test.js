// /clubs/:slug — a club's own page (Dec 2026, from Stockport's club_public_page), and the
// places that link to it: /info/clubs and the contact form's ?club= preselect.
//
// What is being protected: an unknown club is a 404 not a 200; the page names no player;
// its title, canonical and SportsClub markup all say the same URL; and the cross-link to
// Stockport appears for a club in both leagues and only for one.

const { describe, test, afterEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app, setModel, clearModels } = require('../helpers/app');

const SITE = 'https://tameside-badminton.co.uk';

afterEach(() => clearModels());

const CLUBS = [
  { id: 47, name: 'Hyde', clubNight: 'Wed', clubNightText: 'Wednesday 8pm', clubNightCourts: 3,
    clubWebsite: 'https://www.hydebadminton.co.uk/', venueName: 'Astley Sports College',
    venueAddress: 'Astley Sports College, Yew Tree Lane, Dukinfield, SK16 5BL', gMapUrl: 'https://maps.example/h',
    Lat: 53.4696, Lng: -2.0712 },
  { id: 40, name: 'Shell', clubNight: 'Wed', clubNightText: 'Wednesday 8pm', clubWebsite: 'http://www.shellbadminton.co.uk/',
    venueName: 'Cheadle Hulme Recreation Centre', venueAddress: 'Woods Ln, Cheadle Hulme, Cheadle SK8 7JY' },
];

function stub({ fixtures = [] } = {}) {
  setModel('Club', 'getPublicClubs', async () => CLUBS);
  setModel('Club', 'getTeamsForClub', async (id) => (id === 47
    ? [{ id: 1, name: 'Hyde A', matchDay: 'Wednesday 8pm', divisionName: 'Division 1', venueName: 'Astley Sports College' }]
    : [{ id: 2, name: 'Shell A', matchDay: 'Wednesday', divisionName: 'Division 1' }]));
  setModel('Fixture', 'getForClub', async () => fixtures);
}

function jsonLdBlocks(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
}

describe('GET /clubs/:slug', () => {
  test('renders the club, with title, canonical and markup all naming the same page', async () => {
    stub();
    const res = await request(app).get('/clubs/hyde').expect(200);
    assert.ok(res.text.includes('<title>Hyde Badminton Club, Dukinfield | Tameside Badminton League</title>'));
    assert.ok(res.text.includes(`<link rel="canonical" href="${SITE}/clubs/hyde">`));
    assert.ok(res.text.includes('Wednesday 8pm'));
    assert.ok(res.text.includes('href="/tables/Division-1"'), 'teams link their division table');
    assert.ok(res.text.includes('href="/contact-us?club=47"'));

    const blocks = jsonLdBlocks(res.text);
    const club = blocks.find((b) => b['@type'] === 'SportsClub');
    const crumbs = blocks.find((b) => b['@type'] === 'BreadcrumbList');
    assert.strictEqual(club.url, `${SITE}/clubs/hyde`);
    assert.strictEqual(crumbs.itemListElement[2].item, `${SITE}/clubs/hyde`);
  });

  test('links to the club\'s Stockport page only when it plays in both leagues', async () => {
    stub();
    const shell = await request(app).get('/clubs/shell').expect(200);
    assert.ok(shell.text.includes('href="https://www.stockport-badminton.co.uk/clubs/shell"'));
    const hyde = await request(app).get('/clubs/hyde').expect(200);
    assert.ok(!hyde.text.includes('stockport-badminton.co.uk'));
  });

  test('lists results newest first and fixtures soonest first, each linking its event page', async () => {
    const day = (n) => new Date(Date.now() + n * 86400000);
    stub({ fixtures: [
      { id: 1, date: day(-20), status: 'complete', homeScore: 13, awayScore: 5, homeTeam: 'Hyde A', awayTeam: 'Mellor A' },
      { id: 2, date: day(-10), status: 'conceded', homeScore: 0, awayScore: 18, homeTeam: 'Manor A', awayTeam: 'Hyde B' },
      { id: 3, date: day(10), status: 'outstanding', homeScore: null, awayScore: null, homeTeam: 'Hyde A', awayTeam: 'Shell A' },
      { id: 4, date: day(-3), status: 'outstanding', homeScore: null, awayScore: null, homeTeam: 'Hyde C', awayTeam: 'Disley A' },
    ] });
    const res = await request(app).get('/clubs/hyde').expect(200);
    const recent = res.text.slice(res.text.indexOf('Recent results'));
    assert.ok(recent.indexOf('/event/2/') < recent.indexOf('/event/1/'), 'newest result first');
    assert.ok(res.text.includes('13–5') && res.text.includes('0–18'));
    const next = res.text.slice(res.text.indexOf('Next fixtures'), res.text.indexOf('Recent results'));
    assert.ok(next.includes('/event/3/'));
    assert.ok(!next.includes('/event/4/'), 'an unplayed fixture in the past is not "next"');
  });

  test('an unknown club, or the No Club placeholder, is a 404', async () => {
    stub();
    const res = await request(app).get('/clubs/nobody');
    assert.strictEqual(res.status, 404);
    assert.strictEqual(res.headers['cache-control'], 'private, no-store');
    assert.strictEqual((await request(app).get('/clubs/no-club')).status, 404);
  });
});

describe('GET /info/clubs links each club to its page', () => {
  test('the name goes to /clubs/<slug>, and the markup names that page, not the website', async () => {
    setModel('Club', 'clubDetail', (done) => done(null, [{
      clubId: 53, name: 'G.H.A.P', clubvenue: 'Old Trafford Sports Barn', clubgmap: 'https://maps.example/g',
      clubaddress: 'Old Trafford Sports Barn, Carver Street, Manchester, M16 9PQ', clubNightText: 'Wednesday 6pm',
      clubNight: 'Wed', Lat: 53.4603, Lng: -2.27558, clubWebsite: 'http://www.ghap-badminton.com/',
      teamname: 'GHAP A', teammatchvenue: 'Old Trafford Sports Barn', teamgmap: 'x', teamaddress: 'y', matchDay: 'Wednesday',
    }]));
    setModel('Venue', 'getVenueClubs', (done) => done(null, []));
    const res = await request(app).get('/info/clubs').expect(200);
    assert.ok(res.text.includes('<a href="/clubs/ghap">G.H.A.P</a>'));
    const [club] = jsonLdBlocks(res.text).filter((b) => b['@type'] === 'SportsClub');
    assert.strictEqual(club.url, `${SITE}/clubs/ghap`);
    assert.ok(!/Cheshire/.test(res.text), 'the hardcoded county is gone');
  });
});

describe('GET /contact-us?club=', () => {
  test('preselects a club that is in the list, and ignores anything else', async () => {
    setModel('Club', 'getAll', (done) => done(null, [{ id: 47, name: 'Hyde' }, { id: 40, name: 'Shell' }]));
    const pre = await request(app).get('/contact-us?club=40').expect(200);
    assert.ok(pre.text.includes('<option value="40" selected>Shell</option>'));
    assert.ok(pre.text.includes('<option value="Clubs" selected>'));
    const junk = await request(app).get('/contact-us?club=999').expect(200);
    assert.ok(!/<option value="\d+" selected>/.test(junk.text));
  });
});
