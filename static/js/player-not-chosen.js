// A player list opened and left without a choice, in the scorecard wizard's line-up steps
// (2 and 3): sends `scorecard_player_not_chosen` to PostHog.
//
// Why: on 21 Dec 2026 an Edgeley officer entering Edgeley A v B (fixture 6080) picked
// both home sides' players and two away men, then opened Away Man 3, Man 4 and Lady 1
// again and again over six minutes and gave up. The three players who had played weren't
// registered yet. Nothing recorded that: it took reading the raw autocapture clicks. With
// this event, how often a captain can't find a player is a query.
//
// The signal is: the list was opened with no player in it, and lost focus (or the page
// was left) still empty. A list that already held a player is not counted: re-opening one
// to check is not looking for someone. Tabbing past a select doesn't open it, so isn't
// counted either. No player is named: the slot, the team id and how many players the
// list offered are enough to find the line-up.
//
// The rule is pure (createTracker) and unit-tested in Node,
// test/player-not-chosen.test.js; the wiring is covered by
// test/e2e/player-not-chosen.spec.js.
(function (root) {
  var SLOT = /^(home|away)(Man|Lady)([1-4])$/;
  var OPEN_KEYS = { ' ': 1, Enter: 1, F4: 1 };

  // Real players on offer: not the "Select a player" placeholder, not No Player (0).
  function playerCount(select) {
    var n = 0;
    for (var i = 0; i < select.options.length; i++) {
      var v = select.options[i].value;
      if (v !== '' && v !== '0') n++;
    }
    return n;
  }

  // track(name, props, opts) is window.tblTrack; now() returns milliseconds; teamOf(side)
  // the team id chosen at step 1.
  function createTracker(track, now, teamOf) {
    var pending = null; // { select, opens, since }
    var gaveUp = {};    // slot -> times this page

    function send(leaving) {
      var p = pending;
      pending = null;
      if (!p || p.select.value !== '') return null;
      var m = SLOT.exec(p.select.id);
      gaveUp[p.select.id] = (gaveUp[p.select.id] || 0) + 1;
      var props = {
        slot: p.select.id,
        side: m[1],
        step: m[1] === 'home' ? 2 : 3,
        team: teamOf(m[1]) || null,
        players: playerCount(p.select),
        opens: p.opens,
        seconds: Math.round((now() - p.since) / 1000),
        attempt: gaveUp[p.select.id],
      };
      track('scorecard_player_not_chosen', props, leaving ? { leaving: true } : undefined);
      return props;
    }

    return {
      open: function (select) {
        if (!SLOT.test(select.id)) return;
        if (pending && pending.select === select) { pending.opens++; return; }
        if (pending) send(false);
        if (select.value !== '') return;
        pending = { select: select, opens: 1, since: now() };
      },
      change: function (select) {
        if (pending && pending.select === select && select.value !== '') pending = null;
      },
      close: function (select) {
        if (pending && pending.select === select) return send(false);
        return null;
      },
      leave: function () { return send(true); },
    };
  }

  function init() {
    var modal = document.getElementById('signupModal');
    if (!modal) return;
    var track = function (name, props, opts) {
      if (typeof root.tblTrack === 'function') root.tblTrack(name, props, opts);
    };
    var teamOf = function (side) {
      var el = document.getElementById(side + 'Team');
      return el && el.value ? el.value : null;
    };
    var t = createTracker(track, function () { return Date.now(); }, teamOf);
    var isSlot = function (el) { return el && el.tagName === 'SELECT' && SLOT.test(el.id); };

    modal.addEventListener('pointerdown', function (e) { if (isSlot(e.target)) t.open(e.target); });
    modal.addEventListener('keydown', function (e) {
      if (isSlot(e.target) && (OPEN_KEYS[e.key] || (e.altKey && e.key === 'ArrowDown'))) t.open(e.target);
    });
    modal.addEventListener('change', function (e) { if (isSlot(e.target)) t.change(e.target); });
    modal.addEventListener('focusout', function (e) { if (isSlot(e.target)) t.close(e.target); });
    root.addEventListener('pagehide', function () { t.leave(); });
  }

  var api = { createTracker: createTracker, playerCount: playerCount, init: init };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PlayerNotChosen = api;
})(typeof window !== 'undefined' ? window : this);
