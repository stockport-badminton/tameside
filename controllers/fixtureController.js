let Fixture = require("../models/fixture");
let Division = require("../models/division");
let Team = require("../models/teams");
let Player = require("../models/players");
let Game = require("../models/game");
let HomepageContent = require("../models/homepageContent");
const ejs = require('ejs');
const ICAL = require("ical.js");
const seasonModel = require("../models/season");

const { body, validationResult } = require("express-validator");
const { sanitizeBody } = require("express-validator");
const { hasWinner, hasValidMargin } = require("../utils/scorecardValidation");
// Shared with every other admin-gated controller — utils/authz.js owns the claim key.
const Sentry = require('@sentry/node');
const eloChain = require('../utils/eloChain');
const push = require('../utils/push');
const authz = require("../utils/authz");
const { isSuperAdmin } = authz;

const promisify = (fn) => (...args) => new Promise((resolve, reject) =>
  fn(...args, (err, result) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(result))));

// Render the 404 page from inside a handler, for a URL that routed fine but names a
// fixture that isn't there. Now shared with teamController's Lewis route — see
// utils/render404.js for why the no-store header matters.
const render404 = require('../utils/render404');
const crypto = require('crypto');
// Absolute urls for emails and rel=canonical. NOT req.headers.host: Firebase Hosting
// rewrites Host to the Cloud Run hostname, so that produced *.a.run.app links, which
// break the Auth0 round trip — a different origin is a different cookie jar, so the
// session holding `returnTo` never comes back. See utils/siteUrl.js.
const { siteUrl, absoluteUrl, canonicalFor, divisionTablePath, divisionResultsPath, eventPath } = require('../utils/siteUrl');
const League = require('../models/league');
const TeamStrength = require('../models/teamStrength');
const structuredData = require('../utils/structuredData');
const { buildPreview } = require('../utils/fixturePreview');
const { CATEGORY_GAMES } = require('../utils/teamStrength');
const { shortDate, isoDay } = require('../utils/ukDate');
const { resultImagePath } = require('../utils/socialPaths');
// One mailer for every league email; templates compile from emails/*.mjml.
const mailer = require('../utils/mailer');
const log = require('../utils/log');
const lewisBracket = require('../utils/lewisBracket');

// Test-only seam: exposes the same client instance the module sends through, so tests can
// stub `.post` (mock.method) instead of hitting the real Mailjet API. It MUST be the very
// client utils/mailer.js uses — a separate instance would leave the stub intercepting
// nothing while real mail went out.
exports._mailjetClientForTesting = mailer.client;

// Test seams for the duplicate-player message (test/scorecard-duplicate-message.test.js).
exports._namePlayersInErrorsForTesting = (...args) => namePlayersInErrors(...args);
exports._duplicateNamePlaceholderForTesting = () => DUPLICATE_NAME_PLACEHOLDER;

