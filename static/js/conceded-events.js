// Conceded events in the scorecard wizard: a side with "No Player" (id 0) in an event
// gave that event away, so both its games are 21-0 to the other side.
//
// Measured over 6,156 league games, Sep 2024 - Dec 2026: every game with a No Player on
// exactly one side was 21-0 to the other side, 40 of 40. It is also what Vision reads
// worst: a handwritten 0 goes missing or comes back as a letter, and the line was split
// as 2-1 (row 2369, 2 Dec 2026, six 0-21 games from one missing lady).
//
// What it does, on each event step (4-12), on arrival and whenever a player changes:
//
//  - No Player on ONE side only: fill each game 21-0 to the other side, but only a game
//    that is empty or invalid (the OCR's 2-1 is invalid). A valid score is left alone and
//    the note asks the captain to check the card. Some captains record a conceded event
//    as No Player on BOTH sides; that says nothing about who conceded, so it does nothing.
//  - Never a box the captain has typed in, nor one the server re-rendered after a failed
//    submit (both are the captain's): a game with either box like that is left alone.
//  - Changing the player back undoes the fill: each box returns to what it held before,
//    as long as it still holds what was filled.
//
// The rule is pure (concededBy / planGame) and unit-tested in Node,
// test/conceded-events.test.js; the wiring is covered by test/e2e/conceded-events.spec.js.
(function (root) {
  var NO_PLAYER = '0';

  // 'home' | 'away' | null, from the event's two home and two away player values.
  function concededBy(homeValues, awayValues) {
    var isNone = function (v) { return String(v) === NO_PLAYER; };
    var home = homeValues.some(isNone);
    var away = awayValues.some(isNone);
    if (home === away) return null;
    return home ? 'home' : 'away';
  }

  // Mirrors utils/scorecardValidation.js's isValidGameScore, except that an empty box is
  // not a 0. (The wizard's own check reads '' as 0, so a lone 21 passes it.)
  function isValidGame(home, away) {
    if (home === '' || away === '' || home == null || away == null) return false;
    var h = Number(home);
    var a = Number(away);
    var inRange = function (n) { return Number.isInteger(n) && n >= 0 && n <= 30; };
    return inRange(h) && inRange(a) && (h >= 21 || a >= 21) && (Math.abs(h - a) >= 2 || h === 30 || a === 30);
  }

  function target(side) {
    return side === 'home' ? { home: '0', away: '21' } : { home: '21', away: '0' };
  }

  // What to do with one game. game: { home, away, ownHome, ownAway } (values as strings;
  // own* = the captain's). Returns 'fill' (set target(side)), 'clash' (a valid score that
  // isn't 21-0 to the right side), or 'leave'.
  function planGame(side, game) {
    if (!side) return 'leave';
    var t = target(side);
    if (game.home === t.home && game.away === t.away) return 'leave';
    if (game.ownHome || game.ownAway) return isValidGame(game.home, game.away) ? 'clash' : 'leave';
    return isValidGame(game.home, game.away) ? 'clash' : 'fill';
  }

  /* ---- the page ---- */

  function stepParts(step) {
    var body = document.querySelector('#signupModal .modal-body.step-' + step);
    if (!body) return null;
    var selects = body.querySelectorAll('.sc-field > select.playerInput');
    var games = Array.prototype.map.call(body.querySelectorAll('.sc-field.col-6'), function (g) {
      return { home: g.querySelector('.scoreInput.home'), away: g.querySelector('.scoreInput.away') };
    }).filter(function (g) { return g.home && g.away; });
    if (selects.length < 4 || !games.length) return null;
    return {
      body: body,
      home: [selects[0].value, selects[1].value],
      away: [selects[2].value, selects[3].value],
      games: games,
    };
  }

  var own = function (input) { return input.dataset.captainTyped === '1'; };

  function setFilled(input, value) {
    if (input.dataset.concededFill == null) input.dataset.concededPrev = input.value;
    input.value = value;
    input.dataset.concededFill = value;
  }

  // Put back what a fill replaced, if the box still holds the fill.
  function undoFill(input) {
    if (input.dataset.concededFill == null) return false;
    var undone = input.value === input.dataset.concededFill;
    if (undone) input.value = input.dataset.concededPrev || '';
    delete input.dataset.concededFill;
    delete input.dataset.concededPrev;
    return undone;
  }

  function note(body, text) {
    var el = body.querySelector('.conceded-note');
    if (!text) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = 'conceded-note alert alert-info small py-2';
      el.setAttribute('role', 'status');
      body.insertBefore(el, body.firstChild);
    }
    el.textContent = text;
  }

  function applyStep(step) {
    var p = stepParts(step);
    if (!p) return null;
    var side = concededBy(p.home, p.away);
    var filled = 0;
    var clash = 0;
    p.games.forEach(function (g) {
      if (!side) { undoFill(g.home); undoFill(g.away); return; }
      var plan = planGame(side, { home: g.home.value, away: g.away.value, ownHome: own(g.home), ownAway: own(g.away) });
      if (plan === 'fill') {
        var t = target(side);
        setFilled(g.home, t.home);
        setFilled(g.away, t.away);
        g.home.classList.remove('is-invalid');
        g.away.classList.remove('is-invalid');
        filled++;
      } else if (plan === 'clash') clash++;
    });
    if (!side) { note(p.body, ''); return null; }
    var winner = side === 'home' ? 'away' : 'home';
    note(p.body, 'Conceded: No Player for the ' + side + ' side, so both games are 21-0 to the ' + winner + ' side.'
      + (clash ? ' A game here has a different score; check it against the card.' : ''));
    if (filled && typeof root.tblTrack === 'function') root.tblTrack('scorecard_conceded_filled', { step: step, side: side, filled: filled, clash: clash });
    return { side: side, filled: filled, clash: clash };
  }

  // Marks the captain's boxes: typed into, or rendered with a value by the server (the
  // re-render after a failed submit). The OCR fills set .value only, so they stay unmarked.
  function init() {
    var modal = document.getElementById('signupModal');
    if (!modal) return;
    modal.querySelectorAll('.scoreInput').forEach(function (i) {
      if (i.defaultValue !== '') i.dataset.captainTyped = '1';
    });
    modal.addEventListener('input', function (e) {
      if (e.target.classList && e.target.classList.contains('scoreInput')) e.target.dataset.captainTyped = '1';
    });
    modal.addEventListener('change', function (e) {
      var t = e.target;
      if (!t.classList || !t.classList.contains('playerInput')) return;
      var body = t.closest('.modal-body');
      var m = body && /(?:^|\s)step-(\d+)(?:\s|$)/.exec(body.className);
      if (m && +m[1] >= 4 && +m[1] <= 12) applyStep(+m[1]);
    });
  }

  var api = { concededBy: concededBy, planGame: planGame, isValidGame: isValidGame, applyStep: applyStep, init: init };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ConcededEvents = api;
})(typeof window !== 'undefined' ? window : this);
