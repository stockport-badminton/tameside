// The reads behind the nightly team-strength run, and its record (migrations/strength-run.sql).
// The model itself is utils/teamStrength.js; controllers/teamStrengthController.js joins
// the two, and tools/strength-backtest.js reads the same two inputs.
//
// Ported from Stockport's models/teamStrength.js (kysely there, plain `sql` here).

const { sql } = require('../utils/db_connect')
const seasonModel = require('./season')

// The runs kept: enough to compare a bad night with the ones before.
const KEEP_RUNS = 14

// Every league game with a score, with its fixture's teams, the season it was played in and
// the ELO each player went in with (for the backtest's comparison). Lewis Shield ties are
// included: each is also a league meeting, one of the pair's two legs. What
// counts as a real game (no player 0, four different players, no 21-0 walkover) is the
// model's decision, made in utils/teamStrength.js usableGame.
exports.games = async function () {
  return sql`
    SELECT g.id, g.fixture, g."gameType", g."homePlayer1", g."homePlayer2", g."awayPlayer1", g."awayPlayer2",
           g."homeScore", g."awayScore",
           g."homePlayer1Start", g."homePlayer2Start", g."awayPlayer1Start", g."awayPlayer2Start",
           f.date, f."homeTeam", f."awayTeam", f."homeScore" AS "fixtureHomeScore", f."awayScore" AS "fixtureAwayScore",
           s.name AS season
    FROM game g
    JOIN fixture f ON f.id = g.fixture
    JOIN season s ON f.date > s."startDate" AND f.date < s."endDate"
    WHERE g."homeScore" IS NOT NULL AND g."awayScore" IS NOT NULL
      AND f.date <= now()
    ORDER BY f.date, g.id`
}

// Which division each player was registered in, season by season: the rank of the division
// of the team they were on, from the season history views (history for past seasons, the
// live tables for the current one). A player on no team still has a gender. Newest season
// first, as before: collectGames keeps the last gender it sees per player.
exports.registrations = async function () {
  const rows = await sql`
    SELECT p.season, p.id, p.gender, d.rank AS "divRank"
    FROM player_at p
    LEFT JOIN team_at t ON t.season = p.season AND t.id = p.team
    LEFT JOIN division_at d ON d.season = p.season AND d.id = t.division
    ORDER BY p.season DESC, p.id`
  return rows.map(r => ({ season: r.season, id: Number(r.id), gender: r.gender, divRank: r.divRank == null ? null : Number(r.divRank) }))
}

// Each team's division rank, season by season: where an unknown player in a lineup starts.
exports.teamDivisions = async function () {
  const rows = await sql`
    SELECT t.season, t.id, d.rank AS "divRank"
    FROM team_at t JOIN division_at d ON d.season = t.season AND d.id = t.division
    ORDER BY t.season DESC, t.id`
  return rows.map(r => ({ season: r.season, id: Number(r.id), divRank: Number(r.divRank) }))
}

// This season's teams in a division, with their club, and every player registered to them
// (player 0 excluded). Ranks are the roster editor's: 1..n nominated, >= 99 reserve.
exports.squads = async function () {
  const teams = await sql`
    SELECT team.id, team.name, team.rank, team."divRank", team.club AS "clubId", club.name AS "clubName",
           division.id AS "divisionId", division.name AS "divisionName", division.rank AS "divisionRank"
    FROM team
    JOIN division ON division.id = team.division
    LEFT JOIN club ON club.id = team.club
    ORDER BY division.rank, club.name, team.rank`
  const ids = teams.map(t => t.id)
  const players = ids.length ? await sql`
    SELECT id, first_name, family_name, gender, team, club, rank
    FROM player
    WHERE team IN ${sql(ids)} AND id <> 0
    ORDER BY rank NULLS LAST, id` : []
  const num = v => (v == null ? null : Number(v))
  return {
    teams: teams.map(t => ({ ...t, id: Number(t.id), clubId: num(t.clubId), divisionId: num(t.divisionId), divisionRank: num(t.divisionRank) })),
    players: players.map(p => ({ ...p, id: Number(p.id), team: num(p.team), club: num(p.club), rank: num(p.rank) })),
  }
}

