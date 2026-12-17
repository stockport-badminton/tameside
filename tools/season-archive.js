#!/usr/bin/env node
// The season rollover: copies today's team, club, division, player, venue and lewis rows into
// their history tables as <season>'s record, and records that it ran. Replaces clone_season()
// (migrations/clone-season.sql). Ported from Stockport's tools/season-archive.js (REARCH-02
// step 6).
//
//   node -r ./utils/localEnv tools/season-archive.js 20262027            local, dry
//   node -r ./utils/localEnv tools/season-archive.js 20262027 --commit   local, write
//   node tools/season-archive.js 20262027 [--commit]                     PRODUCTION
//
// WHEN: at the end of the season, after the last squad change and BEFORE anyone edits teams,
// divisions or squads for the next one, and before the next season's startDate. The live
// tables are the season's record only until then: a snapshot taken late shows next season's
// names on this season's pages for ever. And from the next season's startDate, this season's
// pages read history only, so until it runs they are empty. The daily missing-scorecards
// email warns 14 days ahead (models/season.js rolloverDue).
//
// The season is named, not worked out, and must be the current one (the season whose
// startDate most recently passed). Once the next season has started the live tables may be
// next season's already, so it refuses unless given --late.
//
// Refuses, before writing anything, if the season already has a season_archive_run row or
// any history row (the backfilled seasons have the second), or if a live column is neither in
// its history table nor deliberately not kept (NOT_KEPT): a new column nobody added to history
// would otherwise be missing from every snapshot. Then, inside the transaction, each table is
// checked: live EXCEPT ALL history and history EXCEPT ALL live both empty, counts equal. Any
// failure rolls back the lot, --commit or not. Warns, without refusing, when the season still
// has unplayed fixtures.
//
// clone_season() is still in the database. Drop it with the archive tables, once nothing
// has read those for a season.

require('dotenv').config({ quiet: true });
const { NOT_KEPT, ENTITIES } = require('./season-history-backfill');

const q = name => `"${name.replace(/"/g, '""')}"`;

class Refusal extends Error {}

async function columnsOf(tx, table) {
  return (await tx`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} ORDER BY ordinal_position`)
    .map(r => r.column_name);
}

