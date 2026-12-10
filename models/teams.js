const { sql } = require('../utils/db_connect');
const seasonModel = require('./season');
const lewisBracket = require('../utils/lewisBracket');

// POST

  exports.createBatch = async function(BatchObj,done){
    if(typeof BatchObj.data !== undefined && typeof BatchObj.fields !== undefined && typeof BatchObj.tablename !== undefined){
      let bulkobj = BatchObj.data.map(row => {
        // Use reduce() to create an object for each row
        return row.reduce((obj, value, index) => {
            obj[BatchObj.fields[index]] = value; // Assign value to corresponding key
            return obj;
        }, {});
      })
      
      let rows = await sql`insert into ${sql(BatchObj.tablename)} ${ sql(bulkobj) }`.catch(err => {
        return done(err)
      })
      done(null,rows);
    }
    else{
      return done('not object');
    }
  }

// GET
exports.getAll = async function(done){
  let rows = await sql`SELECT * FROM "team"`.catch(err => {
        return done(err)
    })
    done(null,rows);
  }

// GET
exports.getTeams = async function(searchObject,done){
  if(typeof searchObject.club !== undefined || typeof searchObject.teamName !== undefined || typeof searchObject.division !== undefined|| typeof searchObject.section !== undefined  ){
    // console.log(searchObject);
    let rows = await sql`SELECT * from "team"

  ${
    searchObject.section !== undefined 
      ? sql`where section = ${searchObject.section}`
      : sql`where section like '%'`
  }
  ${
    searchObject.teamName !== undefined 
      ? sql`and team like ${searchObject.teamName}`
      : sql``
  }
  ${
    searchObject.clubid !== undefined 
    ? sql`and club = ${searchObject.club}`
    : sql``
}
  ${
    searchObject.divisionId !== undefined 
      ? sql`and division = ${searchObject.divisionId}`
      : sql``
  }`.catch(err => {
    console.log(err.query)
    return done(err)
  })
  done(null,rows);
  }
  else{
    return done('not object');
  }
}

// GET — team row(s) by exact name (id, division, club, rank). Used by the
// scorecard-OCR flow to resolve the S3 key's team names to ids.
exports.findByName = async function(teamName,done){
  let rows = await sql`SELECT "id","name","division","club","rank" FROM team WHERE "name" = ${teamName}`.catch(err => {
        return done(err)
    })
    if (!rows) return;
    done(null,rows);
  }

// GET
exports.getById = async function(teamId,done){
  let rows = await sql`SELECT * FROM team WHERE id = ${teamId}`.catch(err => {
        return done(err)
    })
    console.log(rows)
    done(null,rows);
  }

// GET


exports.getAllAndSelectedById = async function(teamId,divisionId,done){
  let rows = await sql`select *, CASE WHEN team.id = ${teamId} THEN true ELSE false END as selected from team WHERE division = ${divisionId}`.catch(err => {
        return done(err)
    })
    done(null,rows);
  }

/* ------------------------------------------------------------------ *
 * Lewis Shield bracket — result entry + winner auto-progression.
 * ------------------------------------------------------------------ */

// Bracket topology (where the winner of a slot goes) lives in utils/lewisBracket.js, with
// the rest of the pure bracket logic; re-exported here for its existing callers.
exports.lewisAdvanceTarget = lewisBracket.advanceTarget;

// Current-season prelim metadata: j-values and prelim count (from lewisPrelims).
exports.getLewisMeta = async function (done) {
  const s = await sql`SELECT "lewisPrelims" FROM season WHERE name = ${seasonModel.current()}`.catch(err => { return done(err); });
  if (!s) return;
  const jValues = (s[0] && s[0].lewisPrelims)
    ? s[0].lewisPrelims.split(',').map(Number).filter(n => !isNaN(n))
    : [];
  done(null, { jValues: jValues, prelimCount: jValues.length });
};

// Current-season Lewis bracket rows (raw drawPos/team-id/score) for admin entry.
exports.getLewisBracket = async function (done) {
  const rows = await sql`
    SELECT "drawPos", "homeTeam", "awayTeam", "homeScore", "awayScore", "winningTeam"
    FROM lewis ORDER BY "drawPos"`.catch(err => { return done(err); });
  if (!rows) return;
  done(null, rows);
};

