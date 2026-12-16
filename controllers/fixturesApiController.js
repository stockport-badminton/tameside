// GET /fixtures/* — the public JSON feed of fixtures and results for club websites.
//
// Hyde's site (~/hydewebsite, scripts/scrape-fixtures.mjs) and the Remnants calendars
// (~/remnants-badminton, scripts/build-calendars.mjs) read /fixtures/club-Hyde daily, as
// both do Stockport's /fixtures/club-<name>. It used to be the raw fixture rows, every
// line-up's player ids included; on 11 Dec 2026 (04eb2df) it became a redirect to the
// results page on the belief that nothing read it, which silently froze both sites.
// It is back with the same field names, minus every player field: FIELDS below is an
// allowlist, so a column added to getFixtureDetails never reaches this feed by accident.
//
// Filters are path segments, any order: club-<name>, team-<name>, a division
// (Division-1, Premier), season-<YYYYYYYY> or a bare season, and All (no filter).
// ?season= works too. An unknown segment or a season we hold no data for is a 404,
// never the current season's fixtures under a past season's name.

const Fixture = require('../models/fixture');
const seasonModel = require('../models/season');

// Field names as the old feed had them, so existing consumers keep working.
const FIELDS = [
  'id', 'date', 'status',
  'homeTeam', 'homeClub', 'awayTeam', 'awayClub',
  'homeScore', 'awayScore',
  'division', 'divisionName',
  'venueName', 'venueLink',
  'lewis_round',
];

function toPublic(row) {
  const out = {};
  for (const f of FIELDS) out[f] = row[f] === undefined ? null : row[f];
  return out;
}

// Returns { club, team, division, season } or null for a path it doesn't understand.
function parseFilters(tail) {
  const filters = {};
  const parts = String(tail || '').split('/').filter(Boolean);
  for (const raw of parts) {
    let seg;
    try { seg = decodeURIComponent(raw); } catch (err) { seg = raw; }
    let m;
    if ((m = /^(club|team)-(.+)$/.exec(seg))) { filters[m[1]] = m[2]; continue; }
    if ((m = /^season-(.+)$/.exec(seg))) { filters.season = m[1]; continue; }
    if (/^\d{8}$/.test(seg)) { filters.season = seg; continue; }
    if (/^all$/i.test(seg)) continue;
    if (/^premier$/i.test(seg)) { filters.division = 'Premier'; continue; }
    if ((m = /^division[\s-]?(\d+)$/i.exec(seg))) { filters.division = 'Division ' + m[1]; continue; }
    return null;
  }
  return filters;
}

async function seasonIsServable(season) {
  if (season === seasonModel.current()) return true;
  return seasonModel.isValidName(season) && await seasonModel.hasSnapshot(season);
}

exports.fixtures_json = async function (req, res, next) {
  res.set('Access-Control-Allow-Origin', '*');
  const filters = parseFilters(req.params[0]);
  if (filters && typeof req.query.season === 'string') filters.season = req.query.season;

  const notFound = (error) => res.status(404).set('Cache-Control', 'no-store').json({ error });
  if (!filters) {
    return notFound('Unknown filter. Use club-<name>, team-<name>, Division-<n>, Premier or season-<YYYYYYYY>.');
  }
  const season = filters.season || seasonModel.current();
  let servable;
  try { servable = await seasonIsServable(season); } catch (err) { return next(err); }
  if (!servable) return notFound(`No fixtures held for season ${season}.`);

  const searchObj = { season };
  if (filters.club) searchObj.club = filters.club;
  if (filters.team) searchObj.team = filters.team;

  Fixture.getFixtureDetails(searchObj, function (err, rows) {
    if (err) return next(err);
    const list = filters.division
      ? rows.filter((r) => r.divisionName === filters.division)
      : rows;
    // Firebase's CDN honours this; ten minutes is fine for a daily scraper and keeps a
    // newly published result from lagging long.
    res.set('Cache-Control', 'public, max-age=600');
    res.json(list.map(toPublic));
  });
};

exports._parseFilters = parseFilters;
exports._FIELDS = FIELDS;