// Turn a scorecard submission into something an email can name.
//
// The form posts team and division IDS, so an email built straight from req.body can only
// manage "a new scorecard has been uploaded" — which is what the old one said, and why the
// results secretary had to open the site to find out which match it was.
//
// Never rejects: a failed lookup falls back to the id. An email naming the match is better
// than the old one; an email that fails to send because a lookup timed out is worse.
//
// The score is counted from the SUBMITTED GAMES rather than read from fixture.homeScore —
// at this point the row is a draft in scorecardstore and no fixture score exists yet. It is
// labelled "games" in the email so it cannot be mistaken for the league's own match score,
// which is set later when the result is confirmed.
async function describeFixtureFromBody(body) {
  const described = {
    homeTeamName: 'Team ' + body.homeTeam,
    awayTeamName: 'Team ' + body.awayTeam,
    divisionName: null,
    playedOn: null,
    scoreLabel: 'games',
  };

  let home = 0, away = 0;
  for (let g = 1; g <= 18; g++) {
    const h = parseInt(body[`Game${g}homeScore`], 10);
    const a = parseInt(body[`Game${g}awayScore`], 10);
    if (Number.isInteger(h) && Number.isInteger(a)) { if (h > a) home++; else if (a > h) away++; }
  }
  described.homeScore = home;
  described.awayScore = away;

  try {
    const [homeRows, awayRows] = await Promise.all([
      getTeamByIdP(body.homeTeam), getTeamByIdP(body.awayTeam),
    ]);
    if (homeRows && homeRows[0] && homeRows[0].name) described.homeTeamName = homeRows[0].name;
    if (awayRows && awayRows[0] && awayRows[0].name) described.awayTeamName = awayRows[0].name;
  } catch (err) {
    log.warn({ err }, '[email] team name lookup failed');
  }
  try {
    const rows = await getDivisionByIdP(body.division);
    if (rows && rows[0] && rows[0].name) described.divisionName = rows[0].name;
  } catch (err) {
    log.warn({ err }, '[email] division name lookup failed');
  }
  if (body.date) {
    const when = new Date(body.date);
    if (!Number.isNaN(when.getTime())) {
      described.playedOn = when.toLocaleDateString('en-GB',
        { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    }
  }
  return described;
}


const getDivisionsP = promisify(Division.getAllAndSelectedById);
const getTeamByIdP = promisify(Team.getById);
const getDivisionByIdP = promisify(Division.getById);
const getScorecardByIdP = promisify(Fixture.getScorecardById);
const getTeamsP = promisify(Team.getAllAndSelectedById);
// getEligiblePlayersAndSelectedById takes its callback as the 5th arg, with
// the optional third/fourth player ids trailing after it — promisify()
// assumes the callback is last, so this one needs its own wrapper.
function getEligiblePlayersP(first, second, teamId, gender, third, fourth) {
  return new Promise((resolve, reject) => {
    Player.getEligiblePlayersAndSelectedById(
      first, second, teamId, gender,
      (err, result) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(result)),
      third, fourth
    );
  });
}

// express-validator adapters — applied to each away-score field, they pull the
// paired home score from the body and defer to the pure rules (returning a
// boolean: true = valid, false = validation fails).
function greaterThan21(value, { req, path }) {
  return hasWinner(req.body[path.replace("away", "home")], value);
}

function differenceOfTwo(value, { req, path }) {
  return hasValidMargin(req.body[path.replace("away", "home")], value);
}

// Card order (1-18); the label is used in that game's validation messages,
// e.g. Game7awayScore fails with "First Mixed 1:...".
const GAME_LABELS = [
  "First Mens 1", "First Mens 2",
  "First Ladies 1", "First Ladies 2",
  "Second Mens 1", "Second Mens 2",
  "First Mixed 1", "First Mixed 2",
  "Second Mixed 1", "Second Mixed 2",
  "Third Mixed 1", "Third Mixed 2",
  "Fourth Mixed 1", "Fourth Mixed 2",
  "Third Mens 1", "Third Mens 2",
  "Fourth Mens 1", "Fourth Mens 2",
];

function gameScoreValidators(gameNumber, label) {
  return [
    body(`Game${gameNumber}homeScore`)
      .isInt({ min: 0, max: 30 })
      .withMessage("must be between 0 and 30"),
    body(`Game${gameNumber}awayScore`)
      .isInt({ min: 0, max: 30 })
      .withMessage("must be between 0 and 30")
      .custom(differenceOfTwo)
      .withMessage(`${label}:winning score isn't 2 greater than losing score`)
      .custom(greaterThan21)
      .withMessage(`${label}:one of the teams needs to score at least 21`),
  ];
}

// A player field can't hold the same player as any other field in its group
// (0 means "no player chosen", so it's exempt from the duplicate check).
// 0 is the "No Player Home Team" / "No Player Away Team" option, which is how a captain
// records a side that turned up short. It is NOT a duplicate: several slots can
// legitimately be empty in the same match, so 0 skips the check entirely.
//
// This used to `return false` for 0, which failed validation with
// "can't use the same player more than once" — so the workflow captains are told to use
// could never succeed on this form, and the message did not hint at why. It is the first
// step of the trap that ended in a 500 loop: the rejection re-rendered the form with a
// poisoned dropdown (see views/partials/scorecard-player-options.ejs) and every retry
// then died in the error branch below.
//
// THE MESSAGE NAMES BOTH SLOTS: "Away Man 2: that player is already down as Away Man 1",
// and namePlayersInErrors() below upgrades "that player" to the actual name once the
// rosters have been fetched. The old wording was "can't use the same player more than
// once", identical for every field in the group, which told a captain something was wrong
// but not what or where — on a form with twelve player selects.
//
// STAYS SYNCHRONOUS, DELIBERATELY. Getting the name in here would mean a database lookup,
// which would make this an async validator — and express-validator judges an async
// validator on whether its promise REJECTS, so `return false` becomes a SILENT PASS. That
// is the trap the spam blocklists already fell into (models/spamControls,
// test/integration/spam-gate.test.js). It would also mean validation opening a connection
// on every duplicate, including under test, where the credentials are placeholders and
// repeated auth failures trip Supavisor's circuit breaker for everything sharing the
// pooler. The name is added later instead, from rows the error render fetches anyway, so
// it costs nothing and the trap never comes near this function.
//
// It throws rather than returning false so the message can be built per field, and there
// is no trailing `.withMessage()` — that would overwrite the thrown text with a static
// string again.
function noDuplicatePlayerValidator(field, group, labels) {
  const label = labels[field] || field;
  return body(field, "Please choose a player.")
    .isInt()
    .custom((value, { req }) => {
      if (value == 0) return true;
      const clash = group.find((other) => other !== field && value == req.body[other]);
      if (!clash) return true;
      throw new Error(`${label}: ${DUPLICATE_NAME_PLACEHOLDER} is already down as ${labels[clash] || clash}`);
    });
}

// The phrase the validator leaves for namePlayersInErrors() to replace. It is real
// English, so a message that never gets enriched still reads correctly.
const DUPLICATE_NAME_PLACEHOLDER = "that player";

// Put the player's NAME into the duplicate messages, using the roster rows the error
// render has already fetched for the selects. No extra queries, and nothing to go wrong if
// a name cannot be found — the message keeps the wording the validator wrote.
//
// express-validator gives each error the submitted `value`, which is the player id, so the
// only thing needed is an id -> name map over the rows already in hand.
function namePlayersInErrors(errorList, rosterRowSets) {
  const names = new Map();
  for (const rows of rosterRowSets) {
    for (const row of rows || []) {
      if (row && row.id != null) {
        names.set(String(row.id), `${row.first_name || ''} ${row.family_name || ''}`.replace(/\s+/g, ' ').trim());
      }
    }
  }
  return errorList.map((error) => {
    if (!error || typeof error.msg !== "string") return error;
    if (!error.msg.includes(DUPLICATE_NAME_PLACEHOLDER)) return error;
    const name = names.get(String(error.value));
    if (!name) return error;
    return Object.assign({}, error, {
      msg: error.msg.replace(DUPLICATE_NAME_PLACEHOLDER, name),
    });
  });
}

const MEN_FIELDS = ["homeMan1", "homeMan2", "homeMan3", "homeMan4", "awayMan1", "awayMan2", "awayMan3", "awayMan4"];
const LADY_FIELDS = ["homeLady1", "homeLady2", "awayLady1", "awayLady2"];
// One group for the whole card: a lady can fill an Open (Man) slot, but not that and a
// Ladies slot in the same match.
const LINE_UP_FIELDS = [...MEN_FIELDS, ...LADY_FIELDS];
const FIELD_LABELS = {
  homeMan1: "Home Man 1", homeMan2: "Home Man 2", homeMan3: "Home Man 3", homeMan4: "Home Man 4",
  awayMan1: "Away Man 1", awayMan2: "Away Man 2", awayMan3: "Away Man 3", awayMan4: "Away Man 4",
  homeLady1: "Home Lady 1", homeLady2: "Home Lady 2",
  awayLady1: "Away Lady 1", awayLady2: "Away Lady 2",
};

// The Mixed events reuse the singles players; these hidden fields carry
// those picks along and are checked for dupes within their own side only.
const HOME_MIXED_MAN_FIELDS = ["FirstMixedhomeMan1", "SecondMixedhomeMan2", "ThirdMixedhomeMan3", "FourthMixedhomeMan4"];
const AWAY_MIXED_MAN_FIELDS = ["FirstMixedawayMan1", "SecondMixedawayMan2", "ThirdMixedawayMan3", "FourthMixedawayMan4"];
const MIXED_MAN_LABELS = {
  FirstMixedhomeMan1: "First Mixed Home Man", SecondMixedhomeMan2: "Second Mixed Home Man",
  ThirdMixedhomeMan3: "Third Mixed Home Man", FourthMixedhomeMan4: "Fourth Mixed Home Man",
  FirstMixedawayMan1: "First Mixed Away Man", SecondMixedawayMan2: "Second Mixed Away Man",
  ThirdMixedawayMan3: "Third Mixed Away Man", FourthMixedawayMan4: "Fourth Mixed Away Man",
};
const MIXED_LADY_FIELDS = [
  "FirstMixedhomeLady1", "SecondMixedhomeLady2", "ThirdMixedhomeLady1", "FourthMixedhomeLady2",
  "FirstMixedawayLady1", "SecondMixedawayLady2", "ThirdMixedawayLady1", "FourthMixedawayLady2",
];

// A date can be a valid date and still be wrong: Stockport filed two cards as 2016 on
// 24 Nov 2026, read off the photo and not noticed (league-site 1796ff6). So it must be in
// the season (seasonModel.matchDateWindow) and not after tomorrow, a day's grace for a card
// filed around midnight. Synchronous and throwing: an async validator that returns false
// is a silent pass (see Spam and abuse controls in CLAUDE.md).
const ukDay = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
function matchDateIsPlausible(value) {
  const date = String(value).slice(0, 10);
  if (date > isoDay(new Date(Date.now() + 24 * 60 * 60 * 1000))) {
    throw new Error("The match date can't be in the future.");
  }
  const season = seasonModel.matchDateWindow();
  if (season && (date < season.from || date > season.to)) {
    throw new Error(`The match date must be in this season (${ukDay(season.from)} to ${ukDay(season.to)}). Please check the year.`);
  }
  return true;
}
exports._matchDateIsPlausible = matchDateIsPlausible;

exports.validateScorecard = [
  // isInt, not notEmpty: a placeholder's label is not empty, and a team that isn't an id
  // reaches a bigint query on the success path (the same crash as TAMESIDE-NODE-4).
  body("division").isInt().withMessage("Please choose a division."),
  // No .withMessage() after the .custom(): it would replace the thrown message.
  body("date").isISO8601().withMessage("Please choose a valid date.")
    .bail().custom(matchDateIsPlausible),
  body("homeTeam").isInt().withMessage("Please choose a home team."),
  body("awayTeam")
    .isInt()
    .withMessage("Please choose an away team.")
    .bail()
    .custom((value, { req }) => value != req.body.homeTeam)
    .withMessage("Home team and away team can't be the same."),
  ...GAME_LABELS.flatMap((label, i) => gameScoreValidators(i + 1, label)),
  ...LINE_UP_FIELDS.map((f) => noDuplicatePlayerValidator(f, LINE_UP_FIELDS, FIELD_LABELS)),
  ...HOME_MIXED_MAN_FIELDS.map((f) => noDuplicatePlayerValidator(f, HOME_MIXED_MAN_FIELDS, MIXED_MAN_LABELS)),
  ...AWAY_MIXED_MAN_FIELDS.map((f) => noDuplicatePlayerValidator(f, AWAY_MIXED_MAN_FIELDS, MIXED_MAN_LABELS)),
  ...MIXED_LADY_FIELDS.map((f) => body(f, "Please choose a player.").isInt()),
];

// Which upcoming fixtures are Lewis Shield ties: Map(fixture id -> { kind, round }), from
// utils/lewisBracket.fixtureLabels. A tie the draw has decided says "Lewis Shield"; one that
// depends on an earlier result says "Possible", since before a prelim is played both of the
// next round's fixtures are flagged. The draw is read only when a listed fixture is flagged,
// and a failure costs the labels, never the homepage.
async function upcomingLewisLabels(rows) {
  if (!(rows || []).some(f => f.lewis_round != null)) return new Map()
  try {
    const [bracket, meta, fixtures] = await Promise.all([
      promisify(Team.getLewisBracket)(),
      promisify(Team.getLewisMeta)(),
      Team.getLewisFixtures(),
    ])
    return lewisBracket.fixtureLabels({ bracket, prelimCount: meta.prelimCount, jValues: meta.jValues, fixtures })
  } catch (err) {
    log.warn({ err }, 'homepage: Lewis Shield labels failed')
    return new Map()
  }
}

exports.fixture_get_summary = function(req, res,next) {
  Fixture.getOutstandingScorecards(function(err,scorecards){
    if (err){
      log.error({ err }, 'homepage: outstanding scorecards lookup failed');
      next(err);
    }
    else {
  Fixture.getRecent(function(err,recentResults){
    if (err){
      log.error({ err }, 'homepage: recent results lookup failed');
      next(err);
    }
    else{
      Fixture.getupComing(function(err,upcomingFixtures){
        if (err){
          log.error({ err }, 'homepage: upcoming fixtures lookup failed');
          next(err);
        }
        else{
          HomepageContent.getActive(function(err,announcements){
            if (err){
              log.error({ err }, 'homepage: announcements lookup failed');
              next(err);
              return;
            }
            // No gallery fetch here. This used to await the Cloudinary Admin API on every
            // homepage request — uncached, no timeout — for a gallery homepage.ejs never
            // rendered. If the gallery is ever built, port Stockport's
            // utils/cloudinaryGallery.js (cached, hard deadline, never rejects) — HARD-43.
            upcomingLewisLabels(upcomingFixtures).then(function(lewisLabels){
            res.render('homepage', {
                static_path: '/static',
                title : "Homepage",
                pageDescription : "Inter-club badminton in and around Tameside.",
                documentTitle : "Tameside Badminton League | Fixtures, Results & Tables",
                metaDescription : "Inter-club badminton league for clubs across Tameside, Stockport, Macclesfield, Wilmslow and south Manchester. Fixtures, results, league tables and club nights.",
                result : recentResults,
                row : upcomingFixtures,
                scorecards:scorecards,
                announcements : announcements,
                lewisLabels : lewisLabels
            });
            }).catch(next)
          })
      }
    })
  }
})
}
})
};


// The results page's title, from names: "Fixtures & Results: Hyde B, Division 1, 2025/26".
// It used to concatenate the raw filter values, so a division read as its id
// ("Fixtures & Results: 20252026 9") and the unfiltered page ended in a bare colon.
// A team says more than its club, so the club is left out when both are given.
function resultsTitle({ division, season, club, team } = {}) {
  const decode = (v) => { try { return decodeURIComponent(String(v)); } catch (e) { return String(v); } };
  const parts = [];
  if (team) parts.push(decode(team));
  else if (club) parts.push(decode(club));
  if (division && !/^all$/i.test(division)) parts.push(division);
  if (/^\d{8}$/.test(String(season || ''))) parts.push(`${String(season).slice(0, 4)}/${String(season).slice(6)}`);
  return parts.length ? `Fixtures & Results: ${parts.join(', ')}` : 'Fixtures & Results';
}
exports._resultsTitle = resultsTitle;

exports.fixture_detail_byDivision = function (req, res, next) {
  let divisionString = "";
  let searchObj = {};
  if (req.params.division !== undefined) {
    divisionString = req.params.division.replace("-", " ");
    Division.getIdByURLParam(req.params.division, function (err, row) {
      if (row.length < 1) {
        delete req.params.division;
        searchObj = req.params;
      } else {
        searchObj = req.params;
        searchObj.division = row[0].id;
      }
      Fixture.getFixtureDetails(searchObj, function (err, result) {
        if (err) {
          next(err);
        } else {
          let today = new Date()
          today.setHours(0, 0, 0, 0);
          // Which fixture the table should open on: the next one due, or the most
          // recent if they're all in the past (`result` is date-ascending).
          //
          // A filter combination can legitimately match no fixtures at all - a club
          // with none in the chosen season, a status nothing currently has - and then
          // result[result.length - 1] is undefined. Reading .date off it threw, and
          // because this runs in a model callback rather than the request chain, the
          // throw escaped Express and took the whole process down instead of
          // rendering an empty table. Leave nearestDate unset in that case;
          // datatables.ejs already falls back to today when it's missing.
          let upcomingFixtures = result.filter(row => new Date(row.date) >= today);
          let nearestFixture = upcomingFixtures.length
            ? upcomingFixtures[0]
            : result[result.length - 1];
          var type = "";
          var jsonResult = "";
          // console.log(req.path);
          let divisionsArray = result
            .map((row) => row.division)
            .filter((division, index, arr) => arr.indexOf(division) == index);
          let griddedData = [];
          for (const division of divisionsArray) {
            // console.log(division);
            let gridFixtures = result.filter(
              (row) =>
                row.division == division &&
                row.status != "rearranged" &&
                row.id != 99999
            );
            // console.log(gridFixtures);
            gridFixtures.sort(function (x, y) {
              return (
                x.homeTeam.localeCompare(y.homeTeam) ||
                x.awayTeam.localeCompare(y.awayTeam)
              );
            });
            let gridTeams = gridFixtures
              .map((p) => p.homeTeam)
              .filter((homeTeam, index, arr) => arr.indexOf(homeTeam) == index);
            let gridDataElem = {};
            gridDataElem.teams = gridTeams;
            gridDataElem.fixtures = gridFixtures;
            gridDataElem.division =
              division == 7
                ? "Prem"
                : division == 8
                ? "Division 1"
                : division == 9
                ? "Division 2"
                : "Division 3";
            griddedData.push(gridDataElem);
          }
          // console.log(griddedData);
          if (req.path.indexOf("results-grid") > -1) {
            type = "-grid";
            jsonResult = JSON.stringify(griddedData);
          }
          res.status(200);
          let renderObject = {
            static_path: "/static",
            title: resultsTitle({ division: divisionString, season: req.params.season }),
            pageDescription:
              "Find out how the teams in your division have got on, and check when your next match is",
            result: result,
            jsonResult: griddedData,
            error: false,
            division: divisionString,
            tablePath: divisionTablePath(divisionString, req.params.season),
            nearestDate: nearestFixture ? nearestFixture.date : undefined
          };
          // `admin` is "has any site role", `superadmin` is the stronger one — the
          // view branches on both. Neither is set for a user with no role, so the
          // template's `typeof superadmin !== 'undefined'` guards still hold.
          if (req.path.search("admin") != -1 && authz.role(req) !== undefined) {
            renderObject.admin = true;
            renderObject.superadmin = authz.isSuperAdmin(req);
            renderObject.user = req.user;
            renderObject.mayOpenScorecard = mayOpenScorecard(req);
          }
          res.render("fixtures-results" + type, renderObject);
        }
      });
    });
  } else {
    // console.log(Object.entries(req.params))
    var convertedParams = req.params[0]
      .replace("Premier", "division-7")
      .replace("Division 1", "division-8")
      .replace("Division-1", "division-8")
      .replace("Division 2", "division-9")
      .replace("Division-2", "division-9")
      .replace("Division 3", "division-10")
      .replace("Division-3", "division-10")
      .replace(/(\/)(20\d\d20\d\d)/g, "$1season-$2");
    const pattern = /(\bPremier(?!\s|-\d)|Division(?:-|\s))(\d+)/g;
    // Finding matches using regex and replacing them
    const replacedMatches = [];
    const replacedString = req.params[0].replace(pattern, (match, p1, p2) => {
      let replacedMatch;
      if (p1 === "Premier") {
        replacedMatch = p1;
      } else {
        replacedMatch = `${p1.replace("-", " ")}${p2}`;
      }
      replacedMatches.push(replacedMatch);
      return replacedMatch;
    });
    let divisionString = "All";
    if (replacedMatches.length > 0) {
      divisionString = replacedMatches[0];
    }

    // console.log(regexParams)
    var searchArray = convertedParams.split("/");
    let searchObj = searchArray.reduce((acc, str) => {
      const [key, value] = str.split("-");
      return { ...acc, [key]: value };
    }, {});
    // Only the /admin view is club-scoped; the public results pages show everything.
    if (req.path.search("admin") != -1) {
      authz.scopeToAdminClub(req, searchObj);
    }
 // console.log(searchObj);
    Fixture.getFixtureDetails(searchObj, function (err, result) {
      if (err) {
        next(err);
      } else {
        let today = new Date()
        today.setHours(0, 0, 0, 0);
        // Same as the branch above: next fixture due, else the most recent, else
        // none at all when the filters match nothing. See the comment there.
        let upcomingFixtures = result.filter(row => new Date(row.date) >= today);
        let nearestFixture = upcomingFixtures.length
          ? upcomingFixtures[0]
          : result[result.length - 1];
        var type = "";
        var jsonResult = "";
        // console.log(req.path);
        let divisionsArray = result
          .map((row) => row.division)
          .filter((division, index, arr) => arr.indexOf(division) == index);
        // console.log(divisionsArray)
        let griddedData = [];
        for (const division of divisionsArray) {
          // console.log(division);
          let gridFixtures = result.filter(
            (row) =>
              row.division == division &&
              row.status != "rearranged" &&
              row.id != 99999
          );
          // console.log(gridFixtures)
          gridFixtures.sort(function (x, y) {
            return (
              x.homeTeam.localeCompare(y.homeTeam) ||
              x.awayTeam.localeCompare(y.awayTeam)
            );
          });
          let gridTeams = gridFixtures
            .map((p) => p.homeTeam)
            .filter((homeTeam, index, arr) => arr.indexOf(homeTeam) == index);
          let gridDataElem = {};
          gridDataElem.teams = gridTeams;
          gridDataElem.fixtures = gridFixtures;
          gridDataElem.division =
            division == 7
              ? "Prem"
              : division == 8
              ? "Division 1"
              : division == 9
              ? "Division 2"
              : "Division 3";
          griddedData.push(gridDataElem);
        }
        // console.log(griddedData);
        if (req.path.indexOf("results-grid") > -1) {
          type = "-grid";
          jsonResult = JSON.stringify(griddedData);
          // console.log(jsonResult)
        }
        const titleString = resultsTitle({
          division: divisionString,
          season: searchObj && searchObj.season,
          club: searchObj && searchObj.club,
          team: searchObj && searchObj.team,
        });
        let clubs = result.map(item => item.homeClub).filter((value, index, self) => self.indexOf(value) === index)
        let teams = result.map(item => item.homeTeam).filter((value, index, self) => self.indexOf(value) === index)
        let renderObject = {
          path: req.path,
          user: req.user,
          static_path: "/static",
          title: titleString,
          pageDescription:
            "Find out how the teams in your division have got on, and check when your next match is",
          result: result,
          clubs:clubs,
          teams:teams,
          filter:true,
          hideFilters:["gender","gametype"],
          jsonResult: griddedData,
          error: false,
          division: divisionString,
          // This division's table for the same season. The nav's Tables link is both.
          tablePath: divisionTablePath(divisionString, searchObj.season),
          nearestDate: nearestFixture ? nearestFixture.date : undefined
        };
        if (req.path.search("admin") != -1 && authz.role(req) !== undefined) {
          renderObject.admin = true;
          renderObject.superadmin = authz.isSuperAdmin(req);
          renderObject.user = req.user;
          renderObject.mayOpenScorecard = mayOpenScorecard(req);
        }
        res.status(200);
        res.render("fixtures-results" + type, renderObject);

      }
    });
  }
};

exports.fixture_calendars = function (req, res, next) {
  // console.log(Object.entries(req.params))
  var convertedParams = req.params[0]
    .replace("Premier", "division-7")
    .replace("Division 1", "division-8")
    .replace("Division-1", "division-8")
    .replace("Division 2", "division-9")
    .replace("Division-2", "division-9")
    .replace("Division 3", "division-10")
    .replace("Division-3", "division-10")
    .replace(/(\/)(20\d\d20\d\d)/g, "$1season-$2");
  const pattern = /(\bPremier(?!\s|-\d)|Division(?:-|\s))(\d+)/g;
  // Finding matches using regex and replacing them
  const replacedMatches = [];
  const replacedString = req.params[0].replace(pattern, (match, p1, p2) => {
    let replacedMatch;
    if (p1 === "Premier") {
      replacedMatch = p1;
    } else {
      replacedMatch = `${p1.replace("-", " ")}${p2}`;
    }
    replacedMatches.push(replacedMatch);
    return replacedMatch;
  });
  let divisionString = "All";
  if (replacedMatches.length > 0) {
    divisionString = replacedMatches[0];
  }
  // console.log(regexParams)
  var searchArray = convertedParams.split("/");
  let searchObj = searchArray.reduce((acc, str) => {
    const [key, value] = str.split("-");
    return { ...acc, [key]: value };
  }, {});
 // console.log(searchObj);
  Fixture.getFixtureDetails(searchObj, function (err, result) {
    if (err) {
      next(err);
    } else {
      // console.log(result)
      let id =
        (searchObj.season != undefined ? searchObj.season : seasonModel.current()) +
        (searchObj.division != undefined ? searchObj.division : "") +
        (searchObj.club != undefined ? searchObj.club : "") +
        (searchObj.team != undefined ? searchObj.team : "");

      const jcal = new ICAL.Component("vcalendar");
      jcal.addPropertyWithValue(
        "prodid",
        (searchObj.season != undefined ? searchObj.season : seasonModel.current()) +
          "/" +
          (searchObj.division != undefined ? searchObj.division : "") +
          "/" +
          (searchObj.club != undefined ? searchObj.club : "") +
          "/" +
          (searchObj.team != undefined ? searchObj.team : "")
      );
      jcal.addPropertyWithValue("version", "2.0");
      const vcalendar = jcal;

      // Iterate over each event and convert it to an iCalendar event
      result.forEach((row) => {
        let MyDate = new Date(row.date);

        let startDate =
          MyDate.getFullYear() +
          ("0" + (MyDate.getMonth() + 1)).slice(-2) +
          ("0" + MyDate.getDate()).slice(-2);
        let endDate =
          MyDate.getFullYear() +
          ("0" + (MyDate.getMonth() + 1)).slice(-2) +
          ("0" + (MyDate.getDate() + 1)).slice(-2);
        const vevent = new ICAL.Component("vevent");
        vevent.addPropertyWithValue("uid", row.id.toString());
        vevent.addPropertyWithValue(
          "summary",
          row.hometeam + " vs " + row.awayteam
        );
        vevent.addPropertyWithValue("dtstart;value=date", startDate);
        vevent.addPropertyWithValue("dtend;value=date", endDate);
        vevent.addPropertyWithValue(
          "location",
          row.venuename + " " + row.venuelink
        );

        // Add other properties if needed

        vcalendar.addSubcomponent(vevent);
      });

      // Convert the iCalendar object to a string
      const icsData = jcal.toString();

      // Set the response headers
      res.setHeader("Content-Type", "text/calendar");
      res.setHeader("Content-Disposition", `attachment; filename=${id}.ics`);
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("ETag", id + new Date().toUTCString()); // Update the ETag value when the calendar data changes
      res.setHeader("Last-Modified", new Date().toUTCString());

      // Send the iCalendar data as the response
      res.send(icsData);

      // res.status(200);
      // res.send(calendarJSON)
    }
  });
};

exports.email_scorecard = function (req, res, next) {
  Division.getAllByLeague(1, function (err, rows) {
    if (err) {
      return next(err);
    }
    function renderWithEmail(email) {
      Fixture.getMissingScorecardPhotos(email, authz.isSuperAdmin(req), function (err, fixtures) {
        if (err) {
          return next(err);
        }
        res.render("email-scorecard", {
          static_path: "/static",
          theme: process.env.THEME || "flatly",
          title: "Scorecard",
          pageDescription: "Enter some results!",
          result: rows,
          fixtures: fixtures
        });
      });
    }

    // The logged-in user's email, which is all this page ever wanted. It used to
    // cost two Auth0 Management API round-trips (fetch a token, then look the user
    // up by id) for a value passport already put on req.user at login — plus a
    // DEV_MODE branch that existed purely to skip those calls when there are no real
    // Auth0 credentials to make them with. Both are gone.
    //
    // Through authz.userEmail, which knows the shapes passport-auth0 actually fills.
    const email = authz.userEmail(req);

    if (!email) {
      // getMissingScorecardPhotos filters on it, so without an email this page would
      // silently show someone else's outstanding scorecards, or all of them.
      const noEmail = new Error("Could not determine your email address — try logging out and back in.");
      noEmail.status = 400;
      return next(noEmail);
    }

    return renderWithEmail(email);
  })
};

let msg = {}

exports.fixture_populate_scorecard_errors = function (req, res, next) {
  var errors = validationResult(req);
  // console.log(errors.array());
  if (!errors.isEmpty()) {
    let data = req.body;
    // A malformed/direct POST can omit these entirely; the DB helpers below
    // interpolate them straight into queries and postgres.js throws on
    // `undefined` params. 0 is this codebase's existing "nothing selected"
    // sentinel (see the validators' `value != 0` checks) so defaulting to it
    // here just renders the error form with nothing pre-selected instead of
    // crashing.
    [
      "division", "homeTeam", "awayTeam",
      "homeMan1", "homeMan2", "homeMan3", "homeMan4", "homeLady1", "homeLady2",
      "awayMan1", "awayMan2", "awayMan3", "awayMan4", "awayLady1", "awayLady2",
    ].forEach((field) => {
      // Coerce to an integer, not just "default the missing ones to 0".
      //
      // This branch exists to RE-RENDER THE FORM WITH ITS VALIDATION MESSAGES, and it
      // feeds these values straight into getEligiblePlayersP -> a bigint column. So any
      // non-numeric value here made the error page itself 500, and the visitor never saw
      // the message telling them what was wrong.
      //
      // It is reachable two ways. A captain hits it when the error re-render leaves a
      // select on its own placeholder and the label ("Choose Lady 2") is posted as the
      // value. A scanner hits it directly: the same crash on revision 00235 on 19 Aug
      // 2026 carried the values "lmdkqrfp" and "gkuhrrew".
      //
      // 0 is the safe fallback because it is already the "No Player" sentinel, so the
      // lookup treats it as an empty slot rather than erroring.
      const asInt = parseInt(data[field], 10);
      data[field] = Number.isInteger(asInt) ? asInt : 0;
    });

    // None of these 7 lookups depend on each other's results — they all read
    // straight from `data` — so they run concurrently instead of nested
    // serially. Wrapped in an IIFE (rather than making the whole exported
    // function async) so the untouched success branch below keeps Express's
    // built-in synchronous-throw handling.
    (async () => {
      let divisionRows, homeTeamRows, awayTeamRows, homeMenRows, homeLadiesRows, awayMenRows, awayLadiesRows;
      try {
        [divisionRows, homeTeamRows, awayTeamRows, homeMenRows, homeLadiesRows, awayMenRows, awayLadiesRows] =
          await Promise.all([
            getDivisionsP(1, data.division),
            getTeamsP(data.homeTeam, data.division),
            getTeamsP(data.awayTeam, data.division),
            getEligiblePlayersP(data.homeMan1, data.homeMan2, data.homeTeam, "Male", data.homeMan3, data.homeMan4),
            getEligiblePlayersP(data.homeLady1, data.homeLady2, data.homeTeam, "Female"),
            getEligiblePlayersP(data.awayMan1, data.awayMan2, data.awayTeam, "Male", data.awayMan3, data.awayMan4),
            getEligiblePlayersP(data.awayLady1, data.awayLady2, data.awayTeam, "Female"),
          ]);
      } catch (err) {
        return next(err);
      }

      res.render("email-scorecard", {
        static_path: "/static",
        title: "Spreadsheet Upload Scorecard",
        pageDescription: "Show result of uploading scorecard",
        scorecard: {
          divisionRows,
          homeTeamRows,
          awayTeamRows,
          homeMenRows,
          homeLadiesRows,
          awayMenRows,
          awayLadiesRows,
        },
        data: data,
        // Names filled in from the roster rows just fetched — see namePlayersInErrors.
        errors: namePlayersInErrors(errors.array(), [
          homeMenRows, homeLadiesRows, awayMenRows, awayLadiesRows,
        ]),
      });
    })();
  } else {
    let scorecardUrl = absoluteUrl(
      "/populated-scorecard/" +
      req.body.division +
      "/" +
      req.body.homeTeam +
      "/" +
      req.body.awayTeam +
      "/" +
      req.body.homeMan1 +
      "/" +
      req.body.homeMan2 +
      "/" +
      req.body.homeMan3 +
      "/" +
      req.body.homeMan4 +
      "/" +
      req.body.homeLady1 +
      "/" +
      req.body.homeLady2 +
      "/" +
      req.body.awayMan1 +
      "/" +
      req.body.awayMan2 +
      "/" +
      req.body.awayMan3 +
      "/" +
      req.body.awayMan4 +
      "/" +
      req.body.awayLady1 +
      "/" +
      req.body.awayLady2 +
      "/" +
      req.body.Game1homeScore +
      "/" +
      req.body.Game1awayScore +
      "/" +
      req.body.Game2homeScore +
      "/" +
      req.body.Game2awayScore +
      "/" +
      req.body.Game3homeScore +
      "/" +
      req.body.Game3awayScore +
      "/" +
      req.body.Game4homeScore +
      "/" +
      req.body.Game4awayScore +
      "/" +
      req.body.Game5homeScore +
      "/" +
      req.body.Game5awayScore +
      "/" +
      req.body.Game6homeScore +
      "/" +
      req.body.Game6awayScore +
      "/" +
      req.body.Game7homeScore +
      "/" +
      req.body.Game7awayScore +
      "/" +
      req.body.Game8homeScore +
      "/" +
      req.body.Game8awayScore +
      "/" +
      req.body.Game9homeScore +
      "/" +
      req.body.Game9awayScore +
      "/" +
      req.body.Game10homeScore +
      "/" +
      req.body.Game10awayScore +
      "/" +
      req.body.Game11homeScore +
      "/" +
      req.body.Game11awayScore +
      "/" +
      req.body.Game12homeScore +
      "/" +
      req.body.Game12awayScore +
      "/" +
      req.body.Game13homeScore +
      "/" +
      req.body.Game13awayScore +
      "/" +
      req.body.Game14homeScore +
      "/" +
      req.body.Game14awayScore +
      "/" +
      req.body.Game15homeScore +
      "/" +
      req.body.Game15awayScore +
      "/" +
      req.body.Game16homeScore +
      "/" +
      req.body.Game16awayScore +
      "/" +
      req.body.Game17homeScore +
      "/" +
      req.body.Game17awayScore +
      "/" +
      req.body.Game18homeScore +
      "/" +
      req.body.Game18awayScore);
    let scorecardObj = {};
    scorecardObj.date = req.body.date;
    scorecardObj.division = req.body.division;
    scorecardObj.homeTeam = req.body.homeTeam;
    scorecardObj.awayTeam = req.body.awayTeam;
    scorecardObj.homeMan1 = req.body.homeMan1;
    scorecardObj.homeMan2 = req.body.homeMan2;
    scorecardObj.homeMan3 = req.body.homeMan3;
    scorecardObj.homeMan4 = req.body.homeMan4;
    scorecardObj.homeLady1 = req.body.homeLady1;
    scorecardObj.homeLady2 = req.body.homeLady2;
    scorecardObj.awayMan1 = req.body.awayMan1;
    scorecardObj.awayMan2 = req.body.awayMan2;
    scorecardObj.awayMan3 = req.body.awayMan3;
    scorecardObj.awayMan4 = req.body.awayMan4;
    scorecardObj.awayLady1 = req.body.awayLady1;
    scorecardObj.awayLady2 = req.body.awayLady2;
    scorecardObj.FirstMixedhomeMan1 = req.body.FirstMixedhomeMan1;
    scorecardObj.SecondMixedhomeMan2 = req.body.SecondMixedhomeMan2;
    scorecardObj.ThirdMixedhomeMan3 = req.body.ThirdMixedhomeMan3;
    scorecardObj.FourthMixedhomeMan4 = req.body.FourthMixedhomeMan4;
    scorecardObj.FirstMixedhomeLady1 = req.body.FirstMixedhomeLady1;
    scorecardObj.SecondMixedhomeLady2 = req.body.SecondMixedhomeLady2;
    scorecardObj.ThirdMixedhomeLady1 = req.body.ThirdMixedhomeLady1;
    scorecardObj.FourthMixedhomeLady2 = req.body.FourthMixedhomeLady2;
    scorecardObj.FirstMixedawayMan1 = req.body.FirstMixedawayMan1;
    scorecardObj.SecondMixedawayMan2 = req.body.SecondMixedawayMan2;
    scorecardObj.ThirdMixedawayMan3 = req.body.ThirdMixedawayMan3;
    scorecardObj.FourthMixedawayMan4 = req.body.FourthMixedawayMan4;
    scorecardObj.FirstMixedawayLady1 = req.body.FirstMixedawayLady1;
    scorecardObj.SecondMixedawayLady2 = req.body.SecondMixedawayLady2;
    scorecardObj.ThirdMixedawayLady1 = req.body.ThirdMixedawayLady1;
    scorecardObj.FourthMixedawayLady2 = req.body.FourthMixedawayLady2;
    scorecardObj.Game1homeScore = req.body.Game1homeScore;
    scorecardObj.Game1awayScore = req.body.Game1awayScore;
    scorecardObj.Game2homeScore = req.body.Game2homeScore;
    scorecardObj.Game2awayScore = req.body.Game2awayScore;
    scorecardObj.Game3homeScore = req.body.Game3homeScore;
    scorecardObj.Game3awayScore = req.body.Game3awayScore;
    scorecardObj.Game4homeScore = req.body.Game4homeScore;
    scorecardObj.Game4awayScore = req.body.Game4awayScore;
    scorecardObj.Game5homeScore = req.body.Game5homeScore;
    scorecardObj.Game5awayScore = req.body.Game5awayScore;
    scorecardObj.Game6homeScore = req.body.Game6homeScore;
    scorecardObj.Game6awayScore = req.body.Game6awayScore;
    scorecardObj.Game7homeScore = req.body.Game7homeScore;
    scorecardObj.Game7awayScore = req.body.Game7awayScore;
    scorecardObj.Game8homeScore = req.body.Game8homeScore;
    scorecardObj.Game8awayScore = req.body.Game8awayScore;
    scorecardObj.Game9homeScore = req.body.Game9homeScore;
    scorecardObj.Game9awayScore = req.body.Game9awayScore;
    scorecardObj.Game10homeScore = req.body.Game10homeScore;
    scorecardObj.Game10awayScore = req.body.Game10awayScore;
    scorecardObj.Game11homeScore = req.body.Game11homeScore;
    scorecardObj.Game11awayScore = req.body.Game11awayScore;
    scorecardObj.Game12homeScore = req.body.Game12homeScore;
    scorecardObj.Game12awayScore = req.body.Game12awayScore;
    scorecardObj.Game13homeScore = req.body.Game13homeScore;
    scorecardObj.Game13awayScore = req.body.Game13awayScore;
    scorecardObj.Game14homeScore = req.body.Game14homeScore;
    scorecardObj.Game14awayScore = req.body.Game14awayScore;
    scorecardObj.Game15homeScore = req.body.Game15homeScore;
    scorecardObj.Game15awayScore = req.body.Game15awayScore;
    scorecardObj.Game16homeScore = req.body.Game16homeScore;
    scorecardObj.Game16awayScore = req.body.Game16awayScore;
    scorecardObj.Game17homeScore = req.body.Game17homeScore;
    scorecardObj.Game17awayScore = req.body.Game17awayScore;
    scorecardObj.Game18homeScore = req.body.Game18homeScore;
    scorecardObj.Game18awayScore = req.body.Game18awayScore;
    scorecardObj["scoresheet-url"] = req.body["scoresheet-url"];
    // Who filed it is the login, never the form. The stored address decides who may later
    // add the photo (POST /add-scorecard-photo/:id) and whose "add scorecard photos" list
    // the row appears on, and it used to come from a hidden field the browser filled in
    // from localStorage, so a captain could file a card as anyone (Dec 2026).
    scorecardObj["email"] = authz.userEmail(req) || 'tameside.badders.results+missingemail@gmail.com';
    // A submission with no photo records no photo. This used to FABRICATE a bucket URL
    // from the two team IDs — `tameside-55-56.jpg` — for a key that has never existed:
    // the real ones are built from team NAMES and a season. Because it still started
    // with `tameside-`, it passed the ownership test in utils/scorecardPhoto.js, so
    // `photoKeyFromStored` said yes and both the confirmation page and the
    // results-secretary email offered a photo link that GET /scorecard-photo/:id then
    // correctly 404s. No row in scorecardstore has that shape, so it never fired — but
    // it is exactly the "broken photo on the confirmation page" symptom waiting to
    // happen, and it also threw outright when homeTeam was absent from the body.
    if (typeof scorecardObj["scoresheet-url"] === 'undefined'){
      scorecardObj["scoresheet-url"] = ''
    }
    Fixture.createScorecard(scorecardObj, function (err, rows) {
      if (err) {
        log.error({ err }, '[scorecard] createScorecard failed');
        // `return`, because the send below sits outside this else (closed off by a stray
        // `};` further down) and used to run anyway on the error path — a second response
        // on a request that had already failed.
        return next(err);
      } else {
 // console.log(rows);
        let scorecardUrlBeta =
          absoluteUrl("/populated-scorecard-beta/" + rows[0].id);
        // The photo link the results secretary gets. It used to be the raw public S3
        // URL, which meant the authorization on a scorecard photo was "know the URL",
        // for anyone this email was ever forwarded to — and it breaks outright once the
        // shared bucket's public ACLs are stripped. /scorecard-photo/:id is `secured`,
        // so the recipient sees it as themselves or gets sent to log in.
        // Only offer the photo if there IS one. `photoKeyFromStored` is the same
        // authority GET /scorecard-photo/:id uses, so the email cannot promise a link the
        // route will refuse — which is exactly what happened for row 2176: a captain hit
        // a validation error, the error re-render dropped the hidden scoresheet-url field,
        // the resubmitted row saved an empty string, and the email still linked to a photo
        // that 404'd. (The upload itself was fine; the object was in S3 the whole time.)
        let photoUrl = photoKeyFromStored(scorecardObj["scoresheet-url"])
          ? absoluteUrl("/scorecard-photo/" + rows[0].id)
          : null;
        // `var`, not `const`: the send below is outside this else (see the stray `};`
        // on the next line, which is how the original worked at all — `msg` was an
        // implicit global). var hoists to the function, so the links survive the block.
        var emailContext = {
          confirmUrl: scorecardUrlBeta,
          legacyConfirmUrl: scorecardUrl,
          photoUrl: photoUrl,
          body: req.body,
          enteredBy: authz.userEmail(req) || 'someone who left no address',
        };
        };
        const request = describeFixtureFromBody(emailContext.body)
          .then((described) => mailer.send({
            template: 'scorecard-received',
            subject: `Scorecard received: ${described.homeTeamName} vs ${described.awayTeamName}`,
            text: `A result has been entered for ${described.homeTeamName} vs `
                + `${described.awayTeamName} (${described.homeScore}-${described.awayScore} games).`
                + `\n\nCheck and confirm: ${emailContext.confirmUrl}`
                + (emailContext.photoUrl ? `\nScorecard photo: ${emailContext.photoUrl}` : '')
                + `\n\nOlder confirm link: ${emailContext.legacyConfirmUrl}`,
            to: mailer.RESULTS_MAILBOX,
            replyTo: mailer.RESULTS_MAILBOX,
            data: Object.assign({}, described, {
              confirmUrl: emailContext.confirmUrl,
              photoUrl: emailContext.photoUrl,
              enteredBy: emailContext.enteredBy,
            }),
            customId: 'ScorecardReceived',
          }))
          // The draft is ALREADY saved by this point, so a failed email is not a failed
          // submission. It used to call next() with a bare string — a 500 page telling the
          // captain something went wrong — and the natural response, filing again, left a
          // duplicate draft. Now the captain sees the thank-you page with an honest note,
          // and the failure goes to the logs and Sentry for the results secretary instead.
          .then(() => true, (error) => {
            log.error({ err: error, scorecardId: rows[0].id }, '[scorecard] saved draft ' + rows[0].id + ' but the notification failed');
            Sentry.captureException(error);
            return false;
          })
          .then((notified) => {
            res.render("email-scorecard", {
              static_path: "/static",
              theme: process.env.THEME || "flatly",
              flask_debug: process.env.FLASK_DEBUG || "false",
              title:
                "Tameside Badminton League Scorecard Upload",
              pageDescription: "Upload your scorecard and send to the website",
              scorecard: req.body,
              notified,
              // The row id, so the view can point at /scorecard-photo/:id instead of
              // the public bucket URL in req.body. `scorecard` is req.body and has no id.
              // Null when no photo was uploaded, so the page does not show a broken image.
              scorecardId: emailContext.photoUrl ? rows[0].id : null,
            });
          })
          .catch(next);
      })
    };
  }

// What the confirmation page's "Scorecard photo" panel shows. `kind` follows the same
// rules as GET /scorecard-photo/:id, so the page never offers a photo the route would
// refuse; `version` changes when the stored url does, to step round the photo's
// five-minute private cache after a replacement.
function photoPanelFor(row) {
  const key = photoKeyFromStored(row["scoresheet-url"]);
  const kind = !key ? "none" : contentTypeFor(key) ? "image" : downloadTypeFor(key) ? "document" : "none";
  const version = crypto.createHash("sha256")
    .update(String(row["scoresheet-url"] || "")).digest("hex").slice(0, 10);
  return { id: row.id, kind, version };
}

exports.fixture_populate_scorecard_fromId = function (req, res, next) {
  Fixture.getScorecardById(req.params.id, (err, rows) => {
    if (err) {
      log.error({ err }, 'getScorecardById failed');
      next(err);
    } else if (!rows || !rows.length) {
      // An id with no draft used to read rows[0].division off undefined and 500.
      return render404(req, res);
    } else {
      Division.getAllAndSelectedById(
        1,
        rows[0].division,
        function (err, divisionRows) {
          if (err) {
            next(err);
          } else {
            // console.log(divisionIdRows)
            Team.getAllAndSelectedById(
              rows[0].homeTeam,
              rows[0].division,
              function (err, homeTeamRows) {
                if (err) {
                  next(err);
                } else {
                  // console.log(homeTeamRows)
                  Team.getAllAndSelectedById(
                    rows[0].awayTeam,
                    rows[0].division,
                    function (err, awayTeamRows) {
                      if (err) {
                        next(err);
                      } else {
                        // console.log(awayTeamRows)
                        Player.getEligiblePlayersAndSelectedById(
                          rows[0].homeMan1,
                          rows[0].homeMan2,
                          rows[0].homeTeam,
                          "Male",
                          function (err, homeMenRows) {
                            if (err) {
                              next(err);
                            } else {
                              // console.log(homeMenRows)
                              Player.getEligiblePlayersAndSelectedById(
                                rows[0].homeLady1,
                                rows[0].homeLady2,
                                rows[0].homeTeam,
                                "Female",
                                function (err, homeLadiesRows) {
                                  if (err) {
                                    next(err);
                                  } else {
                                    // console.log(homeLadiesRows)
                                    Player.getEligiblePlayersAndSelectedById(
                                      rows[0].awayMan1,
                                      rows[0].awayMan2,
                                      rows[0].awayTeam,
                                      "Male",
                                      function (err, awayMenRows) {
                                        if (err) {
                                          next(err);
                                        } else {
                                          // console.log(awayMenRows)
                                          Player.getEligiblePlayersAndSelectedById(
                                            rows[0].awayLady1,
                                            rows[0].awayLady2,
                                            rows[0].awayTeam,
                                            "Female",
                                            function (err, awayLadiesRows) {
                                              if (err) {
                                                next(err);
                                              } else {
                                                // console.log(awayLadiesRows)
                                                var renderData = {
                                                  divisionRows: divisionRows,
                                                  homeTeamRows: homeTeamRows,
                                                  awayTeamRows: awayTeamRows,
                                                  homeMenRows: homeMenRows,
                                                  homeLadiesRows:
                                                    homeLadiesRows,
                                                  awayMenRows: awayMenRows,
                                                  awayLadiesRows:
                                                    awayLadiesRows,
                                                };
                                                // console.log(renderData);
 // console.log(renderData);

                                                res.render(
                                                  "populated-scorecard",
                                                  {
                                                    static_path: "/static",
                                                    title:
                                                      "Spreadsheet Upload Scorecard",
                                                    pageDescription:
                                                      "Show result of uploading scorecard",
                                                    result: renderData,
                                                    data: rows[0],
                                                    photo: photoPanelFor(rows[0]),
                                                  }
                                                );
                                              }
                                            }
                                          );
                                        }
                                      },
                                      rows[0].awayMan3,
                                      rows[0].awayMan4,
                                    );
                                  }
                                }
                              );
                            }
                          },
                          rows[0].homeMan3,
                          rows[0].homeMan4
                        );
                      }
                    }
                  );
                }
              }
            );
            // console.log(data);
          }
        }
      );
    }
  });

  //TODO tidy the chain below up
};

// The results grid's "Details" link goes to /scorecard/fixture/:id, which only a
// superadmin or either club may open; show it only on the rows this viewer can open,
// rather than a link to a 403. Rows come from Fixture.getFixtureDetails, which carries
// both club names.
function mayOpenScorecard(req) {
  return (row) => authz.mayViewClubs(req, [row.homeClub, row.awayClub]);
}

// Display detail page for a specific Fixture
// GET /scorecard/fixture/:id
//
// getScorecardDataById INNER JOINs `game`, so it returns nothing for a fixture with no
// per-game rows — 366 of 652 fixtures. viewScorecard.ejs read result[0].date straight
// off the empty array, so all of them threw while rendering (Sentry TAMESIDE-NODE-3).
// Fixture 5704 is typical, and shows this isn't only an archive problem: a conceded
// 2025-26 match, 18-0, no games. Conceded and void fixtures happen every season.
//
// The header and the games are now separate locals, so a fixture with no game detail
// still shows what the match was and how it finished.
//
// Who may look (Nov 2026, Stockport's 6801d52): a superadmin, or someone from either club.
// It was public, so any line-up could be read by id. The summary is read first — it is
// the existence check and carries both clubs — so the gate runs before any player is.
// The header comes from the summary too, which costs the common path a second query.
exports.getScorecard = function(req, res,next) {
  Fixture.getFixtureSummaryById(req.params.id, function(summaryErr,fixture){
    if (summaryErr){
      return next(summaryErr);
    }
    if (!fixture.length){
      return render404(req, res);
    }
    const summary = fixture[0];
    if (!authz.mayViewClubs(req, [summary.homeClub, summary.awayClub])){
      return next(Object.assign(new Error('Scorecards are for the two clubs that played'), { status: 403 }));
    }
    res.set('Cache-Control', 'private, no-store');

    Fixture.getScorecardDataById(req.params.id, function(err,games){
      if (err){
        // Was res.send(err), which answered 200 with a serialised error object — a real
        // failure looked like a success to the browser and to monitoring.
        return next(err);
      }

      const render = () => res.render('viewScorecard', {
        static_path: '/static',
        title : "Scorecard Info",
        pageDescription : "View scorecard for this match",
        result: games,
        summary: summary,
        canonical: canonicalFor(req)
      });

      return render();
    })
  })
};

exports.fixture_populate_scorecard_fromUrl = function(req,res,next){
  //console.log(data);
  //console.log(data.date);
 // console.log(req.params);
  
  let data = req.params;
  //TODO tidy the chain below up
  Division.getAllAndSelectedById(1,data.division,function(err,divisionRows){
    if(err){
      next(err)
    }
        else{
          // console.log(divisionIdRows)
          Team.getAllAndSelectedById(data.home_team,data.division,function(err,homeTeamRows){
            if (err) {
              next(err)
            }
            else{
              // console.log(homeTeamRows)
              Team.getAllAndSelectedById(data.away_team,data.division,function(err,awayTeamRows){
                if (err) {
                  next(err)
                }
                else{
                  // console.log(awayTeamRows)
                  Player.getEligiblePlayersAndSelectedById(data.home_man_1,data.home_man_2,data.home_team,'Male',function(err,homeMenRows){
                    if(err){
                      next(err)
                    }
                    else{
                      // console.log(homeMenRows)
                      Player.getEligiblePlayersAndSelectedById(data.home_lady_1,data.home_lady_2,data.home_team,'Female',function(err,homeLadiesRows){
                        if(err){
                          next(err)
                        }
                        else{
                          // console.log(homeLadiesRows)
                          Player.getEligiblePlayersAndSelectedById(data.away_man_1,data.away_man_2,data.away_team,'Male',function(err,awayMenRows){
                            if(err){
                              next(err)
                            }
                            else{
                              // console.log(awayMenRows)
                              Player.getEligiblePlayersAndSelectedById(data.away_lady_1,data.away_lady_2,data.away_team,'Female',function(err,awayLadiesRows){
                                if(err){
                                  next(err)
                                }
                                else{
                                  // console.log(awayLadiesRows)
                                  var renderData = {
                                    "divisionRows":divisionRows,
                                    "homeTeamRows":homeTeamRows,
                                    "awayTeamRows":awayTeamRows,
                                    "homeMenRows":homeMenRows,
                                    "homeLadiesRows":homeLadiesRows,
                                    "awayMenRows":awayMenRows,
                                    "awayLadiesRows":awayLadiesRows
                                  };
 // console.log(renderData);
                                  res.render('populated-scorecard', {
                                      static_path: '/static',
                                      title : "Spreadsheet Upload Scorecard",
                                      pageDescription : "Show result of uploading scorecard",
                                      result : renderData,
                                      data : data
                                  });
                                }
                            })
                          }
                        },data.away_man_3,data.away_man_4)
                      }
                    })
                  }
                },data.home_man_3,data.home_man_4)
              }
            })
          }
        })
        // console.log(data);
      }
    })
  }

  exports.full_fixture_post = function(req,res,next){
    var errors = validationResult(req);
    // console.log(errors.array());
    if (!errors.isEmpty()) {
      Division.getAllByLeague(1,function(err,rows){
        res.render('index-scorecard',{
          static_path:'/static',
          theme:process.env.THEME || 'flatly',
          title : "Scorecard Received - Errors",
          pageDescription : "Something went wrong",
          result:rows,
          errors: errors.array()
        })
      })
      
    }
    else {
      // console.log(req.body);
      // console.log(req.body);
      Fixture.getOutstandingFixtureId({homeTeam:req.body.homeTeam, awayTeam:req.body.awayTeam},async function(err,FixtureIdResult){
        if (err) {
          // console.log("getFixtureId sucess")
          // console.log(res)
          res.send(err);
        }
        else {
          // console.log("getFixtureId err")
          // console.log(res)
 // console.log(FixtureIdResult);
          var fixtureObject = {
            homeMan1 : req.body.homeMan1,
            homeMan2 : req.body.homeMan2,
            homeMan3 : req.body.homeMan3,
            homeMan4 : req.body.homeMan4,
            homeLady1 : req.body.homeLady1,
            homeLady2 : req.body.homeLady2,
            awayMan1 : req.body.awayMan1,
            awayMan2 : req.body.awayMan2,
            awayMan3 : req.body.awayMan3,
            awayMan4 : req.body.awayMan4,
            awayLady1 : req.body.awayLady1,
            awayLady2 : req.body.awayLady2,
            status:"complete",
            homeScore:req.body.homeScore,
            awayScore:req.body.awayScore
          }
          var prevScores = {}
          prevScores[req.body.homeMan1] = await Player.getPrevRating(req.body.homeMan1,req.body.date)
          prevScores[req.body.homeMan2] = await Player.getPrevRating(req.body.homeMan2,req.body.date)
          prevScores[req.body.homeMan3] = await Player.getPrevRating(req.body.homeMan3,req.body.date)
          prevScores[req.body.homeMan4] = await Player.getPrevRating(req.body.homeMan4,req.body.date)
          prevScores[req.body.homeLady1] = await Player.getPrevRating(req.body.homeLady1,req.body.date)
          prevScores[req.body.homeLady2] = await Player.getPrevRating(req.body.homeLady2,req.body.date)
          prevScores[req.body.awayMan1] = await Player.getPrevRating(req.body.awayMan1,req.body.date)
          prevScores[req.body.awayMan2] = await Player.getPrevRating(req.body.awayMan2,req.body.date)
          prevScores[req.body.awayMan3] = await Player.getPrevRating(req.body.awayMan3,req.body.date)
          prevScores[req.body.awayMan4] = await Player.getPrevRating(req.body.awayMan4,req.body.date)
          prevScores[req.body.awayLady1] = await Player.getPrevRating(req.body.awayLady1,req.body.date)
          prevScores[req.body.awayLady2] = await Player.getPrevRating(req.body.awayLady2,req.body.date)
          log.debug({ prevScores }, 'prevScores')
          // console.log(fixtureObject);
          // TODO - fix this so that it doesn't break the website when no fixture matches the query
          Fixture.updateById(fixtureObject,FixtureIdResult[0].id,async function(err,fixResult){
            if (err) {
              log.error({ err }, 'updateById err')
              // console.log(res)
              res.send(err)
            }
            else {
 // console.log("updateById sucess")
              // console.log(res)
 // console.log(fixResult)
              var gameObject = {
                tablename:"game",
                fields:[
                  "homePlayer1", "homePlayer2", "awayPlayer1","awayPlayer2","homeScore","awayScore","fixture","gameType"
                ],
                data:[
                  {
                    homePlayer1:req.body.FirstMenshomeMan1,
                    homePlayer2:req.body.FirstMenshomeMan2,
                    awayPlayer1:req.body.FirstMensawayMan1,
                    awayPlayer2:req.body.FirstMensawayMan2,
                    homeScore:req.body.Game1homeScore,
                    awayScore:req.body.Game1awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FirstMens'
                  },
                  {
                    homePlayer1:req.body.FirstMenshomeMan1,
                    homePlayer2:req.body.FirstMenshomeMan2,
                    awayPlayer1:req.body.FirstMensawayMan1,
                    awayPlayer2:req.body.FirstMensawayMan2,
                    homeScore:req.body.Game2homeScore,
                    awayScore:req.body.Game2awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FirstMens'
                  },
                  {
                    homePlayer1:req.body.FirstLadieshomeLady1,
                    homePlayer2:req.body.FirstLadieshomeLady2,
                    awayPlayer1:req.body.FirstLadiesawayLady1,
                    awayPlayer2:req.body.FirstLadiesawayLady2,
                    homeScore:req.body.Game3homeScore,
                    awayScore:req.body.Game3awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FirstLadies'
                  },
                  {
                    homePlayer1:req.body.FirstLadieshomeLady1,
                    homePlayer2:req.body.FirstLadieshomeLady2,
                    awayPlayer1:req.body.FirstLadiesawayLady1,
                    awayPlayer2:req.body.FirstLadiesawayLady2,
                    homeScore:req.body.Game4homeScore,
                    awayScore:req.body.Game4awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FirstLadies'
                  },
                  {
                    homePlayer1:req.body.SecondMenshomeMan3,
                    homePlayer2:req.body.SecondMenshomeMan4,
                    awayPlayer1:req.body.SecondMensawayMan3,
                    awayPlayer2:req.body.SecondMensawayMan4,
                    homeScore:req.body.Game5homeScore,
                    awayScore:req.body.Game5awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'SecondMens'
                  },
                  {
                    homePlayer1:req.body.SecondMenshomeMan3,
                    homePlayer2:req.body.SecondMenshomeMan4,
                    awayPlayer1:req.body.SecondMensawayMan3,
                    awayPlayer2:req.body.SecondMensawayMan4,
                    homeScore:req.body.Game6homeScore,
                    awayScore:req.body.Game6awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'SecondMens'
                  },
                  {
                    homePlayer1:req.body.FirstMixedhomeMan1,
                    homePlayer2:req.body.FirstMixedhomeLady1,
                    awayPlayer1:req.body.FirstMixedawayMan1,
                    awayPlayer2:req.body.FirstMixedawayLady1,
                    homeScore:req.body.Game7homeScore,
                    awayScore:req.body.Game7awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FirstMixed'
                  },
                  {
                    homePlayer1:req.body.FirstMixedhomeMan1,
                    homePlayer2:req.body.FirstMixedhomeLady1,
                    awayPlayer1:req.body.FirstMixedawayMan1,
                    awayPlayer2:req.body.FirstMixedawayLady1,
                    homeScore:req.body.Game8homeScore,
                    awayScore:req.body.Game8awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FirstMixed'
                  },
                  {
                    homePlayer1:req.body.SecondMixedhomeMan2,
                    homePlayer2:req.body.SecondMixedhomeLady2,
                    awayPlayer1:req.body.SecondMixedawayMan2,
                    awayPlayer2:req.body.SecondMixedawayLady2,
                    homeScore:req.body.Game9homeScore,
                    awayScore:req.body.Game9awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'SecondMixed'
                  },
                  {
                    homePlayer1:req.body.SecondMixedhomeMan2,
                    homePlayer2:req.body.SecondMixedhomeLady2,
                    awayPlayer1:req.body.SecondMixedawayMan2,
                    awayPlayer2:req.body.SecondMixedawayLady2,
                    homeScore:req.body.Game10homeScore,
                    awayScore:req.body.Game10awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'SecondMixed'
                  },
                  {
                    homePlayer1:req.body.ThirdMixedhomeMan3,
                    homePlayer2:req.body.ThirdMixedhomeLady1,
                    awayPlayer1:req.body.ThirdMixedawayMan3,
                    awayPlayer2:req.body.ThirdMixedawayLady1,
                    homeScore:req.body.Game11homeScore,
                    awayScore:req.body.Game11awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'ThirdMixed'
                  },
                  {
                    homePlayer1:req.body.ThirdMixedhomeMan3,
                    homePlayer2:req.body.ThirdMixedhomeLady1,
                    awayPlayer1:req.body.ThirdMixedawayMan3,
                    awayPlayer2:req.body.ThirdMixedawayLady1,
                    homeScore:req.body.Game12homeScore,
                    awayScore:req.body.Game12awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'ThirdMixed'
                  },
                  {
                    homePlayer1:req.body.FourthMixedhomeMan4,
                    homePlayer2:req.body.FourthMixedhomeLady2,
                    awayPlayer1:req.body.FourthMixedawayMan4,
                    awayPlayer2:req.body.FourthMixedawayLady2,
                    homeScore:req.body.Game13homeScore,
                    awayScore:req.body.Game13awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FourthMixed'
                  },
                  {
                    homePlayer1:req.body.FourthMixedhomeMan4,
                    homePlayer2:req.body.FourthMixedhomeLady2,
                    awayPlayer1:req.body.FourthMixedawayMan4,
                    awayPlayer2:req.body.FourthMixedawayLady2,             
                    homeScore:req.body.Game14homeScore,
                    awayScore:req.body.Game14awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FourthMixed'
                  },
                  {
                    homePlayer1:req.body.ThirdMenshomeMan1,
                    homePlayer2:req.body.ThirdMenshomeMan2,
                    awayPlayer1:req.body.ThirdMensawayMan3,
                    awayPlayer2:req.body.ThirdMensawayMan4, 
                    homeScore:req.body.Game15homeScore,
                    awayScore:req.body.Game15awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'ThirdMens'
                  },
                  {
                    homePlayer1:req.body.ThirdMenshomeMan1,
                    homePlayer2:req.body.ThirdMenshomeMan2,
                    awayPlayer1:req.body.ThirdMensawayMan3,
                    awayPlayer2:req.body.ThirdMensawayMan4, 
                    homeScore:req.body.Game16homeScore,
                    awayScore:req.body.Game16awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'ThirdMens'
                  },
                  {
                    homePlayer1:req.body.FourthMenshomeMan3,
                    homePlayer2:req.body.FourthMenshomeMan4,
                    awayPlayer1:req.body.FourthMensawayMan1,
                    awayPlayer2:req.body.FourthMensawayMan2, 
                    homeScore:req.body.Game17homeScore,
                    awayScore:req.body.Game17awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FourthMens'
                  },
                  {
                    homePlayer1:req.body.FourthMenshomeMan3,
                    homePlayer2:req.body.FourthMenshomeMan4,
                    awayPlayer1:req.body.FourthMensawayMan1,
                    awayPlayer2:req.body.FourthMensawayMan2, 
                    homeScore:req.body.Game18homeScore,
                    awayScore:req.body.Game18awayScore,
                    fixture:FixtureIdResult[0].id,
                    gameType:'FourthMens'
                  }
                ]
              }
              // A Lewis Shield tie is rated like any fixture: it is also a league meeting.
              const fixtureRank = FixtureIdResult[0].rank
              for (const game of gameObject.data){
                const { updateObj } = Game.calculateRating(game, prevScores, req.body.date, fixtureRank)
                Object.assign(game, updateObj)
                for (const [pidKey, endKey] of [
                  ['homePlayer1', 'homePlayer1End'],
                  ['homePlayer2', 'homePlayer2End'],
                  ['awayPlayer1', 'awayPlayer1End'],
                  ['awayPlayer2', 'awayPlayer2End'],
                ]){
                  const pid = game[pidKey]
                  if (pid && pid != 0 && prevScores[pid]){
                    prevScores[pid].rating = updateObj[endKey]
                    prevScores[pid].date = req.body.date
                  }
                }
              }
              Game.createBatch(gameObject,function(err,gameResult){
                if (err){
                  log.error({ err }, 'createBatch err')
                  // console.log(res)
                  res.send(err)
                }
                else {
 // console.log("createBatch sucess")
                  // Refresh the players' ratings from their games, now those games are
                  // written. Fire-and-forget so a failure never blocks the scorecard flow.
                  // Read back rather than written from prevScores: if this fixture is not
                  // the player's latest (a late scorecard), the in-memory value is OLDER
                  // than the rating they already have — see Player.refreshRatings.
                  //
                  // First, eloChain re-rates this fixture the way a backfill would — with each
                  // player's games-played count, which getPrevRating lacks, so the K above was
                  // always the established 32 — and then every later fixture this result
                  // reaches, so a scorecard published out of date order no longer leaves the
                  // matches after it rated as if it had never been played (Stockport e32f745).
                  // The ratings computed above are only a first answer, so a chain failure
                  // still leaves the result rated. Never fails the publish.
                  const ratedIds = Object.entries(prevScores)
                    .filter(([id, p]) => parseInt(id, 10) > 0 && p && typeof p.rating !== 'undefined')
                    .map(([id]) => parseInt(id, 10));
                  eloChain.rerateFrom(FixtureIdResult[0].id)
                    .catch(chainErr => {
                      log.error({ err: chainErr, fixtureId: FixtureIdResult[0].id }, `[elo-chain] fixture ${FixtureIdResult[0].id} failed`);
                      Sentry.captureException(chainErr, { tags: { step: 'elo chain' } });
                    })
                    .then(() => Player.refreshRatings(ratedIds))
                    .catch(rateErr => log.error({ err: rateErr }, 'elo rating refresh err'));
                  Fixture.getFixtureDetailsById(FixtureIdResult[0].id,function(err,getFixtureDetailsResult){
                    if(err) res.send(err)
                    const zapObject = {
                      // What the results queue is keyed on (models/socialResultPost.js).
                      "fixtureId":FixtureIdResult[0].id,
                      // Canonical host, not req.headers.host — whatever consumes this
                      // webhook builds links from it.
                      "host":siteUrl().replace(/^https?:\/\//, ''),
                      "homeTeam":getFixtureDetailsResult[0].homeTeam,
                      "awayTeam":getFixtureDetailsResult[0].awayTeam,
                      "homeScore":getFixtureDetailsResult[0].homeScore,
                      "awayScore":getFixtureDetailsResult[0].awayScore,
                      "division":FixtureIdResult[0].name
                     }
                    // console.log(zapObject)
                     Fixture.sendResultZap(zapObject,function(err,zapRes){
                       if (err) res.send(err)
                      // Push notifications to the followers of both teams (utils/push/,
                      // Stockport 1a5f9d2). Started now, awaited before the page renders:
                      // Cloud Run throttles the CPU once the response is sent, and a fan-out
                      // takes about a second. Claimed per fixture first, so republishing a
                      // corrected result notifies nobody a second time. Never rejects, so it
                      // can never fail the publish; null tells the page it went wrong.
                      const pushed = push.notifyResult(FixtureIdResult[0].id).catch(pushErr => {
                        log.error({ err: pushErr, fixtureId: FixtureIdResult[0].id }, `[push] result for fixture ${FixtureIdResult[0].id} failed`);
                        Sentry.captureException(pushErr, { tags: { step: 'push result' } });
                        return null;
                      });
                      Player.getNominatedPlayers(getFixtureDetailsResult[0].homeTeam,function(err,homeTeamNomPlayers){
                        if (err) res.send(err)
                        Player.getNominatedPlayers(getFixtureDetailsResult[0].awayTeam,function(err,awayTeamNomPlayers){
                          if (err) res.send(err)
                          var searchObj = {};
                          searchObj.team = getFixtureDetailsResult[0].homeTeam
                          searchObj.limit = 4
                          Fixture.getMatchPlayerOrderDetails(searchObj,function(err,homeTeamFixturePlayers){
                            if (err) res.send(err)
                            var searchObj = {};
                            searchObj.team = getFixtureDetailsResult[0].awayTeam
                            searchObj.limit = 4
                            Fixture.getMatchPlayerOrderDetails(searchObj,function(err,awayTeamFixturePlayers){
                              if (err) res.send(err);
                              Player.getMatchStats(FixtureIdResult[0].id,function(err,matchStats){
                                if (err) res.send(err);                              
                                
                                // The fallback recipient was stockport.badders.results@
                                // — the OTHER league's mailbox — whenever req.body.email
                                // was missing or malformed, so a Tameside result went to
                                // Stockport. It is the Tameside results mailbox now.
                                const enteredByEmail = (typeof req.body.email === 'string' && req.body.email.indexOf('@') > 1)
                                  ? req.body.email
                                  : mailer.RESULTS_MAILBOX;
                                const request = mailer.send({
                                    template: 'website-updated',
                                    subject: `Result published: ${zapObject.homeTeam} vs ${zapObject.awayTeam}`,
                                    text: `Thanks for sending your scorecard — ${zapObject.homeTeam} `
                                        + `${zapObject.homeScore}-${zapObject.awayScore} ${zapObject.awayTeam} `
                                        + `is now on the site.\n\n${absoluteUrl('/results/All')}`,
                                    to: enteredByEmail,
                                    bcc: true,
                                    replyTo: mailer.RESULTS_MAILBOX,
                                    data: {
                                      homeTeamName: zapObject.homeTeam,
                                      awayTeamName: zapObject.awayTeam,
                                      homeScore: zapObject.homeScore,
                                      awayScore: zapObject.awayScore,
                                      divisionName: zapObject.division,
                                      matchStats: matchStats,
                                      // The on-demand card, NOT the PNG under
                                      // /static/images/generated/. That directory is the
                                      // container's own disk: the file is written by
                                      // whichever instance drew it and is invisible to
                                      // every other one, so the recipient — fetching
                                      // minutes later, through Firebase, on any instance —
                                      // got a broken image, and Firebase then cached that
                                      // 404 for ten minutes. /resultImage renders per
                                      // request and always works.
                                      imageUrl: absoluteUrl(resultImagePath(zapObject)),
                                      resultUrl: absoluteUrl('/results/All'),
                                    },
                                    customId: 'WebsiteUpdated',
                                  })
                                // Settled rather than chained, so a mail failure still waits
                                // for the push and is never an unhandled rejection meanwhile.
                                const mailed = request.then(() => null, error => error);
                                Promise.all([mailed, pushed])
                                  .then(([mailError, pushResult])=>{
                                    if (mailError) throw mailError;
                                    res.render('index-scorecard',{
                                      static_path:'/static',
                                      theme:process.env.THEME || 'flatly',
                                      title : "Scorecard Received - No Errors",
                                      pageDescription : "Enter some results!",
                                      scorecardData: gameObject,
                                      homeTeamNomPlayers:homeTeamNomPlayers,
                                      awayTeamNomPlayers:awayTeamNomPlayers,
                                      homeTeamFixturePlayers:homeTeamFixturePlayers,
                                      awayTeamFixturePlayers:awayTeamFixturePlayers,
                                      pushNote: push.pushNote(pushResult)
                                    })
                                  })
                                  .catch(error => {
                                    log.error({ err: error }, 'result published but the email failed');
                                    res.send("Sorry something went wrong sending your email - try sending it manually" + error);
                                  })
                              })
                            })
                          })
                        })
                      })
                     })
                  })
                }
              })
            }
          })
        }
      })
    }
  }


  exports.fixture_rearrange_by_team_name = function(req, res,next){
    Fixture.rearrangeByTeamNames(req.body,function(err,result){
      if(err){
        next(err);
         log.error({ err }, 'rearrangeByTeamNames failed');
      }
      else{
 // console.log(result)
        res.send(result);
      }
    })
  }

  // GET /fixture-players/<filters...>
  //
  // Filters come from middleware/filterState.js, which parses them off the path in
  // the grammar the shared toolbar emits — the same source /player-stats and
  // /pair-stats read. This used to take them from req.params across six bespoke
  // route shapes in app.js, which only covered one filter at a time plus two fixed
  // pairs, so anything the toolbar actually built 404'd. Values arrive
  // percent-decoded, so 'Manchester%20Edgeley' matches the club name in the DB.
  exports.get_fixture_players_details = function(req, res, next) {

    var active = (res.locals.filterBar && res.locals.filterBar.active) || {};
    var searchObj = {
    }
    if (active.season){
      searchObj.season = active.season
    }
    if (active.team){
      searchObj.team = active.team
    }
    if (active.club){
      searchObj.club = active.club
    }
    // Line-ups: a superadmin sees every club, a linked login its own (overriding any club
    // in the URL), nobody else anything. Public until Nov 2026.
    if (!authz.scopeStats(req, searchObj)){
      return next(Object.assign(new Error('Your login isn\'t linked to a player at a club'), { status: 403 }));
    }
    Fixture.getMatchPlayerOrderDetails(searchObj,function(err,row){
      if (err){
        res.send(err);
      }
      else{
        let clubs = row.map(item => item.name).filter((value, index, self) => self.indexOf(value) === index) 
        let teams = row.map(item => item.teamName).filter((value, index, self) => self.indexOf(value) === index) 
        res.render('fixture-players', {
            static_path: '/static',
            title : "Fixture Player Details",
            pageDescription : "Find out who played which matches and in what order",
            filter:true,
            hideFilters:["division","gender","gametype"],
            teams:teams,
            clubs:clubs,
            result: row
        });
      }
    })
}

// GET /event/:id/:date-:homeTeam-:awayTeam
//
// getFixtureEventById can legitimately return zero rows, and this read row[0].homeTeam
// straight off the empty array — Sentry TAMESIDE-NODE-2, 308 events and still firing.
// Two different causes reach it:
//   - The fixture is gone. /event/5841/07102025-Aerospace A-GHAP A was most of those
//     events: id 5841 is inside the live range but the row has been deleted or
//     rearranged. header.ejs emits SportsEvent ld+json carrying these URLs, so Google
//     has them indexed and re-crawls long after the fixture disappears.
//   - The fixture is from an archived season, whose teams and clubs live in suffixed
//     snapshot tables that this query's INNER joins don't reach. 98 fixtures, all
//     2023-24. Those 404 for now rather than crashing; rendering them properly needs
//     the season-aware query described on the model.
// The event page's extras, each allowed to fail on its own: the match context (form,
// meetings, games), the nightly forecast's public block, and this season's table. A failure
// is logged and leaves its section out; it never costs the page.
async function eventExtras(f) {
  const settle = async (what, work) => {
    try { return await work(); } catch (err) {
      log.warn({ err, fixtureId: f.id }, `[event] ${what} unavailable`);
      return null;
    }
  };
  // A Lewis Shield tie is also a league meeting, so it gets both: the forecast is of its
  // games (the league result), not of the handicapped cup result.
  const [context, forecast] = await Promise.all([
    settle('match context', () => Fixture.getMatchContext(f)),
    settle('forecast', () => TeamStrength.forecastFor(f.id, f.homeTeamId, f.awayTeamId)),
  ]);
  // The table as it stands, for a fixture still to play in the current season.
  let standings = null;
  if (f.homeScore == null && context && context.season === seasonModel.current()) {
    const rows = await settle('standings', () => League.getRunIn());
    if (rows) standings = rows.filter(r => r.divisionName === f.divisionName);
  }
  return { context, forecast, standings };
}

// GET /event/:id/... — a fixture's public page: a preview before the match, a report after
// (utils/fixturePreview.js), the forecast, form, meetings and the venue. Ported from
// Stockport's 6801d52 (backlog rows 3 and 4). Names no player: the forecast's public block
// holds none, and the scorecard link shows only to those who may open it (authz.mayViewClubs,
// the rule /scorecard/fixture/:id enforces).
exports.fixture_event_detail = async function(req, res, next) {
  try {
    const row = await promisify(Fixture.getFixtureEventById)(req.params.id);
    if (!row || !row.length) return render404(req, res);
    const f = row[0];
    const { context, forecast, standings } = await eventExtras(f);
    const preview = buildPreview({ fixture: f, forecast, context, standings });

    const archived = context && context.season && context.season !== seasonModel.current() ? context.season : undefined;
    const matchup = `${f.homeTeam} vs ${f.awayTeam}`;
    const competition = f.lewisRound != null ? [f.divisionName, 'Lewis Shield'].filter(Boolean).join(' & ') : f.divisionName;
    const kind = preview.state === 'result' ? `${f.homeScore}–${f.awayScore} result`
      : preview.state === 'upcoming' ? (preview.forecast ? 'preview & prediction' : 'preview') : 'fixture';
    // A finished match's social card, which exists on demand for every result.
    const ogImage = preview.state === 'result'
      ? absoluteUrl(resultImagePath({ homeTeam: f.homeTeam, awayTeam: f.awayTeam, homeScore: f.homeScore, awayScore: f.awayScore, division: f.divisionName }))
      : null;
    const links = {
      results: divisionResultsPath(f.divisionName, archived),
      table: divisionTablePath(f.divisionName, archived),
      lewis: f.lewisRound != null ? '/lewis-shield' : null,
      scorecard: preview.state === 'result' && authz.mayViewClubs(req, [f.homeClub, f.awayClub]) ? `/scorecard/fixture/${f.id}` : null,
    };
    // A page with the scorecard link is that viewer's page: never let a cache hand it on.
    if (links.scorecard) res.set('Cache-Control', 'private, no-store');

    res.render('viewEventDetails', {
      static_path: '/static',
      title: matchup,
      pageDescription: preview.summary,
      documentTitle: `${matchup} – ${competition ? competition + ' ' : ''}${kind}, ${shortDate(f.date)} | Tameside Badminton League`,
      metaDescription: preview.summary,
      ogImage,
      fixtureDetails: f,
      preview,
      links,
      categoryGames: CATEGORY_GAMES,
      mapsApiKey: process.env.GMAPSAPIKEY,
      jsonLd: [
        structuredData.jsonLd(structuredData.sportsEvent(f, { description: preview.summary, image: ogImage })),
        structuredData.jsonLd(structuredData.breadcrumbs([
          { name: 'Home', path: '/' },
          { name: f.divisionName ? `${f.divisionName} results` : 'Results', path: links.results },
          { name: matchup, path: eventPath(f) },
        ])),
      ],
      canonical: canonicalFor(req),
    });
  } catch (err) {
    next(err);
  }
};

// The recipients stay editable — the modal prefills the match secretary and captains from
// /club-api, and the results secretary may correct them — so what makes this safe is who
// may call it, not where the addresses come from. Until 2026-10-02 the route had no gate at
// all and was an open relay: anyone could have the league's Mailjet account send to any
// addresses, and a junk click in Mailjet permanently suppresses that address.
const REMINDER_MAX_RECIPIENTS = 10;
const REMINDER_EMAIL_RE = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;

exports.fixture_reminder_post = async function(req,res,next){
  if (!isSuperAdmin(req)) return res.status(403).send('Forbidden');
  // A missing email field used to throw a TypeError here and answer 500.
  const addresses = String(req.body.email || '').split(',').map(a => a.trim()).filter(Boolean);
  const fixtureId = /^\d+$/.test(String(req.body.fixtureId || '')) ? Number(req.body.fixtureId) : null;
  if (addresses.length === 0 || addresses.length > REMINDER_MAX_RECIPIENTS
      || !addresses.every(a => REMINDER_EMAIL_RE.test(a)) || fixtureId === null) {
    return res.status(400).send('Give one to ' + REMINDER_MAX_RECIPIENTS
      + ' valid email addresses, comma separated.');
  }
  try {
    // The match is named from the fixture row, never from the request. The page used to
    // post the two team names it scraped from the table, and never the date or division,
    // so the email could not say WHEN the match was (Stockport 83de414).
    const fixture = await Fixture.getReminderFixture(fixtureId);
    if (!fixture) return res.status(404).send('No such fixture.');
    const match = `${fixture.homeTeam} vs ${fixture.awayTeam}`;
    // The old template was scorecardReminder.ejs, which took NO variables at all — it
    // could not name the match it was chasing, even though the subject line did, and it
    // signed off "Thanks / Jonny" in the plain-text part only.
    const enterUrl = absoluteUrl('/email-scorecard');
    await mailer.send({
      template: 'fixture-reminder',
      subject: `Scorecard still outstanding: ${match}`,
      text: `We have not had the scorecard for ${match}, played ${fixture.dateLabel}, yet.`
          + `\n\nEntering it keeps the tables and the player statistics up to date, and takes`
          + ` a couple of minutes: ${enterUrl}`
          + `\n\nAlready sent it, or the match did not happen? Reply and say so.`,
      to: addresses.map(a => ({ "Email": a })),
      bcc: true,
      replyTo: mailer.RESULTS_MAILBOX,
      data: {
        homeTeamName: fixture.homeTeam,
        awayTeamName: fixture.awayTeam,
        divisionName: fixture.divisionName || null,
        playedOn: fixture.dateLabel,
        enterUrl,
      },
      customId: 'FixtureReminder',
    });
    res.sendStatus(200);
  } catch (err) {
    next(err);
  }
}

/* ------------------------------------------------------------------ *
 * POST /add-scorecard-photo/:id — attach (or, for a superadmin, replace) a photo
 *
 * This was `secured` and nothing else: any logged-in user could point any scorecard's
 * photo at any url, and the results mailbox was emailed "photo added" about it. Now:
 *
 *   - the url must name one of OUR objects — the same `photoKeyFromStored` test that
 *     GET /scorecard-photo/:id applies, so nothing is stored that the reader would refuse;
 *   - a captain may only FILL AN EMPTY photo on a scorecard filed under their own login
 *     address. That is exactly the list /email-scorecard offers them (`email` on the row
 *     is the login address the wizard fills in), so no legitimate use is lost;
 *   - a superadmin may set or replace any row's photo — the "Replace photo" control on
 *     the confirmation page. That used to be done by blanking the column in the database.
 *
 * A superadmin is not emailed about their own change: they are the results mailbox.
 * ------------------------------------------------------------------ */
exports.add_scorecard_photo = async function (req, res, next) {
  const imgURL = req.body && req.body.imgURL;
  const key = photoKeyFromStored(imgURL);
  if (!key || !(contentTypeFor(key) || downloadTypeFor(key))) {
    return res.status(400).json({ ok: false, error: 'That is not an uploaded scorecard photo.' });
  }

  let row;
  try {
    row = ((await getScorecardByIdP(req.params.id)) || [])[0];
  } catch (err) {
    return next(err);
  }
  if (!row) return res.status(404).json({ ok: false, error: 'No such scorecard.' });

  const superAdmin = authz.isSuperAdmin(req);
  if (!superAdmin) {
    const mine = String(row.email || '').trim().toLowerCase() === String(authz.userEmail(req) || '').trim().toLowerCase();
    if (!mine || !authz.userEmail(req)) {
      return res.status(403).json({ ok: false, error: 'That scorecard was not filed by you.' });
    }
    if (row['scoresheet-url']) {
      return res.status(409).json({
        ok: false,
        error: 'That scorecard already has a photo. Ask the results secretary to replace it.',
      });
    }
  }

  try {
    await promisify(Fixture.updateScorecardPhoto)(req.params.id, imgURL);
  } catch (err) {
    return next(err);
  }
  if (superAdmin) return res.json({ ok: true });

  // The photo goes as a `secured` /scorecard-photo/:id link, not the raw public S3
  // URL, which stops working once the shared bucket's public ACLs are stripped.
  const confirmUrl = absoluteUrl('/populated-scorecard-beta/' + req.params.id);
  const photoUrl = absoluteUrl('/scorecard-photo/' + req.params.id);
  // A scorecardstore row carries the same Game* columns the form posts, so the same
  // describe helper names the fixture here.
  describeFixtureFromBody(row)
    .catch(() => ({ homeTeamName: 'a fixture', awayTeamName: '', scoreLabel: 'games' }))
    .then((described) => mailer.send({
      template: 'scorecard-photo-added',
      subject: `Scorecard photo added: ${described.homeTeamName} vs ${described.awayTeamName}`,
      text: `A scorecard photo has been added to ${described.homeTeamName} vs `
          + `${described.awayTeamName}.\n\nCheck and confirm: ${confirmUrl}`
          + `\nScorecard photo: ${photoUrl}`,
      to: mailer.RESULTS_MAILBOX,
      replyTo: mailer.RESULTS_MAILBOX,
      data: Object.assign({}, described, { confirmUrl, photoUrl }),
      customId: 'ScorecardPhotoAdded',
    }))
    .then(() => res.json({ ok: true }))
    // The original send had no .catch at all, so a Mailjet failure here was an
    // unhandled rejection and the request never got a response.
    .catch((sendErr) => {
      log.error({ err: sendErr }, '[email] scorecard-photo-added failed');
      next(sendErr);
    });
};
/* ------------------------------------------------------------------ *
 * Inline fixture-date editing from the admin results grid.
 * Superadmin only. Edits the existing fixture's date in place — distinct
 * from the rearrangement flow, which archives the fixture and inserts a new
 * one.
 * ------------------------------------------------------------------ */
exports.admin_fixture_date_update = function (req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
  const date = (req.body.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'Invalid date — expected YYYY-MM-DD' });
  }
  // Store as a wall-clock string to avoid the TIMESTAMP -> JS Date off-by-one.
  Fixture.updateById({ date: date + ' 00:00:00' }, req.params.id, function (err, result) {
    if (err) return next(err);
    if (!result || !result.count) return res.status(404).json({ error: 'Fixture not found' });
    res.json({ ok: true, id: req.params.id, date: date });
  });
};

