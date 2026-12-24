var Club = require('../models/club');
// Absolute urls come from configuration, not from req.get('host'): Firebase Hosting
// rewrites Host to the Cloud Run hostname. See utils/siteUrl.js.
const { canonicalFor } = require('../utils/siteUrl');
var Player = require('../models/players');
var Team = require('../models/teams');
var Fixture = require('../models/fixture');
var Game = require('../models/game');
var Division = require('../models/division');
var seasonModel = require('../models/season');
var async = require('async');
const authz = require('../utils/authz');
const log = require('../utils/log');
const TeamStrength = require('../models/teamStrength');
const strengthModel = require('../utils/teamStrength');
const { validationResult } = require('express-validator');



// Display list of all Players
// `next` was missing from the signature, so the error branch below threw a ReferenceError
// inside a model callback, outside the request chain — which kills the process.
exports.player_played_up_counts = function(req, res, next) {
    Player.getPlayedUpCounts(function(err,rows){
      if (err) return next(err)
      res.render('played-up-counts', {
           static_path: '/static',
           theme: process.env.THEME || 'flatly',
           flask_debug: process.env.FLASK_DEBUG || 'false',
           title : "Played Up Counts",
           pageDescription : "Played Up Counts",
           result : rows
       });
    })
};




// For a superadmin, the player's weekly points rating (/admin/team-strength,
// migrations/strength-week.sql) over the span of the games shown, and the latest week's;
// null for anyone else, who never sees it, so the page is not cached when it is there.
async function pointsRatingFor(req, res, rows) {
  const id = Number(req.params.id)
  if (!authz.isSuperAdmin(req) || !Number.isInteger(id)) return null
  res.set('Cache-Control', 'private, no-store')
  const weeks = await TeamStrength.playerWeeks([id])
  // From the last week on or before their first game: the rating they came into it with.
  const times = (rows || []).map(r => new Date(r.date).getTime()).filter(t => !isNaN(t))
  const first = times.length ? Math.min(...times) : -Infinity
  const start = Math.max(0, weeks.filter(w => strengthModel.dayMs(w.asOf) <= first).length - 1)
  return {
    latest: weeks.length ? weeks[weeks.length - 1] : null,
    data: weeks.slice(start).map(w => ({ x: w.asOf, y: w.rating, se: w.se })),
  }
}

// GET /playerStats/:id/:fullName — one player's games. Public until Nov 2026; now a
// superadmin, or a login linked to a player at the same club (the stats pages' rule),
// checked before the games are read.
exports.player_game_data = async function(req, res,next) {
  if (!authz.isSuperAdmin(req)) {
    let club
    try { club = await Player.getClubNameById(req.params.id) } catch (err) { return next(err) }
    if (!authz.mayViewClubs(req, [club])) {
      if (!authz.memberClub(req)) return renderStatsNotLinked(res)
      return next(Object.assign(new Error('Not a player at your club'), { status: 403 }))
    }
  }
    Player.getPlayerGameData(req.params.id, async function(err,rows){
      if (err) return next(err)
      let strength
      try { strength = await pointsRatingFor(req, res, rows) } catch (e) { return next(e) }
      res.render('player-game-stats', {
           strength,
           static_path: '/static',
           theme: process.env.THEME || 'flatly',
           flask_debug: process.env.FLASK_DEBUG || 'false',
           title : "Player Game Data:"+ req.params.fullName,
           pageDescription : "Information about games that "+ req.params.fullName + "played in this season",
           result : rows,
           fullName: req.params.fullName
       });
    })
};


