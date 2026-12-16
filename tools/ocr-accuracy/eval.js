// Step 3. Re-runnable, parameterised OCR accuracy eval (offline: no DB, no Vision), ~5s.
// Replays the wizard's pipeline (extract, then match) over every filed card and grades it
// against what the captain filed. Usage: TEAMS=fixture MODES=live node tools/ocr-accuracy/eval.js
// env: EXT=<extraction module path>  MATCH=<match module path>  NAME=<out name>
//      TEAMS=fixture  (fixture-pair team matching, Stockport-style)
//      SLOTMIN / MATCHMIN  (override thresholds in the match module, if it reads env)
//      CSV=1 write per-row CSVs to generated/out/<NAME>-*.csv
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '../..');
const GEN = path.join(__dirname, 'generated');
const EXT = process.env.EXT || REPO + '/utils/scorecardExtraction';
const MATCH = process.env.MATCH || REPO + '/utils/scorecardMatch';
const NAME = process.env.NAME || 'baseline';
const { extractScorecard, parseCardDate } = require(EXT);
const M = require(MATCH);
const { isValidGameScore } = require(REPO + '/utils/scorecardValidation');
const OUT = path.join(GEN, 'out');
fs.mkdirSync(OUT, { recursive: true });
const progress = (s) => fs.appendFileSync(path.join(OUT, NAME + '.progress'), s + '\n');
fs.writeFileSync(path.join(OUT, NAME + '.progress'), '');

const D = require(GEN + '/data.json');
const scan = require(GEN + '/results.json');
const scanById = Object.fromEntries(scan.map((r) => [String(r.id), r]));
const gamesByFx = {};
for (const g of D.games) (gamesByFx[g.fixture] = gamesByFx[g.fixture] || []).push(g);
const fxBySid = Object.fromEntries(D.fx.map((f) => [String(f.sid), f]));
const EVENTS = ['Open A', 'Ladies', 'Open B', 'Mixed A', 'Mixed B', 'Mixed C', 'Mixed D', 'Open C', 'Open D'];
// The entry form's per-event defaults (views/email-scorecard.ejs EVENT_STEPS).
const EVENT_SLOTS = [
  [['homeMan1', 'homeMan2'], ['awayMan1', 'awayMan2']],
  [['homeLady1', 'homeLady2'], ['awayLady1', 'awayLady2']],
  [['homeMan3', 'homeMan4'], ['awayMan3', 'awayMan4']],
  [['homeMan1', 'homeLady1'], ['awayMan1', 'awayLady1']],
  [['homeMan2', 'homeLady2'], ['awayMan2', 'awayLady2']],
  [['homeMan3', 'homeLady1'], ['awayMan3', 'awayLady1']],
  [['homeMan4', 'homeLady2'], ['awayMan4', 'awayLady2']],
  [['homeMan1', 'homeMan2'], ['awayMan3', 'awayMan4']],
  [['homeMan3', 'homeMan4'], ['awayMan1', 'awayMan2']],
];
const SLOTS = ['homeMan1', 'homeMan2', 'homeMan3', 'homeMan4', 'homeLady1', 'homeLady2',
  'awayMan1', 'awayMan2', 'awayMan3', 'awayMan4', 'awayLady1', 'awayLady2'];
const ldate = (x) => new Date(x).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const sid = (v) => (v == null || v === '' ? '0' : String(v));

function seasonOf(date) {
  const t = new Date(date).getTime();
  if (t < Date.parse('2025-06-29')) return '20242025';
  if (t < Date.parse('2026-06-29')) return '20252026';
  return '20262027';
}

