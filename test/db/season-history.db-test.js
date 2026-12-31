// Season history against a real Postgres: the local copy (BL-06), never production.
//
//   npm run test:db        (tools/local-db.sh up && load first)
//
// Every test runs inside a transaction that is rolled back, so the copy is left as it was.
// Skipped, not failed, when the database is not the local copy: these tests write, and
// `npm test` has no database at all. migrations/season-history.sql must be applied and
// tools/season-history-backfill.js run (production has both; `load` copies them).

const { describe, it, after } = require('node:test');
const assert = require('node:assert');
const { sql, IS_LOCAL } = require('../../utils/db_connect');
const { backfill, NOT_KEPT, ENTITIES } = require('../../tools/season-history-backfill');
const { archiveSeason, Refusal } = require('../../tools/season-archive');
const seasonModel = require('../../models/season');

const skip = IS_LOCAL ? false : 'not the local database (npm run test:db)';
const ROLLBACK = new Error('rollback');

// Runs fn(tx) in a transaction that always rolls back; returns what fn returned.
async function inRollback(fn) {
  let out;
  try {
    await sql.begin(async tx => { out = await fn(tx); throw ROLLBACK; });
  } catch (err) { if (err !== ROLLBACK) throw err; }
  return out;
}

const columnsOf = async (tx, t) => (await tx`SELECT column_name FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = ${t}`).map(r => r.column_name);
const currentSeason = async tx => (await tx`SELECT name FROM season WHERE "startDate" <= now()
  ORDER BY "startDate" DESC LIMIT 1`)[0].name;
const previousSeason = async tx => (await tx`SELECT name FROM season WHERE "startDate" <= now()
  ORDER BY "startDate" DESC OFFSET 1 LIMIT 1`)[0].name;

// tools/merge-players.js takes a merged-away player out of the live table and the history but
// leaves the old archives alone. Such a row (in neither) is not a copying fault, so it is
// dropped from the archive, inside the test's transaction, before the two are compared.
async function forgetMergedPlayers(tx) {
  const archives = await tx`SELECT table_name AS name, right(table_name, 8) AS season
    FROM information_schema.tables WHERE table_schema = 'public' AND table_name ~ '^player[0-9]{8}$'`;
  for (const { name, season } of archives) {
    await tx`DELETE FROM ${tx(name)} a WHERE NOT EXISTS (SELECT 1 FROM player p WHERE p.id = a.id)
      AND NOT EXISTS (SELECT 1 FROM player_season h WHERE h.season = ${season} AND h.id = a.id)`;
  }
}

after(() => sql.end());

describe('season history tables', { skip }, () => {
  it('every live column is kept in history or deliberately not kept', () => inRollback(async tx => {
    for (const e of ENTITIES) {
      const kept = await columnsOf(tx, `${e}_season`);
      const lost = (await columnsOf(tx, e)).filter(c => !NOT_KEPT.has(c) && !kept.includes(c));
      assert.deepStrictEqual(lost, [], `${e} columns missing from ${e}_season: add them, or to NOT_KEPT`);
    }
  }));

  it('holds no contact or login column', () => inRollback(async tx => {
    for (const e of ENTITIES) {
      const held = (await columnsOf(tx, `${e}_season`)).filter(c => NOT_KEPT.has(c));
      assert.deepStrictEqual(held, [], `${e}_season`);
    }
  }));

  it('the backfill is exact, and finds a history row that differs from its archive', () => inRollback(async tx => {
    await forgetMergedPlayers(tx);
    const clean = await backfill(tx);
    assert.ok(clean.length > 0, 'there are archives to check');
    assert.deepStrictEqual(clean.filter(r => r.problems.length), []);
    const [{ season, id }] = await tx`SELECT season, id FROM team_season ORDER BY season, id LIMIT 1`;
    await tx`UPDATE team_season SET name = name || ' (edited)' WHERE season = ${season} AND id = ${id}`;
    const report = await backfill(tx);
    const bad = report.find(r => r.table === 'team' + season);
    assert.ok(bad.problems.some(p => /not in history/.test(p)), JSON.stringify(bad));
  }));

  it('a deleted season is put back by the backfill, exactly', () => inRollback(async tx => {
    const season = await previousSeason(tx);
    await forgetMergedPlayers(tx);
    const before = (await tx`SELECT count(*)::int n FROM player_season WHERE season = ${season}`)[0].n;
    await tx`DELETE FROM player_season WHERE season = ${season}`;
    const report = await backfill(tx);
    const row = report.find(r => r.table === 'player' + season);
    assert.strictEqual(row.inserted, before);
    assert.deepStrictEqual(row.problems, []);
  }));
});