// Display list of all Players
// /players: the player registrations list. A superadmin sees every club (and may filter by
// any); anyone else sees their own club only, as on Stockport (38e2971). Another club named
// in the URL is a 403 rather than a quiet swap to their own, so the page never claims to
// show a club it doesn't. A login with no club (unlinked, or at No Club) gets not-linked.
exports.player_list_clubs_teams = function(req, res, next) {
    const searchObj = Object.assign({}, req.params);
    const asked = searchObj.club;
    if (!authz.isSuperAdmin(req)) {
      if (!authz.scopeStats(req, searchObj)) return renderStatsNotLinked(res);
      if (asked !== undefined && asked !== searchObj.club) {
        const err = new Error("You can only see your own club's players.");
        err.status = 403;
        return next(err);
      }
    }
    Player.getNamesClubsTeams(searchObj, function(err,rows){
      if (err) return next(err);
      res.set('Cache-Control', 'private, no-store');
      res.render('player-list', {
           static_path: '/static',
           theme: process.env.THEME || 'flatly',
           flask_debug: process.env.FLASK_DEBUG || 'false',
           title : "Player Registrations",
           pageDescription : "Players registered to teams in the Tameside League",
           result : rows
       });
    })
};
// Return list of players eligible based on team
exports.eligible_players_list = function(req, res) {
    Player.findElgiblePlayersFromTeamId(req.params.id,req.params.gender,function(err,rows){
      res.send(rows);
    })
};

// The stats pages' answer to a login that is not linked to a player at a club: the
// Stockport accounts the shared Auth0 tenant lets in, and our own unlinked ones.
function renderStatsNotLinked(res) {
  res.status(403).render('not-linked', {
    static_path: '/static',
    theme: process.env.THEME || 'flatly',
    title: 'Stats',
    pageDescription: 'Player and pair stats',
  });
}

exports.all_player_stats = function (req, res,next){
  // console.log(Object.entries(req.params))
  const pattern = /(\bPremier(?!\s|-\d)|Division(?:-|\s))(\d+)/g;
  const replacedMatches = [];
  let divisionString = "All"
  let searchObj = {}
  // console.log(req.params)
  if (Object.entries(req.params).length > 0) {
    var convertedParams = req.params[0].replace('Premier','division-7')
    .replace('Division 1','division-8')
    .replace('Division-1','division-8')
    .replace('Division 2','division-9')
    .replace('Division-2','division-9')
    .replace('Division 3','division-10')
    .replace('Division-3','division-10')
    .replace('season-','')
    .replace(/(\/)(20\d\d20\d\d)/g,'$1season-$2')
    .replace(/(20\d\d20\d\d)/g,'season-$1')
  
    // Finding matches using regex and replacing them
    
    const replacedString = req.params[0].replace(pattern, (match, p1, p2) => {
      let replacedMatch;
      if (p1 === "Premier") {
        replacedMatch = p1;
      } else {
        replacedMatch = `${p1.replace('-', ' ')}${p2}`;
      }
      replacedMatches.push(replacedMatch);
      return replacedMatch;
    });
    var searchArray = convertedParams.split('/')
    searchObj = searchArray.reduce((acc, str) => {
      const [key, value] = str.split("-");
      return { ...acc, [key]: value };
    }, {});
    
// console.log(searchObj)
  }
  else {
    searchObj = {}
  }
  
  if (replacedMatches.length > 0){
    divisionString = replacedMatches[0]
  }
  
  // Superadmins see every club, a linked member their own club, nobody else anything.
  if (!authz.scopeStats(req, searchObj)) return renderStatsNotLinked(res);

  // console.log(regexParams)
  Player.newGetPlayerStats(searchObj, async function(err,result){
    if (err){
      return next(err)
    }
    else {
      // A superadmin also sees the points rating (/admin/team-strength): the latest week, or
      // for an earlier season the last week before it ended. Nobody else ever sees it.
      const showPoints = authz.isSuperAdmin(req)
      let ratingBands = []
      if (showPoints) {
        res.set('Cache-Control', 'private, no-store')
        try {
          const season = seasonModel.isValidName(searchObj.season) && searchObj.season !== seasonModel.current() ? searchObj.season : null
          const [points, bands] = await Promise.all([TeamStrength.ratingsAt(season), TeamStrength.divisionBands()])
          const byPlayer = new Map(points.map(r => [r.player, r]))
          result.forEach(row => { row.points = byPlayer.get(Number(row.playerId)) || null })
          ratingBands = bands
        } catch (e) { return next(e) }
      }
      // console.log(result)
      let clubs = result.map(item => item.clubName).filter((value, index, self) => self.indexOf(value) === index) 
      let teams = result.map(item => item.teamName).filter((value, index, self) => self.indexOf(value) === index) 
// console.log(req.params);
      res.render('player-stats', {
           static_path: '/static',
           theme: process.env.THEME || 'flatly',
           flask_debug: process.env.FLASK_DEBUG || 'false',
           title : "Player Stats",
           pageDescription : "Geek out on Tameside League player stats!",
           showPoints,
           ratingBands,
           filter : true,
           hideFilters:["status"],
           result : result,
           clubs : clubs,
           teams : teams,
           query:searchObj
       });
    }
  })
}


