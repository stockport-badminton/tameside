// Lewis Shield reminder emails: the ties coming up, who to tell, and what has been sent
// (migrations/lewis-reminder.sql). controllers/lewisReminderController.js decides which
// ties are really on (the draw) and sends.

const { sql } = require('../utils/db_connect')
const seasonModel = require('./season')

// How far ahead the "next week" email goes out. The task runs daily, so a tie gets it on
// the first run inside this window, even if it was only decided a few days before.
const WEEK_DAYS = 7

const SECRETARY_KEY = 'lewis_secretary'

const email = col => sql`NULLIF(TRIM(pgp_sym_decrypt(${sql(col)}, ${process.env.DB_ENCODE})::text), '')`

/**
 * This season's unplayed Lewis fixtures from today (UK) to WEEK_DAYS ahead, each with
 * `daysAway` (0 is today), its handicap set or not, and who to tell per team: the captain
 * (team.captain) and the club's officers (club."clubSec", "matchSec"), as addresses.
 * `fixture.date` is a timestamp at UK midnight, so its ::date is the UK date.
 */
exports.upcoming = async function () {
  const rows = await sql`
    WITH today AS (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d)
    SELECT f.id, f.lewis_round, f."homeTeam", f."awayTeam", f.date,
           f.date::date - today.d AS "daysAway",
           to_char(f.date, 'FMDay FMDD FMMonth') AS "dayLabel",
           h.name AS "homeName", a.name AS "awayName",
           (lh.fixture IS NOT NULL) AS "handicapSet",
           (SELECT ${email('playerEmail')} FROM player WHERE id = h.captain) AS "homeCaptain",
           (SELECT ${email('playerEmail')} FROM player WHERE id = a.captain) AS "awayCaptain",
           ARRAY(SELECT ${email('playerEmail')} FROM player WHERE id IN (hc."clubSec", hc."matchSec")) AS "homeOfficers",
           ARRAY(SELECT ${email('playerEmail')} FROM player WHERE id IN (ac."clubSec", ac."matchSec")) AS "awayOfficers"
    FROM fixture f
    CROSS JOIN today
    JOIN season s ON f.date > s."startDate" AND f.date < s."endDate"
    JOIN team h ON h.id = f."homeTeam"
    JOIN team a ON a.id = f."awayTeam"
    LEFT JOIN club hc ON hc.id = h.club
    LEFT JOIN club ac ON ac.id = a.club
    LEFT JOIN lewis_handicap lh ON lh.fixture = f.id
    WHERE s.name = ${seasonModel.current()}
      AND f.lewis_round IS NOT NULL
      AND f.status IN ('outstanding', 'rearranging')
      AND f.date::date BETWEEN today.d AND today.d + ${WEEK_DAYS}::int
    ORDER BY f.date, f.id`
  const clean = list => (list || []).filter(Boolean)
  return rows.map(r => ({
    id: Number(r.id), round: Number(r.lewis_round), date: r.date,
    daysAway: Number(r.daysAway), dayLabel: r.dayLabel, handicapSet: !!r.handicapSet,
    home: { id: Number(r.homeTeam), name: r.homeName, captain: r.homeCaptain || null, officers: clean(r.homeOfficers) },
    away: { id: Number(r.awayTeam), name: r.awayName, captain: r.awayCaptain || null, officers: clean(r.awayOfficers) },
  }))
}

/** The Lewis secretary's name and contact address (either may be null). */
exports.secretary = async function () {
  const [row] = await sql`
    SELECT trim(p.first_name) || ' ' || trim(p.family_name) AS name, ${email('playerEmail')} AS email
    FROM site_setting s JOIN player p ON p.id = s.value::bigint
    WHERE s.key = ${SECRETARY_KEY} AND s.value ~ '^[0-9]+$'`
  return row ? { name: row.name, email: row.email || null } : { name: null, email: null }
}

/** Claim a send. True if this run should send it; false if it has been claimed already. */
exports.claim = async function (fixtureId, kind) {
  const rows = await sql`
    INSERT INTO lewis_reminder_send (fixture, kind) VALUES (${fixtureId}, ${kind})
    ON CONFLICT DO NOTHING RETURNING fixture`
  return rows.length === 1
}

/** Record how many it went to. */
exports.recordSent = async function (fixtureId, kind, recipients) {
  await sql`UPDATE lewis_reminder_send SET recipients = ${recipients}, sent_at = now()
            WHERE fixture = ${fixtureId} AND kind = ${kind}`
}

/** Give a claim back after a failed send, so the next run tries again. */
exports.release = async function (fixtureId, kind) {
  await sql`DELETE FROM lewis_reminder_send WHERE fixture = ${fixtureId} AND kind = ${kind}`
}

exports.WEEK_DAYS = WEEK_DAYS
