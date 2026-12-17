#!/usr/bin/env node
// Fills in the weekly snapshots of the points-based rating (migrations/strength-week.sql) for
// past weeks, so it can be charted beside the ELO from the start. Ported from Stockport's
// tools/strength-history.js (88de0ee); `--commit` here where theirs says `--apply`, as our
// other tools do, and the database is chosen the usual way rather than by a flag.
//
//   node -r ./utils/localEnv tools/strength-history.js            local copy, dry run
//   node -r ./utils/localEnv tools/strength-history.js --commit   local copy, fit and store
//   node tools/strength-history.js [--commit]                     production
//   node tools/strength-history.js --from 2025-09-01 --to 2026-05-01 --force --commit
//
// Each week is a fit to every game before that Monday, so it takes a moment; our games start
// in September 2024, so a full history is about 70 weeks. Re-running is safe: a week already
// held whose fit would see the same games is skipped (--force refits it anyway). The nightly
// run keeps the newest weeks up to date (controllers/teamStrengthController.js refreshWeeks).
require('dotenv').config();

// Our first league games.
const DEFAULT_FROM = '2024-09-01';

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
  const model = require('../utils/teamStrength');
  const TeamStrength = require('../models/teamStrength');
  const { loadInput, weeksBetween, snapshotWeeks } = require('../controllers/teamStrengthController');
  const commit = process.argv.includes('--commit');
  const force = process.argv.includes('--force');
  const from = model.dayMs(arg('--from') || DEFAULT_FROM);
  const to = arg('--to') ? model.dayMs(arg('--to')) : Date.now();

  process.stdout.write(`Database: ${require('../utils/localDatabase').localDatabaseUrl(process.env) ? 'the local copy' : 'PRODUCTION'}\n`);
  const input = await loadInput();
  const mondays = weeksBetween(input, from, to);
  process.stdout.write(`${input.games.length} games; ${mondays.length} weeks with games from ${model.isoDay(mondays[0] || from)} to ${model.isoDay(mondays[mondays.length - 1] || to)}\n`);

  const started = Date.now();
  let n = 0;
  const weeks = await snapshotWeeks(input, mondays, {
    caller: 'strength-history', force, dryRun: !commit,
    onWeek: w => {
      n++;
      const why = w.was == null ? 'new' : `held with ${w.was} games`;
      process.stdout.write(commit
        ? `${w.asOf}  ${w.games} games, ${w.players} players, ${w.ms} ms  (${why})  [${n}]\n`
        : `${w.asOf}  ${w.games} games  (${why})\n`);
    },
  });
  if (!commit) {
    process.stdout.write(`Dry run: ${weeks.length} weeks to fit, nothing written. Add --commit to write.\n`);
  } else {
    process.stdout.write(`Stored ${weeks.length} weeks in ${Math.round((Date.now() - started) / 1000)}s.\n`);
    const held = await TeamStrength.weeks();
    process.stdout.write(`Now held: ${held.length} weeks, ${held[0] ? held[0].asOf : '-'} to ${held.length ? held[held.length - 1].asOf : '-'}\n`);
  }
}

main().then(() => process.exit(process.exitCode || 0), err => { process.stderr.write(`${err.stack}\n`); process.exit(1); });