exports.all_pair_stats = function (req, res,next){
  // console.log(Object.entries(req.params))
  const replacedMatches = [];
  const pattern = /(\bPremier(?!\s|-\d)|Division(?:-|\s))(\d+)/g;
  let searchObj = {}
  //console.log(req.params)
  if (Object.entries(req.params).length > 0) {
    var convertedParams = req.params[0].replace('Premier','division-7')
    .replace('Division 1','division-8')
    .replace('Division-1','division-8')
    .replace('Division 2','division-9')
    .replace('Division-2','division-9')
    .replace('Division 3','division-10')
    .replace('Division-3','division-10')
    .replace('season-','')
    // .replace(/(\/)(20\d\d20\d\d)/g,'$1season-$2')
    .replace(/(20\d\d20\d\d)/g,'season-$1')
    
    // Finding matches using regex and replacing them
    
    const replacedString = req.params[0].replace(pattern, (match, p1, p2) => {
      let replacedMatch;
      if (p1 === "Premier") {
        replacedMatch = p1;
      } else {
        replacedMatch = `${p1.replace('-', ' ')}${p2}`;
      }
      replacedMatches.push(replacedMatch);
      return replacedMatch;
    });
    // console.log(regexParams)
    var searchArray = convertedParams.split('/')
    // console.log(searchArray)
    searchObj = searchArray.reduce((acc, str) => {
      const [key, value] = str.split("-");
      return { ...acc, [key]: value };
    }, {});
  }
  else {
    searchObj = {}
  }
  // After the filters, never inside their branch: it sat in the branch until Nov 2026,
  // so the unfiltered /pair-stats was not scoped even for a club admin.
  if (!authz.scopeStats(req, searchObj)) return renderStatsNotLinked(res);
  let divisionString = "All"
  if (replacedMatches.length > 0){
    divisionString = replacedMatches[0]
  }



  
  // console.log(searchObj)
  Player.newGetPairStats(searchObj,function(err,result){
    if (err){
      return next(err)
    }
    else {
      let clubs = result.map(item => item.clubName).filter((value, index, self) => self.indexOf(value) === index) 
      let teams = result.map(item => item.teamName).filter((value, index, self) => self.indexOf(value) === index) 
      // console.log(result)
      // console.log("rendering this page")
      // console.log(JSON.stringify(req.params))
      res.render('pair-stats', {
           static_path: '/static',
           theme: process.env.THEME || 'flatly',
           flask_debug: process.env.FLASK_DEBUG || 'false',
           title : "Pair Stats",
           pageDescription : "Geek out on Tameside League player stats!",
           filter:true,
           hideFilters:["status"],
           clubs:clubs,
           teams:teams,
           result : result,
           query: searchObj
       });
    }
  })
}

/* retrospectively populating game ranking scores. 
* for each fixture (ordered by date)
* for each game of that fixture
* for home pair
  * find a previous score (for the current season) (if none assume 1500), write to game row for each player
* for away pair
  * find a previous score (for the current season) (if none asume 1500), write to game row for each player
* calculate adjustment for result
  * write the adjusted scored to the game row for each player  */ 

/*

To calculate the expected outcome, we use the following formula:
Expected outcome for Player 1 = 1 / (1 + 10^((Player2Rating - Player1Rating)/400))

Expected outcome for Player 2 = 1 / (1 + 10^((Player1Rating - Player2Rating)/400))


In this case:
Expected outcome for Player 1 = 1 / (1 + 10^((1600 - 1400)/400)) = 1 / (1 + 10^(200/400)) = 1 / (1 + 10^0.5) = 1 / (1 + 3.162) = 1 / 4.162 = 0.240

Expected outcome for Player 2 = 1 - 0.240 = 0.760

Let's say Player 1 wins the match. The actual outcome is 1 for Player 1 and 0 for Player 2.

To calculate the rating adjustment for each player, we use the following formula:
Rating adjustment = KFactor * (Actual outcome - Expected outcome)

For Player 1: Rating adjustment = 32 * (1 - 0.240) = 32 * 0.760 = 24.32

For Player 2: Rating adjustment = 32 * (0 - 0.760) = 32 * -0.760 = -24.32 
*/