// Copies the live tables into history as `season`, inside the caller's transaction. Throws a
// Refusal for anything that must stop the run; otherwise returns
// { season, current, late, unplayed, tables: [{ entity, live, held, problems }], recorded }.
async function archiveSeason(tx, season, { late = false } = {}) {
  if (!/^20\d{6}$/.test(String(season))) throw new Refusal(`"${season}" is not a season name (e.g. 20262027)`);

  const seasons = await tx`SELECT name, "startDate" <= now() AS started FROM season ORDER BY "startDate" DESC`;
  if (!seasons.some(s => s.name === season)) throw new Refusal(`there is no season ${season} in the season table`);
  const started = seasons.filter(s => s.started);
  const current = started[0] && started[0].name;
  const previous = started[1] && started[1].name;
  if (season !== current && !(late && season === previous)) {
    throw new Refusal(season === previous
      ? `${current} has already started, so the live tables may hold its teams rather than ${season}'s. `
        + `If nothing has been edited for ${current} yet, re-run with --late.`
      : `${season} is not the current season (${current}). Only the current season's rows are in the live tables.`);
  }

  const [ran] = await tx`SELECT ran_at FROM season_archive_run WHERE season = ${season}`;
  if (ran) throw new Refusal(`${season} was archived already, at ${new Date(ran.ran_at).toISOString()}`);

  const plan = [];
  for (const entity of ENTITIES) {
    const history = `${entity}_season`;
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM ${tx(history)} WHERE season = ${season}`;
    if (n) throw new Refusal(`${history} already has ${n} rows for ${season}; nothing is overwritten`);
    const kept = (await columnsOf(tx, history)).filter(c => c !== 'season');
    const live = (await columnsOf(tx, entity)).filter(c => !NOT_KEPT.has(c));
    const lost = live.filter(c => !kept.includes(c));
    if (lost.length) {
      throw new Refusal(`${entity} has columns ${history} does not: ${lost.join(', ')}. `
        + 'Add them to the history table and its view in a migration, or to NOT_KEPT in tools/season-history-backfill.js.');
    }
    // postgres.js reads an identifier list after INSERT as a VALUES helper, so the list is
    // spelled out (the names come from the catalog, not from input).
    plan.push({ entity, history, cols: tx.unsafe(live.map(q).join(', ')) });
  }

  const [{ unplayed }] = await tx`SELECT count(*)::int AS unplayed FROM fixture f
    JOIN season s ON s.name = ${season} AND f.date > s."startDate" AND f.date < s."endDate"
    WHERE f.date > now() AND f.status IN ('outstanding', 'rearranging')`;

  const tables = [];
  for (const { entity, history, cols } of plan) {
    await tx`INSERT INTO ${tx(history)} (season, ${cols}) SELECT ${season}, ${cols} FROM ${tx(entity)}`;
    const [c] = await tx`SELECT
      (SELECT count(*) FROM ${tx(entity)})::int AS live,
      (SELECT count(*) FROM ${tx(history)} WHERE season = ${season})::int AS held,
      (SELECT count(*) FROM (SELECT ${cols} FROM ${tx(entity)}
         EXCEPT ALL SELECT ${cols} FROM ${tx(history)} WHERE season = ${season}) x)::int AS only_live,
      (SELECT count(*) FROM (SELECT ${cols} FROM ${tx(history)} WHERE season = ${season}
         EXCEPT ALL SELECT ${cols} FROM ${tx(entity)}) x)::int AS only_history`;
    const problems = [];
    if (c.live !== c.held) problems.push(`${c.live} live, ${c.held} in history`);
    if (c.only_live) problems.push(`${c.only_live} live rows not in history`);
    if (c.only_history) problems.push(`${c.only_history} history rows not live`);
    tables.push({ entity, live: c.live, held: c.held, problems });
  }

  const counts = Object.fromEntries(tables.map(t => [t.entity, t.held]));
  const [recorded] = await tx`INSERT INTO season_archive_run (season, row_counts)
    VALUES (${season}, ${tx.json(counts)}) RETURNING ran_at, ran_by, row_counts`;

  return { season, current, late: season !== current, unplayed, tables, recorded };
}

module.exports = { archiveSeason, Refusal };

if (require.main === module) {
  const { sql, DB_TARGET } = require('../utils/db_connect');
  const args = process.argv.slice(2);
  const commit = args.includes('--commit');
  const season = args.find(a => !a.startsWith('--'));
  const ROLLBACK = new Error('dry run');

  (async () => {
    if (!season) throw new Refusal('usage: node tools/season-archive.js <season> [--commit] [--late]');
    console.log(`Database: ${DB_TARGET}\n`);
    let r;
    try {
      await sql.begin(async tx => {
        r = await archiveSeason(tx, season, { late: args.includes('--late') });
        if (!commit || r.tables.some(t => t.problems.length)) throw ROLLBACK;
      });
    } catch (err) {
      if (err !== ROLLBACK) throw err;
    }
    console.log(`season ${r.season}${r.late ? ` (late: ${r.current} has started)` : ''}`);
    if (r.unplayed) console.log(`WARNING: ${r.unplayed} fixtures in ${r.season} are still to be played. Is the season over?`);
    for (const t of r.tables) {
      console.log(`  ${(t.entity + '_season').padEnd(16)} ${String(t.held).padStart(5)} rows  ${t.problems.length ? 'FAIL ' + t.problems.join('; ') : 'matches live'}`);
    }
    const total = r.tables.reduce((s, t) => s + t.held, 0);
    if (r.tables.some(t => t.problems.length)) {
      console.log('\nThe copy did not match the live tables. Nothing written.');
      process.exitCode = 1;
    } else if (commit) {
      console.log(`\n${total} rows committed; season_archive_run records ${r.season} at ${new Date(r.recorded.ran_at).toISOString()} by ${r.recorded.ran_by}.`);
    } else {
      console.log(`\n${total} rows would be written. Dry run: rolled back. --commit to write.`);
    }
  })().catch(err => {
    console.error(err instanceof Refusal ? 'REFUSED: ' + err.message : err);
    process.exitCode = 1;
  }).finally(() => sql.end());
}
