#!/usr/bin/env node
// Copies every season archive (team20252026, player20232024, lewis20242025 …) into its
// history table (team_season, player_season, lewis_season …) and proves the copy exact.
// Season history, step 3 (migrations/season-history.sql; Stockport's REARCH-02).
//
//   node -r ./utils/localEnv tools/season-history-backfill.js            local, dry
//   node -r ./utils/localEnv tools/season-history-backfill.js --commit   local, write
//   node tools/season-history-backfill.js [--commit]                     PRODUCTION
//
// One transaction for everything. A dry run does the inserts and the checks and then rolls
// back, so it rehearses the real write rather than guessing at it.
//
// A FAITHFUL copy, column for column, untrimmed names and blank ranks included; anything
// tidier is a reader's decision, made where it can be seen. For each archive:
//   - an archive column the history table lacks stops the run unless it is in NOT_KEPT, so
//     nothing is dropped by accident;
//   - rows go in only if the history table has none for that season (the guard is in the
//     INSERT's own WHERE), so a re-run copies nothing and only verifies;
//   - then: archive EXCEPT history and history EXCEPT archive over the archive's columns,
//     both empty; the counts equal; every history column the archive lacks NULL.
// Any failure rolls back the lot, --commit or not.
//
// Once production holds the history, `tools/local-db.sh load` copies it like any other
// table, so this is run against production once, and locally only before that.

require('dotenv').config({ quiet: true });
const { sql, DB_TARGET } = require('../utils/db_connect');

const ENTITIES = ['team', 'club', 'division', 'player', 'venue', 'lewis'];
// Not copied, as migrations/season-history.sql explains: contact details and site roles.
const NOT_KEPT = new Set(['playerEmail', 'playerTel', 'authEmail', 'contactUs', 'role', 'statsAccess']);
const q = name => `"${name.replace(/"/g, '""')}"`;
const ARCHIVE = new RegExp(`^(${ENTITIES.join('|')})(20\\d{6})$`);

async function columnsOf(tx, table) {
  return (await tx`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table} ORDER BY ordinal_position`)
    .map(r => r.column_name);
}

async function archives(tx) {
  const rows = await tx`SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  return rows.map(r => ARCHIVE.exec(r.table_name)).filter(Boolean)
    .map(([table, entity, season]) => ({ table, entity, season }))
    .sort((a, b) => ENTITIES.indexOf(a.entity) - ENTITIES.indexOf(b.entity) || a.season.localeCompare(b.season));
}

// Copies and verifies every archive inside the caller's transaction. One report row per
// archive; `problems` is empty when the copy is exact.
async function backfill(tx) {
  const report = [];
  const historyCols = {};
  for (const e of ENTITIES) historyCols[e] = (await columnsOf(tx, `${e}_season`)).filter(c => c !== 'season');

  for (const { table, entity, season } of await archives(tx)) {
    const history = `${entity}_season`;
    const archiveCols = (await columnsOf(tx, table)).filter(c => !NOT_KEPT.has(c));
    const unknown = archiveCols.filter(c => !historyCols[entity].includes(c));
    if (unknown.length) {
      report.push({ table, season, archived: null, inserted: 0, problems: [`columns ${history} does not have: ${unknown.join(', ')}`] });
      continue;
    }
    // postgres.js reads an identifier list after INSERT as a VALUES helper, so the list is
    // spelled out (the names come from the catalog, not from input).
    const cols = tx.unsafe(archiveCols.map(q).join(', '));
    const missing = historyCols[entity].filter(c => !archiveCols.includes(c));

    const ins = await tx`INSERT INTO ${tx(history)} (season, ${cols})
      SELECT ${season}, ${cols} FROM ${tx(table)}
       WHERE NOT EXISTS (SELECT 1 FROM ${tx(history)} WHERE season = ${season})`;

    const filled = missing.length
      ? tx`(SELECT count(*) FROM ${tx(history)} WHERE season = ${season}
             AND NOT (${tx.unsafe(missing.map(c => `${q(c)} IS NULL`).join(' AND '))}))`
      : tx`0`;
    const [c] = await tx`SELECT
      (SELECT count(*) FROM ${tx(table)})::int AS archived,
      (SELECT count(*) FROM ${tx(history)} WHERE season = ${season})::int AS held,
      (SELECT count(*) FROM (SELECT ${cols} FROM ${tx(table)}
         EXCEPT ALL SELECT ${cols} FROM ${tx(history)} WHERE season = ${season}) x)::int AS only_archive,
      (SELECT count(*) FROM (SELECT ${cols} FROM ${tx(history)} WHERE season = ${season}
         EXCEPT ALL SELECT ${cols} FROM ${tx(table)}) x)::int AS only_history,
      ${filled}::int AS filled_missing`;

    const problems = [];
    if (c.archived !== c.held) problems.push(`${c.archived} archived, ${c.held} in history`);
    if (c.only_archive) problems.push(`${c.only_archive} archive rows not in history`);
    if (c.only_history) problems.push(`${c.only_history} history rows not in the archive`);
    if (c.filled_missing) problems.push(`${c.filled_missing} rows with a value in a column the archive lacks`);
    report.push({ table, season, archived: c.archived, inserted: ins.count, problems });
  }
  return report;
}

module.exports = { backfill, NOT_KEPT, ENTITIES };

if (require.main === module) {
  const commit = process.argv.includes('--commit');
  const ROLLBACK = new Error('dry run');
  (async () => {
    console.log(`Database: ${DB_TARGET}\n`);
    let report;
    try {
      await sql.begin(async tx => {
        report = await backfill(tx);
        if (!commit || report.some(r => r.problems.length)) throw ROLLBACK;
      });
    } catch (err) {
      if (err !== ROLLBACK) throw err;
    }
    for (const r of report) {
      console.log(`${r.table.padEnd(18)} ${String(r.archived ?? '?').padStart(5)} archived  ${String(r.inserted).padStart(5)} inserted  ${r.problems.length ? 'FAIL ' + r.problems.join('; ') : 'exact'}`);
    }
    const bad = report.filter(r => r.problems.length);
    const total = report.reduce((s, r) => s + r.inserted, 0);
    if (bad.length) {
      console.log(`\n${bad.length} of ${report.length} archives did not copy exactly. Nothing written.`);
      process.exitCode = 1;
    } else if (commit) {
      console.log(`\n${report.length} archives, ${total} rows inserted and committed.`);
    } else {
      console.log(`\n${report.length} archives, ${total} rows would be inserted. Dry run: rolled back. --commit to write.`);
    }
  })().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => sql.end());
}