// Promise wrappers for the callback-style model functions used by the backfill.
const promisify = fn => (...args) => new Promise((resolve, reject) =>
  fn(...args, (err, result) => err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(result)))
const getFixtureDetailsP = promisify(Fixture.getFixtureDetails)
const getGamesByFixtureP = promisify(Game.getByFixture)
const eloChain = require('../utils/eloChain')

// Delegates to the shared, DB-driven season model (single source of truth).
function currentSeasonName() {
  return seasonModel.current()
}

// Guard against Fixture.getFixtureDetails silently substituting the current
// season when handed a name its checkSeason rejects — validate here and skip
// bad names explicitly instead.
// Delegates to models/season.js, which is the single source of truth — this used to be
// a second copy of the same regex and year arithmetic.
const isValidSeasonName = seasonModel.isValidName

// Shared helper: process all complete fixtures for one season and update game ELO.
// seasonParam is a season name string (e.g. '20242025') or undefined for current season.
// Returns { fixtures, gamesProcessed, gamesSkipped, knownRatings }.
// carryoverRatings: optional map of { playerId: { rating, date, rank, gamesCount } }
// seeded from a previous season's run so ratings carry across season boundaries
// without a DB round-trip. Lewis Shield ties are rated: each is also a league meeting.
async function recalcSeasonElo(seasonParam, carryoverRatings = {}) {
  await Game.resetSeasonElo(seasonParam)

  const searchObj = { status: 'complete' }
  if (seasonParam) searchObj.season = seasonParam

  const rows = await getFixtureDetailsP(searchObj)
  let gamesProcessed = 0
  let gamesSkipped = 0

  // knownRatings accumulates every player's latest End rating across fixtures so we
  // never need to re-query the DB mid-season (which was resetting everyone to 1500).
  const knownRatings = { ...carryoverRatings }

  for (const fixture of rows) {
    // Collect all player IDs for this fixture (0 = walkover slot, never tracked).
    let fixturePlayers = {}
    for (const key of ['homeMan1','homeMan2','homeMan3','homeMan4','homeLady1','homeLady2',
                        'awayMan1','awayMan2','awayMan3','awayMan4','awayLady1','awayLady2']) {
      const pid = fixture[key]
      if (pid != null && pid != 0) fixturePlayers[pid] = {}
    }

    // A re-entered scorecard appends another 18 rows to the same fixture — rate only
    // the latest entry (getByFixture orders by id ASC). The older duplicate rows keep
    // the End = 0 sentinel from the reset.
    const games = eloChain.latestEntry(await getGamesByFixtureP(fixture.id))
    for (const game of games) {
      for (const pid of [game.homePlayer1, game.homePlayer2, game.awayPlayer1, game.awayPlayer2]) {
        if (pid != null && pid != 0 && !(pid in fixturePlayers)) fixturePlayers[pid] = {}
      }
    }

    // For players already seen this (or a prior) season, carry their rating forward
    // directly — no DB query needed. Only query for genuinely new players.
    const newPlayers = []
    for (const pid of Object.keys(fixturePlayers)) {
      if (pid in knownRatings) {
        fixturePlayers[pid] = { ...knownRatings[pid] }
      } else {
        newPlayers.push(pid)
      }
    }
    if (newPlayers.length > 0) {
      // gamesCount isn't tracked in the DB — a player loaded here is treated as
      // starting fresh for provisional-K purposes. Full accuracy (a true
      // lifetime games-played count) requires running eloBackfillAll from the
      // start of records rather than a single isolated season recalc.
      const loaded = await Player.getPrevRatingBatch(fixture.date, newPlayers)
      for (const [pid, val] of Object.entries(loaded)) {
        fixturePlayers[pid] = { ...val }
        knownRatings[pid] = fixturePlayers[pid]
      }
    }

    // Shared with utils/eloChain, which re-rates forward from a late result and has to
    // produce exactly what this does.
    const rated = eloChain.rateFixtureGames(games, fixturePlayers, fixture)
    for (const game of games) {
      for (const pid of [game.homePlayer1, game.homePlayer2, game.awayPlayer1, game.awayPlayer2]) {
        if (pid != null && pid != 0 && fixturePlayers[pid]) knownRatings[pid] = { ...fixturePlayers[pid] }
      }
    }
    gamesProcessed += rated.length
    gamesSkipped += games.length - rated.length

    // One statement per fixture for the games and one for the ratings, not one per row:
    // each is a network round trip to production (Stockport 195de59, e1c8351).
    await eloChain.writeElo(rated)
    await Player.setRatings(Object.entries(fixturePlayers)
      .filter(([id, p]) => parseInt(id, 10) > 0 && p && p.rating !== undefined)
      .map(([id, p]) => [parseInt(id, 10), p.rating]))
  }

  return { fixtures: rows.length, gamesProcessed, gamesSkipped, knownRatings }
}

