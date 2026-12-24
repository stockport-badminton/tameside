// Authorization helpers: every question about what the signed-in user may do, read off
// `req.user`, our own SessionUser (utils/sessionUser.js), built at login from the player
// table. Auth0 proves who you are; Postgres decides what you can do.
//
// Until Dec 2026 these read Auth0-shaped claim keys (`_json['https://my-app.example.com/
// role']` and friends) that the login wrote our roles into. The SessionUser replaced them
// (Stockport's REARCH-09 A); test/session-user.test.js fails if a claim key comes back.
//
// Six controllers each carried their own identical copy of isSuperAdmin. This is the
// shared home.
const { NO_CLUB } = require('./sessionUser');

function sessionUser(req) {
  return (req && req.user) || null;
}

function isSuperAdmin(req) {
  const u = sessionUser(req);
  return !!u && u.role === 'superadmin';
}

// A club-scoped admin. Deliberately NOT true for a superadmin — the two branches
// differ everywhere they're used (a superadmin has no single club), so callers that
// want "any site role" should say `isSuperAdmin(req) || isAdmin(req)` and mean it.
function isAdmin(req) {
  const u = sessionUser(req);
  return !!u && u.role === 'admin';
}

// 'superadmin', 'admin', or undefined for no site role.
function role(req) {
  const u = sessionUser(req);
  return (u && u.role) || undefined;
}

// The club an admin is scoped to, as a club *name*; undefined for everyone else. A
// superadmin has no one club (this was the literal 'All' for them until Dec 2026).
function userClub(req) {
  const u = sessionUser(req);
  return (u && u.role === 'admin' && u.club) || undefined;
}

// True when this user may act on `club` (a club name): a superadmin may act on any,
// an admin only on their own. Mirrors documentsController.hasClubAccess, which
// predates this file.
function hasClubAccess(req, club) {
  if (isSuperAdmin(req)) return true;
  const mine = userClub(req);
  return !!club && !!mine && mine === club;
}

// Restrict a model search object to the caller's own club when they are a club-scoped
// admin; leave it alone for a superadmin or a user with no site role.
//
// One helper because this decision was written out longhand at three call sites (both
// stats pages and the admin results grid) and they have to agree — on the Stockport
// site the pair-stats copy drifted behind a condition that was never true, so it
// scoped nobody and leaked every club's stats until someone read it (their bb43968).
function scopeToAdminClub(req, searchObj) {
  const club = userClub(req);
  if (club) {
    searchObj.club = club;
  }
  return searchObj;
}

// The club whose stats this login may see: the linked player's club (`req.user.player`,
// set at login from player_auth_account, deliberately NOT `club`: hasClubAccess reads
// that, so a member carrying it would get a club admin's roster and form access). When
// the link is unknown (absent), a club admin falls back to their own club rather than
// losing access. undefined for everyone else.
function memberClub(req) {
  const user = sessionUser(req);
  if (!user) return undefined;
  // null means looked up and unlinked; a player at No Club has club null.
  if (user.player !== undefined) return (user.player && user.player.club) || undefined;
  const club = userClub(req);
  return club && club !== NO_CLUB ? club : undefined;
}

// Who may see /player-stats and /pair-stats, and how much (Nov 2026) — and, by the same
// rule, /fixture-players, /playerStats/:id and the ELO chart and its APIs: a superadmin sees
// every club; anyone linked to a player at a club sees that club; nobody else, including
// the Stockport accounts the shared Auth0 tenant lets log in here. Overwrites any club
// in the filters, because the model matches it with LIKE and `club-%25` is a filter.
//
// Returns false when the caller may see nothing.
function scopeStats(req, searchObj) {
  if (isSuperAdmin(req)) return true;
  const club = memberClub(req);
  if (!club) return false;
  searchObj.club = club;
  return true;
}

// May this login see something that belongs to one of `clubs` (club names) — a match's
// scorecard, say, where either club's people may look? A superadmin may see any; otherwise
// the linked player's club must be one of them, or a club admin's own club. Stockport's
// equivalent is assertClubAccess (their 6801d52). Unlinked logins, Stockport's included,
// see nothing.
function mayViewClubs(req, clubs) {
  if (isSuperAdmin(req)) return true;
  const wanted = (clubs || []).filter(Boolean);
  const mine = memberClub(req);
  if (mine && wanted.includes(mine)) return true;
  const adminClub = userClub(req);
  return !!adminClub && wanted.includes(adminClub);
}

// The logged-in user's email address, for "who did this" fields. The SessionUser has a
// real `email`; a passport-auth0 Profile had none, and `req.user.email` was undefined in
// three places for years (Stockport 4188bb8).
function userEmail(req) {
  const u = sessionUser(req);
  return (u && u.email) || undefined;
}

module.exports = {
  userEmail,
  isSuperAdmin,
  isAdmin,
  role,
  userClub,
  hasClubAccess,
  scopeToAdminClub,
  memberClub,
  scopeStats,
  mayViewClubs,
};
