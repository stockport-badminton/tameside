const { sql, withRetry } = require('../utils/db_connect');
/*

finding mixedcase column names in sql queries:

find: (?!JOIN|join|oin|concat|oncat)([tamevgsortsinnplyIdhcwvuMkLfx_]{2,20})([uTUkSvwchtNCbamevDgLPsFortsAinWnplyId12]{3,20})
replace: "$1$2"
*/
const seasonModel = require('./season');
const { absoluteUrl, divisionResultsPath } = require('../utils/siteUrl');
const { resultImagePath, resultStoryImagePath } = require('../utils/socialPaths');
const SocialResultPost = require('./socialResultPost');

// Homepage. Retried on a dead connection — see withRetry in utils/db_connect.js.
exports.getRecent = async function(done){
 try {
  const result = await withRetry(() => sql`SELECT a.date, a."homeTeam", team.name AS "awayTeam", a.address, a."venueName", a."mapLink", a."Lat", a."Lng", a."homeScore", a."awayScore" FROM (SELECT fixture.date, team.name AS "homeTeam", venue.address as address, venue.name as "venueName", venue."gMapUrl" as "mapLink", venue."Lat", venue."Lng", fixture."homeScore", fixture."awayScore", fixture."awayTeam" FROM fixture JOIN team on fixture."homeTeam" = team.id join venue on team.venue = venue.id) AS a JOIN team on a."awayTeam" = team.id AND "homeScore" IS NOT NULL AND date BETWEEN (current_date - 30) AND current_date ORDER BY date`);
  // try/catch rather than the `.catch(err => done(err))` idiom used elsewhere in this
  // file. With that idiom a failure called done(err) and then carried on to
  // done(null, undefined), so the controller took its success branch and rendered
  // after next(err) had already begun the 500 — and being outside the request chain,
  // the resulting throw killed the process rather than producing an error page. The
  // `if (!result) return` guard that used to sit here patched that; try/catch removes
  // the path instead, and is also what lets withRetry's rejection be caught at all.
  done(null,result);
 } catch (err) { done(err); }
}


// The daily missing-scorecards email (controllers/missingScorecardsController.js). Fixtures
// played exactly `daysAgo` days ago, London calendar, that have neither a result nor a
// draft in scorecardstore. One day's slice per run, so each match is reported once rather
// than every morning until it arrives. Ported from Stockport's getCardsDueToday, with two
// differences: a filed-but-unpublished draft is not "missing" (the results secretary has
// already had the scorecard-received email for it), and the date is formatted HERE —
// fixture.date is a timestamp without time zone holding London midnight, and read through
// a JS Date it lands on the previous day for anyone west of UTC+1.
exports.getCardsDueToday = async function(daysAgo) {
  return withRetry(() => sql`select fixture.id, to_char(fixture.date, 'Dy FMDD Mon YYYY') as "dateLabel",
  home.name as "homeTeam", away.name as "awayTeam"
from fixture
  join team home on home.id = fixture."homeTeam"
  join team away on away.id = fixture."awayTeam"
where fixture."homeScore" is null
  and fixture.status not in ('rearranged','rearranging','conceded','void','complete')
  and fixture.date::date = (now() at time zone 'Europe/London')::date - ${daysAgo}::int
  and not exists (select 1 from scorecardstore sc
    where sc.date = fixture.date and sc."homeTeam" = fixture."homeTeam" and sc."awayTeam" = fixture."awayTeam")
order by fixture.date, home.name`);
}

// The fixture a scorecard reminder is about, so the email names the match from the row
// rather than from whatever the request says (Stockport 83de414). The date is formatted
// here for the same reason as getCardsDueToday's: fixture.date holds London midnight.
exports.getReminderFixture = async function(fixtureId) {
  const rows = await sql`select fixture.id, to_char(fixture.date, 'FMDay FMDD FMMonth') as "dateLabel",
  home.name as "homeTeam", away.name as "awayTeam", division.name as "divisionName"
from fixture
  join team home on home.id = fixture."homeTeam"
  join team away on away.id = fixture."awayTeam"
  left join division on division.id = home.division
where fixture.id = ${fixtureId}`;
  return rows[0] || null;
}

// Homepage. Retried on a dead connection — see withRetry in utils/db_connect.js.
exports.getOutstandingScorecards = async function(done){
 try {
  const result = await withRetry(() => sql`select * from
(select "homeTeam".name as "homeTeam", "homeTeam".id as "homeId", "awayTeam".name as "awayTeam", "awayTeam".id as "awayId", fixture.date,fixture.status, scorecardstore.id as "scoreCardId" from 
fixture join 
season on fixture.date > season."startDate" AND fixture.date < season."endDate" join 
team "homeTeam" on fixture."homeTeam" = "homeTeam".id join 
team "awayTeam" on fixture."awayTeam" = "awayTeam".id left join
scorecardstore on (fixture.date = scorecardstore.date AND fixture."homeTeam" = scorecardstore."homeTeam" AND fixture."awayTeam" = scorecardstore."awayTeam")
where season.name = ${seasonModel.current()} AND fixture.status not in ('rearranged','rearranging','conceded','void','complete')
  -- A fixture with a result is never outstanding, whatever its status or the draft join
  -- says. Stockport listed two published results here after their drafts were filed under
  -- a misread date (league-site 1796ff6). Today every scored fixture of ours is also
  -- complete or conceded (checked 26 Nov 2026), so this is belt and braces.
  AND fixture."homeScore" is null
order by date) as a 
where date < NOW() and "scoreCardId" is null`);
  done(null,result);
 } catch (err) { done(err); }
}





// Homepage. Retried on a dead connection — see withRetry in utils/db_connect.js.
// Only 'outstanding' (an allowlist, Stockport's 5164365): a denylist of 'rearranged' and
// 'rearranging' would advertise any status added later, as theirs did with voided fixtures.
exports.getupComing = async function(done){
 try {
  const result = await withRetry(() => sql`SELECT distinct on (date, "fixture".id)
    "fixture".id,
    "fixture".date,
    "homeTeam".name AS "homeTeam",
    "homeTeam"."starttime",
    "homeTeam"."endtime",
    "homeClub".name AS "homeClub",
    "homeClub"."clubWebsite",
    "awayTeam".name AS "awayTeam",
    "awayClub".name AS "awayClub",
    "division".name as "divisionName",
    "venue"."Lat",
    "venue"."Lng",
    "venue".name AS "venueName",
    "venue"."address" AS "venueAddress",
    "venue"."gMapUrl" AS "venueLink",
    "fixture"."status",
    "fixture"."homeScore",
    "fixture"."awayScore",
    concat("teamCaptain"."first_name",' ',"teamCaptain"."family_name") as "teamCaptain",
    "teamCaptain".id as "teamCaptainId",
    concat("matchSecretary"."first_name",' ',"matchSecretary"."family_name") as "matchSecretary",
    "matchSecretary".id as "matchSecretaryId"
FROM
    "fixture"
        JOIN
    team "homeTeam" ON "fixture"."homeTeam" = "homeTeam".id
        JOIN
    club "homeClub" ON "homeTeam".club = "homeClub".id
        JOIN
    "venue" ON "homeTeam"."venue" = "venue".id
        JOIN
    team "awayTeam" ON "fixture"."awayTeam" = "awayTeam".id
        JOIN
    club "awayClub" ON "awayTeam".club = "awayClub".id
        JOIN
    "season" ON ("fixture".date > "season"."startDate"
        AND "fixture".date < "season"."endDate")
	left join "player" "teamCaptain" on ("homeTeam".id = "teamCaptain".team AND "teamCaptain"."teamCaptain" = 1)
    left join "player" "matchSecretary" on ("homeClub".id = "matchSecretary".club AND "matchSecretary"."matchSecrertary" = 1)
    join "division" on "homeTeam"."division" = "division".id
WHERE
    "fixture"."homeScore" IS NULL
        AND "fixture"."status" = 'outstanding'
        AND "fixture".date BETWEEN (current_date -1) AND (current_date + 7)
ORDER BY date`);
  done(null,result);
 } catch (err) { done(err); }
}

