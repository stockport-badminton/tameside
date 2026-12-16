var Club = require('../models/club');
var Venue = require('../models/venue');
var Team = require('../models/teams');
// Shared 404 renderer — keeps the no-store header that stops Firebase's edge pinning
// a 404 to a club id (see utils/render404.js).
const render404 = require('../utils/render404');
require('dotenv').config()
const SD = require('../utils/structuredData');
const Fixture = require('../models/fixture');
const { clubSlug, clubPath, eventPath, divisionTablePath } = require('../utils/siteUrl');
const { clubNightText } = require('../utils/clubNight');
const { siblingClubPage } = require('../utils/siblingLeague');
const { shortDate, isoDay } = require('../utils/ukDate');
const seasonModel = require('../models/season');


// Display list of all Clubs
// Public, so it answers what a club list needs and nothing else. It was SELECT *, which
// carried the club and match secretaries' player ids — the way into /player/:id while that
// route was public. Club.getAll is shared with pages that want every column.
exports.club_list = function(req, res, next) {
    Club.getAll(function(err,rows){
      if (err) return next(err);
      res.send((rows || []).map(({ id, name, venue }) => ({ id, name, venue })));
    })
};

// Display list of all Clubs
exports.club_list_detail = function(req, res, next) {
  // console.log(req.session)
    Club.clubDetail(function(err,result){
      if(err){
        // console.log(result)
        res.status(500);
        next(err);
      }
      else{
        Venue.getVenueClubs(function(err,venueRows){
          if(err) {res.status(500); next(err);}
          else {
            let newClubArray = []
            let newClubElem = {}
            let prevRowElem = {}
            let teamElem = {}
            for (const row of result){
              if (row.clubId == prevRowElem.id ){
                teamElem = {}
                teamElem.name = row.teamname
                teamElem.venue = row.teammatchvenue
                teamElem.gMapUrl = row.teamgmap
                teamElem.address = row.teamaddress
                teamElem.matchDay = row.matchDay
                if (prevRowElem.teams[prevRowElem.teams.length -1].matchDay != row.matchDay){
                  prevRowElem.teams.push(teamElem)
                }
              }
              else {
                newClubElem = {}
                newClubElem.id = row.clubId
                newClubElem.name = row.name
                newClubElem.venue = row.clubvenue
                newClubElem.gMapUrl = row.clubgmap
                newClubElem.address = row.clubaddress
                newClubElem.clubNightText = row.clubNightText
                newClubElem.clubNight = row.clubNight
                newClubElem.Lat = row.Lat
                newClubElem.Lng = row.Lng
                newClubElem.clubWebsite = row.clubWebsite
                newClubElem.teams = []
                teamElem = {}
                teamElem.name = row.teamname
                teamElem.venue = row.teammatchvenue
                teamElem.gMapUrl = row.teamgmap
                teamElem.address = row.teamaddress
                teamElem.matchDay = row.matchDay
                newClubElem.teams.push(teamElem)
                if (prevRowElem != {}){
                  newClubArray.push(prevRowElem)
                }
                prevRowElem = newClubElem
              }             
            }
            newClubArray.push(newClubElem)
            newClubArray.shift()
            //console.log(JSON.stringify(newClubArray))

            res.status(200);
            res.render('club', {
                 static_path: '/static',
                 title : "Local Badminton Club Information",
                 pageDescription : "Find your local badminton clubs, when they play, where they play.",
                 // What a search result shows. The club names come from the rows, so a
                 // club joining or leaving can't leave the description stale (the
                 // homepage's hardcoded list had lost two clubs).
                 documentTitle : "Badminton Clubs & Club Nights | Tameside Badminton League",
                 metaDescription : "Where and when to play badminton: club nights, venues and match nights for "
                   + newClubArray.map(function (c) { return c.name; }).filter(Boolean).join(', ') + '.',
                 result: newClubArray,
                 // One SportsClub per club, each naming its own /clubs/ page as its url.
                 // This was literal JSON in header.ejs keyed off this page's title.
                 jsonLd: newClubArray.filter(function (c) { return c.name !== 'No Club'; })
                   .map(function (c) { return SD.jsonLd(SD.sportsClub(c)); }),
                 clubPath: clubPath,
                 error: false,
                 recaptcha : process.env.RECAPTCHA,
                 mapsApiKey: process.env.GMAPSAPIKEY,
                 // Raw rows, not a JSON string: the view embeds them with
                 // `jsonForScript()`, which escapes the characters that would let a free-text
                 // address close the <script> block early.
                 venues: venueRows
             });
          }

        })
        // console.log(result)

      }
    })
};