// Stores a run and drops all but the latest KEEP_RUNS. `payload` through sql.json: a
// stringified one would be stored as a jsonb STRING (see CLAUDE.md, Inbound list email).
exports.save = async function ({ season, caller, games, tookMs, payload }) {
  return sql.begin(async tx => {
    const [row] = await tx`
      INSERT INTO strength_run (season, caller, games, took_ms, payload)
      VALUES (${season}, ${caller}, ${games}, ${tookMs}, ${sql.json(payload)})
      RETURNING id`
    await tx`
      DELETE FROM strength_run
      WHERE id NOT IN (SELECT id FROM strength_run ORDER BY id DESC LIMIT ${KEEP_RUNS})`
    return Number(row.id)
  })
}

// The newest run, or null before the first.
exports.latest = async function () {
  const [row] = await sql`
    SELECT id, ran_at, season, caller, games, took_ms, payload
    FROM strength_run ORDER BY id DESC LIMIT 1`
  return row || null
}

// This season's league fixtures still to play, as League.getRunIn counts them: no score,
// outstanding or being rearranged, Lewis Shield ties included (each is also a league
// meeting; the rating predicts its games, not the handicapped cup result). `thisWeek`: due by the end of the coming seven UK
// days, which takes in one whose date has passed with no result yet (`overdue`) — played
// and not entered, or not played and not yet rearranged (Stockport 750637a).
exports.remainingFixtures = async function () {
  const rows = await sql`
    SELECT f.id, f."homeTeam", f."awayTeam", f.date,
           to_char(f.date, 'Dy FMDD Mon') AS "dayLabel",
           f.date < date_trunc('day', now() AT TIME ZONE 'Europe/London') + INTERVAL '7 days' AS "thisWeek",
           f.date < date_trunc('day', now() AT TIME ZONE 'Europe/London') AS overdue
    FROM fixture f
    JOIN season s ON f.date > s."startDate" AND f.date < s."endDate"
    WHERE s.name = ${seasonModel.current()}
      AND f."homeScore" IS NULL
      AND f.status IN ('outstanding', 'rearranging')
    ORDER BY f.date, f.id`
  return rows.map(r => ({ ...r, id: Number(r.id), homeTeam: Number(r.homeTeam), awayTeam: Number(r.awayTeam) }))
}

// What an event page may show of the latest run: the fixture's forecast and the two teams'
// profiles from its `public` block (utils/teamStrength.js publicForecast, publicTeams), each
// null when the run has none, or null altogether before the first run. Only those three
// pieces leave the database, not the payload around them, which names players.
exports.forecastFor = async function (fixtureId, homeTeam, awayTeam) {
  const at = path => sql`payload #> ${path.map(String)}::text[]`
  const [row] = await sql`
    SELECT ran_at,
           ${at(['public', 'fixtures', fixtureId])} AS fixture,
           ${at(['public', 'teams', homeTeam])} AS home,
           ${at(['public', 'teams', awayTeam])} AS away
    FROM strength_run ORDER BY id DESC LIMIT 1`
  return row || null
}

// Every scored league game either of `ids` played, in `seasons` (all of them when null),
// with both teams' names: the evidence for swapping two players (utils/playerCase.js).
// Team names are today's: ids carry across seasons and the names rarely change.
exports.pairGames = async function (ids, seasons) {
  if (!ids.length) return []
  const rows = await sql`
    SELECT g.id, g.fixture, g."gameType", g."homePlayer1", g."homePlayer2", g."awayPlayer1", g."awayPlayer2",
           g."homeScore", g."awayScore", f.date, f."homeTeam", f."awayTeam", s.name AS season,
           ht.name AS "homeTeamName", at.name AS "awayTeamName"
    FROM game g
    JOIN fixture f ON f.id = g.fixture
    JOIN season s ON f.date > s."startDate" AND f.date < s."endDate"
    LEFT JOIN team ht ON ht.id = f."homeTeam"
    LEFT JOIN team at ON at.id = f."awayTeam"
    WHERE g."homeScore" IS NOT NULL AND g."awayScore" IS NOT NULL
      -- Only the latest entry of a re-entered scorecard: its 18 rows are one insert.
      AND g.id > (SELECT max(id) - 18 FROM game WHERE fixture = g.fixture)
      AND (g."homePlayer1" IN ${sql(ids)} OR g."homePlayer2" IN ${sql(ids)}
           OR g."awayPlayer1" IN ${sql(ids)} OR g."awayPlayer2" IN ${sql(ids)})
      ${seasons ? sql`AND s.name IN ${sql(seasons.length ? seasons : [''])}` : sql``}
    ORDER BY f.date, g.id`
  return rows
}