/* Mark a fixture conceded (or undo it) from the admin results page. Superadmin only.
 * The eligibility rules are enforced by Fixture.setConceded's UPDATE; this just maps
 * its answer to a status. concededBy: 'home' | 'away' | 'none' (undo). */
exports.admin_fixture_concede = async function (req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
  const concededBy = req.body.concededBy;
  if (!['home', 'away', 'none'].includes(concededBy)) {
    return res.status(400).json({ error: 'concededBy must be home, away or none' });
  }
  try {
    const result = await Fixture.setConceded(req.params.id, concededBy);
    if (result.ok) return res.json({ ok: true, fixture: result.fixture });
    if (result.reason === 'not-found') return res.status(404).json({ error: 'Fixture not found' });
    const error = concededBy === 'none'
      ? 'Only a conceded fixture with no games can be un-conceded'
      : 'A ' + result.status + ' fixture cannot be conceded — only an outstanding or rearranging one with no result';
    return res.status(409).json({ error });
  } catch (err) {
    next(err);
  }
};

/* ------------------------------------------------------------------ *
 * GET /scorecard-photo/:id — the only way a scorecard photo is read
 * ------------------------------------------------------------------ */

// Required as a module rather than destructured so the tests can stub s3Client() —
// a destructured reference is bound at require time and cannot be replaced.
const s3util = require("../utils/s3");
const { GetObjectCommand } = require("@aws-sdk/client-s3");
// photoKeyFromStored is used by the scorecard-received email too (further up), so that
// an email never links a photo GET /scorecard-photo/:id would refuse. Keep this a
// module-level require rather than moving it inside the handler below.
const {
  photoKeyFromStored,
  contentTypeFor,
  downloadTypeFor,
  downloadNameFor,
} = require("../utils/scorecardPhoto");