describe('the <entity>_at views', { skip }, () => {
  it('the current season is the live table', () => inRollback(async tx => {
    const cur = await currentSeason(tx);
    const [c] = await tx`SELECT
      (SELECT count(*) FROM team)::int AS live,
      (SELECT count(*) FROM team_at WHERE season = ${cur})::int AS viewed,
      (SELECT count(*) FROM (SELECT id, name, club, division FROM team
         EXCEPT SELECT id, name, club, division FROM team_at WHERE season = ${cur}) x)::int AS missing`;
    assert.strictEqual(c.viewed, c.live);
    assert.strictEqual(c.missing, 0);
  }));

  it('a past season is its history, not the live table', () => inRollback(async tx => {
    const prev = await previousSeason(tx);
    await tx`UPDATE team SET name = name || ' (renamed since)'`;
    const [c] = await tx`SELECT
      (SELECT count(*) FROM team_season WHERE season = ${prev})::int AS held,
      (SELECT count(*) FROM team_at WHERE season = ${prev})::int AS viewed,
      (SELECT count(*) FROM team_at WHERE season = ${prev} AND name LIKE '% (renamed since)')::int AS live`;
    assert.ok(c.held > 0);
    assert.strictEqual(c.viewed, c.held);
    assert.strictEqual(c.live, 0);
  }));

  it('history rows for the current season are ignored, so a snapshot taken early is not counted twice', () => inRollback(async tx => {
    const cur = await currentSeason(tx);
    const before = (await tx`SELECT count(*)::int n FROM team_at WHERE season = ${cur}`)[0].n;
    await tx`INSERT INTO team_season (season, id, name) SELECT ${cur}, id, 'early snapshot' FROM team`;
    const [c] = await tx`SELECT count(*)::int n,
      count(*) FILTER (WHERE name = 'early snapshot')::int early FROM team_at WHERE season = ${cur}`;
    assert.strictEqual(c.n, before);
    assert.strictEqual(c.early, 0);
  }));

  it('a season with no history and not current is empty, not an error', () => inRollback(async tx => {
    for (const e of ENTITIES) {
      const [{ n }] = await tx`SELECT count(*)::int n FROM ${tx(e + '_at')} WHERE season = '20152016'`;
      assert.strictEqual(n, 0, e);
    }
  }));
});

describe('tools/season-archive.js', { skip }, () => {
  it('archives the current season, records the run, and refuses a second run', () => inRollback(async tx => {
    const cur = await currentSeason(tx);
    const r = await archiveSeason(tx, cur);
    assert.strictEqual(r.late, false);
    assert.deepStrictEqual(r.tables.filter(t => t.problems.length), []);
    const [{ n }] = await tx`SELECT count(*)::int n FROM team`;
    assert.strictEqual(r.recorded.row_counts.team, n);
    await assert.rejects(archiveSeason(tx, cur), Refusal);
  }));

  it('refuses a season that is not current, and last season without --late', () => inRollback(async tx => {
    const prev = await previousSeason(tx);
    await tx`DELETE FROM team_season WHERE season = ${prev}`;
    for (const e of ENTITIES) await tx`DELETE FROM ${tx(e + '_season')} WHERE season = ${prev}`;
    await assert.rejects(archiveSeason(tx, prev), /re-run with --late/);
    await assert.rejects(archiveSeason(tx, '20152016'), /is not the current season/);
    await assert.rejects(archiveSeason(tx, '20992100'), /no season 20992100/);
    const r = await archiveSeason(tx, prev, { late: true });
    assert.strictEqual(r.late, true);
  }));

  it('refuses a season that already has history (the backfilled ones)', () => inRollback(async tx => {
    const prev = await previousSeason(tx);
    await assert.rejects(archiveSeason(tx, prev, { late: true }), /already has \d+ rows/);
  }));

  it('refuses when a live column has no place in history', () => inRollback(async tx => {
    await tx`ALTER TABLE team ADD COLUMN zz_new_column TEXT`;
    await assert.rejects(archiveSeason(tx, await currentSeason(tx)), /zz_new_column/);
  }));
});

describe('season model over history', { skip }, () => {
  it('getAll lists the seasons with history, newest first', async () => {
    const rows = await seasonModel.getAll();
    const held = (await sql`SELECT DISTINCT season FROM team_season ORDER BY 1 DESC`).map(r => r.season);
    const cur = await currentSeason(sql);
    assert.deepStrictEqual(rows.map(r => r.name), held.filter(s => s !== cur));
  });

  it('rolloverDue: quiet normally, overdue when last season has no history', () => inRollback(async tx => {
    assert.strictEqual(await seasonModel.rolloverDue(tx), null);
    const prev = await previousSeason(tx);
    await tx`DELETE FROM team_season WHERE season = ${prev}`;
    assert.deepStrictEqual(await seasonModel.rolloverDue(tx), { season: prev, overdue: true });
  }));

  it('rolloverDue: warns before the next season starts, until the current one is archived', () => inRollback(async tx => {
    const cur = await currentSeason(tx);
    await tx`INSERT INTO season (id, name, "startDate", "endDate")
      SELECT max(id) + 1, '20992100', now() + interval '7 days', now() + interval '1 year' FROM season`;
    const due = await seasonModel.rolloverDue(tx);
    assert.strictEqual(due.season, cur);
    assert.strictEqual(due.overdue, false);
    assert.match(due.startsOn, /^\d{4}-\d{2}-\d{2}$/);
    await archiveSeason(tx, cur);
    assert.strictEqual(await seasonModel.rolloverDue(tx), null);
  }));
});