exports.getFixtureDetails = async function(searchObj, done){
    
    const filterArray = ['season','division','club','team','status','endDate','startDate']
    console.log("passed to getFixtureDetails")
    console.log(searchObj)
    let fixtureObj = {}
    let searchTerms = [];
    let sqlArray = []
    let titleString = ""
    if (searchObj !== undefined){
      for (const filter of filterArray){
        //console.log(filter)
        //console.log(Object.entries(searchObj))
        let sqlParams = Object.entries(searchObj).filter(obj => obj[0] === filter)
        if (sqlParams.length > 0){
          fixtureObj[filter] = sqlParams[0][1]
          titleString += sqlParams[0][1]
          //console.log(sqlParams)
        }
      }
      
    }
    
    let season = ""
    let seasonString = seasonModel.current()
    let whereTerms = ""
    let searchArray = []
    const checkSeason = function(season){
      let firstYear = parseInt(season.slice(0,4))
      let secondYear = parseInt(season.slice(4))
      // console.log(firstYear+ " "+ secondYear)
      if (secondYear - firstYear != 1){
        return false
      }
      else {
        if (firstYear < 2012 || season == seasonModel.current()){
          return false
        }
        else return true
      }
    }
    if (fixtureObj.season === undefined || !checkSeason(fixtureObj.season)){
      sqlArray.push(seasonModel.current())
    }
    else {
      // checkSeason only checks the name looks like consecutive years since 2012 — it
      // says nothing about whether that season was ever archived. Snapshots only exist
      // from 2023-24, so /results/season-20302031 (or any plausible name in the gap)
      // passed the check, suffixed team20302031, and Postgres answered 42P01. That took
      // the whole process down, not just the request: see the done guard below.
      season = await seasonModel.hasSnapshot(fixtureObj.season) ? fixtureObj.season : ''
      seasonString = fixtureObj.season
      sqlArray.push(fixtureObj.season)
    }
    if (fixtureObj.division !== undefined){
      searchTerms.push('homeTeam.division = ?')
      sqlArray.push(fixtureObj.division)
    }
    if (fixtureObj.club !== undefined){
      searchTerms.push('(homeClub.name = ? OR awayClub.name = ?)')
      sqlArray.push(fixtureObj.club)
      sqlArray.push(fixtureObj.club)
    }
    if (fixtureObj.team !== undefined){
      searchTerms.push('(homeTeam.name = ? OR awayTeam.name = ?)')
      sqlArray.push(fixtureObj.team)
      sqlArray.push(fixtureObj.team)
    }
    if (sqlArray.length > 1){
      whereTerms = " AND " + searchTerms.join(" AND ")
    }
    else {
      whereTerms = ""
    }
    // console.log(`${fixtureObj.endDate.replaceAll('|','-') + ' 00:00:00'}`)
    let result = await sql`select
      fixture."id",
      fixture."date",
      fixture."homeMan1",
      fixture."homeMan2",
      fixture."homeMan3",
      fixture."homeMan4",
      fixture."homeLady1",
      fixture."homeLady2",
      fixture."awayMan1",
      fixture."awayMan2",
      fixture."awayMan3",
      fixture."awayMan4",
      fixture."awayLady1",
      fixture."awayLady2",
      "homeTeam".name as "homeTeam",
      "homeClub".name as "homeClub",
      "homeClub".id as "homeClubId",
      "awayTeam".name as "awayTeam",
      "awayClub".name as "awayClub",
      "homeTeam".division as division,
      division.name as "divisionName",
      division.rank,
      venue."address" as "venueName",
      venue."gMapUrl" as "venueLink",
      fixture."status",
      fixture."homeScore",
      fixture."awayScore",
      fixture."homeTeam" as hometeamid,
      fixture."awayTeam" as awayteamid,
      fixture.lewis_round
      from
      fixture
      ${
        fixtureObj.type == 'eloSetting' 
        ? sql`join game on game.fixture = fixture.id`
        : sql``
      } 
      join ${sql("team" + season)} "homeTeam" on fixture."homeTeam" = "homeTeam".id
      join ${sql("club" + season)} "homeClub" on "homeTeam".club = "homeClub".id
      join venue on "homeTeam".venue = venue.id
      join ${sql("team" + season)} "awayTeam" on fixture."awayTeam" = "awayTeam".id
      join ${sql("club" + season)} "awayClub" on "awayTeam".club = "awayClub".id
      join division on "homeTeam".division = division.id
      join season on (
        fixture."date" > season."startDate"
        and fixture."date" < season."endDate"
      )
      where
      fixture.status in (
        'complete',
        'outstanding',
        'rearranging',
        'rearranged',
        'conceded'
      )
      and season.name = ${ seasonString }
    ${
      fixtureObj.type == 'eloSetting' 
      ? sql`and ((("homePlayer1End" + "homePlayer2End" + "awayPlayer1End" + "awayPlayer2End") = 0) OR ("homePlayer1Start" < 700 OR "homePlayer2Start" < 700 OR "awayPlayer1Start" < 700 OR "awayPlayer2Start" < 700))`
      : sql``
    } 
    ${
        fixtureObj.club !== undefined 
        ? sql`and ("homeClub".name = ${fixtureObj.club} OR "awayClub".name = ${fixtureObj.club})`
        : sql``
    }
    ${
        fixtureObj.team !== undefined 
        ? sql`and ("homeTeam".name = ${fixtureObj.team} OR "awayTeam".name = ${fixtureObj.team})`
        : sql``
    }
    ${
        fixtureObj.division !== undefined 
        ? sql`and "homeTeam".division = ${fixtureObj.division}`
        : sql``
    }
    ${
        fixtureObj.status !== undefined 
        ? sql`and fixture.status = ${fixtureObj.status}`
        : sql``
    }
    ${
        fixtureObj.endDate !== undefined 
        ? sql`and fixture.date < ${fixtureObj.endDate.replaceAll('|','-') + ' 00:00:00'}`
        : sql``
    }
    ${
        fixtureObj.startDate !== undefined 
        ? sql`and fixture.date > ${fixtureObj.startDate.replaceAll('|','-') + ' 00:00:00'}`
        : sql``
    }
    ${
      fixtureObj.type == 'eloSetting' 
      ? sql`group by fixture.id`
      : sql``
    } 
    -- fixture.id breaks ties: the ELO backfill rates in this order, and utils/eloChain
    -- has to agree with it about which of two fixtures on the same night came first.
    order by fixture.date asc, fixture.id asc`.catch(err => {
      console.log(err.query)
      return done(err)
    })
    // The catch above has already called done(err). Without this guard done fired again
    // as done(null, undefined) and every caller took the success branch on nothing:
    // fixtureController's `result.filter(...)` threw, and being in a model callback
    // rather than the request chain that throw escaped Express and killed the process.
    // This is the other half of Sentry TAMESIDE-NODE-1 — commit 35e76358 guarded
    // `result` being an empty array, which is a different case from `result` being
    // undefined, and only the first was reachable from an empty filter combination.
    if (!result) { return; }
    done(null,result);
}

    
exports.createScorecard = async function(fixtureObj,done){
  console.log(fixtureObj)
  if (fixtureObj.date === undefined || fixtureObj.homeTeam === undefined || fixtureObj.awayTeam === undefined){
    return done(new Error("createScorecard: missing required fields (date, homeTeam, awayTeam)"));
  }
  let result;
  try {
    result = await sql`insert into scorecardstore ${sql(fixtureObj)} returning id`;
  } catch (err) {
    return done(err);
  }
  console.log(result.statement.string)
  done(null,result);
}

// The `.catch(err => done(err))` idiom this used to use called done(err) and then fell
// through to `result.statement.string` on an undefined result — so a DB error threw
// outside the request chain and killed the process, and on the happy path it logged the
// full SQL on every call. try/catch removes the path rather than guarding it.
exports.getScorecardById = async function(fixtureId,done){
  try {
    const result = await sql`SELECT * FROM scorecardstore WHERE "id" = ${fixtureId}`;
    done(null, result);
  } catch (err) {
    done(err);
  }
}

// All seasons oldest-first — used by the ELO backfill and season pickers.
exports.getAllSeasons = async function(){
  return await sql`SELECT name, "startDate", "endDate" FROM season ORDER BY "startDate" ASC`
}