function truthFor(r) {
  const f = fxBySid[String(r.id)];
  const gs = f ? (gamesByFx[f.id] || []).slice(0, 18) : [];
  const published = !!(f && gs.length === 18);
  const t = { id: String(r.id), published, homeTeam: String(r.homeTeam), awayTeam: String(r.awayTeam),
    division: r.division != null ? String(r.division) : null, storeDate: r.date, fixtureDate: f ? f.date : null,
    date: published ? f.date : r.date, scores: {}, slots: {}, events: [] };
  for (let i = 0; i < 18; i++) for (const s of ['home', 'away']) {
    t.scores[`Game${i + 1}${s}Score`] = published ? gs[i][`${s}Score`] : r[`Game${i + 1}${s}Score`];
  }
  for (const s of SLOTS) t.slots[s] = sid(published ? f[s] : r[s]);
  for (let ev = 0; ev < 9; ev++) {
    if (published) {
      const g = gs[2 * ev];
      t.events.push([[sid(g.homePlayer1), sid(g.homePlayer2)], [sid(g.awayPlayer1), sid(g.awayPlayer2)]]);
    } else {
      // unpublished: mixed events stored explicitly; mens events = slot defaults
      const mixedKey = { 3: 'FirstMixed', 4: 'SecondMixed', 5: 'ThirdMixed', 6: 'FourthMixed' }[ev];
      if (mixedKey) {
        const [hs, as] = EVENT_SLOTS[ev];
        t.events.push([[sid(r[mixedKey + hs[0]]), sid(r[mixedKey + hs[1]])], [sid(r[mixedKey + as[0]]), sid(r[mixedKey + as[1]])]]);
      } else t.events.push(EVENT_SLOTS[ev].map((side) => side.map((k) => t.slots[k])));
    }
  }
  t.season = seasonOf(t.date);
  return t;
}

function tablesFor(mode, season) {
  if (mode === 'live' || season === '20262027') return { teams: D.teams, players: D.players };
  return D.arch[season];
}
function roster(teamName, tbl) {
  const t1s = tbl.teams.filter((t) => t.name === teamName);
  const ids = new Set();
  for (const t1 of t1s) for (const t2 of tbl.teams) if (t2.club === t1.club && t2.rank >= t1.rank) ids.add(String(t2.id));
  const coll = new Intl.Collator('en', { sensitivity: 'base' });
  return tbl.players.filter((p) => ids.has(String(p.team)))
    .map((p) => ({ id: p.id, first_name: p.first_name, family_name: p.family_name, gender: p.gender }))
    .sort((a, b) => coll.compare(a.family_name || '', b.family_name || '') || coll.compare(a.first_name || '', b.first_name || ''));
}

// Approximate "outstanding fixtures at upload time" from the corpus's own fixtures:
// due within 7 days of the card's date and not yet filed by then.
const fileDate = {};
for (const r of D.rows) { const f = fxBySid[String(r.id)]; if (f) fileDate[f.id] = Math.min(fileDate[f.id] || Infinity, new Date(r.date).getTime()); }
function candidatesAt(t, tbl) {
  const now = new Date(t.date).getTime() + 1 * 86400e3;
  const seen = new Set();
  const out = [];
  for (const f of D.fx) {
    if (seen.has(f.id)) continue;
    const fd = new Date(f.date).getTime();
    if (seasonOf(f.date) !== t.season) continue;
    if (fd > now + 7 * 86400e3) continue;
    if ((fileDate[f.id] || Infinity) < now - 2 * 86400e3) continue; // already filed earlier
    seen.add(f.id);
    const h = tbl.teams.find((x) => String(x.id) === String(f.homeTeam));
    const a = tbl.teams.find((x) => String(x.id) === String(f.awayTeam));
    if (h && a) out.push({ id: f.id, home: h, away: a, date: f.date });
  }
  return out;
}

