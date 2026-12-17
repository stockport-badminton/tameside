// Unit tests for utils/scorecardExtraction.js against REAL cached Google
// Vision responses (test/fixtures/vision-*.json) — no API calls, no DB.
// Fixture 108: an upright card (GHAP B v GHAP A). Fixture 101: a 90°-rotated
// photo (Aerospace B v Mellor A). Run with: npm test
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { extractScorecard, splitScores, EVENT_NAMES, GAME_MAP } = require('../utils/scorecardExtraction');

const fixture = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `vision-${n}.json`)));

describe('splitScores (merged Vision tokens -> two game scores)', () => {
  it('splits a plain merged pair: "1621" -> 16-21', () => assert.deepStrictEqual(splitScores('1621'), [16, 21]));
  it('splits a 3-digit merge: "921" -> 9-21', () => assert.deepStrictEqual(splitScores('921'), [9, 21]));
  it('uses the scoring rules to disambiguate: "121" -> 1-21 (not 12-1)', () =>
    assert.deepStrictEqual(splitScores('121'), [1, 21]));
  it('handles separators: "11/21" -> 11-21', () => assert.deepStrictEqual(splitScores('11/21'), [11, 21]));
  it('accepts the 30-cap: "3029" -> 30-29', () => assert.deepStrictEqual(splitScores('3029'), [30, 29]));
  it('peels fused games-won digits: "92102" -> 9-21 (games 0,2 discarded)', () =>
    assert.deepStrictEqual(splitScores('92102'), [9, 21]));
  it('peels a single leaked games digit: "2182" -> 21-8', () =>
    assert.deepStrictEqual(splitScores('2182'), [21, 8]));
  it('too short to be a game: "2" -> null pair', () => assert.deepStrictEqual(splitScores('2'), [null, null]));
  it('empty/garbage -> null pair', () => assert.deepStrictEqual(splitScores(''), [null, null]));
  it('a lone "21" (partner unread) -> null pair, never 2-1', () =>
    assert.deepStrictEqual(splitScores('21'), [null, null]));
});

describe('extractScorecard — a 0 read as a letter', () => {
  // Vision reads a handwritten 0 as Latin O or Cyrillic О (U+041E); row 2369 (Dec 2026) lost
  // four 0-21 games to it, each read as 2-1. Fixture 108's Open A game 1 ("1621") rewritten.
  for (const [name, zero] of [['Cyrillic О', 'О'], ['Latin O', 'O']]) {
    it(`reads ${name} in a score line as 0`, () => {
      const v = fixture('108');
      const tok = v.textAnnotations.find((w) => w.description === '1621');
      tok.description = `${zero}21`;
      const d = extractScorecard(v);
      assert.strictEqual(d.games.Game1homeScore, 0);
      assert.strictEqual(d.games.Game1awayScore, 21);
    });
  }
  it('reads a lone letter-zero token beside its 21', () => {
    const v = fixture('108');
    const tok = v.textAnnotations.find((w) => w.description === '1621');
    const [a, b, c, e] = tok.boundingPoly.vertices;
    const mid = Math.round((a.x + b.x) / 2);
    tok.description = '21';
    tok.boundingPoly = { vertices: [{ x: mid + 4, y: a.y }, { x: b.x, y: b.y }, { x: c.x, y: c.y }, { x: mid + 4, y: e.y }] };
    v.textAnnotations.push({ description: 'О', boundingPoly: { vertices: [{ x: a.x, y: a.y }, { x: mid - 4, y: b.y }, { x: mid - 4, y: c.y }, { x: e.x, y: e.y }] } });
    const d = extractScorecard(v);
    assert.strictEqual(d.games.Game1homeScore, 0);
    assert.strictEqual(d.games.Game1awayScore, 21);
  });
});

