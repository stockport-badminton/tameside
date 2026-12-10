// utils/lewisBracket.js: matching the Lewis Shield draw to the fixture list. Pure, no DB.
// The bracket and fixtures are this season's real shape (Dec 2026): two prelims, j-values
// "1,9", each candidate fixture flagged by the generator.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const LB = require('../utils/lewisBracket');

const X = LB.PLACEHOLDER;
const P = 2;
const J = [1, 9];

// Team ids: prelim 1 Syddal (61) v Hyde A (55) feeds slot 3 away, against GHAP A (22).
// Slot 4 College Green A (12) v Shell A (6). Slot 11 (QF) is winner 3 v winner 4.
function bracket(overrides = {}) {
  const rows = [
    { drawPos: 1, homeTeam: 61, awayTeam: 55 },
    { drawPos: 2, homeTeam: 26, awayTeam: 29 },
    { drawPos: 3, homeTeam: 22, awayTeam: X },
    { drawPos: 4, homeTeam: 12, awayTeam: 6 },
    { drawPos: 5, homeTeam: 4, awayTeam: 34 },
    { drawPos: 6, homeTeam: 56, awayTeam: 5 },
    { drawPos: 7, homeTeam: 59, awayTeam: X },
    { drawPos: 8, homeTeam: 32, awayTeam: 62 },
    { drawPos: 9, homeTeam: 41, awayTeam: 23 },
    { drawPos: 10, homeTeam: 53, awayTeam: 57 },
    ...[11, 12, 13, 14, 15, 16, 17].map(d => ({ drawPos: d, homeTeam: X, awayTeam: X })),
  ];
  return rows.map(r => ({ homeScore: null, awayScore: null, winningTeam: null, ...r, ...(overrides[r.drawPos] || {}) }));
}

const fx = (id, round, homeTeam, awayTeam, date) => ({ id, round, homeTeam, awayTeam, date: date || '2027-01-10' });
const FIXTURES = [
  fx(6028, 1, 61, 55, '2027-01-03'),
  fx(6108, 2, 22, 55, '2027-01-12'),
  fx(6034, 2, 22, 61, '2027-01-19'),
  fx(6032, 2, 12, 6, '2027-01-07'),
  // QF slot 11: three possible home sides x two away sides. The generator picks the home
  // side, so a prelim winner is often at home: matching ignores orientation.
  fx(6163, 3, 61, 12, '2027-02-28'),
  fx(6166, 3, 55, 6, '2027-03-03'),
  fx(6167, 3, 55, 12, '2027-03-17'),
  fx(6168, 3, 61, 6, '2027-03-21'),
  fx(6170, 3, 22, 12, '2027-04-06'),
  fx(6171, 3, 22, 6, '2027-04-13'),
  // A league-shaped pairing in the wrong round is never a candidate.
  fx(9999, 2, 61, 12),
];

const run = (b, fixtures = FIXTURES) => LB.analyse({ bracket: b, prelimCount: P, jValues: J, fixtures });
const ids = slot => slot.candidates.map(f => f.id);

describe('lewisBracket.roundOf', () => {
  it('numbers rounds as fixture.lewis_round does', () => {
    assert.deepStrictEqual([1, 2, 3, 10, 11, 14, 15, 16, 17].map(d => LB.roundOf(d, P)), [1, 1, 2, 2, 3, 3, 4, 4, 5]);
  });
});

describe('lewisBracket.analyse', () => {
  it('a slot with both teams known is decided, with its one fixture', () => {
    const { slots } = run(bracket());
    assert.strictEqual(slots.get(4).decided, true);
    assert.deepStrictEqual(ids(slots.get(4)), [6032]);
    assert.deepStrictEqual(ids(slots.get(1)), [6028]);
  });

  it('a slot fed by an unplayed prelim lists both possible fixtures, by date', () => {
    const s = run(bracket()).slots.get(3);
    assert.strictEqual(s.decided, false);
    assert.deepStrictEqual(ids(s), [6108, 6034]);
  });

  it('a quarter-final before round 1 lists every pairing, whichever side is at home', () => {
    const s = run(bracket()).slots.get(11);
    assert.deepStrictEqual(s.home.sort(), [22, 55, 61]);
    assert.deepStrictEqual(ids(s), [6163, 6166, 6167, 6168, 6170, 6171]);
  });

  it('with no results, every flagged fixture of the right round is possible', () => {
    const { possible } = run(bracket());
    for (const f of FIXTURES) assert.strictEqual(possible.has(f.id), f.id !== 9999, `fixture ${f.id}`);
  });

  it("a prelim result rules out the loser's later ties", () => {
    // Hyde A beat Syddal; saveLewisResult has moved Hyde A into slot 3.
    const { slots, possible } = run(bracket({ 1: { homeScore: 5, awayScore: 13, winningTeam: 55 }, 3: { awayTeam: 55 } }));
    assert.strictEqual(slots.get(3).decided, true);
    assert.deepStrictEqual(ids(slots.get(3)), [6108]);
    for (const id of [6034, 6163, 6168]) assert.ok(!possible.has(id), `${id} should be impossible`);
    for (const id of [6108, 6166, 6167, 6170, 6171]) assert.ok(possible.has(id), `${id} should be possible`);
  });

  it('a winner recorded only by scores still counts', () => {
    const { possible } = run(bracket({ 4: { homeScore: 13, awayScore: 5 } }));
    for (const id of [6166, 6168, 6171]) assert.ok(!possible.has(id), `${id}: Shell A are out`);
    assert.ok(possible.has(6163));
  });

  it('a played slot keeps its own fixture', () => {
    const { slots, possible } = run(bracket({ 4: { homeScore: 13, awayScore: 5, winningTeam: 12 } }));
    assert.strictEqual(slots.get(4).played, true);
    assert.ok(possible.has(6032));
  });

  it('the semi-finals and final have no candidates', () => {
    const { slots } = run(bracket());
    for (const d of [15, 16, 17]) assert.deepStrictEqual(ids(slots.get(d)), []);
  });
});

describe('Team.lewisAdvanceTarget is the util', () => {
  it('re-exports the same function', () => {
    process.env.PGPASSWORD = process.env.PGPASSWORD || 'test-placeholder';
    assert.strictEqual(require('../models/teams').lewisAdvanceTarget, LB.advanceTarget);
  });
});