function isEloAdmin(req) {
  return authz.isSuperAdmin(req) || (process.env.DEV_MODE === 'true' && process.env.NODE_ENV !== 'production')
}

// GET /players/eloFullRecalc?season=20242025  (superadmin or DEV_MODE only)
// Zeros ELO for one season then reprocesses every complete fixture in date order.
// Omit ?season to target the current season.
exports.player_elo_full_recalc = async function(req, res, next) {
  if (!isEloAdmin(req)) return res.status(403).send('Forbidden')
  try {
    const seasonParam = req.query.season || undefined
    if (seasonParam && !isValidSeasonName(seasonParam)) {
      return res.status(400).send(`Invalid season name: ${seasonParam}`)
    }
    const result = await recalcSeasonElo(seasonParam)
    res.send(`Full recalc complete (season: ${seasonParam || 'current'}). Fixtures: ${result.fixtures}; games processed: ${result.gamesProcessed}; skipped: ${result.gamesSkipped}`)
  } catch (err) {
    next(err)
  }
}

// GET /players/eloBackfillAll  (superadmin or DEV_MODE only)
// Reprocesses ALL seasons from oldest to newest so the ELO chain is consistent
// across season boundaries.  Ratings carry over: each season seeds from the
// previous season's final game ratings.
exports.player_elo_backfill_all = async function(req, res, next) {
  if (!isEloAdmin(req)) return res.status(403).send('Forbidden')
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Transfer-Encoding', 'chunked')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  try {
    const allSeasons = await Fixture.getAllSeasons()
    const currentSeason = currentSeasonName()

    const flush = () => { if (typeof res.flush === 'function') res.flush() }

    res.write('Resetting all ELO values...\n'); flush()
    await Game.resetAllElo()
    res.write(`Done. Processing ${allSeasons.length} seasons:\n\n`); flush()

    const results = []
    let carryoverRatings = {}

    for (const s of allSeasons) {
      res.write(`  ${s.name}... `); flush()
      const isCurrentSeason = s.name === currentSeason
      if (!isCurrentSeason && !isValidSeasonName(s.name)) {
        res.write(`skipped (invalid season name)\n`); flush()
        continue
      }
      try {
        const seasonParam = isCurrentSeason ? undefined : s.name
        const r = await recalcSeasonElo(seasonParam, carryoverRatings)
        carryoverRatings = r.knownRatings
        results.push({ season: s.name, ...r })
        res.write(`${r.fixtures} fixtures, ${r.gamesProcessed} games processed\n`); flush()
      } catch (seasonErr) {
        res.write(`skipped (${seasonErr.message})\n`); flush()
      }
    }

    const totalFixtures = results.reduce((a, r) => a + r.fixtures, 0)
    const totalProcessed = results.reduce((a, r) => a + r.gamesProcessed, 0)
    const totalSkipped = results.reduce((a, r) => a + r.gamesSkipped, 0)

    res.write(`\nAll done. Total: ${totalFixtures} fixtures, ${totalProcessed} games processed, ${totalSkipped} skipped.`)
    res.end()
  } catch (err) {
    res.write(`\nERROR: ${err.message}`)
    res.end()
  }
}

// GET /api/seasons
// Returns the list of seasons from the database.
exports.get_seasons_api = async function(req, res, next) {
  try {
    const seasons = await Fixture.getAllSeasons()
    res.json(seasons)
  } catch (err) {
    next(err)
  }
}

