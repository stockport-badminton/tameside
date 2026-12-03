// static/js/conceded-events.js: an event with No Player (0) on one side is 21-0 to the
// other side. The rule only; test/e2e/conceded-events.spec.js drives it in the wizard.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { concededBy, planGame, isValidGame } = require('../static/js/conceded-events');

const game = (home, away, own = {}) => ({ home, away, ownHome: !!own.home, ownAway: !!own.away });

describe('concededBy', () => {
  it('No Player on the home side only -> home', () => assert.strictEqual(concededBy(['12', '0'], ['5', '6']), 'home'));
  it('No Player on the away side only -> away', () => assert.strictEqual(concededBy(['12', '7'], ['0', '0']), 'away'));
  it('accepts numbers as well as strings', () => assert.strictEqual(concededBy([12, 0], [5, 6]), 'home'));
  it('nobody missing -> null', () => assert.strictEqual(concededBy(['12', '7'], ['5', '6']), null));
  // Captains record some conceded events as No Player on both sides: no direction in that.
  it('No Player on both sides -> null', () => assert.strictEqual(concededBy(['0', '0'], ['0', '0']), null));
  it('the empty placeholder is not No Player', () => assert.strictEqual(concededBy(['', '7'], ['5', '6']), null));
});

describe('planGame', () => {
  it('fills an empty game', () => assert.strictEqual(planGame('home', game('', '')), 'fill'));
  it("fills over the OCR's invalid 2-1", () => assert.strictEqual(planGame('home', game('2', '1')), 'fill'));
  it('fills a half-read game (a lone 21)', () => assert.strictEqual(planGame('home', game('', '21')), 'fill'));
  it('leaves a game already 21-0 the right way', () => assert.strictEqual(planGame('away', game('21', '0')), 'leave'));
  it('never overwrites a valid score: a clash for the note', () =>
    assert.strictEqual(planGame('home', game('21', '15')), 'clash'));
  it('a valid score the wrong way round is a clash too', () =>
    assert.strictEqual(planGame('home', game('21', '0')), 'clash'));
  it("never touches a game the captain has typed in, even an invalid one", () => {
    assert.strictEqual(planGame('home', game('2', '', { home: true })), 'leave');
    assert.strictEqual(planGame('home', game('', '21', { away: true })), 'leave');
  });
  it('a valid score the captain typed is still reported as a clash', () =>
    assert.strictEqual(planGame('home', game('21', '19', { home: true, away: true })), 'clash'));
  it('no conceding side -> leave', () => assert.strictEqual(planGame(null, game('', '')), 'leave'));
});

describe('isValidGame', () => {
  it('an empty box is not a 0', () => assert.strictEqual(isValidGame('', '21'), false));
  it('21-0 is valid', () => assert.strictEqual(isValidGame('21', '0'), true));
  it('2-1 is not', () => assert.strictEqual(isValidGame('2', '1'), false));
  it('30-29 is valid', () => assert.strictEqual(isValidGame('30', '29'), true));
});
