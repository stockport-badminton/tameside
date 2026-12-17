// The weekly points-rating snapshots' SQL (models/teamStrength.js, migrations/strength-week.sql)
// against the local copy, never production.
//
//   npm run test:db        (tools/local-db.sh up && load, then the migration and
//                           node -r ./utils/localEnv tools/strength-history.js --commit)
//
// saveWeek opens its own transaction, so it can't be rolled back from here: the write test
// uses a Monday in 1999, long before any game, and deletes it whatever happens.

const { describe, it, after } = require('node:test');
const assert = require('node:assert');
const { sql, IS_LOCAL } = require('../../utils/db_connect');
const TeamStrength = require('../../models/teamStrength');

const skip = IS_LOCAL ? false : 'not the local database (npm run test:db)';
const FAKE = '1999-01-04';

after(() => sql.end());

describe('strength_week', { skip }, () => {
  it('saveWeek stores a week, and saving it again replaces it', async () => {
    try {
      await TeamStrength.saveWeek({ asOf: FAKE, games: 3, caller: 'db-test', rows: [{ player: -1, rating: 1600, se: 50 }, { player: -2, rating: 1400, se: 90 }] });
      await TeamStrength.saveWeek({ asOf: FAKE, games: 4, caller: 'db-test', rows: [{ player: -1, rating: 1610, se: 48 }] });
      assert.deepStrictEqual(await TeamStrength.playerWeeks([-1, -2]), [{ player: -1, asOf: FAKE, rating: 1610, se: 48 }]);
      const held = (await TeamStrength.weeks()).find(w => w.asOf === FAKE);
      assert.deepStrictEqual(held, { asOf: FAKE, games: 4 });
    } finally {
      await sql`DELETE FROM strength_week WHERE as_of = ${FAKE}::date`;
    }
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM strength_week_player WHERE as_of = ${FAKE}::date`;
    assert.strictEqual(n, 0, 'the players went with the week');
  });

  it('ratingsAt: the latest week, or the last before a past season ended', async () => {
    const [latest] = await sql`SELECT to_char(max(as_of), 'YYYY-MM-DD') AS d FROM strength_week`;
    if (!latest.d) return; // nothing backfilled yet
    const now = await TeamStrength.ratingsAt();
    assert.ok(now.length > 0 && now.every(r => r.asOf === latest.d));
    const [past] = await sql`
      SELECT s.name, to_char(max(w.as_of), 'YYYY-MM-DD') AS d
      FROM season s JOIN strength_week w ON w.as_of < s."endDate"
      WHERE s."endDate" < now() GROUP BY s.name, s."endDate" ORDER BY s."endDate" DESC LIMIT 1`;
    if (!past) return;
    const then = await TeamStrength.ratingsAt(past.name);
    assert.ok(then.length > 0 && then.every(r => r.asOf === past.d), `${past.name}: ${past.d}`);
  });

  it('divisionBands: each division and gender, in order', async () => {
    const bands = await TeamStrength.divisionBands();
    for (const b of bands) {
      assert.ok(b.players > 0 && b.p10 <= b.median && b.median <= b.p90, JSON.stringify(b));
      assert.ok(['Male', 'Female'].includes(b.gender));
    }
  });
});