// GET /players/eloBackfillAdmin  (secured)
// Admin page for triggering per-season or all-season ELO backfill.
exports.player_elo_backfill_admin = async function(req, res, next) {
  if (!isEloAdmin(req)) return res.status(403).send('Forbidden')
  try {
    const seasons = await Fixture.getAllSeasons()
    res.render('elo-backfill', {
      static_path: '/static',
      theme: process.env.THEME || 'flatly',
      title: 'ELO Backfill Admin',
      pageDescription: 'ELO rating backfill admin tool',
      seasons
    })
  } catch (err) {
    next(err)
  }
}

// GET /api/player-elo?players=1,2,3
// Returns ELO time-series JSON for use by the chart pages.
const ELO_CHART_MAX_PLAYERS = 20

function parseEloIds(raw) {
  return String(raw || '').split(',').map(s => parseInt(s, 10)).filter(n => !isNaN(n)).slice(0, ELO_CHART_MAX_PLAYERS)
}

// The chart's ids narrowed to the caller's club (scope.club, set by authz.scopeStats); a
// superadmin's scope has no club and keeps them all. Ids are what the URL says, so they
// are filtered here rather than trusted.
async function ownClubIds(req, scope, ids) {
  if (!scope.club || ids.length === 0) return ids
  return Player.filterIdsByClub(ids, scope.club)
}

exports.player_elo_history_api = async function(req, res, next) {
  try {
    const scope = {}
    if (!authz.scopeStats(req, scope)) return res.status(403).json({ error: 'Your login isn\'t linked to a player at a club' })
    const rawIds = await ownClubIds(req, scope, parseEloIds(req.query.players))
    if (rawIds.length === 0) return res.json([])
    const data = await Player.getPlayerEloTimeSeries(rawIds)
    res.json(data)
  } catch (err) {
    next(err)
  }
}

// GET /api/players/search?q=Smith&division=Premier&club=Dome&team=Dome+A&gender=Male
// Returns player name/id matches for the comparison page search, optionally
// narrowed by the same division/club/team/gender filters used on /player-stats.
exports.player_search_api = async function(req, res, next) {
  try {
    const q = (req.query.q || '').trim()
    const filters = {
      division: (req.query.division || '').trim(),
      club: (req.query.club || '').trim(),
      team: (req.query.team || '').trim(),
      gender: (req.query.gender || '').trim(),
    }
    // A superadmin searches every club; anyone else only their own, whatever was asked.
    // signup approval and login linking use this too, and they are superadmin pages.
    if (!authz.scopeStats(req, filters)) return res.status(403).json({ error: 'Your login isn\'t linked to a player at a club' })
    const hasFilter = Object.values(filters).some(v => v.length > 0)
    if (q.length < 2 && !hasFilter) return res.json([])
    const results = await Player.searchPlayers(q, filters)
    res.json(results)
  } catch (err) {
    next(err)
  }
}

// GET /elo-chart
// Renders the multi-player ELO comparison page.
exports.player_elo_chart = async function(req, res, next) {
  try {
    const scope = {}
    if (!authz.scopeStats(req, scope)) return renderStatsNotLinked(res)
    const rawIds = await ownClubIds(req, scope, parseEloIds(req.query.players))
    const [seriesData, divisions, clubs, teams] = await Promise.all([
      rawIds.length > 0 ? Player.getPlayerEloTimeSeries(rawIds) : [],
      promisify(Division.getAll)(),
      promisify(Club.getAll)(),
      promisify(Team.getAll)(),
    ])
    // A superadmin can chart the points-based rating too (/admin/team-strength); it is never
    // shown to anyone else, so the page is not to be cached.
    const showStrength = authz.isSuperAdmin(req)
    const ratingBands = showStrength ? await TeamStrength.divisionBands() : []
    if (showStrength) res.set('Cache-Control', 'private, no-store')
    res.render('elo-chart', {
      showStrength,
      ratingBands,
      static_path: '/static',
      theme: process.env.THEME || 'flatly',
      title: 'ELO Chart',
      pageDescription: 'Compare player ELO ratings over time',
      seriesData: JSON.stringify(seriesData),
      selectedIds: rawIds.join(','),
      maxPlayers: ELO_CHART_MAX_PLAYERS,
      divisions,
      clubs,
      teams
    })
  } catch (err) {
    next(err)
  }
}