// ---------------------------------------------------------------------------
// Weekly snapshots of the rating (migrations/strength-week.sql), for charting beside the ELO.
// Superadmin only, like everything else that names a player's rating.

// Every week held, oldest first, with the number of games its fit saw.
exports.weeks = async function () {
  return sql`SELECT to_char(as_of, 'YYYY-MM-DD') AS "asOf", games FROM strength_week ORDER BY as_of`
}

// Stores one week's snapshot, replacing any already held for that Monday.
exports.saveWeek = async function ({ asOf, games, caller, rows }) {
  await sql.begin(async tx => {
    await tx`DELETE FROM strength_week WHERE as_of = ${asOf}::date` // its players go with it
    await tx`INSERT INTO strength_week (as_of, games, caller) VALUES (${asOf}::date, ${games}, ${caller})`
    for (let i = 0; i < rows.length; i += 1000) {
      const chunk = rows.slice(i, i + 1000)
      await tx`
        INSERT INTO strength_week_player (as_of, player, rating, se)
        SELECT ${asOf}::date, * FROM unnest(
          ${chunk.map(r => r.player)}::int[], ${chunk.map(r => r.rating)}::int[], ${chunk.map(r => r.se)}::int[])`
    }
  })
}

// The weekly ratings of `ids`, oldest first.
exports.playerWeeks = async function (ids) {
  if (!ids.length) return []
  const rows = await sql`
    SELECT player, to_char(as_of, 'YYYY-MM-DD') AS "asOf", rating, se
    FROM strength_week_player
    WHERE player IN ${sql(ids)}
    ORDER BY player, as_of`
  return rows.map(r => ({ ...r, player: Number(r.player) }))
}

// Every player's rating in one week: the latest held, or for `season` the last before it
// ended (what /player-stats shows a superadmin beside the ELO). Empty before any week.
exports.ratingsAt = async function (season = null) {
  const week = season
    ? sql`SELECT max(w.as_of) FROM strength_week w JOIN season s ON w.as_of < s."endDate" WHERE s.name = ${season}`
    : sql`SELECT max(as_of) FROM strength_week`
  const rows = await sql`
    SELECT player, rating, se, to_char(as_of, 'YYYY-MM-DD') AS "asOf"
    FROM strength_week_player
    WHERE as_of = (${week})`
  return rows.map(r => ({ ...r, player: Number(r.player) }))
}

// How the latest week's ratings fall by division, for each gender: the players on this
// season's teams in each division, with the 10th, 50th and 90th percentiles. What the
// "About these ratings" explainer shows a superadmin.
exports.divisionBands = async function () {
  return sql`
    SELECT d.rank, d.name AS division, p.gender, count(*)::int AS players,
           percentile_cont(0.1) WITHIN GROUP (ORDER BY w.rating)::int AS p10,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY w.rating)::int AS median,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY w.rating)::int AS p90
    FROM strength_week_player w
    JOIN player p ON p.id = w.player
    JOIN team t ON t.id = p.team
    JOIN division d ON d.id = t.division
    WHERE w.as_of = (SELECT max(as_of) FROM strength_week)
    GROUP BY d.rank, d.name, p.gender
    ORDER BY p.gender, d.rank`
}

exports.KEEP_RUNS = KEEP_RUNS
