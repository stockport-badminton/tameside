// Development-mode auth bypass — injects a mock superadmin user locally so the
// secured() / isSuperAdmin() admin routes can be exercised without a real Auth0
// login. SAFE: only active when DEV_MODE=true AND NODE_ENV is not production. The
// Dockerfile sets NODE_ENV=production, so this can never take effect in the deployed
// image. (Cloud Run itself does NOT set NODE_ENV — only the buildpack path does, and
// this project builds from a Dockerfile. Don't remove that ENV line.)
//
// Must be registered AFTER passport.session() (so passport doesn't overwrite the
// injected user) and BEFORE the routes.
//
// The mock defaults to a superadmin, but DEV_ROLE / DEV_CLUB / DEV_STATS override it:
//
//   DEV_MODE=true NODE_ENV=development DEV_ROLE=admin DEV_CLUB=Hyde npm run dev
//   DEV_MODE=true NODE_ENV=development DEV_ROLE=none npm run dev              (unlinked)
//   DEV_MODE=true NODE_ENV=development DEV_ROLE=none DEV_CLUB=Hyde npm run dev (member)
//
// Worth having as env vars rather than a source edit, because the club-scoped admin
// branch is a genuinely different site — different nav, different scoping, different
// views — and it is by far the least-exercised one. It is also the branch that grows
// on cutover: roles now come from the player table, so everyone who used to be an
// Auth0 'admin' lands here. Stockport shipped a crash into exactly this branch
// (their 72f54fa) because nobody had browsed as a plain admin.
const authz = require('../utils/authz');

module.exports = function devMode(req, res, next) {
  const isDevMode = process.env.DEV_MODE === 'true' && process.env.NODE_ENV !== 'production';

  if (isDevMode && !req.user) {
    const role = process.env.DEV_ROLE || 'superadmin';
    // Built through applyRoleClaims, from a row shaped exactly like the one
    // models/players.getAuthRoleByEmail returns — so the mock cannot drift out of step
    // with what a real login produces. On the Stockport site the mock was assembled by
    // hand, went missing a claim production had, and made a production-only breakage
    // invisible locally (their ce6250d).
    // DEV_PLAYER makes the mock that player (e.g. a captain, for /lewis-shield/handicap).
    const playerId = Number(process.env.DEV_PLAYER) || 0;
    const authRow = role === 'none' ? null : {
      id: playerId,
      first_name: 'Dev',
      family_name: 'User',
      role: role,
      clubName: process.env.DEV_CLUB || 'Aerospace',
      statsAccess: process.env.DEV_STATS === 'false' ? 0 : 1,
    };

    // DEV_ROLE=none with a DEV_CLUB is a member linked to a player at that club; without
    // one, an unlinked login (what a Stockport account looks like here).
    const linkRow = authRow || (process.env.DEV_CLUB
      ? { id: playerId, clubName: process.env.DEV_CLUB }
      : null);

    req.user = authz.applyPlayerLink({
      id: 'dev|local',
      displayName: 'Dev User',
      user_id: 'dev|local',
      // The shape passport-auth0 really produces. This mock used to set a bare `email`,
      // which no real profile has — so code reading req.user.email worked locally and
      // read undefined in production. Read the address through authz.userEmail().
      // A results-mailbox alias, because outside production utils/mailer.js sends to
      // nothing else: mail "to whoever submitted it" then arrives, labelled devuser.
      emails: [{ value: 'tameside.badders.results+devuser@gmail.com' }],
      _json: authz.applyRoleClaims({ email: 'tameside.badders.results+devuser@gmail.com' }, authRow),
    }, linkRow);
  }
  next();
};