// GET /dev/elo-raw/:playerId  (DEV_MODE only)
// Shows raw Start/End ELO values from game records for a player across all seasons,
// in chronological order. Use this to diagnose whether the stored values are correct.
exports.player_elo_raw = async function(req, res, next) {
  if (process.env.DEV_MODE !== 'true' || process.env.NODE_ENV === 'production') {
    return res.status(404).send('Not found')
  }
  try {
    const playerId = parseInt(req.params.playerId, 10)
    const { sql } = require('../utils/db_connect')
    const rows = await sql`
      SELECT
        fixture.date,
        game.id AS "gameId",
        game.fixture AS "fixtureId",
        CASE
          WHEN game."homePlayer1" = ${playerId} THEN 'homePlayer1'
          WHEN game."homePlayer2" = ${playerId} THEN 'homePlayer2'
          WHEN game."awayPlayer1" = ${playerId} THEN 'awayPlayer1'
          WHEN game."awayPlayer2" = ${playerId} THEN 'awayPlayer2'
        END AS slot,
        CASE
          WHEN game."homePlayer1" = ${playerId} THEN game."homePlayer1Start"
          WHEN game."homePlayer2" = ${playerId} THEN game."homePlayer2Start"
          WHEN game."awayPlayer1" = ${playerId} THEN game."awayPlayer1Start"
          WHEN game."awayPlayer2" = ${playerId} THEN game."awayPlayer2Start"
        END AS "startVal",
        CASE
          WHEN game."homePlayer1" = ${playerId} THEN game."homePlayer1End"
          WHEN game."homePlayer2" = ${playerId} THEN game."homePlayer2End"
          WHEN game."awayPlayer1" = ${playerId} THEN game."awayPlayer1End"
          WHEN game."awayPlayer2" = ${playerId} THEN game."awayPlayer2End"
        END AS "endVal"
      FROM game
      JOIN fixture ON game.fixture = fixture.id
      WHERE game."homePlayer1" = ${playerId} OR game."homePlayer2" = ${playerId} OR game."awayPlayer1" = ${playerId} OR game."awayPlayer2" = ${playerId}
      ORDER BY fixture.date ASC, game.id ASC
    `

    // Flag places where startVal doesn't match previous game's endVal.
    // End = 0 rows are unrated (Lewis Shield) — they don't advance the chain.
    let prevEnd = null
    const annotated = rows.map(r => {
      const isRated = r.endVal !== null && parseInt(r.endVal) !== 0
      const gap = isRated && prevEnd !== null && r.startVal !== null && parseInt(r.startVal) !== prevEnd
        ? { expectedStart: prevEnd, diff: parseInt(r.startVal) - prevEnd }
        : null
      if (isRated) prevEnd = parseInt(r.endVal)
      return { ...r, gap }
    })

    res.json({ playerId, totalGames: rows.length, games: annotated })
  } catch (err) {
    next(err)
  }
}

// GET /dev/elo-audit  (DEV_MODE only)
// Scans all current-season games in date order and reports cases where a
// player's start rating doesn't match the end rating from their previous game.
exports.player_elo_audit = async function(req, res, next) {
  if (process.env.DEV_MODE !== 'true' || process.env.NODE_ENV === 'production') {
    return res.status(404).send('Not found')
  }
  try {
    const games = await Game.getSeasonGamesOrdered(req.query.season || undefined)

    // Track each player's most recently seen end rating
    const lastEnd = {}
    const discrepancies = []

    for (const g of games) {
      const positions = [
        { id: g.homePlayer1, start: g.homePlayer1Start, end: g.homePlayer1End },
        { id: g.homePlayer2, start: g.homePlayer2Start, end: g.homePlayer2End },
        { id: g.awayPlayer1, start: g.awayPlayer1Start, end: g.awayPlayer1End },
        { id: g.awayPlayer2, start: g.awayPlayer2Start, end: g.awayPlayer2End },
      ]
      for (const p of positions) {
        if (!p.id || p.id === 0) continue
        if (lastEnd[p.id] !== undefined && lastEnd[p.id] !== p.start) {
          discrepancies.push({
            playerId: p.id,
            gameId: g.id,
            fixtureId: g.fixtureId,
            date: g.date,
            expectedStart: lastEnd[p.id],
            actualStart: p.start,
            diff: p.start - lastEnd[p.id]
          })
        }
        lastEnd[p.id] = p.end
      }
    }

    res.json({
      gamesScanned: games.length,
      discrepanciesFound: discrepancies.length,
      discrepancies
    })
  } catch (err) {
    next(err)
  }
}





