#!/usr/bin/env node
// Rehearses Team.reconcileLewisFlags against PRODUCTION inside one transaction that always
// ROLLS BACK (same approach as tools/rehearse-roster.js). It creates lewis_unflagged inside
// the transaction if the migration hasn't been applied, so it can run before that too.
//
//   node tools/rehearse-lewis-flags.js [drawPos]   # default: the first unplayed slot whose
//                                                  # two teams are both known
//
// Steps, on that slot: (1) reconcile with no change, which must touch nothing; (2) the home
// side wins; (3) the result is corrected to an away win; (4) the result is cleared. After
// every step each open flagged fixture must be one the draw still allows, and after (4) the
// flags must be exactly what they were at the start. Exits non-zero otherwise.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { sql, DB_TARGET } = require('../utils/db_connect');
const seasonModel = require('../models/season');
const Team = require('../models/teams');
const lewisBracket = require('../utils/lewisBracket');

const ROLLBACK = new Error('rehearsal: rolling back');
const problems = [];

const flaggedIds = async tx => (await tx`
  SELECT f.id::int AS id FROM fixture f JOIN season s ON f.date > s."startDate" AND f.date < s."endDate"
  WHERE s.name = ${seasonModel.current()} AND f.lewis_round IS NOT NULL AND f.status <> 'rearranged'
  ORDER BY f.id`).map(r => r.id);

const names = fs => fs.map(f => `#${f.id} ${f.homeName} v ${f.awayName}`).join(', ') || 'none';

// Set a slot's result and move (or take back) the winner, as saveLewisResult does.
async function setResult(tx, meta, drawPos, winnerSide, row) {
  const target = lewisBracket.advanceTarget(drawPos, meta.prelimCount, meta.jValues);
  const winner = winnerSide && (winnerSide === 'home' ? row.homeTeam : row.awayTeam);
  await tx`UPDATE lewis SET "homeScore" = ${winnerSide ? (winnerSide === 'home' ? 13 : 5) : null},
    "awayScore" = ${winnerSide ? (winnerSide === 'home' ? 5 : 13) : null}, "winningTeam" = ${winner || null}
    WHERE "drawPos" = ${drawPos}`;
  if (target) {
    const col = target.side === 'home' ? 'homeTeam' : 'awayTeam';
    await tx`UPDATE lewis SET ${tx(col)} = ${winner || lewisBracket.PLACEHOLDER} WHERE "drawPos" = ${target.targetDrawPos}`;
  }
}

async function step(tx, label) {
  const r = await Team.reconcileLewisFlagsIn(tx);
  console.log(`${label}\n  unflagged: ${names(r.unflagged)}\n  restored:  ${names(r.restored)}`);
  // Invariant: every open flagged fixture is one the draw allows.
  const [season] = await tx`SELECT "lewisPrelims" FROM season WHERE name = ${seasonModel.current()}`;
  const jValues = season.lewisPrelims.split(',').map(Number);
  const bracket = await tx`SELECT * FROM lewis`;
  const fixtures = await Team.getLewisFixturesIn(tx);
  const { possible } = lewisBracket.analyse({ bracket, prelimCount: jValues.length, jValues, fixtures });
  const stray = fixtures.filter(f => f.homeScore == null && !possible.has(f.id));
  if (stray.length) problems.push(`${label}: still flagged but impossible: ${names(stray)}`);
  return r;
}

(async () => {
  if (seasonModel.init) await seasonModel.init();
  console.log(`Rehearsing on ${DB_TARGET}, season ${seasonModel.current()}`);
  try {
    await sql.begin(async tx => {
      await tx.unsafe(fs.readFileSync(path.join(__dirname, '../migrations/lewis-unflagged.sql'), 'utf8'));
      const [season] = await tx`SELECT "lewisPrelims" FROM season WHERE name = ${seasonModel.current()}`;
      const jValues = season.lewisPrelims.split(',').map(Number);
      const meta = { jValues, prelimCount: jValues.length };

      let drawPos = Number(process.argv[2]);
      if (!drawPos) {
        const [r] = await tx`SELECT "drawPos"::int AS d FROM lewis WHERE "homeScore" IS NULL
          AND "homeTeam" <> ${lewisBracket.PLACEHOLDER} AND "awayTeam" <> ${lewisBracket.PLACEHOLDER}
          ORDER BY "drawPos" LIMIT 1`;
        drawPos = r.d;
      }
      const [row] = await tx`SELECT "drawPos", "homeTeam", "awayTeam" FROM lewis WHERE "drawPos" = ${drawPos}`;
      console.log(`Slot ${drawPos}: team ${row.homeTeam} v team ${row.awayTeam}`);
      const before = await flaggedIds(tx);

      const r0 = await step(tx, '1. no change');
      if (r0.unflagged.length || r0.restored.length) problems.push('1. reconcile with no result changed something');

      await setResult(tx, meta, drawPos, 'home', row);
      const r1 = await step(tx, '2. home side wins');
      await setResult(tx, meta, drawPos, 'away', row);
      const r2 = await step(tx, '3. corrected: away side wins');
      if (r1.unflagged.length && !r2.restored.length) problems.push('3. the correction restored nothing');
      await setResult(tx, meta, drawPos, null, row);
      await step(tx, '4. result cleared');

      const after = await flaggedIds(tx);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        problems.push(`4. flags differ from the start: before ${before.length}, after ${after.length}`);
      }
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) { console.error('FAILED:', e); process.exitCode = 1; }
  }
  if (problems.length) { console.error('PROBLEMS:\n  ' + problems.join('\n  ')); process.exitCode = 1; }
  else console.log('All checks passed. Rolled back: nothing was written.');
  await sql.end();
})();