// The fixtures a scorecard being entered now could be for: this season's outstanding
// fixtures dated up to a week ahead (a card is filed on or after match day, sometimes
// weeks late, and occasionally a day or two early when a date was brought forward). The
// OCR matches both handwritten team names against these as PAIRS — see
// utils/scorecardMatch.matchFixturePair. A read, so retried on a dead connection.
// Promise-returning, not callback: its only caller is async.
exports.getScorecardCandidates = async function () {
  return withRetry(() => sql`
    SELECT fixture.id, fixture.date, fixture."homeTeam", fixture."awayTeam"
    FROM fixture
    JOIN season ON season.name = ${seasonModel.current()} AND fixture.date > season."startDate"
    WHERE fixture.status = 'outstanding'
      AND fixture.date <= now() + interval '7 days'`);
};

exports.getOutstandingFixtureId = async function(obj,done){
  // Compared with undefined rather than 'undefined' until Nov 2026: always true, so the
  // else below (which named an err that doesn't exist) could never run.
  if(typeof obj.homeTeam !== 'undefined' && typeof obj.awayTeam !== 'undefined'){
    // var sql = 'select id from (select fixture.id, homeTeam, awayTeam, status from fixture join season where season.name=? AND fixture.date > season.startDate) as a where awayTeam = ? AND homeTeam = ? AND status = "outstanding"';
    console.log(`select a.id, division.name, division.rank from (SELECT id, homeTeam FROM (SELECT fixture.id, homeTeam, awayTeam, status FROM fixture JOIN season on season.name = ${seasonModel.current()} AND fixture.date > season.startDate) AS a WHERE awayTeam = ${obj.awayTeam} AND homeTeam = ${obj.homeTeam} AND status like 'outstanding') as a join team on a.homeTeam = team.id join division on team.division = division.id`)
    let result = await sql`select a.id, division.name, division.rank, a.lewis_round from (SELECT id, "homeTeam", lewis_round FROM (SELECT fixture.id, "homeTeam", "awayTeam", status, lewis_round FROM fixture JOIN season on season.name like ${seasonModel.current()} AND fixture.date > season."startDate") AS a WHERE "awayTeam" = ${obj.awayTeam} AND "homeTeam" = ${obj.homeTeam} AND status like 'outstanding') as a join team on a."homeTeam" = team.id join division on team.division = division.id`.catch(err => {
      return done(err)
    })
    console.log(result.statement.string)
    if (!result.length){
        return done("no matching fixtures")
    }
    else if (!result[0].id){
      return done("no matching fixtures")
    }
    else {
        // console.log(result);
        done(null,result);
    }
    }
    else {
      return done(new Error('getOutstandingFixtureId needs a home and an away team'));
    }
  }

  exports.updateById = async function(fixtureObj,fixtureId,done){
    // Compared with undefined rather than 'undefined', so this was always true and the
    // else below, which named an err that doesn't exist, could never run.
    if (typeof fixtureObj !== 'undefined'){
      let rows = await sql`
        update fixture set ${
          sql(fixtureObj, Object.keys(fixtureObj))
        }
        where id = ${ fixtureId }
      `.catch(err => {
        console.log(err.query)
        console.log(err)
        return done(err)
      })
      done(null,rows);
    }
    else {
      return done(new Error('updateById needs a fixture object'));
    }
  
  }

  /* Conceding a fixture — superadmin, from the results page.
   *
   * A conceded match is recorded the way the hand-entered ones always were: status
   * 'conceded', 18-0 to the side that did NOT concede, no game rows. The league table
   * reads only the scores, so that is all it takes to count.
   *
   * Only 'outstanding' and 'rearranging' can be conceded. A 'rearranged' row is the
   * SUPERSEDED original — rearranging with a date inserts a fresh 'outstanding' row
   * beside it — so conceding one would put the same match in the table twice. A fixture
   * with a score or game rows has a result already; conceding over it would leave games
   * the score contradicts. Those rules live in the WHERE clause, not just the UI, so a
   * hand-made POST can't get past them.
   *
   * concededBy 'none' undoes a concession: back to 'outstanding' with no score.
   * Resolves { ok: true, fixture } or { ok: false, reason: 'not-found' | 'not-concedable',
   * status }. `db` is there so tools can rehearse it inside a rolled-back transaction. */
  const CONCEDABLE = ['outstanding', 'rearranging'];

  function concedeScores(concededBy) {
    if (concededBy === 'home') return { homeScore: 0, awayScore: 18 };
    if (concededBy === 'away') return { homeScore: 18, awayScore: 0 };
    throw new Error('concededBy must be home or away');
  }
  exports.concedeScores = concedeScores;
  exports.CONCEDABLE = CONCEDABLE;

  exports.setConceded = async function (fixtureId, concededBy, db = sql) {
    const noGames = db`NOT EXISTS (SELECT 1 FROM game WHERE game.fixture = ${fixtureId})`;
    let rows;
    if (concededBy === 'none') {
      rows = await db`
        UPDATE fixture SET status = 'outstanding', "homeScore" = NULL, "awayScore" = NULL
        WHERE id = ${fixtureId} AND status = 'conceded' AND ${noGames}
        RETURNING id, status, "homeScore", "awayScore"`;
    } else {
      const { homeScore, awayScore } = concedeScores(concededBy);
      // An already-conceded fixture may be re-conceded the other way, to correct a
      // mis-click without an undo in between.
      rows = await db`
        UPDATE fixture SET status = 'conceded', "homeScore" = ${homeScore}, "awayScore" = ${awayScore}
        WHERE id = ${fixtureId}
          AND (status = 'conceded' OR (status IN ${db(CONCEDABLE)} AND "homeScore" IS NULL))
          AND ${noGames}
        RETURNING id, status, "homeScore", "awayScore"`;
    }
    if (rows.length) return { ok: true, fixture: rows[0] };
    const [current] = await db`SELECT status FROM fixture WHERE id = ${fixtureId}`;
    if (!current) return { ok: false, reason: 'not-found' };
    return { ok: false, reason: 'not-concedable', status: current.status };
  };

  exports.getFixtureDetailsById = async function(fixtureId,done){
    let rows = await sql`Select a."fixtureId", a.date, a."homeTeam",  team.name as "awayTeam", a.status, a."homeScore", a."awayScore" from (select team.name as "homeTeam", fixture.id as "fixtureId", fixture.date as date, fixture."awayTeam", fixture.status, fixture."homeScore",fixture."awayScore" from  fixture join team on team.id = fixture."homeTeam") as a join team on team.id = a."awayTeam" AND "fixtureId" = ${fixtureId}`.catch(err => {
        return done(err)
      })
      done(null,rows);
  }

  // Fixture header: the date, the two team names and the final score, and nothing else.
  // Deliberately LEFT JOINs, and deliberately separate from getFixtureEventById and
  // getScorecardDataById — both of those INNER JOIN their way to zero rows for fixtures
  // that do exist (see the notes on each), which makes "fixture does not exist"
  // indistinguishable from "a joined row is missing". A heavyweight query with inner
  // joins can't be used as an existence check. This one can: zero rows here means the
  // fixture genuinely isn't there, and the caller can 404 on that.
  exports.getFixtureSummaryById = async function(fixtureId,done){
    let rows = await sql`SELECT
      fixture.id,
      fixture.date,
      fixture.status,
      fixture."homeScore",
      fixture."awayScore",
      "homeTeam".name AS "homeTeam",
      "awayTeam".name AS "awayTeam",
      "homeClub".name AS "homeClub",
      "awayClub".name AS "awayClub"
    FROM fixture
    LEFT JOIN team "homeTeam" ON fixture."homeTeam" = "homeTeam".id
    LEFT JOIN team "awayTeam" ON fixture."awayTeam" = "awayTeam".id
    LEFT JOIN club "homeClub" ON "homeTeam".club = "homeClub".id
    LEFT JOIN club "awayClub" ON "awayTeam".club = "awayClub".id
    WHERE fixture.id = ${fixtureId}`.catch(err => {
      return done(err)
    })
    if (!rows) { return; }
    done(null,rows);
  }

  // NOTE: every join below is an INNER join against the LIVE team/club/division tables.
  // Archived seasons live in suffixed snapshots (team20232024, club20232024, ...), so
  // every fixture from a past season returns zero rows here — 98 of 652 fixtures at the
  // time of writing, all of them 2023-24. Callers must not read [0] unguarded (that was
  // Sentry TAMESIDE-NODE-2, 308 events). Making the archive render properly means
  // resolving the season from fixture.date and joining the suffixed tables; LEFT JOINing
  // instead would only produce an event page with blank team and venue names.
  // GET /sitemap.xml: this season's event pages. The INNER joins are getFixtureEventById's
  // own, so every fixture listed is one whose page renders — a sitemap entry that 404s is a
  // soft error to a search engine. Superseded (`rearranged`) and `void` rows are left out:
  // they render, but they are not the match. Past seasons are left out because their teams
  // are in snapshot tables those joins don't reach (see the note below).
  exports.getForSitemap = async function(){
    return sql`SELECT fixture.id, fixture.date, fixture.status,
        "homeTeam".name AS "homeTeam", "awayTeam".name AS "awayTeam"
      FROM fixture
        JOIN team "homeTeam" ON fixture."homeTeam" = "homeTeam".id
        JOIN club "homeClub" ON "homeTeam".club = "homeClub".id
        JOIN venue ON "homeTeam".venue = venue.id
        JOIN team "awayTeam" ON fixture."awayTeam" = "awayTeam".id
        JOIN club "awayClub" ON "awayTeam".club = "awayClub".id
        JOIN division ON "homeTeam".division = division.id
        JOIN season ON (fixture.date > season."startDate" AND fixture.date < season."endDate")
      WHERE season.name = ${seasonModel.current()}
        AND fixture.status NOT IN ('rearranged', 'void')
      ORDER BY fixture.date, fixture.id`;
  }

  // A club's fixtures this season, for its /clubs/:slug page: every team of the club, home
  // or away. Same joins and status filter as getForSitemap, so every row links to an event
  // page that renders. Scores and team names only; no player is named. No Lewis Shield
  // label: the cup's fixture rows include ties that may never happen, and each is also a
  // league fixture anyway.
  exports.getForClub = async function(clubId){
    return withRetry(() => sql`SELECT fixture.id::int AS id, fixture.date, fixture.status,
        fixture."homeScore", fixture."awayScore",
        "homeTeam".name AS "homeTeam", "awayTeam".name AS "awayTeam", division.name AS "divisionName"
      FROM fixture
        JOIN team "homeTeam" ON fixture."homeTeam" = "homeTeam".id
        JOIN club "homeClub" ON "homeTeam".club = "homeClub".id
        JOIN venue ON "homeTeam".venue = venue.id
        JOIN team "awayTeam" ON fixture."awayTeam" = "awayTeam".id
        JOIN club "awayClub" ON "awayTeam".club = "awayClub".id
        JOIN division ON "homeTeam".division = division.id
        JOIN season ON (fixture.date > season."startDate" AND fixture.date < season."endDate")
      WHERE season.name = ${seasonModel.current()}
        AND fixture.status NOT IN ('rearranged', 'void')
        AND ("homeClub".id = ${clubId} OR "awayClub".id = ${clubId})
      ORDER BY fixture.date, fixture.id`);
  }

  // What an event page says about a fixture beyond the fixture itself (utils/fixturePreview.js,
  // ported from Stockport's getMatchContext, 6801d52): each team's league results this season
  // before this date, their last four league meetings, and this fixture's games by type.
  // Lewis Shield ties count in both: each is also a league meeting.
  // `f` is a getFixtureEventById row. Promise-returning, unlike its neighbours.
  exports.getMatchContext = async function(f) {
    const before = new Date(f.date)
    const ids = [Number(f.homeTeamId), Number(f.awayTeamId)]
    const [season] = await sql`
      SELECT name, "startDate" FROM season
      WHERE "startDate" < ${before} AND "endDate" > ${before}
      ORDER BY "startDate" DESC LIMIT 1`
    const scored = () => sql`
      SELECT fixture.id::int AS id, fixture.date, fixture."homeTeam"::int AS "homeTeam", fixture."awayTeam"::int AS "awayTeam",
             fixture."homeScore", fixture."awayScore", h.name AS "homeName", a.name AS "awayName"
      FROM fixture
      JOIN team h ON h.id = fixture."homeTeam"
      JOIN team a ON a.id = fixture."awayTeam"
      WHERE fixture."homeScore" IS NOT NULL AND fixture."awayScore" IS NOT NULL
        AND (fixture.status IS NULL OR fixture.status NOT IN ('void', 'rearranged', 'rearranging'))
        AND fixture.date < ${before}`
    const [form, meetings, games] = await Promise.all([
      // No season holds the date: no season's form to speak of.
      season ? sql`${scored()}
        AND fixture.date > ${season.startDate}
        AND (fixture."homeTeam" IN ${sql(ids)} OR fixture."awayTeam" IN ${sql(ids)})
        ORDER BY fixture.date DESC, fixture.id DESC` : [],
      sql`${scored()}
        AND ((fixture."homeTeam" = ${ids[0]} AND fixture."awayTeam" = ${ids[1]})
          OR (fixture."homeTeam" = ${ids[1]} AND fixture."awayTeam" = ${ids[0]}))
        ORDER BY fixture.date DESC, fixture.id DESC
        LIMIT 4`,
      // The latest entry only, if the scorecard was re-entered: its 18 rows are one insert.
      sql`SELECT "gameType", "homeScore", "awayScore" FROM game
          WHERE fixture = ${f.id} AND "homeScore" IS NOT NULL AND "awayScore" IS NOT NULL
            AND id > (SELECT max(id) - 18 FROM game WHERE fixture = ${f.id})
          ORDER BY id`,
    ])
    return { season: season ? season.name : null, form: [...form], meetings: [...meetings], games: [...games] }
  }

  exports.getFixtureEventById = async function(fixtureId,done){
    let rows = await sql`SELECT 
    "fixture".id,
    "fixture".date,
    "homeTeam".name AS "homeTeam",
    "homeTeam"."starttime" as "startTime",
    "homeTeam"."endtime" as "endTime",
    "homeClub".name AS "homeClub",
    "homeClub"."clubWebsite",
    "awayTeam".name AS "awayTeam",
    "awayClub".name AS "awayClub",
    "division".name as "divisionName",
    "venue".name AS "venueName",
    "venue"."address" AS "venueAddress",
    "venue"."gMapUrl" AS "venueLink",
    "venue"."Lat",
    "venue"."Lng",
    "venue"."placeId",
    "fixture"."status",
    "fixture"."homeScore",
    "fixture"."awayScore",
    "fixture".lewis_round AS "lewisRound",
    "homeTeam".id::int AS "homeTeamId",
    "awayTeam".id::int AS "awayTeamId",
    concat("teamCaptain"."first_name",' ',"teamCaptain"."family_name") as "teamCaptain",
    "teamCaptain".id as "teamCaptainId",
    concat("matchSecretary"."first_name",' ',"matchSecretary"."family_name") as "matchSecretary",
    "matchSecretary".id as "matchSecretaryId"
FROM
    "fixture"
        JOIN
    team "homeTeam" ON "fixture"."homeTeam" = "homeTeam".id
        JOIN
    club "homeClub" ON "homeTeam".club = "homeClub".id
        JOIN
    "venue" ON "homeTeam"."venue" = "venue".id
        JOIN
    team "awayTeam" ON "fixture"."awayTeam" = "awayTeam".id
        JOIN
    club "awayClub" ON "awayTeam".club = "awayClub".id
        JOIN
    "season" ON ("fixture".date > "season"."startDate"
        AND "fixture".date < "season"."endDate")
	left join "player" "teamCaptain" on ("homeTeam".id = "teamCaptain".team AND "teamCaptain"."teamCaptain" = 1)
    left join "player" "matchSecretary" on ("homeClub".id = "matchSecretary".club AND "matchSecretary"."matchSecrertary" = 1)
    join "division" on "homeTeam"."division" = "division".id
WHERE
    "fixture".id = ${fixtureId}`.catch(err => {
        return done(err)
      })
      if (!rows) { return; }
      done(null,rows);
  }

  exports.getMatchPlayerOrderDetails = async function(fixtureObj,done){
    var searchTerms = [];
    var sqlArray = []
    // Excluding the current season isn't enough — a name can look valid and still have
    // no team<season>/club<season> snapshot (snapshots start at 2023-24). Same 42P01
    // process-kill as getFixtureDetails above.
    var seasonName = await seasonModel.hasSnapshot(fixtureObj.season) ? fixtureObj.season : ''
    // Each player's rank and team as they were THAT season (Stockport HARD-48, 53ae3b9).
    // This page flags a player turning out for a team other than their own, and it used to
    // read rank and team from the live player table — so a past season was judged by where
    // everyone plays now, and when a player's current team was not in that season's
    // team<season> archive the inner join dropped the whole fixture. The archive is read
    // first, the live row only for a player it does not hold (added or merged later).
    // clone_season() writes player<season> beside team<season>, so a snapshot season has
    // both; and every Tameside player archive has its ranks filled in (99%+), so Stockport's
    // fallback for sparsely-ranked archives is not needed here. Names stay live, so a
    // corrected spelling shows everywhere.
    const seasonPlayers = sql(seasonName ? 'player' + seasonName : 'player')
    let rows = await sql`SELECT c.*
FROM (SELECT "fixturePlayers".*, club.name
    FROM (SELECT "playerNames".id, "playerNames".date, "homeTeam".name as "teamName", "homeTeam".id as "teamId", "homeTeam".club as "clubId", "awayTeam".name as "oppositionName", "playerNames"."Man1", "playerNames"."Man1Rank", "Man1Team".name as "Man1TeamName", "playerNames"."Man2", "playerNames"."Man2Rank", "Man2Team".name as "Man2TeamName", "playerNames"."Man3", "playerNames"."Man3Rank", "Man3Team".name as "Man3TeamName", "playerNames"."Man4", "playerNames"."Man4Rank", "Man4Team".name as "Man4TeamName", "playerNames"."Lady1", "playerNames"."Lady1Rank", "Lady1Team".name as "Lady1TeamName", "playerNames"."Lady2", "playerNames"."Lady2Rank", "Lady2Team".name as "Lady2TeamName"
        FROM (                
            SELECT fixture.id, fixture.date, fixture."homeTeam" AS "Team", fixture."awayTeam" AS "Opposition", CONCAT("homeMan1".first_name, ' ', "homeMan1".family_name) AS "Man1", CASE WHEN "homeMan1Season".id IS NULL THEN "homeMan1".rank ELSE "homeMan1Season".rank END AS "Man1Rank", CASE WHEN "homeMan1Season".id IS NULL THEN "homeMan1".team ELSE "homeMan1Season".team END AS "Man1TeamId", CONCAT("homeMan2".first_name, ' ', "homeMan2".family_name) AS "Man2", CASE WHEN "homeMan2Season".id IS NULL THEN "homeMan2".rank ELSE "homeMan2Season".rank END AS "Man2Rank", CASE WHEN "homeMan2Season".id IS NULL THEN "homeMan2".team ELSE "homeMan2Season".team END AS "Man2TeamId", CONCAT("homeMan3".first_name, ' ', "homeMan3".family_name) AS "Man3", CASE WHEN "homeMan3Season".id IS NULL THEN "homeMan3".rank ELSE "homeMan3Season".rank END AS "Man3Rank", CASE WHEN "homeMan3Season".id IS NULL THEN "homeMan3".team ELSE "homeMan3Season".team END AS "Man3TeamId", CONCAT("homeMan4".first_name, ' ', "homeMan4".family_name) AS "Man4", CASE WHEN "homeMan4Season".id IS NULL THEN "homeMan4".rank ELSE "homeMan4Season".rank END AS "Man4Rank", CASE WHEN "homeMan4Season".id IS NULL THEN "homeMan4".team ELSE "homeMan4Season".team END AS "Man4TeamId", CONCAT("homeLady1".first_name, ' ', "homeLady1".family_name) AS "Lady1", CASE WHEN "homeLady1Season".id IS NULL THEN "homeLady1".rank ELSE "homeLady1Season".rank END AS "Lady1Rank", CASE WHEN "homeLady1Season".id IS NULL THEN "homeLady1".team ELSE "homeLady1Season".team END AS "Lady1TeamId", CONCAT("homeLady2".first_name, ' ', "homeLady2".family_name) AS "Lady2", CASE WHEN "homeLady2Season".id IS NULL THEN "homeLady2".rank ELSE "homeLady2Season".rank END AS "Lady2Rank", CASE WHEN "homeLady2Season".id IS NULL THEN "homeLady2".team ELSE "homeLady2Season".team END AS "Lady2TeamId"
                FROM fixture JOIN player "homeMan1" ON fixture."homeMan1" = "homeMan1".id LEFT JOIN ${seasonPlayers} "homeMan1Season" ON "homeMan1Season".id = "homeMan1".id JOIN player "homeMan2" ON fixture."homeMan2" = "homeMan2".id LEFT JOIN ${seasonPlayers} "homeMan2Season" ON "homeMan2Season".id = "homeMan2".id JOIN player "homeMan3" ON fixture."homeMan3" = "homeMan3".id LEFT JOIN ${seasonPlayers} "homeMan3Season" ON "homeMan3Season".id = "homeMan3".id JOIN player "homeMan4" ON fixture."homeMan4" = "homeMan4".id LEFT JOIN ${seasonPlayers} "homeMan4Season" ON "homeMan4Season".id = "homeMan4".id JOIN player "homeLady1" ON fixture."homeLady1" = "homeLady1".id LEFT JOIN ${seasonPlayers} "homeLady1Season" ON "homeLady1Season".id = "homeLady1".id JOIN player "homeLady2" ON fixture."homeLady2" = "homeLady2".id LEFT JOIN ${seasonPlayers} "homeLady2Season" ON "homeLady2Season".id = "homeLady2".id
            UNION ALL
                SELECT fixture.id, fixture.date, fixture."awayTeam" AS "Team", fixture."homeTeam" AS "Opposition", CONCAT("awayMan1".first_name, ' ', "awayMan1".family_name) AS "Man1", CASE WHEN "awayMan1Season".id IS NULL THEN "awayMan1".rank ELSE "awayMan1Season".rank END AS "Man1Rank", CASE WHEN "awayMan1Season".id IS NULL THEN "awayMan1".team ELSE "awayMan1Season".team END AS "Man1TeamId", CONCAT("awayMan2".first_name, ' ', "awayMan2".family_name) AS "Man2", CASE WHEN "awayMan2Season".id IS NULL THEN "awayMan2".rank ELSE "awayMan2Season".rank END AS "Man2Rank", CASE WHEN "awayMan2Season".id IS NULL THEN "awayMan2".team ELSE "awayMan2Season".team END AS "Man2TeamId", CONCAT("awayMan3".first_name, ' ', "awayMan3".family_name) AS "Man3", CASE WHEN "awayMan3Season".id IS NULL THEN "awayMan3".rank ELSE "awayMan3Season".rank END AS "Man3Rank", CASE WHEN "awayMan3Season".id IS NULL THEN "awayMan3".team ELSE "awayMan3Season".team END AS "Man3TeamId", CONCAT("awayMan4".first_name, ' ', "awayMan4".family_name) AS "Man4", CASE WHEN "awayMan4Season".id IS NULL THEN "awayMan4".rank ELSE "awayMan4Season".rank END AS "Man4Rank", CASE WHEN "awayMan4Season".id IS NULL THEN "awayMan4".team ELSE "awayMan4Season".team END AS "Man4TeamId", CONCAT("awayLady1".first_name, ' ', "awayLady1".family_name) AS "Lady1", CASE WHEN "awayLady1Season".id IS NULL THEN "awayLady1".rank ELSE "awayLady1Season".rank END AS "Lady1Rank", CASE WHEN "awayLady1Season".id IS NULL THEN "awayLady1".team ELSE "awayLady1Season".team END AS "Lady1TeamId", CONCAT("awayLady2".first_name, ' ', "awayLady2".family_name) AS "Lady2", CASE WHEN "awayLady2Season".id IS NULL THEN "awayLady2".rank ELSE "awayLady2Season".rank END AS "Lady2Rank", CASE WHEN "awayLady2Season".id IS NULL THEN "awayLady2".team ELSE "awayLady2Season".team END AS "Lady2TeamId"
                FROM fixture JOIN player "awayMan1" ON fixture."awayMan1" = "awayMan1".id LEFT JOIN ${seasonPlayers} "awayMan1Season" ON "awayMan1Season".id = "awayMan1".id JOIN player "awayMan2" ON fixture."awayMan2" = "awayMan2".id LEFT JOIN ${seasonPlayers} "awayMan2Season" ON "awayMan2Season".id = "awayMan2".id JOIN player "awayMan3" ON fixture."awayMan3" = "awayMan3".id LEFT JOIN ${seasonPlayers} "awayMan3Season" ON "awayMan3Season".id = "awayMan3".id JOIN player "awayMan4" ON fixture."awayMan4" = "awayMan4".id LEFT JOIN ${seasonPlayers} "awayMan4Season" ON "awayMan4Season".id = "awayMan4".id JOIN player "awayLady1" ON fixture."awayLady1" = "awayLady1".id LEFT JOIN ${seasonPlayers} "awayLady1Season" ON "awayLady1Season".id = "awayLady1".id JOIN player "awayLady2" ON fixture."awayLady2" = "awayLady2".id LEFT JOIN ${seasonPlayers} "awayLady2Season" ON "awayLady2Season".id = "awayLady2".id) AS "playerNames" join ${sql("team" + seasonName)}  "homeTeam" ON "playerNames"."Team" = "homeTeam".id join ${sql("team" + seasonName)}  "awayTeam" ON "playerNames"."Opposition" = "awayTeam".id left join ${sql("team" + seasonName)}  "Man1Team" on "playerNames"."Man1TeamId" = "Man1Team".id left join ${sql("team" + seasonName)}  "Man2Team" on "playerNames"."Man2TeamId" = "Man2Team".id left join ${sql("team" + seasonName)}  "Man3Team" on "playerNames"."Man3TeamId" = "Man3Team".id left join ${sql("team" + seasonName)}  "Man4Team" on "playerNames"."Man4TeamId" = "Man4Team".id left join ${sql("team" + seasonName)}  "Lady1Team" on "playerNames"."Lady1TeamId" = "Lady1Team".id left join ${sql("team" + seasonName)}  "Lady2Team" on "playerNames"."Lady2TeamId" = "Lady2Team".id) AS "fixturePlayers" join ${sql("club" + seasonName)} club ON club.id = "fixturePlayers"."clubId") AS c join season on
    ${
      fixtureObj.club !== undefined 
        ? sql` c.name like ${fixtureObj.club}`
        : sql` c.name like '%'`
    }
    ${
      fixtureObj.team !== undefined 
        ? sql` and c."teamName" like ${fixtureObj.team}`
        : sql``
    }
    ${
      !fixtureObj.season || fixtureObj.season == seasonModel.current() 
      ? sql` and season.name = ${seasonModel.current()} AND c.date > season."startDate" AND c.date < season."endDate"`
      : sql` and season.name = ${fixtureObj.season} AND c.date > season."startDate" AND c.date < season."endDate"`
    }
    ORDER BY "teamName" , date DESC
    ${
      !fixtureObj.limit
      ? sql``
      : sql` limit ${fixtureObj.limit}`
    }
    `.catch(err => {
      // console.log(err)
      // console.log(err.query)
      return done(err)
    })
    // See the note on the same guard in getFixtureDetails: without it a failed query
    // called done twice and the controller's row.map killed the process.
    if (!rows) { return; }
    done(null,rows);
  }

  /**
   * Where a published result goes on Meta: the targets configured on this service, in the
   * order they are posted.
   *
   * The Instagram Story is a THIRD target, not part of the Instagram one, so a story that
   * fails beside a feed post that worked is reported as exactly that. Off unless
   * SOCIAL_POST_STORY is 'true'. The Facebook Page story (SOCIAL_POST_FB_STORY) is already in
   * configuredTargets(). Read when a result is queued, to decide which rows to write, and
   * again when the job posts one, for the credentials.
   */
  function resultTargets() {
    const meta = require('../utils/metaPublisher');
    const ig = meta.targets().instagram;
    const story = process.env.SOCIAL_POST_STORY === 'true' && ig
      ? { ...ig, name: 'Instagram story', kind: 'instagram-story' } : null;
    return [...meta.configuredTargets(), story].filter(Boolean);
  }
  exports.resultTargets = resultTargets;

  // `#tbl`, not `#tdbl`. Two spellings were live: the result CARD draws `#tbl`
  // (controllers/social_controller.js) and this message posted `#tdbl`, so the same
  // result went out hashtagged two different ways. `#tbl` is the one the league uses.
  //
  // Links to the division's results page, where the result sits beside the rest of its
  // week. It linked to the homepage until Nov 2026, a page the reader then had to navigate
  // away from to find what they came for.
  function resultMessage(r) {
    return `Result: ${r.homeTeam} vs ${r.awayTeam} : ${r.homeScore}-${r.awayScore} #tameside #badminton #tbl #result #bulutangkis #badminton🏸 #badmintonclub ${absoluteUrl(divisionResultsPath(r.division))}`;
  }

  /**
   * What a result post carries, in the shape `metaPublisher.publishEverywhere` takes.
   *
   * Built through the helpers and percent-encoded. Interpolated raw, "Hyde A" puts a
   * literal space in the URL and Facebook answers `Missing or invalid image file
   * (324, OAuthException)` — the endpoint is fine, the URL is not.
   */
  exports.resultPostContent = function(r) {
    return {
      imageUrls: absoluteUrl(resultImagePath(r)),
      message: resultMessage(r),
      storyImageUrl: absoluteUrl(resultStoryImagePath(r)),
    };
  };

  /**
   * Announce a published result — directly to Meta, or through the Make.com webhook.
   *
   * ── This never calls back with an error, and that is deliberate ─────────────
   *
   * The result is already committed by the time this runs, and the caller in
   * fixtureController is a nest of `if (err) res.send(err)` with no `return`: an error here
   * used to send a body and then carry on to `res.render`, which throws
   * ERR_HTTP_HEADERS_SENT from inside a callback — outside the request chain, so it kills
   * the process. A captain would see a failure for a submission that had worked, if the
   * container survived long enough to tell him.
   *
   * So a social-post failure is loud in the logs and in Sentry, and silent in the response.
   * The Stockport site reaches the same place via `utils/afterCommit.js`; this repo has no
   * equivalent, so the separation is made here.
   */
  exports.sendResultZap = async function(zapObject, done){
    if (typeof zapObject.homeTeam === 'undefined') {
      return done(null, { sent: false, reason: "no homeTeam — nothing to announce" });
    }
    if (zapObject.host == '127.0.0.1:8080'){
      console.log("zap not sent!");
      return done(null, { sent: false, reason: 'test env' });
    }

    const { imageUrls: imgGen, message } = exports.resultPostContent(zapObject);

    // The publish request waits on this. Grep Cloud Logging for `[timing]`.
    const started = Date.now();
    const timed = (result) => {
      console.log(`[timing] publish: result-announcement ${Date.now() - started}ms ${result.sent ? 'ok' : 'failed'}`);
      return done(null, result);
    };

    try {
      // ── Direct, or through Make.com ──────────────────────────────────────────
      //
      // `SOCIAL_POST_DIRECT=true` posts from here instead of handing the job to a Make.com
      // scenario, and turning one on turns the other off — they are the same change, not
      // two. **No Make edit is needed, now or later**: that scenario is webhook-triggered
      // and routes on `imgUrl` containing `tameside-badminton`, so when we stop sending,
      // our route simply stops firing. Stockport's already has.
      //
      // Unset keeps the old path, so a rollback is one environment variable rather than one
      // deploy — which matters because this runs when a captain publishes a result, and a
      // bad week is a week of missing posts nobody notices.
      //
      // **Direct means queued** (Stockport's HARD-47). Posting here, inside the request that
      // publishes the result, put four Meta targets one after another in front of the 60 s
      // cut. So this writes one `social_result_post` row per configured target and returns,
      // and `tbl-results-meta` posts them (controllers/metaResultsController.js). Nothing may
      // be posted from here after the response either: Cloud Run throttles the CPU once a
      // response is sent, so the work would stall or die without a sound.
      if (process.env.SOCIAL_POST_DIRECT === 'true') {
        const configured = resultTargets();

        // **No targets is a failure, not a quiet success.** `SOCIAL_POST_DIRECT` lives in the
        // Cloud Run service config and the credentials live in `.env`, which is gitignored and
        // never deployed — so setting the flag without copying the credentials across is the
        // easy mistake, and on the Stockport side it produced a service that took the direct
        // path, found nothing to post to, posted nowhere, and reported success.
        //
        // There is deliberately NO fallback to Make.com. A fallback hides the misconfiguration
        // until it bites somewhere less convenient.
        if (!configured.length) {
          throw new Error(
            'SOCIAL_POST_DIRECT is set but no Meta credentials are configured, so this result ' +
            'would have been posted nowhere. Set META_TAMESIDE_PAGE_ID and ' +
            'META_TAMESIDE_PAGE_TOKEN on the service, or unset SOCIAL_POST_DIRECT to go back ' +
            'through Make.com.');
        }
        if (!zapObject.fixtureId) throw new Error('sendResultZap needs the fixture id to queue the post');

        const queued = await SocialResultPost.enqueue(zapObject.fixtureId, configured.map(t => t.kind));
        console.log(`result for fixture ${zapObject.fixtureId} queued for`, queued.map(q => q.target).join(', ') || 'nothing new');
        return timed({ sent: true, via: 'queue', queued: queued.map(q => q.target) });
      }

      await fetch('https://hook.integromat.com/uihmc7g54i8xrvdvpsec2f6ejfqul70g', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imgGen,
          message,
          // `imgUrl` used to name a PNG under /static/images/generated/ — the container's
          // own disk, so it 404'd for anything but the instance that drew it. Pointed at
          // `imgGen` rather than deleted, because removing a field from a live webhook
          // payload is a change to somebody else's scenario: this way a step that reads it
          // starts working instead of failing, and it still contains `tameside-badminton`,
          // which is what the scenario routes on. Drop it once Make is retired.
          imgUrl: imgGen,
        })
      });

      // The self-fetch of the image that used to sit here is gone. It pulled ~150KB back
      // as a *string* purely to make the route write its PNG to local disk, and handed that
      // string to the callback, which ignores it. Make fetches `imgGen` itself.
      return timed({ sent: true, via: 'make.com' });
    } catch (err) {
      console.error('result announcement failed:', err.message);
      try { require('@sentry/node').captureException(err); } catch (_) { /* Sentry is a no-op without a DSN */ }
      return timed({ sent: false, reason: err.message });
    }
  }

  // A Lewis Shield tie's handicap (lewis_handicap, keyed by fixture) follows it to the row
  // that replaces it, or the secretary's figure would sit on the superseded original.
  async function moveLewisHandicap(tx, fromId, toId) {
    await tx`UPDATE lewis_handicap SET fixture = ${toId} WHERE fixture = ${fromId}`;
  }

  /**
   * Rearrange a fixture: no date marks it 'rearranging'; a date marks it 'rearranged'
   * (the superseded original) and inserts a fresh 'outstanding' row on the new date.
   *
   * A 'rearranging' row must be matchable as well as an 'outstanding' one — "we're
   * rearranging" followed later by "here's the date" is the normal sequence. Matching
   * only 'outstanding' left the original stuck at 'rearranging' beside the new row
   * (Disley A v Medlock A, fixture 6068, Oct 2026). The insert only happens if the
   * update matched, and takes the team ids from that row, in one transaction: before,
   * a miss still inserted, minting a duplicate fixture.
   */
  exports.rearrangeByTeamNames = async function(updateObj,done){
    const newDate = updateObj && updateObj.date ? updateObj.date : null;
    try {
      const result = await sql.begin(async (tx) => {
        const [original] = await tx`
          UPDATE fixture SET status = ${newDate ? 'rearranged' : 'rearranging'}
          WHERE id = (
            SELECT fixture.id FROM fixture
            JOIN season ON (fixture.date > season."startDate" AND fixture.date < season."endDate")
            JOIN team "homeTeam" ON fixture."homeTeam" = "homeTeam".id
            JOIN team "awayTeam" ON fixture."awayTeam" = "awayTeam".id
            WHERE season.name = ${seasonModel.current()}
              AND fixture.status IN ('outstanding', 'rearranging')
              AND "homeTeam".name = ${updateObj.hometeam}
              AND "awayTeam".name = ${updateObj.awayteam}
            ORDER BY fixture.date
            LIMIT 1)
          RETURNING id, "homeTeam", "awayTeam", lewis_round`;
        if (!original) {
          const err = new Error('No outstanding fixture found for ' + updateObj.hometeam + ' v ' + updateObj.awayteam);
          err.status = 404;
          throw err;
        }
        if (!newDate) return { id: original.id, status: 'rearranging' };
        const [fresh] = await tx`
          INSERT INTO fixture ("homeTeam", "awayTeam", "date", "status", lewis_round)
          VALUES (${original.homeTeam}, ${original.awayTeam}, ${newDate}, 'outstanding', ${original.lewis_round})
          RETURNING id`;
        await moveLewisHandicap(tx, original.id, fresh.id);
        return { id: original.id, status: 'rearranged', newFixture: fresh.id };
      });
      done(null, result);
    } catch (err) {
      if (!err.status) console.error('rearrange failed:', err.message);
      done(err);
    }
  }

  /**
   * The same rearrangement for a fixture already identified: /admin/rearrangements, where a
   * person has picked it from the candidates an email pointed at. By id because by name is
   * exactly where an email's "Racketeers B" for Racketeers A would go wrong. Ported from
   * Stockport's rearrangeById (league-site 679e460).
   *
   * Only a fixture still to be played can move: one already played, conceded or rearranged
   * is refused with 409, which is also what stops a second press of Apply (or a second tab)
   * archiving the replacement's predecessor twice. The row is locked first, so two presses
   * cannot both pass that check. A Lewis Shield tie moves like any league fixture (it is
   * one): the replacement keeps its `lewis_round` and any handicap already set.
   *
   * `withinTransaction(tx, result)` runs after the write in the same transaction, so the
   * caller's record of it commits or rolls back with it. Resolves
   * { action: 'rearranged' | 'rearranging', fixtureId, replacementId, date }.
   */
  exports.rearrangeById = async function (fixtureId, date, withinTransaction) {
    const fail = (status, message) => Object.assign(new Error(message), { status });
    if (!Number.isInteger(fixtureId) || fixtureId <= 0) throw fail(400, 'fixture id must be a positive integer');
    const newDate = date == null ? '' : String(date).trim();
    if (newDate && !/^\d{4}-\d{2}-\d{2}$/.test(newDate)) throw fail(400, 'invalid date — expected YYYY-MM-DD');

    return sql.begin(async (tx) => {
      const [fixture] = await tx`
        SELECT id::int AS id, "homeTeam", "awayTeam", status, "homeScore", lewis_round,
               to_char(date, 'YYYY-MM-DD') AS day
        FROM fixture WHERE id = ${fixtureId} FOR UPDATE`;
      if (!fixture) throw fail(404, `no fixture ${fixtureId}`);
      const status = fixture.status || 'outstanding';
      if (fixture.homeScore != null || !['outstanding', 'rearranging'].includes(status)) {
        throw fail(409, `fixture ${fixtureId} is already ${fixture.homeScore != null ? 'played' : status}`);
      }
      if (newDate && newDate === fixture.day) throw fail(400, 'the new date is the date it already has');

      let result;
      if (!newDate) {
        await tx`UPDATE fixture SET status = 'rearranging' WHERE id = ${fixtureId}`;
        result = { action: 'rearranging', fixtureId, replacementId: null, date: null };
      } else {
        await tx`UPDATE fixture SET status = 'rearranged' WHERE id = ${fixtureId}`;
        // A wall-clock string, as rearrangeByTeamNames inserts: a JS Date would be converted
        // through the process's zone and could land a day early over BST.
        const [fresh] = await tx`
          INSERT INTO fixture ("homeTeam", "awayTeam", "date", "status", lewis_round)
          VALUES (${fixture.homeTeam}, ${fixture.awayTeam}, ${newDate}, 'outstanding', ${fixture.lewis_round})
          RETURNING id::int AS id`;
        await moveLewisHandicap(tx, fixtureId, fresh.id);
        result = { action: 'rearranged', fixtureId, replacementId: fresh.id, date: newDate };
      }
      if (withinTransaction) await withinTransaction(tx, result);
      return result;
    });
  };


  // NOTE: this INNER JOINs `game`, so it returns nothing for a fixture whose individual
  // games were never recorded — 366 of 652 fixtures at the time of writing. Most are the
  // 2023-24 archive (180/180, predating game-level capture) and the unplayed 2026-27
  // season, but 42 are conceded/void fixtures in seasons that DO have game data, so this
  // keeps happening. Zero rows here does not mean the fixture is absent; use
  // getFixtureSummaryById for that. (Sentry TAMESIDE-NODE-3.)
  exports.getScorecardDataById = async function(fixtureId,done){
   let result = await sql`select "fixture".date,
"homeTeam".name as "homeTeam",
"awayTeam".name as "awayTeam",
concat("homePlayer1"."first_name", ' ',"homePlayer1"."family_name") as "homePlayer1",
concat("homePlayer2"."first_name", ' ',"homePlayer2"."family_name") as "homePlayer2",
concat("awayPlayer1"."first_name", ' ',"awayPlayer1"."family_name") as "awayPlayer1",
concat("awayPlayer2"."first_name", ' ',"awayPlayer2"."family_name") as "awayPlayer2",
game."homeScore" as "homeScore",
game."awayScore" as "awayScore",
"fixture"."homeScore" as "totalHomeScore",
"fixture"."awayScore" as "totalAwayScore"
from 
"fixture" join 
team "homeTeam" on "fixture"."homeTeam" = "homeTeam".id join
team "awayTeam" on "fixture"."awayTeam" = "awayTeam".id join
game on game."fixture" = ${fixtureId} AND game."fixture" = "fixture".id join
"player" "homePlayer1" on game."homePlayer1" = "homePlayer1".id join
"player" "homePlayer2" on game."homePlayer2" = "homePlayer2".id join
"player" "awayPlayer1" on game."awayPlayer1" = "awayPlayer1".id join
"player" "awayPlayer2" on game."awayPlayer2" = "awayPlayer2".id
order by game.id`.catch(err => {
        console.log(err)
        console.log(err.query)
        return done(err)
      })
      if (!result) { return; }
      done(null,result);
  }


  // Scorecards with no photo yet. A captain sees the ones filed under their own login
  // address whose fixture is still open; a superadmin sees every one. That used to be
  // decided by the login address being `stockport.badders.results@` — the OTHER league's
  // mailbox, inherited with the code — so from Tameside's own results mailbox a blanked
  // photo never showed up to be replaced.
  exports.getMissingScorecardPhotos = async function(email, seeAll, done){
    let result
    try {
    result = await sql`select
  fixture.id as fixtureid,
  fixture.status,
  scorecardstore.id,
  scorecardstore.date,
  scorecardstore."scoresheet-url",
  scorecardstore.email,
  "homeTeam".name as "homeTeam",
  "awayTeam".name as "awayTeam"
from
  scorecardstore
  join team "homeTeam" on scorecardstore."homeTeam" = "homeTeam".id
  join team "awayTeam" on scorecardstore."awayTeam" = "awayTeam".id
  join fixture on (
    scorecardstore.date = fixture.date
    and fixture."homeTeam" = scorecardstore."homeTeam"
    AND fixture."awayTeam" = scorecardstore."awayTeam"
  )
where
  "scoresheet-url" = ''
  ${
    seeAll ?
    sql`` :
    sql`and email = ${email} 
  and status not like 'complete'`
  }
`
    } catch (err) {
      return done(err)
    }
    done(null,result);
   }

   // try/catch rather than `.catch(err => done(err))`, which called done(err) and then
   // fell through to done(null, undefined) as well.
   exports.updateScorecardPhoto = async function(id,imgurl,done){
    let result
    try {
      result = await sql`update scorecardstore set "scoresheet-url" = ${imgurl} where id = ${id}`
    } catch (err) {
      return done(err)
    }
    done(null,result);
}