describe('extractScorecard — an event-row label not read, or one too many', () => {
  // Events are assigned to rows in reading order, so one missing label used to shift every
  // later event onto the wrong row. Fixture 108 reads all nine; take them away one at a time.
  const isRowLabel = (w) => /^(Open|Ladies|Mixed|Men'?s)$/i.test(w.description);
  const rowLabels = (v) => v.textAnnotations.slice(1).filter(isRowLabel)
    .sort((a, b) => a.boundingPoly.vertices[0].y - b.boundingPoly.vertices[0].y);
  const whole = extractScorecard(fixture('108'));

  for (let k = 0; k < 9; k++) {
    it(`places ${EVENT_NAMES[k]}'s label where it is printed when it is not read`, () => {
      const v = fixture('108');
      const gone = rowLabels(v)[k];
      v.textAnnotations = v.textAnnotations.filter((w) => w !== gone);
      const d = extractScorecard(v);
      assert.deepStrictEqual(d.games, whole.games);
      assert.ok(d.warnings.includes('1 event-row label not read; placed where printed.'), d.warnings.join('; '));
    });
  }

  it('places two unread labels, first and last', () => {
    const v = fixture('108');
    const labels = rowLabels(v);
    v.textAnnotations = v.textAnnotations.filter((w) => w !== labels[0] && w !== labels[8]);
    assert.deepStrictEqual(extractScorecard(v).games, whole.games);
  });

  it('ignores a stray label between two rows', () => {
    // A "Mixed" in the events column half a row below Ladies, e.g. a handwritten note.
    const v = fixture('108');
    const ladies = rowLabels(v)[1];
    const dy = 40;
    v.textAnnotations.push({
      description: 'Mixed',
      boundingPoly: { vertices: ladies.boundingPoly.vertices.map((p) => ({ x: p.x, y: p.y + dy })) },
    });
    const d = extractScorecard(v);
    assert.deepStrictEqual(d.games, whole.games);
    assert.deepStrictEqual(d.warnings, []);
  });
});

describe('extractScorecard — fixture 108 (upright card)', () => {
  const d = extractScorecard(fixture('108'));

  it('detects the card as upright', () => assert.strictEqual(d.rotationDegrees, 0));
  it('extracts the metadata', () => {
    assert.strictEqual(d.meta.date, '9/9/24');
    assert.strictEqual(d.meta.division, '1');
    assert.strictEqual(d.meta.playedAt, 'MCA');
    assert.strictEqual(d.meta.homeTeam, 'GHAP B');
    assert.strictEqual(d.meta.awayTeam, 'GHAP A');
  });
  it('reads all 36 scores with no warnings', () => {
    assert.strictEqual(Object.values(d.games).filter((v) => v != null).length, 36);
    assert.deepStrictEqual(d.warnings, []);
  });
  it('derives the correct RESULT (2-16)', () => assert.deepStrictEqual(d.result, { home: 2, away: 16 }));
  it('names the 9 events in card order', () =>
    assert.deepStrictEqual(d.events.map((e) => e.event), EVENT_NAMES));
  it('reads specific games correctly (Open A 16-21, 9-21)', () => {
    assert.strictEqual(d.games.Game1homeScore, 16);
    assert.strictEqual(d.games.Game1awayScore, 21);
    assert.strictEqual(d.games.Game2homeScore, 9);
    assert.strictEqual(d.games.Game2awayScore, 21);
  });
  it('recovers the boundary-straddling fused row (Mixed A g2 = 9-21)', () => {
    assert.strictEqual(d.games.Game8homeScore, 9);
    assert.strictEqual(d.games.Game8awayScore, 21);
  });
  it('derives games won per event (Mixed C = 1-1)', () =>
    assert.deepStrictEqual(d.events[5].gamesWon, { home: 1, away: 1 }));
  it('extracts raw player name text for matching', () => {
    assert.match(d.events[0].home.playersRaw, /Blowran/i);
    assert.match(d.events[0].away.playersRaw, /OWEN/i);
  });
});

describe('extractScorecard — fixture 101 (90°-rotated photo)', () => {
  const d = extractScorecard(fixture('101'));

  it('detects and corrects the 90° rotation', () => assert.strictEqual(d.rotationDegrees, 90));
  it('extracts the metadata', () => {
    assert.strictEqual(d.meta.division, '2');
    assert.strictEqual(d.meta.playedAt, 'Aerospace B');
    assert.strictEqual(d.meta.homeTeam, 'Aerospace B');
    assert.match(d.meta.awayTeam, /Mella|Mellor/); // handwriting: roster match resolves the team
  });
  it('reads at least 30 of 36 scores and flags the unread rows', () => {
    const read = Object.values(d.games).filter((v) => v != null).length;
    assert.ok(read >= 30, `read ${read}/36`);
    assert.ok(d.warnings.length >= 1, 'expected warnings for unread rows');
  });
  it('recovers the leaked-games-digit row (Ladies g1 = 21-8)', () => {
    assert.strictEqual(d.games.Game3homeScore, 21);
    assert.strictEqual(d.games.Game3awayScore, 8);
  });
  it('reads specific rotated-card games (Open B 21-15, 13-21)', () => {
    assert.strictEqual(d.games.Game5homeScore, 21);
    assert.strictEqual(d.games.Game5awayScore, 15);
    assert.strictEqual(d.games.Game6homeScore, 13);
    assert.strictEqual(d.games.Game6awayScore, 21);
  });
});

describe('GAME_MAP', () => {
  it('maps 9 events onto games 1..18 exactly once', () => {
    const flat = GAME_MAP.flat();
    assert.deepStrictEqual([...flat].sort((a, b) => a - b), Array.from({ length: 18 }, (_, i) => i + 1));
  });
});

describe('divisionDigit (handwritten 1/2 with OCR lookalikes)', () => {
  const { divisionDigit } = require('../utils/scorecardExtraction');
  it('plain digits pass through', () => {
    assert.strictEqual(divisionDigit('1'), '1');
    assert.strictEqual(divisionDigit('2'), '2');
  });
  it('handwritten-1 lookalikes resolve to 1 (| I l / parens)', () => {
    for (const t of ['|', 'I', 'l', '/', '(', ')', '!']) assert.strictEqual(divisionDigit(t), '1', t);
  });
  it('handwritten-2 lookalikes resolve to 2 (z Z)', () => {
    assert.strictEqual(divisionDigit('z'), '2');
    assert.strictEqual(divisionDigit('Z'), '2');
  });
  it('merged label tokens resolve ("Div:1", ":2")', () => {
    assert.strictEqual(divisionDigit('Div:1'), '1');
    assert.strictEqual(divisionDigit(':2'), '2');
  });
  it('anything else is null (3, words, empty)', () => {
    assert.strictEqual(divisionDigit('3'), null);
    assert.strictEqual(divisionDigit('Division'), null);
    assert.strictEqual(divisionDigit(''), null);
  });
});

describe('parseCardDate (handwritten d/m/y -> yyyy-mm-dd)', () => {
  const { parseCardDate } = require('../utils/scorecardExtraction');
  it('parses 2-digit years: "9/9/24" -> 2024-09-09', () => assert.strictEqual(parseCardDate('9/9/24'), '2024-09-09'));
  it('parses 4-digit years and dashes: "17-12-2024"', () => assert.strictEqual(parseCardDate('17-12-2024'), '2024-12-17'));
  it('parses dots: "21.4.26"', () => assert.strictEqual(parseCardDate('21.4.26'), '2026-04-21'));
  it('rejects garbage and impossible dates', () => {
    assert.strictEqual(parseCardDate('H212182121'), null);
    assert.strictEqual(parseCardDate('32/13/24'), null);
    assert.strictEqual(parseCardDate(''), null);
  });
});

describe('extractScorecard — fixture hydeshell (current card revision)', () => {
  // This card revision prints "Men's A-D" instead of "Open A-D", and Vision
  // missed the tiny handwritten "v" between the team names entirely — the
  // header is split at the largest horizontal gap instead.
  const d = extractScorecard(fixture('hydeshell'));

  it('anchors all 9 event rows despite the Men\'s labels', () => {
    assert.strictEqual(d.events.length, 9);
  });
  it('reads the header teams without a "v" token', () => {
    assert.strictEqual(d.meta.homeTeam, 'HYDE A');
    assert.strictEqual(d.meta.awayTeam, 'SHELL A');
  });
  it('reads all 36 scores', () => {
    assert.strictEqual(Object.values(d.games).filter((v) => v != null).length, 36);
  });
  it('derives the correct RESULT (5-13)', () => assert.deepStrictEqual(d.result, { home: 5, away: 13 }));
  it('excludes the venue (also handwritten "HYDE") from the team names', () => {
    assert.doesNotMatch(d.meta.homeTeam + d.meta.awayTeam, /HYDE.*HYDE/);
  });
});

// Which failure a card that cannot be read is reported as. Built by deleting words from a
// real read (fixture 108) — the token list is all the extractor looks at. The rules were
// measured against the bucket on 3 Oct 2026: the four hand-drawn sheets, the blank
// template and the "Paints" read below are the real cases, and no card that read fine
// changed classification.
describe('extractScorecard — naming a card it cannot read', () => {
  const { isOcrFailure } = require('../utils/ocrFailure');
  const without = (re) => {
    const v = fixture('108');
    v.textAnnotations = [v.textAnnotations[0]].concat(v.textAnnotations.slice(1).filter((w) => !re.test(w.description)));
    return v;
  };
  const kindOf = (v) => {
    try { extractScorecard(v); return 'ok'; } catch (e) { assert.ok(isOcrFailure(e), e.stack); return e.kind; }
  };

  it('a printed card whose layout was missed is not-a-card (a better photo may help)', () =>
    assert.strictEqual(kindOf(without(/^Events$/i)), 'not-a-card'));

  it('a sheet with none of the printed words is hand-drawn (a better photo will not)', () =>
    assert.strictEqual(kindOf(without(/^(Events|played|register|captain.*|players)$/i)), 'hand-drawn'));

  it('the printed card with no scores on it is blank-card', () =>
    assert.strictEqual(kindOf(without(/\d/)), 'blank-card'));

  it('reads "Paints" as the Points header (row 1979, small in frame)', () => {
    const v = fixture('108');
    for (const w of v.textAnnotations.slice(1)) if (/^Points$/i.test(w.description)) w.description = 'Paints';
    assert.strictEqual(kindOf(v), 'ok');
  });
});

// The year is what Vision gets wrong; day and month it reads well. Oct 2026 corpus:
// right 178 -> 193 of 271 dated cards.
describe('cardDateNear (year from the day and month, as of filing)', () => {
  const { cardDateNear } = require('../utils/scorecardExtraction');
  const on = (iso) => Date.parse(iso + 'T12:00:00Z');
  it('agrees with a correctly written date', () =>
    assert.strictEqual(cardDateNear('27/10/25', on('2025-10-29')), '2025-10-27'));
  it('overrules a misread year ("29" for 24)', () =>
    assert.strictEqual(cardDateNear('26/11/29', on('2024-11-28')), '2024-11-26'));
  it('reads a date with no year at all', () =>
    assert.strictEqual(cardDateNear('27/10', on('2025-10-29')), '2025-10-27'));
  it('crosses New Year: a December match filed in January', () =>
    assert.strictEqual(cardDateNear('15/12/25', on('2026-01-06')), '2025-12-15'));
  it('allows a few days ahead (a match brought forward), not weeks', () => {
    assert.strictEqual(cardDateNear('8/11/25', on('2025-11-01')), '2025-11-08');
    assert.strictEqual(cardDateNear('30/11/25', on('2025-11-01')), null);
  });
  it('rejects impossible dates and garbage', () => {
    assert.strictEqual(cardDateNear('31/2/26', on('2026-03-01')), null);
    assert.strictEqual(cardDateNear('32/13/24', on('2024-11-28')), null);
    assert.strictEqual(cardDateNear('', on('2024-11-28')), null);
  });
});

// The written date stands only if it could be this fixture's (league-site 1796ff6). The
// three wrong-month cases are real cards from the OCR accuracy run, Nov 2026: each was
// read as a date the captain never wrote, and the fixture's date was right.
describe('chooseCardDate (the written date has to be plausible for the fixture)', () => {
  const { chooseCardDate } = require('../utils/scorecardExtraction');

  it('keeps a written date on or after the fixture, up to today (played late)', () => {
    assert.strictEqual(chooseCardDate('2026-11-20', '2026-11-12', '2026-11-26'), '2026-11-20');
    assert.strictEqual(chooseCardDate('2026-11-12', '2026-11-12', '2026-11-26'), '2026-11-12');
  });

  it('keeps a written date up to 14 days before the fixture (played early)', () => {
    assert.strictEqual(chooseCardDate('2026-10-29', '2026-11-12', '2026-11-26'), '2026-10-29');
    assert.strictEqual(chooseCardDate('2026-10-28', '2026-11-12', '2026-11-26'), '2026-11-12');
  });

  it('overrules a misread month with the fixture date', () => {
    assert.strictEqual(chooseCardDate('2024-08-25', '2024-09-25', '2024-10-01'), '2024-09-25'); // "25/08/247"
    assert.strictEqual(chooseCardDate('2024-07-04', '2024-11-14', '2024-11-20'), '2024-11-14'); // "4/07/11/24"
    assert.strictEqual(chooseCardDate('2025-07-02', '2025-09-02', '2025-09-03'), '2025-09-02'); // "02/07/25"
  });

  it('never returns a future date', () => {
    assert.strictEqual(chooseCardDate('2026-12-01', '2026-11-25', '2026-11-26'), '2026-11-25');
    assert.strictEqual(chooseCardDate('2026-12-01', null, '2026-11-26'), null);
  });

  it('falls back to the fixture with nothing written, and to null with neither', () => {
    assert.strictEqual(chooseCardDate(null, '2026-11-25', '2026-11-26'), '2026-11-25');
    assert.strictEqual(chooseCardDate(null, null, '2026-11-26'), null);
    assert.strictEqual(chooseCardDate('2026-11-01', null, '2026-11-26'), '2026-11-01');
  });

  it('crosses a month and a year boundary when counting back 14 days', () => {
    assert.strictEqual(chooseCardDate('2025-12-20', '2026-01-02', '2026-01-05'), '2025-12-20');
    assert.strictEqual(chooseCardDate('2025-12-18', '2026-01-02', '2026-01-05'), '2026-01-02');
  });
});