// Returns the club officers' DECRYPTED email addresses. Its only caller is the superadmin
// Send Reminder modal on the results grid, but until 2026-10-02 it was `secured` only, so
// any logged-in member could list every club's contact details by walking the ids.
exports.club_detail_api = function(req, res,next) {
  if (!isSuperAdmin(req)) return res.status(403).json({ error: 'Forbidden' });
  Club.getContactDetailsById(req.params.id,function(err,clubrow){
    if (err) return next(err);
    // A club id that isn't in the table is a 404, not a 500. Lumping the two together
    // meant an unknown id spent a Sentry event and answered with the error page.
    if (!clubrow || clubrow.length === 0) return res.status(404).json({ error: 'Not found' });
    res.send(clubrow)
  })
};

// Display detail page for a specific Club
exports.club_detail = function(req, res,next) {
  // console.log(req.session)
    Club.getContactDetailsById(req.params.id,function(err,clubrow){
      // An unknown club id, or a club with no teams, is a 404 — not the 500 both used
      // to produce. The old branch also called `next(err)` with `err` undefined on the
      // empty-result path, which rendered the error page and spent a Sentry event on
      // an expected outcome (see the central handler's err.status contract in app.js).
      if (err) return next(err);
      if (!clubrow || clubrow.length === 0) return render404(req, res);
      res.status(200);
      res.render('club-contact', {
          static_path: '/static',
          title : clubrow[0].clubName + " Contact information",
          pageDescription : clubrow[0].clubName + "'s Club / Team Contact information",
          clubrow: clubrow,
          error: false,
          mapsApiKey: process.env.GMAPSAPIKEY,
      });
    })
};

// Display Club create form on GET

// Handle Club create on POST


/* ------------------------------------------------------------------ *
 * Superadmin club admin UI (secured route + role check here).
 * ------------------------------------------------------------------ */

const promisify = fn => (...args) => new Promise((resolve, reject) =>
  fn(...args, (err, result) => err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(result)));

// Shared with every other admin-gated controller — utils/authz.js owns the claim key.
const { isSuperAdmin } = require('../utils/authz');

const getAllClubsP = promisify(Club.getAll);
const getClubByIdP = promisify((id, done) => Club.getById(id, done));
const getAllVenuesP = promisify(done => Venue.getAll(done));

function adminRenderOpts(title, extra) {
  return Object.assign({ static_path: '/static', title, pageDescription: title }, extra);
}

// The club form's fields, as Stockport's buildClubObj: text trimmed with '' as null,
// numbers parsed with anything else as null. Only Club.ADMIN_FIELDS are ever written.
const CLUB_TEXT = ['clubNight', 'clubNightText', 'clubWebsite', 'facebook', 'instagram', 'twitter'];
const CLUB_INT = ['venue', 'matchVenue', 'clubNightCourts'];
function clubFieldsFromBody(body) {
  body = body || {};
  const out = { name: String(body.name || '').trim() };
  CLUB_TEXT.forEach(function (k) {
    const v = String(body[k] == null ? '' : body[k]).trim();
    out[k] = v === '' ? null : v;
  });
  CLUB_INT.forEach(function (k) {
    const n = /^\d+$/.test(String(body[k] || '').trim()) ? parseInt(body[k], 10) : NaN;
    out[k] = isNaN(n) ? null : n;
  });
  return out;
}
exports._clubFieldsFromBody = clubFieldsFromBody;

exports.admin_club_list = async function(req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).send('Forbidden');
  try {
    const clubs = await getAllClubsP();
    res.render('admin/club-list', adminRenderOpts('Club Admin', { clubs }));
  } catch (err) { next(err); }
};

exports.admin_club_createForm = async function(req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).send('Forbidden');
  try {
    const venues = await getAllVenuesP();
    res.render('admin/club-form', adminRenderOpts('Add Club', { club: null, venues }));
  } catch (err) { next(err); }
};

exports.admin_club_create = async function(req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).send('Forbidden');
  try {
    const fields = clubFieldsFromBody(req.body);
    if (!fields.name) return res.status(400).send('Club name is required');
    await Club.createFull(fields);
    res.redirect('/admin/clubs');
  } catch (err) { next(err); }
};

