const { isoDay } = require('../utils/ukDate');
const { sql } = require('../utils/db_connect');
const log = require('../utils/log');

// Single source of truth for "which season is current". Historically each model
// inlined its own `new Date().getMonth()` math to build the season string, which
// drifted out of sync (some files rolled over on 1 July, players.js on 1 Aug).
// This resolves the season whose startDate has most recently passed, straight
// from the season table, and caches it for the process lifetime (Cloud Run
// refreshes on each instance restart). Call init() once at boot.

// Fallback derivation, used only until init() runs or if the DB lookup fails.
// Matches the majority convention (rolls over ~1 July). offset 0 = current,
// 1 = previous.
function dateBasedSeason(offset) {
  const year = new Date().getFullYear();
  const startYear = (new Date().getMonth() < 6 ? year - 1 : year) - offset;
  return `${startYear}${startYear + 1}`;
}

let _current = null;
let _previous = null;
let _matchDates = null;

exports.init = async function () {
  try {
    const rows = await sql`
      SELECT name, "startDate", "endDate" FROM season
      WHERE "startDate" <= now()
      ORDER BY "startDate" DESC
      LIMIT 2`;
    if (rows && rows.length) {
      _current = rows[0].name;
      _previous = rows[1] ? rows[1].name : dateBasedSeason(1);
      _matchDates = matchDatesFrom(rows, new Date());
    }
  } catch (err) {
    log.error({ err }, 'season.init failed; using date-based fallback');
  }
  return { current: exports.current(), previous: exports.previous() };
};

// The days a match may be played on, as London YYYY-MM-DD: this season's, and last
// season's too while its window is still open (the June/July overlap, when the new season
// has started and the old one's late results are still coming in). Ported from Stockport
// (league-site 1796ff6). The dates are UK midnights, hence isoDay rather than toISOString.
function matchDatesFrom(rows, now) {
  const [cur, prev] = rows;
  if (!cur || !cur.startDate || !cur.endDate) return null;
  const prevOpen = prev && prev.endDate && new Date(prev.endDate) >= now;
  return { from: isoDay(prevOpen ? prev.startDate : cur.startDate), to: isoDay(cur.endDate) };
}
exports._matchDatesFrom = matchDatesFrom;

// { from, to }, or null until init() has read the season table (and in tests, which never
// call it): the scorecard form then checks only that a date is not in the future.
exports.matchDateWindow = function () { return _matchDates; };

exports.current = function () { return _current || dateBasedSeason(0); };
exports.previous = function () { return _previous || dateBasedSeason(1); };

// Does this string even look like a season name?
//
// The canonical form is two consecutive four-digit years, e.g. "20242025". Lives here
// rather than in a controller because season names arrive from URLs. (playerController had its own copy; it now
// delegates here so the two can't drift.)
//
// 2012 is the floor because that's the earliest season the DB has ever held. This is a
// *format* check only — a well-formed name can still have no data. Pair it with
// hasHistory()/hasLewis() when the answer should be a 404 rather than an empty page.
exports.isValidName = function (name) {
  if (!/^\d{8}$/.test(name)) return false;
  const firstYear = parseInt(String(name).slice(0, 4), 10);
  const secondYear = parseInt(String(name).slice(4), 10);
  return secondYear - firstYear === 1 && firstYear >= 2012;
};

// Does this season have history (team_season rows, migrations/season-history.sql)?
//
// The current season has none: it is the live tables. Readers bind the season into the
// <entity>_at views (models/seasonAt.js), so a season without history is no longer an
// error, just no rows; this is for the callers that want to fall back to the current
// season instead, or 404, rather than show an empty page.
//
// Cached per name for the process lifetime, so an unrecognised one costs one probe; a
// rollover (tools/season-archive.js) is seen by each instance at its next start. A DB
// hiccup answers false rather than throwing.
const _hasHistory = {};
exports.hasHistory = async function (season) {
  if (!season || !exports.isValidName(season)) return false;
  if (_hasHistory[season] === undefined) {
    const rows = await sql`SELECT 1 FROM team_season WHERE season = ${season} LIMIT 1`
      .catch(() => null);
    if (!rows) return false;
    _hasHistory[season] = rows.length > 0;
  }
  return _hasHistory[season];
};

// Does this season have a Lewis Shield draw in history (lewis_season rows)? Tracked apart
// from hasHistory because not every season ran the competition. Same caching contract.
const _hasLewis = {};
exports.hasLewis = async function (season) {
  if (!season || !exports.isValidName(season)) return false;
  if (_hasLewis[season] === undefined) {
    const rows = await sql`SELECT 1 FROM lewis_season WHERE season = ${season} LIMIT 1`
      .catch(() => null);
    if (!rows) return false;
    _hasLewis[season] = rows.length > 0;
  }
  return _hasLewis[season];
};

// Seasons with history, newest first: the History nav, the /history archive, the season
// filter and the sitemap. The current season is not among them (it reads the live tables)
// and neither is an older season with nothing recorded.
exports.getAll = async function () {
  return sql`
    SELECT s.name, s."startDate", s."endDate",
      EXISTS (SELECT 1 FROM lewis_season l WHERE l.season = s.name) AS "hasLewis"
    FROM season s
    WHERE EXISTS (SELECT 1 FROM team_season t WHERE t.season = s.name)
    ORDER BY s."startDate" DESC`;
};

// Is a rollover (tools/season-archive.js) due or missed? Read by the daily missing-scorecards
// email, which is the only thing that would otherwise notice: a rollover nobody ran raises no
// error. Since the readers moved to the history views, a past season's pages read history
// only, so the day the next season starts, a season nobody archived has empty pages (they
// used to fall back to the live tables).
//
//   { season, overdue: true }               the season before the current one has no history
//   { season, overdue: false, startsOn }     the next season starts within 14 days and the
//                                            current one has no history yet
//   null                                     nothing to do
//
// Run it at the end of the season, after the last squad change and before anyone edits teams
// for the next one; see the tool's header.
exports.ROLLOVER_WARNING_DAYS = 14;
exports.rolloverDue = async function (db = sql) {
  const [row] = await db`
    WITH cur AS (SELECT name, "startDate" FROM season WHERE "startDate" <= now()
                  ORDER BY "startDate" DESC LIMIT 1),
         prev AS (SELECT s.name FROM season s, cur WHERE s."startDate" < cur."startDate"
                   ORDER BY s."startDate" DESC LIMIT 1),
         nxt AS (SELECT s."startDate" FROM season s, cur WHERE s."startDate" > cur."startDate"
                  ORDER BY s."startDate" LIMIT 1)
    SELECT cur.name AS current, prev.name AS previous, nxt."startDate" AS "nextStart",
      EXISTS (SELECT 1 FROM team_season t WHERE t.season = prev.name) AS "previousHeld",
      EXISTS (SELECT 1 FROM team_season t WHERE t.season = cur.name) AS "currentHeld"
    FROM cur LEFT JOIN prev ON true LEFT JOIN nxt ON true`;
  if (!row) return null;
  // Seasons before history began (2023/24) were never archived and have no fixtures.
  if (row.previous && !row.previousHeld && row.previous >= '20232024') {
    return { season: row.previous, overdue: true };
  }
  const soon = row.nextStart
    && new Date(row.nextStart) - Date.now() <= exports.ROLLOVER_WARNING_DAYS * 86400e3;
  if (soon && !row.currentHeld) {
    return { season: row.current, overdue: false, startsOn: isoDay(row.nextStart) };
  }
  return null;
};