function analyse(vision, ctx) {
  let extraction;
  try { extraction = extractScorecard(vision); } catch (e) { return { failed: e.kind || e.message }; }
  const allTeams = ctx.tbl.teams.filter((t) => t.division != null && !/^no team$/i.test(t.name));
  let homeTeam = null, awayTeam = null, how = 'header';
  if (ctx.overrides) {
    homeTeam = ctx.tbl.teams.find((t) => String(t.id) === ctx.overrides.homeTeamId) || null;
    awayTeam = ctx.tbl.teams.find((t) => String(t.id) === ctx.overrides.awayTeamId) || null;
    how = 'oracle';
  } else {
    const h = M.matchTeamName(extraction.meta.homeTeam, allTeams);
    const a = M.matchTeamName(extraction.meta.awayTeam, allTeams);
    homeTeam = h ? ctx.tbl.teams.find((t) => String(t.id) === String(h.id)) : null;
    awayTeam = a ? ctx.tbl.teams.find((t) => String(t.id) === String(a.id)) : null;
    if (process.env.TEAMS === 'fixture' && M.matchFixturePair) {
      const fx = M.matchFixturePair(extraction.meta.homeTeam, extraction.meta.awayTeam, ctx.candidates, allTeams);
      if (fx) { homeTeam = fx.home; awayTeam = fx.away; how = 'fixture'; }
    }
  }
  const homeRoster = homeTeam ? roster(homeTeam.name, ctx.tbl) : [];
  const awayRoster = awayTeam ? roster(awayTeam.name, ctx.tbl) : [];
  const matched = M.matchScorecard(extraction, homeRoster, awayRoster);
  let fixture = null;
  if (homeTeam && awayTeam && ctx.trueFixture && String(homeTeam.id) === String(ctx.trueFixture.homeTeam) && String(awayTeam.id) === String(ctx.trueFixture.awayTeam)) fixture = ctx.trueFixture;
  let divisionId = (homeTeam && homeTeam.division) || (awayTeam && awayTeam.division) || null;
  if (!divisionId && extraction.meta.division) {
    const byRank = D.divisions.find((d) => String(d.rank) === extraction.meta.division);
    if (byRank) divisionId = byRank.id;
  }
  const rawCardDate = parseCardDate(extraction.meta.date);
  let cardDate;
  const X = require(EXT);
  if (X.cardDateNear) cardDate = X.cardDateNear(extraction.meta.date, ctx.now);
  else { cardDate = rawCardDate; if (cardDate) { const d = new Date(cardDate).getTime(); if (d > ctx.now + 60 * 86400e3 || d < ctx.now - 450 * 86400e3) cardDate = null; } }
  if (X.chooseCardDate && !process.env.NO_CHOOSE) cardDate = X.chooseCardDate(cardDate, fixture && fixture.date ? ldate(fixture.date) : null, ldate(ctx.now));
  else if (!cardDate && fixture && fixture.date) cardDate = ldate(fixture.date);
  return { extraction, matched, homeTeam, awayTeam, homeRoster, awayRoster, divisionId: divisionId != null ? String(divisionId) : null, rawCardDate, cardDate, how };
}

// Photos reused across rows (dupes.js, token-set Jaccard >= 0.9): not ground truth for most of them.
const EXCLUDE = new Set(['1758', '1763', '1764', '1768', '1771', '1775', '1759', '1777', '1762', '1781', '1827']); // dupes.js: one photo filed against several fixtures (and 1827 = 1841 re-filed)
const latestForKey = {};
for (const r of scan) if (r.cls === 'OK') latestForKey[r.key] = Math.max(latestForKey[r.key] || 0, +r.id);
const isLatest = (id) => latestForKey[scanById[String(id)].key] === +id;
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };

const metrics = {};
const rowsOut = { games: [], events: [], cards: [] };
const modes = (process.env.MODES || 'live,attime,oracle').split(',');
const rows = D.rows.slice().sort((a, b) => a.id - b.id).filter((r) => scanById[String(r.id)] && scanById[String(r.id)].cls === 'OK' && isLatest(r.id) && !EXCLUDE.has(String(r.id)));
let n = 0;
for (const r of rows) {
  const vision = JSON.parse(fs.readFileSync(path.join(GEN, 'vision', path.basename(scanById[String(r.id)].visionFile))));
  const t = truthFor(r);
  const trueFixture = fxBySid[String(r.id)] || null;
  for (const mode of modes) {
    const m = metrics[mode] = metrics[mode] || {};
    const tbl = tablesFor(mode === 'live' ? 'live' : 'attime', t.season);
    const ctx = { tbl, now: new Date(t.date).getTime() + 3 * 86400e3, trueFixture, candidates: candidatesAt(t, tbl).filter((c) => !(process.env.NOTRUE && trueFixture && c.id === trueFixture.id)) };
    if (mode === 'oracle') ctx.overrides = { homeTeamId: t.homeTeam, awayTeamId: t.awayTeam };
    const p = analyse(vision, ctx);
    inc(m, 'cards');
    if (p.failed) { inc(m, 'failed:' + p.failed); }
    const res = (pred, truth) => (pred == null ? 'null' : String(pred) === String(truth) ? 'right' : 'wrong');
    const hs = p.failed ? 'null' : res(p.homeTeam && p.homeTeam.id, t.homeTeam);
    const as = p.failed ? 'null' : res(p.awayTeam && p.awayTeam.id, t.awayTeam);
    inc(m, 'home:' + hs); inc(m, 'away:' + as);
    if (hs === 'right' && as === 'right') inc(m, 'teams:both right');
    if (hs === 'wrong' || as === 'wrong') inc(m, 'teams:any wrong');
    inc(m, 'division:' + (p.failed ? 'null' : res(p.divisionId, t.division)));
    if (t.storeDate) inc(m, 'date:' + (p.failed ? 'null' : res(p.cardDate, ldate(t.storeDate))));
    if (mode === 'live') rowsOut.cards.push({ id: t.id, season: t.season, failed: p.failed || '', headerHome: p.extraction ? p.extraction.meta.homeTeam : '', headerAway: p.extraction ? p.extraction.meta.awayTeam : '',
      trueHome: t.homeTeam, predHome: p.homeTeam ? p.homeTeam.id : '', trueAway: t.awayTeam, predAway: p.awayTeam ? p.awayTeam.id : '', how: p.how || '',
      trueDiv: t.division, predDiv: p.divisionId || '', dateRead: p.extraction ? p.extraction.meta.date : '', rawCardDate: p.rawCardDate || '', cardDate: p.cardDate || '',
      storeDate: t.storeDate ? ldate(t.storeDate) : '', fixtureDate: t.fixtureDate ? ldate(t.fixtureDate) : '', published: t.published });
    // scores (mode independent; count once, in the first mode)
    if (mode === modes[0]) {
      const sm = metrics.scores = metrics.scores || {};
      for (let ev = 0; ev < 9; ev++) for (let gi = 0; gi < 2; gi++) {
        const g = 2 * ev + gi + 1, g2 = gi ? g - 1 : g + 1;
        const h = +t.scores[`Game${g}homeScore`], a = +t.scores[`Game${g}awayScore`];
        const ph = p.failed ? null : p.extraction.games[`Game${g}homeScore`], pa = p.failed ? null : p.extraction.games[`Game${g}awayScore`];
        for (const [pv, tv] of [[ph, h], [pa, a]]) inc(sm, 'cell:' + (pv == null ? 'blank' : +pv === tv ? 'right' : 'wrong'));
        let st;
        if (ph != null && pa != null && +ph === h && +pa === a) st = 'right';
        else if (ph == null && pa == null) st = 'blank';
        else if (ph == null || pa == null) st = 'half-blank';
        else st = isValidGameScore(+ph, +pa) ? 'wrongValid' : 'wrongInvalid';
        inc(sm, 'game:' + st);
        let swap = '';
        if (st.startsWith('wrong')) {
          const oh = +t.scores[`Game${g2}homeScore`], oa = +t.scores[`Game${g2}awayScore`];
          if (+ph === a && +pa === h) swap = 'home/away swapped';
          else if (+ph === oh && +pa === oa) swap = 'game1/game2 swapped';
          else if (+ph === oa && +pa === oh) swap = 'other game, reversed';
          else if (+ph === h || +pa === a) swap = 'one cell wrong';
          else swap = 'both cells wrong';
          inc(sm, 'why:' + st + ':' + swap);
        }
        rowsOut.games.push({ id: t.id, season: t.season, ev: EVENTS[ev], game: g, truth: `${h}-${a}`, pred: `${ph ?? ''}-${pa ?? ''}`, st, swap,
          raw: p.failed || !p.extraction.events[ev] || !p.extraction.events[ev].rawDigits ? '' : (p.extraction.events[ev].rawDigits[gi] || ''), homeWon: h > a ? 1 : 0, predHomeWon: ph != null && pa != null ? (+ph > +pa ? 1 : 0) : '' });
      }
    }
    // slots + events
    const predSlots = {};
    if (!p.failed) for (const side of ['home', 'away']) {
      const s = p.matched.slots[side];
      ['Man1', 'Man2', 'Man3', 'Man4'].forEach((k, i) => { predSlots[side + k] = s.men[i] ? String(s.men[i].id) : null; });
      ['Lady1', 'Lady2'].forEach((k, i) => { predSlots[side + k] = s.ladies[i] ? String(s.ladies[i].id) : null; });
    }
    const truthIds = Object.values(t.slots);
    for (const k of SLOTS) {
      const tv = t.slots[k], pv = predSlots[k] || null;
      let st;
      if (tv === '0') st = pv ? 'wrong' : 'right';
      else if (!pv) st = 'blank';
      else if (pv === tv) st = 'right';
      else if (truthIds.includes(pv)) st = 'right person, wrong slot';
      else st = 'wrong';
      inc(m, 'slot:' + st);
      if (mode === 'oracle' || mode === 'attime') {
        const side = k.startsWith('home') ? 'home' : 'away';
        const rosterGiven = side === 'home' ? p.homeRoster || [] : p.awayRoster || [];
        const tp = rosterGiven.find((x) => String(x.id) === tv);
        const evs = EVENT_SLOTS.map((e, i) => (e[side === 'home' ? 0 : 1].includes(k) ? i : -1)).filter((i) => i >= 0);
        const raws = p.failed ? [] : evs.map((i) => (p.extraction.events[i] ? p.extraction.events[i][side].playersRaw : ''));
        const tbest = tp ? Math.max(0, ...raws.map((b) => M.scoreCandidate(tp, M.tokenise(b)))) : '';
        const predEntry = p.failed ? null : (k.includes('Man') ? p.matched.slots[side].men[+k.slice(-1) - 1] : p.matched.slots[side].ladies[+k.slice(-1) - 1]);
        const rawAll = raws.join(' ');
        rowsOut.slots = rowsOut.slots || [];
        rowsOut.slots.push({ mode, id: t.id, slot: k, truthId: tv, predId: pv || '', status: st, inRoster: !!tp || tv === '0', rosterSize: rosterGiven.length,
          predScore: predEntry ? predEntry.score : '', truthBest: tbest === '' ? '' : +tbest.toFixed(3),
          rawEmpty: raws.every((r) => !r.trim()), rawHasInitial: /(^|\s)[A-Za-z]\.?(\s|$)/.test(rawAll) });
      }
    }
    // events as the form would record them: per-event pair = slot defaults
    for (let ev = 0; ev < 9; ev++) for (let si = 0; si < 2; si++) {
      const side = si ? 'away' : 'home';
      const truth = t.events[ev][si].filter((x) => x !== '0');
      const pred = EVENT_SLOTS[ev][si].map((k) => predSlots[k]).filter(Boolean);
      // player-level within event: each truth player found in pred = right
      let right = 0, wrong = 0, blank = 0;
      const tset = new Set(truth);
      for (const x of pred) if (tset.has(x)) right++; else wrong++;
      blank = Math.max(0, 2 - pred.length) - Math.max(0, 2 - truth.length);
      // when truth has fewer than 2 players, unfilled positions are correct
      const tright = right, twrong = wrong, tblank = Math.max(0, truth.length - right - wrong);
      inc(m, 'evPlayer:right', tright); inc(m, 'evPlayer:wrong', twrong); inc(m, 'evPlayer:blank', tblank);
      inc(m, 'evPlayer:truthN', truth.length);
      const exact = pred.length === truth.length && pred.every((x) => tset.has(x));
      if (mode === 'oracle') {
        // ceiling of the slot-only design: the TRUE slots, paired the way the form pairs them
        const ceil = EVENT_SLOTS[ev][si].map((k) => t.slots[k]).filter((x) => x !== '0');
        let cr = 0; for (const x of ceil) if (tset.has(x)) cr++;
        inc(m, 'ceilPlayer:right', cr); inc(m, 'ceilPlayer:wrong', ceil.length - cr);
      }
      inc(m, 'evPair:' + (exact ? 'right' : wrong ? 'has wrong' : 'incomplete'));
      if (mode === 'live' || mode === 'oracle') {
        // also: OCR's own per-event pair, ignoring slots
        const own = p.failed ? [] : ((p.matched.events.find((e) => e.event === EVENTS[ev]) || {})[side] || []).filter((c) => c && c.score >= (M.SLOT_MIN_SCORE_EXPORT || 0.45)).map((c) => String(c.id));
        // hybrid: per-event selects set from the card's own pair for that event when the
        // pick is one of the slot players (the per-event dropdowns only offer those),
        // otherwise left at the form's slot default.
        const HT = +(process.env.HYBT || 0.45);
        const slotSet = new Set(Object.values(predSlots).filter(Boolean));
        const ownPair = p.failed ? [] : ((p.matched.events.find((e) => e.event === EVENTS[ev]) || {})[side] || []);
        const defIds = EVENT_SLOTS[ev][si].map((k) => predSlots[k] || null);
        const hyb = defIds.slice();
        const isMixed = ev >= 3 && ev <= 6;
        if (isMixed) {
          ownPair.forEach((c, pos) => { if (c && c.score >= HT && slotSet.has(String(c.id))) hyb[pos] = String(c.id); });
        } else {
          const picks = ownPair.filter((c) => c && c.score >= HT && slotSet.has(String(c.id))).map((c) => String(c.id));
          const rest = defIds.filter((x) => x && !picks.includes(x));
          hyb.splice(0, 2, ...picks.concat(rest).concat([null, null]).slice(0, 2));
        }
        if (hyb[0] && hyb[0] === hyb[1]) hyb[1] = null;
        // hybrid2: re-read each event's names against ONLY this side's six slot players
        // (what the per-event dropdowns offer); keep the slot default unless one candidate
        // clearly wins.
        const H2T = +(process.env.H2T || 0.4), H2M = +(process.env.H2M || 0.1);
        const roster6 = (side === 'home' ? p.homeRoster || [] : p.awayRoster || []).filter((x) => slotSet.has(String(x.id)));
        const rawEv = p.failed || !p.extraction.events[ev] ? '' : p.extraction.events[ev][side].playersRaw;
        const tk = M.tokenise(rawEv);
        const ranked = roster6.map((x) => ({ id: String(x.id), g: x.gender, s: M.scoreCandidate(x, tk) })).sort((a, b) => b.s - a.s);
        const hyb2 = defIds.slice();
        const choose = (pool) => (pool[0] && pool[0].s >= H2T && (!pool[1] || pool[0].s - pool[1].s >= H2M) ? pool[0].id : null);
        if (isMixed) {
          const mPick = choose(ranked.filter((x) => x.g === 'Male')), lPick = choose(ranked.filter((x) => x.g === 'Female'));
          if (mPick) hyb2[0] = mPick; if (lPick) hyb2[1] = lPick;
        }
        // REPO: the matcher's own mixedPicks (fix 5 as shipped), applied over the slot defaults.
        const hyb3 = defIds.slice();
        const mp = !p.failed && p.matched.mixed && p.matched.mixed[EVENTS[ev]];
        if (isMixed && mp && mp[side]) { if (mp[side].man) hyb3[0] = String(mp[side].man); if (mp[side].lady) hyb3[1] = String(mp[side].lady); }
        let r5 = 0, w5 = 0; for (const x of hyb3.filter(Boolean)) if (tset.has(x)) r5++; else w5++;
        inc(m, 'repoMixed:right', r5); inc(m, 'repoMixed:wrong', w5);
        let r4 = 0, w4 = 0; for (const x of hyb2.filter(Boolean)) if (tset.has(x)) r4++; else w4++;
        inc(m, 'hyb2Player:right', r4); inc(m, 'hyb2Player:wrong', w4); inc(m, 'hyb2Player:blank', Math.max(0, truth.length - r4 - w4));
        let r3 = 0, w3 = 0; for (const x of hyb.filter(Boolean)) if (tset.has(x)) r3++; else w3++;
        inc(m, 'hybPlayer:right', r3); inc(m, 'hybPlayer:wrong', w3); inc(m, 'hybPlayer:blank', Math.max(0, truth.length - r3 - w3));
        let r2 = 0, w2 = 0; for (const x of own) if (tset.has(x)) r2++; else w2++;
        inc(m, 'evOwnPlayer:right', r2); inc(m, 'evOwnPlayer:wrong', w2); inc(m, 'evOwnPlayer:blank', Math.max(0, truth.length - r2 - w2));
        rowsOut.events.push({ mode, id: t.id, season: t.season, ev: EVENTS[ev], side, truth: truth.join('+'), pred: pred.join('+'), own: own.join('+'),
          right: tright, wrong: twrong, blank: tblank, teamOk: String((p[side + 'Team'] || {}).id) === t[side + 'Team'],
          raw: p.failed ? '' : p.extraction.events[ev] ? p.extraction.events[ev][side].playersRaw : '' });
      }
    }
  }
  if (++n % 25 === 0) progress(`${n}/${rows.length}`);
}
fs.writeFileSync(path.join(OUT, NAME + '.json'), JSON.stringify(metrics, null, 1));
if (process.env.CSV) {
  const csvEsc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  for (const [k, arr] of Object.entries(rowsOut)) if (arr.length) {
    const keys = Object.keys(arr[0]);
    fs.writeFileSync(path.join(OUT, `${NAME}-${k}.csv`), [keys.join(',')].concat(arr.map((r) => keys.map((x) => csvEsc(r[x])).join(','))).join('\n') + '\n');
  }
}
progress('done ' + n);
// compact print
const pct = (a, b) => `${a || 0}/${b} (${((100 * (a || 0)) / b).toFixed(1)}%)`;
const S = metrics.scores;
const cells = (S['cell:right'] || 0) + (S['cell:wrong'] || 0) + (S['cell:blank'] || 0);
const games = cells / 2;
console.log(`[${NAME}] cards ${n}`);
console.log(` cells right ${pct(S['cell:right'], cells)} wrong ${pct(S['cell:wrong'], cells)} blank ${pct(S['cell:blank'], cells)}`);
console.log(` games right ${pct(S['game:right'], games)} wrongValid ${pct(S['game:wrongValid'], games)} wrongInvalid ${pct(S['game:wrongInvalid'], games)} blank ${pct(S['game:blank'], games)} half ${pct(S['game:half-blank'], games)}`);
for (const mode of modes) {
  const m = metrics[mode];
  const ev = m['evPlayer:truthN'];
  console.log(` ${mode}: teams both ${pct(m['teams:both right'], n)} anyWrong ${pct(m['teams:any wrong'], n)} | div R/W/N ${m['division:right'] || 0}/${m['division:wrong'] || 0}/${m['division:null'] || 0}` +
    ` | slots R ${pct(m['slot:right'], n * 12)} order ${m['slot:right person, wrong slot'] || 0} W ${m['slot:wrong'] || 0} B ${m['slot:blank'] || 0}` +
    ` | EVENT players R ${pct(m['evPlayer:right'], ev)} W ${pct(m['evPlayer:wrong'], ev)} B ${pct(m['evPlayer:blank'], ev)} pairs exact ${pct(m['evPair:right'], n * 18)}` +
    (m['evOwnPlayer:right'] != null ? ` | own-event R ${m['evOwnPlayer:right']} W ${m['evOwnPlayer:wrong']} B ${m['evOwnPlayer:blank']}` : '') +
    (m['hybPlayer:right'] != null ? ` | HYBRID R ${m['hybPlayer:right']} W ${m['hybPlayer:wrong']} B ${m['hybPlayer:blank']}` : '') +
    (m['hyb2Player:right'] != null ? ` | HYB2 R ${m['hyb2Player:right']} W ${m['hyb2Player:wrong']} B ${m['hyb2Player:blank']}` : '') +
    (m['ceilPlayer:right'] != null ? ` | slot-ceiling R ${m['ceilPlayer:right']} W ${m['ceilPlayer:wrong']}` : ''));
}
process.exit(0);