exports.admin_club_editForm = async function(req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).send('Forbidden');
  try {
    const [rows, venues] = await Promise.all([getClubByIdP(req.params.id), getAllVenuesP()]);
    const club = rows && rows[0];
    if (!club) return res.status(404).send('Club not found');
    res.render('admin/club-form', adminRenderOpts('Edit Club', { club, venues }));
  } catch (err) { next(err); }
};

exports.admin_club_update = async function(req, res, next) {
  if (!isSuperAdmin(req)) return res.status(403).send('Forbidden');
  try {
    const fields = clubFieldsFromBody(req.body);
    if (!fields.name) return res.status(400).send('Club name is required');
    await Club.updateFull(fields, req.params.id);
    res.redirect('/admin/clubs');
  } catch (err) { next(err); }
};

// GET /clubs/:slug — a club's own public page (ported from Stockport's club_public_page,
// Dec 2026).
//
// Why: Search Console's busiest page here is /info/clubs (1,522 impressions in 90 days to
// Dec 2026, mostly "badminton clubs near me" and the like, at 3.2% click-through), and one
// URL carrying twelve clubs can't answer twelve local intents. Club names are searched too
// ("manchester edgeley badminton club", 45 impressions at position 9 for /info/clubs).
//
// Nine of the twelve clubs also have a page on Stockport's site, which already ranks for
// their names. So this page is about the club IN THIS LEAGUE — its teams here and this
// season's fixtures and results, which Stockport's page doesn't carry — and links to the
// club's Stockport page (utils/siblingLeague.js), which links back. No captain, secretary or
// player is named: contact goes through the league's form.

const RECENT_RESULTS = 6;
const NEXT_FIXTURES = 6;

function seasonLabel(name) {
  const s = String(name || '');
  return /^\d{8}$/.test(s) ? s.slice(0, 4) + '/' + s.slice(6) : s;
}

exports.club_public_page = async function (req, res, next) {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    const clubs = await Club.getPublicClubs();
    const club = clubs.find(function (c) { return clubSlug(c.name) === slug; });
    if (!club) return render404(req, res);

    const [teams, fixtures] = await Promise.all([
      Club.getTeamsForClub(club.id),
      Fixture.getForClub(club.id),
    ]);

    const today = isoDay(new Date());
    const played = fixtures.filter(function (f) {
      return (f.status === 'complete' || f.status === 'conceded') && f.homeScore != null;
    });
    const upcoming = fixtures.filter(function (f) {
      return (f.status === 'outstanding' || f.status === 'rearranging') && isoDay(f.date) >= today;
    });
    const link = function (f) {
      return Object.assign({}, f, { path: eventPath(f), day: shortDate(f.date) });
    };

    const displayName = /badminton/i.test(club.name) ? club.name : club.name + ' Badminton Club';
    const address = SD.parseUkAddress(club.venueAddress);
    const town = address && address.addressLocality;
    const night = clubNightText(club.clubNightText);

    res.render('club-page', {
      static_path: '/static',
      title: displayName,
      pageDescription: displayName,
      // Club and town first: the town is the half of "badminton club near me" the single
      // clubs page could never say.
      documentTitle: displayName + (town ? ', ' + town : '') + ' | ' + SD.LEAGUE_NAME,
      metaDescription: displayName + (town ? ' in ' + town : '')
        + (night ? ': club night ' + night + (club.venueName ? ' at ' + club.venueName : '') : '')
        + '. Its teams in the ' + SD.LEAGUE_NAME + ', with this season\'s fixtures and results.',
      club: club,
      teams: teams,
      displayName: displayName,
      town: town,
      clubNight: night,
      recent: played.slice(-RECENT_RESULTS).reverse().map(link),
      upcoming: upcoming.slice(0, NEXT_FIXTURES).map(link),
      season: seasonLabel(seasonModel.current()),
      resultsPath: '/results/All/club-' + encodeURIComponent(club.name),
      divisionTablePath: divisionTablePath,
      sibling: siblingClubPage(slug),
      jsonLd: [
        SD.jsonLd(SD.sportsClub(club)),
        SD.jsonLd(SD.breadcrumbs([
          { name: 'Home', path: '/' },
          { name: 'Clubs', path: '/info/clubs' },
          { name: displayName, path: clubPath(club) },
        ])),
      ],
    });
  } catch (err) {
    next(err);
  }
};