// Record a Lewis result and advance the winner into its next-round slot.
// Guards: both teams must be known (no id 52 placeholder), a clear winner is
// required (no draws in a knockout), and it won't overwrite a next-round slot
// that already has a result. Returns { winningTeam, advance }.
exports.saveLewisResult = async function (drawPos, homeScore, awayScore, prelimCount, jValues, done) {
  homeScore = Number(homeScore); awayScore = Number(awayScore);
  if (!Number.isInteger(homeScore) || !Number.isInteger(awayScore) || homeScore < 0 || awayScore < 0) {
    return done(new Error('Scores must be non-negative whole numbers.'));
  }
  if (homeScore === awayScore) return done(new Error('A Lewis tie needs a winner — scores cannot be equal.'));

  const rows = await sql`SELECT "drawPos","homeTeam","awayTeam" FROM lewis WHERE "drawPos" = ${drawPos}`.catch(err => { return done(err); });
  if (!rows) return;
  const m = rows[0];
  if (!m) return done(new Error('No Lewis match at drawPos ' + drawPos));
  if (Number(m.homeTeam) === 52 || Number(m.awayTeam) === 52) {
    return done(new Error('Both teams must be known before entering a result.'));
  }
  const winningTeam = homeScore > awayScore ? m.homeTeam : m.awayTeam;

  const upd = await sql`
    UPDATE lewis SET "homeScore" = ${homeScore}, "awayScore" = ${awayScore}, "winningTeam" = ${winningTeam}
    WHERE "drawPos" = ${drawPos}`.catch(err => { return done(err); });
  if (!upd) return;

  let advance = { advanced: false };
  const target = exports.lewisAdvanceTarget(drawPos, prelimCount, jValues);
  if (target) {
    const tRows = await sql`SELECT "homeScore","awayScore" FROM lewis WHERE "drawPos" = ${target.targetDrawPos}`.catch(err => { return done(err); });
    if (!tRows) return;
    const t = tRows[0];
    if (t && (t.homeScore != null || t.awayScore != null)) {
      advance = { advanced: false, reason: 'target-already-played', targetDrawPos: target.targetDrawPos };
    } else if (t) {
      if (target.side === 'home') {
        await sql`UPDATE lewis SET "homeTeam" = ${winningTeam} WHERE "drawPos" = ${target.targetDrawPos}`;
      } else {
        await sql`UPDATE lewis SET "awayTeam" = ${winningTeam} WHERE "drawPos" = ${target.targetDrawPos}`;
      }
      advance = { advanced: true, targetDrawPos: target.targetDrawPos, side: target.side };
    }
  }
  done(null, { winningTeam: winningTeam, advance: advance });
};

// This season's Lewis Shield fixtures, for matching to the draw (utils/lewisBracket.js).
// A rearranged row is the superseded original, and rearrangement refuses Lewis ties anyway.
// `db` lets the reconcile below read inside its own transaction.
function lewisFixtures(db) {
  return db`
    SELECT f.id::int AS id, f."homeTeam", f."awayTeam", f.date, f.status, f.lewis_round AS round,
           f."homeScore", f."awayScore", h.name AS "homeName", a.name AS "awayName"
    FROM fixture f
    JOIN season s ON f.date > s."startDate" AND f.date < s."endDate"
    JOIN team h ON h.id = f."homeTeam"
    JOIN team a ON a.id = f."awayTeam"
    WHERE s.name = ${seasonModel.current()}
      AND f.lewis_round IS NOT NULL
      AND f.status <> 'rearranged'`;
}
exports.getLewisFixtures = () => lewisFixtures(sql);
exports.getLewisFixturesIn = lewisFixtures;

// Statuses a tie can be unflagged or re-flagged in: not yet played, not superseded.
const OPEN = ['outstanding', 'rearranging'];

/**
 * Clear `lewis_round` on every Lewis fixture the draw has ruled out, and put it back on any
 * cleared earlier that is possible again (a corrected result). Run after a result is saved
 * on /admin/lewis. Each of those fixtures is also a real league meeting, so clearing the
 * flag just makes it an ordinary league match: off the draw page, the handicap list and the
 * "Lewis Shield" reminders, and counted in the tables.
 *
 * `lewis_unflagged` (migrations/lewis-unflagged.sql) remembers which round each cleared
 * fixture had, because nothing else records which of a pair's two league meetings was the
 * cup tie. Only unplayed fixtures are touched in either direction. One transaction.
 * Returns { unflagged: [fixture], restored: [fixture] }.
 */
exports.reconcileLewisFlags = () => sql.begin(reconcileLewisFlagsIn);