/* ------------------------------------------------------------------ *
 * The two weekly social posts.
 *
 * Both return a promise rather than taking a `done` callback, because both
 * callers are `async` controllers. The callback style in the rest of this
 * file exists for the older render paths; there is nothing to be gained by
 * wrapping a promise in a callback and then promisifying it again at the
 * other end.
 *
 * **Both windows are computed in SQL, in Europe/London, and neither goes
 * anywhere near a JS Date.** `fixture.date` is a timestamp at local midnight,
 * so a JS-side window built with `new Date()` slips a day under BST — the
 * same trap the registration digest's hand-rolled date formatting exists to
 * avoid. `date_trunc('day', NOW() AT TIME ZONE 'Europe/London')` gives the
 * calendar day the league is actually on.
 * ------------------------------------------------------------------ */

/**
 * The coming week's fixtures, for the Sunday fixtures post.
 *
 * `dayLabel` is formatted in SQL for the same reason the window is: the card
 * groups its rows under a night heading and prints a date range in the
 * header, and both have to agree with the rows underneath them. Formatting
 * in Postgres means one answer, in one timezone, with no ICU version of
 * Node able to change its shape underneath the picture.
 *
 * Unplayed only (`homeScore IS NULL`) and only 'outstanding', never a fixture
 * that is being moved: announcing a match that has already been rearranged away
 * is worse than announcing nothing. An allowlist, so a later status stays off.
 */