// Scorecard photos were uploaded `ACL: public-read` and rendered straight out of the
// bucket, with the public URL stored in `scorecardstore."scoresheet-url"` and pasted into
// the notification email. So the authorization on a photo of a match was "know the URL",
// and the bucket is shared with the Stockport league site, which is now stripping those
// ACLs. Without this route every Tameside scorecard photo 403s when they do.
//
// THIS ROUTE IS KEYED BY ROW ID, NEVER BY OBJECT KEY. That is the whole design. There is
// deliberately no endpoint here that takes a key from the request: a proxy that streams
// any object in the bucket to anyone who knows a name has moved the problem rather than
// solved it, and the bucket holds another league's scorecards.
//
// Every part of the object's identity comes from the row: the draft must exist and must
// have a photo, and `photoKeyFromStored` accepts only an object under our own
// `tameside-` prefix — which is what stops the 817 inherited Stockport rows in this table
// (see utils/scorecardPhoto.js) resolving to another league's scorecard served from our
// origin.
//
// AUTHORIZATION IS `secured` — any logged-in user — and that is a deliberate match for
// the two places a photo is surfaced, rather than an oversight:
//
//   - the upload thank-you page, which the captain who just uploaded has to be able to
//     see, and
//   - the results-secretary email, read by a superadmin.
//
// Tameside has no per-draft link token (Stockport's HARD-03), so the alternative would be
// identifying the uploader. That is exactly the trap `player_auth_email` exists to
// document: a login address is very often not the contact address someone types into the
// form — only 34 of 101 role-holders matched on `playerEmail` alone — so matching on it
// would lock captains out of the photo they had just filed. Tightening this needs a token,
// which is its own change.
exports.scorecard_photo = function (req, res, next) {
  Fixture.getScorecardById(req.params.id, async (err, rows) => {
    if (err) return next(err);
    if (!rows || !rows.length) return res.status(404).end();

    const key = photoKeyFromStored(rows[0]["scoresheet-url"]);
    if (!key) return res.status(404).end();

    // An image is served inline; a PDF or Word document is a real scorecard too — 40 of
    // our 322 photos are PDFs — and is served as a download, because an inline PDF
    // renders in our origin and PDFs can carry script. Neither type is ever taken from
    // what S3 reports: see contentTypeFor.
    const contentType = contentTypeFor(key);
    const downloadType = contentType ? null : downloadTypeFor(key);
    if (!contentType && !downloadType) return res.status(404).end();

    let obj;
    try {
      obj = await s3util.s3Client().send(new GetObjectCommand({
        Bucket: process.env.S3_BUCKET_NAME,
        Key: key,
      }));
    } catch (s3err) {
      // A key the bucket does not hold is a 404, not a 500, and not a Sentry event.
      // One row already points at a missing object (id 1767), and a photo that has gone
      // astray must not take the page with it.
      return res.status(404).end();
    }

    res.set("Content-Type", contentType || downloadType);
    // Belt and braces with the type rules above: the browser must not re-guess a type we
    // have deliberately narrowed.
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Disposition", contentType
      ? "inline"
      : 'attachment; filename="' + downloadNameFor(key) + '"');
    // `private` because a session is the authorization — a shared cache must not hold
    // the answer and hand it to the next person.
    res.set("Cache-Control", "private, max-age=300");
    if (obj.ContentLength) res.set("Content-Length", String(obj.ContentLength));

    // The stream needs its own 'error' listener. Without one, a failure part-way through
    // the transfer is an unhandled 'error' event on an EventEmitter, which takes the
    // whole instance down — the same shape as the unguarded model callbacks that were
    // killing the process from the filters work. Headers are already sent by then, so
    // all that is left is to stop talking.
    obj.Body.on("error", () => res.destroy());
    obj.Body.pipe(res);
  });
};