// Display Player delete form on GET

// Handle Player delete on POST

// Who may edit this player row at all: a superadmin may edit anyone, a club admin
// only players in their own club. Nobody else — before this, the GET had no auth gate
// whatsoever and the POST had only `secured`, so any logged-in user could read and
// rewrite any player's decrypted contact details and club-role flags.
//
// Returns a 403-shaped Error rather than calling next() bare, so the central handler
// can tell "not allowed" from "not found".
function assertPlayerEditAccess(req, playerRow) {
  if (authz.isSuperAdmin(req)) return null;
  if (authz.isAdmin(req) && authz.hasClubAccess(req, playerRow.clubName)) return null;
  const err = new Error("You don't have access to edit this player");
  err.status = 403;
  return err;
}

// Display Player update form on GET
exports.player_update_get = function(req, res,next) {
  Player.getPlayerDetailsbyId(req.params.id,function(err,result){
    if (err){
      return next(err)
    }
    else if (!result || !result.length) {
      // Unknown player id — 404 rather than crashing the view on result[0].id.
      return next()
    }
    else {
      const denied = assertPlayerEditAccess(req, result[0]);
      if (denied) return next(denied);

      res.render('player_update_form', {
           static_path: '/static',
           title : "Pair Stats",
           pageDescription : "Geek out on Tameside League player stats!",
           result : result,
           // Gates the Site Role / Stats Access controls in the view. The POST
           // re-derives this rather than trusting it back, so this only decides what
           // is rendered — it is not the security boundary.
           canEditRole : authz.isSuperAdmin(req),
           canonical: canonicalFor(req)
       });
    }
  })
};

// Handle Player update on POST
//
// The row is loaded before anything is written, for two reasons: the club-scoped
// authorization check needs to know which club this player is in, and the site-role
// fields must only be honoured for a superadmin. `secured` alone used to be the whole
// check here, which meant any logged-in user could rewrite any player.
exports.player_update_post = function(req, res, next) {
  Player.getPlayerDetailsbyId(req.params.id, function(err, existing){
    if (err) return next(err);
    if (!existing || !existing.length) return next();

    const denied = assertPlayerEditAccess(req, existing[0]);
    if (denied) return next(denied);

    const patchObj = {
      "tablename":"player",
      // otherComms was missing from this list even though the column and the form
      // control both existed, so every save silently cleared it.
      "fields":[
          "id","first_name","family_name","gender","playerTel","playerEmail","teamCaptain","clubSecretary","matchSecrertary","treasurer","otherComms"
      ],
      "data":[[req.params.id,req.body.first_name,req.body.family_name,req.body.gender,req.body.playerTel,req.body.playerEmail, req.body.teamCaptain == 1 ? 1 :0, req.body.clubSecretary == 1 ? 1 :0, req.body.matchSecrertary == 1 ? 1 :0, req.body.treasurer == 1 ? 1 : 0, req.body.otherComms == 1 ? 1 : 0]
      ]
    }

    Player.updateBulk(patchObj, function(err,row){
      if (err) return next(err);

      // Site role and stats access are superadmin-only, and this is where that is
      // actually enforced: the view hides the controls for everyone else, but a club
      // admin can still POST the fields by hand, so they are read only after the
      // check rather than trusted because the form omitted them. A superadmin who
      // submits the form is authoritative — no role posted means no role.
      if (!authz.isSuperAdmin(req)) {
        return res.redirect(`/player/${req.params.id}/update`);
      }

      // Never touches authEmail: that link is what the login lookup matches on, and
      // this form knows nothing about it (see models/players.setAuthRole).
      Player.setAuthRole(req.params.id, {
        role: req.body.role || null,
        statsAccess: req.body.statsAccess == 1,
      }).then(function(){
        res.redirect(`/player/${req.params.id}/update`);
      }).catch(next);
    })
  })
};
