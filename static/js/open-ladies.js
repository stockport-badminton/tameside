// A lady playing in an Open (Man 1-4) slot, on the three scorecard forms.
//
// It is rare (8 player-matches in 345 fixtures to Dec 2026), and offering every lady in
// every man's list would make them half as long again for everybody (GHAP A: 36 names to
// 59). So each side has a tick box, views/partials/scorecard-open-ladies.ejs, which adds a
// "Ladies" group to the foot of that side's four lists. Until this existed the league
// registered such a player a second time as a man, which split her games and ratings.
//
// The names come from the side's own Lady 1 list, so there is nothing extra to fetch. That
// also means the group has to be rebuilt whenever either list is: FormOptions.fillPlayers
// calls refresh() for every select it fills. The server renders the group itself when a
// stored or re-posted slot already holds a lady (the same partial folder), box ticked.
//
// The box has no `name`, so it is never posted: the player ids say everything.
(function (root) {
  'use strict';

  var SIDES = ['home', 'away'];
  var MEN = ['Man1', 'Man2', 'Man3', 'Man4'];

  function byId(id) { return document.getElementById(id); }
  function boxOf(side) { return byId(side + 'OpenLadies'); }

  function ladiesOf(side) {
    var select = byId(side + 'Lady1');
    if (!select) return [];
    return Array.prototype.filter.call(select.options, function (o) {
      return o.value !== '' && o.value !== '0';
    });
  }

  function hasOption(select, value) {
    return Array.prototype.some.call(select.options, function (o) { return o.value === value; });
  }

  // Makes one side's four lists match its tick box, keeping whoever is chosen. A lady whose
  // group goes away leaves the slot on its placeholder, never on the next name down.
  function apply(side) {
    var box = boxOf(side);
    if (!box) return;
    var ladies = box.checked ? ladiesOf(side) : [];
    MEN.forEach(function (slot) {
      var select = byId(side + slot);
      if (!select) return;
      var chosen = select.value;
      var old = select.querySelector('optgroup[data-open-ladies]');
      if (old) old.remove();
      if (ladies.length) {
        var group = document.createElement('optgroup');
        group.label = 'Ladies';
        group.setAttribute('data-open-ladies', '');
        ladies.forEach(function (lady) {
          var o = document.createElement('option');
          o.value = lady.value;
          o.textContent = lady.textContent;
          group.appendChild(o);
        });
        select.appendChild(group);
      }
      select.value = hasOption(select, chosen) ? chosen : '';
    });
  }

  function hint(side, text) {
    var el = byId(side + 'OpenLadiesHint');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  function track(side, source) {
    if (typeof root.tblTrack === 'function') root.tblTrack('scorecard_open_ladies', { side: side, source: source });
  }

  // The card reader thinks a lady is in an Open event (utils/scorecardMatch.js openLadies).
  // It is right only some of the time, so this opens the lists and says so; it never
  // chooses her.
  function suggest(side, players) {
    var box = boxOf(side);
    var names = (players || []).map(function (p) { return p.name; });
    if (!box || !names.length) return;
    box.checked = true;
    apply(side);
    hint(side, 'The card may show ' + names.join(' and ') + ' in an Open event. If so, choose '
      + (names.length === 1 ? 'that name' : 'those names') + ' in the empty Man slot'
      + (names.length === 1 ? '' : 's') + '. If not, carry on as normal.');
    track(side, 'ocr');
  }

  function init() {
    SIDES.forEach(function (side) {
      var box = boxOf(side);
      if (!box) return;
      box.addEventListener('change', function () {
        apply(side);
        if (!box.checked) hint(side, '');
        else track(side, 'captain');
      });
      // Another team's ladies: start again.
      var team = byId(side + 'Team');
      if (team) team.addEventListener('change', function () {
        box.checked = false;
        hint(side, '');
        apply(side);
      });
    });
  }

  root.OpenLadies = {
    init: init,
    apply: apply,
    suggest: suggest,
    // A select FormOptions has just refilled, by id.
    refresh: function (id) {
      var m = /^(home|away)(Man[1-4]|Lady1)$/.exec(id || '');
      if (m) apply(m[1]);
    },
  };
})(window);
