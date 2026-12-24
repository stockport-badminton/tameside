// static/js/player-not-chosen.js: a line-up list opened empty and left empty sends
// scorecard_player_not_chosen. The rule only; test/e2e/player-not-chosen.spec.js drives
// it in the wizard.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { createTracker, playerCount } = require('../static/js/player-not-chosen');

const select = (id, value = '', values = ['', '11', '12', '13', '0']) =>
  ({ id, value, options: values.map((v) => ({ value: v })) });

function setup() {
  const sent = [];
  let clock = 0;
  const t = createTracker((name, props, opts) => sent.push({ name, props, opts }),
    () => clock, (side) => (side === 'home' ? '5' : '34'));
  return { t, sent, tick: (ms) => { clock += ms; } };
}

describe('scorecard_player_not_chosen', () => {
  it('opened empty and left empty: sent, with slot, side, step, team, players, time', () => {
    const { t, sent, tick } = setup();
    const s = select('awayMan3');
    t.open(s); tick(4200); t.close(s);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].name, 'scorecard_player_not_chosen');
    assert.deepStrictEqual(sent[0].props, {
      slot: 'awayMan3', side: 'away', step: 3, team: '34', players: 3, opens: 1, seconds: 4, attempt: 1,
    });
    assert.strictEqual(sent[0].opts, undefined);
  });

  it('a home slot is step 2 and the home team', () => {
    const { t, sent } = setup();
    const s = select('homeLady1');
    t.open(s); t.close(s);
    assert.strictEqual(sent[0].props.step, 2);
    assert.strictEqual(sent[0].props.team, '5');
  });

  it('a player chosen: nothing sent', () => {
    const { t, sent } = setup();
    const s = select('awayMan3');
    t.open(s); s.value = '12'; t.change(s); t.close(s);
    assert.strictEqual(sent.length, 0);
  });

  it('No Player chosen counts as a choice', () => {
    const { t, sent } = setup();
    const s = select('awayMan3');
    t.open(s); s.value = '0'; t.change(s); t.close(s);
    assert.strictEqual(sent.length, 0);
  });

  it('re-opening a list that already holds a player: nothing sent', () => {
    const { t, sent } = setup();
    const s = select('awayMan1', '11');
    t.open(s); t.close(s);
    assert.strictEqual(sent.length, 0);
  });

  it('focus lost without the list being opened (tabbing past): nothing sent', () => {
    const { t, sent } = setup();
    t.close(select('awayMan3'));
    assert.strictEqual(sent.length, 0);
  });

  it('opened several times before leaving: one event, opens counted', () => {
    const { t, sent } = setup();
    const s = select('awayMan4');
    t.open(s); t.open(s); t.open(s); t.close(s);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].props.opens, 3);
  });

  it('gave up on the same slot twice: attempt counts up', () => {
    const { t, sent } = setup();
    const s = select('awayLady1');
    t.open(s); t.close(s);
    t.open(s); t.close(s);
    assert.deepStrictEqual(sent.map((e) => e.props.attempt), [1, 2]);
  });

  it('another list opened with no focus change in between: the first is sent', () => {
    const { t, sent } = setup();
    const a = select('awayMan3');
    const b = select('awayMan4');
    t.open(a); t.open(b); t.close(b);
    assert.deepStrictEqual(sent.map((e) => e.props.slot), ['awayMan3', 'awayMan4']);
  });

  it('page left while a list is open and empty: sent as leaving', () => {
    const { t, sent } = setup();
    t.open(select('awayMan3')); t.leave();
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0].opts, { leaving: true });
  });

  it('page left with nothing open: nothing sent', () => {
    const { t, sent } = setup();
    t.leave();
    assert.strictEqual(sent.length, 0);
  });

  it('only the twelve line-up slots: an event step select is ignored', () => {
    const { t, sent } = setup();
    const s = select('SecondMensawayMan3');
    t.open(s); t.close(s);
    assert.strictEqual(sent.length, 0);
  });

  it('playerCount leaves out the placeholder and No Player', () => {
    assert.strictEqual(playerCount(select('awayMan1', '', ['', '0', '7', '8'])), 2);
  });
});