// The work, inside a transaction it is given: tools/rehearse-lewis-flags.js runs it inside
// one it always rolls back.
exports.reconcileLewisFlagsIn = reconcileLewisFlagsIn;
async function reconcileLewisFlagsIn(tx) {
  const [season] = await tx`SELECT "lewisPrelims" FROM season WHERE name = ${seasonModel.current()}`;
  const jValues = (season && season.lewisPrelims)
    ? season.lewisPrelims.split(',').map(Number).filter(n => !isNaN(n)) : [];
  const bracket = await tx`SELECT "drawPos", "homeTeam", "awayTeam", "homeScore", "awayScore", "winningTeam" FROM lewis`;
  const flagged = await lewisFixtures(tx);
  // Fixtures cleared earlier, with the round they had, so a correction can find them again.
  const cleared = await tx`
    SELECT f.id::int AS id, f."homeTeam", f."awayTeam", f.date, f.status, u.lewis_round AS round,
           f."homeScore", f."awayScore", h.name AS "homeName", a.name AS "awayName"
    FROM lewis_unflagged u
    JOIN fixture f ON f.id = u.fixture
    JOIN team h ON h.id = f."homeTeam"
    JOIN team a ON a.id = f."awayTeam"
    WHERE f.lewis_round IS NULL`;

  const { possible } = lewisBracket.analyse({
    bracket, prelimCount: jValues.length, jValues, fixtures: [...flagged, ...cleared],
  });
  const open = f => OPEN.includes(f.status) && f.homeScore == null && f.awayScore == null;
  const unflag = flagged.filter(f => open(f) && !possible.has(f.id));
  const restore = cleared.filter(f => open(f) && possible.has(f.id));

  for (const f of unflag) {
    await tx`UPDATE fixture SET lewis_round = NULL WHERE id = ${f.id} AND lewis_round IS NOT NULL`;
    await tx`
      INSERT INTO lewis_unflagged (fixture, lewis_round) VALUES (${f.id}, ${f.round})
      ON CONFLICT (fixture) DO UPDATE SET lewis_round = EXCLUDED.lewis_round, unflagged_at = now()`;
  }
  for (const f of restore) {
    await tx`UPDATE fixture SET lewis_round = ${f.round} WHERE id = ${f.id} AND lewis_round IS NULL`;
    await tx`DELETE FROM lewis_unflagged WHERE fixture = ${f.id}`;
  }
  return { unflagged: unflag, restored: restore };
}

// Superadmin admin UI helpers — explicit column handling so they don't depend
// on the legacy updateById's sql(values, keys) shape.

// Insert a team from a plain {column: value} object.
exports.adminCreate = async function(teamObj,done){
  let rows = await sql`insert into "team" ${ sql(teamObj) }`.catch(err => {
    return done(err)
  })
  done(null,rows);
}

// Update the given columns on a team from a plain {column: value} object.
exports.adminUpdate = async function(teamObj,teamId,done){
  let rows = await sql`update "team" set ${ sql(teamObj) } where "id" = ${ teamId }`.catch(err => {
    return done(err)
  })
  done(null,rows);
}

// Promotion / relegation: move a team to a different division.
exports.setDivision = async function(teamId,divisionId,done){
  let rows = await sql`update "team" set "division" = ${ divisionId } where "id" = ${ teamId }`.catch(err => {
    return done(err)
  })
  done(null,rows);
}

// DELETE

// PATCH

exports.getLewis = async function(searchTerms,done){
  var season = ""
  var seasonVal = seasonModel.current()

  if (!searchTerms.season){
    console.log("no season");
  }
  else {
    // Defence in depth: this appends the name to build `lewis<season>` /
    // `team<season>`, so a malformed one must never reach Postgres. The caller
    // (teamController.lewis_draw) 404s first, but the check belongs here too —
    // the string "null" from /lewis-shield/null is truthy, passed the `!season`
    // test above, and produced `relation "lewisnull" does not exist`.
    if (!seasonModel.isValidName(searchTerms.season)) {
      return done(new Error(`Invalid season name: ${searchTerms.season}`));
    }
    season = searchTerms.season;
    seasonVal = searchTerms.season;
  }
  let rows = await sql`SELECT 
    "homeTeam".name as "homeTeamName",
    "awayTeam".name as "awayTeamName",
    lewis."homeScore",
    lewis."awayScore",
    lewis."drawPos",
    season."lewisPrelims"
FROM
    ${sql ("lewis" + season)} lewis join
    ${sql ("team" + season)} "homeTeam" on lewis."homeTeam" = "homeTeam".id join
    ${sql ("team" + season)} "awayTeam" on lewis."awayTeam" = "awayTeam".id join 
    season on season.name  = ${seasonVal}`.catch(err => {
      return done(err)
    })
    // If the query errored (e.g. no lewis<season> table for that season), the
    // .catch above already called done(err); bail out so we don't call done a
    // second time with undefined rows (which crashed the caller's .reduce).
    if (!rows) return;
    done(null,rows);
  }