exports.getUpcomingWeek = async function () {
  return await sql`SELECT
      fixture.id,
      fixture.date,
      to_char(fixture.date, 'Dy FMDD Mon') AS "dayLabel",
      "homeTeam".name AS "homeTeam",
      "awayTeam".name AS "awayTeam",
      "homeClub".name AS "homeClub",
      "awayClub".name AS "awayClub",
      division.name AS "divisionName"
    FROM fixture
      JOIN team "homeTeam" ON fixture."homeTeam" = "homeTeam".id
      JOIN team "awayTeam" ON fixture."awayTeam" = "awayTeam".id
      LEFT JOIN club "homeClub" ON "homeTeam".club = "homeClub".id
      LEFT JOIN club "awayClub" ON "awayTeam".club = "awayClub".id
      LEFT JOIN division ON "homeTeam".division = division.id
    WHERE fixture."homeScore" IS NULL
      AND fixture.status = 'outstanding'
      AND fixture.date >= date_trunc('day', NOW() AT TIME ZONE 'Europe/London')
      AND fixture.date <  date_trunc('day', NOW() AT TIME ZONE 'Europe/London') + INTERVAL '7 days'
    ORDER BY fixture.date, "homeTeam".name`;
};

/**
 * The week just gone, for the results video.
 *
 * The seven days ENDING today, so a result published this morning is in
 * the video that goes out this afternoon.
 *
 * **`- 6 days`, not `- 7`.** Today counts as one of the seven, so seven
 * days back from the start of today spans eight calendar days and
 * consecutive weekly runs overlap by one. Checked against the real
 * schedule: a run on Mon 21 Sep covered 14-21 Sep and a run on Mon 28
 * covered 21-28, so a Monday result entered before the 18:00 post
 * appeared in two consecutive videos. Most of this league's fixtures
 * are played Monday to Wednesday, so the overlapping day is not a
 * quiet one.
 *
 * `homeScore IS NOT NULL` rather than a status test. A conceded match has a
 * score and belongs in the video; a match sitting at 'complete' with no score
 * entered is a card reading "null - null", which is precisely the class of
 * silent wrongness that produced the `NaN` column on the league tables.
 */
exports.getWeekResults = async function () {
  return await sql`SELECT
      fixture.id,
      fixture.date,
      to_char(fixture.date, 'Dy FMDD Mon') AS "dayLabel",
      "homeTeam".name AS "homeTeam",
      "awayTeam".name AS "awayTeam",
      fixture."homeScore",
      fixture."awayScore",
      division.name AS "divisionName"
    FROM fixture
      JOIN team "homeTeam" ON fixture."homeTeam" = "homeTeam".id
      JOIN team "awayTeam" ON fixture."awayTeam" = "awayTeam".id
      LEFT JOIN division ON "homeTeam".division = division.id
    WHERE fixture."homeScore" IS NOT NULL
      AND fixture."awayScore" IS NOT NULL
      AND fixture.status NOT IN ('rearranged', 'rearranging', 'void')
      AND fixture.date >= date_trunc('day', NOW() AT TIME ZONE 'Europe/London') - INTERVAL '6 days'
      AND fixture.date <  date_trunc('day', NOW() AT TIME ZONE 'Europe/London') + INTERVAL '1 day'
    ORDER BY fixture.date, "homeTeam".name`;
};
