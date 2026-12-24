// @ts-check
// The signed-in user: what `req.user` is, how it is built at login, and how a session
// stored in the old shape is read. Ported from Stockport's REARCH-09 part A (league-site
// 9485000, 24 Dec 2026), in our terms.
//
// Until Dec 2026 `req.user` was the raw passport-auth0 `Profile`, cached whole in the
// session, with our own roles written into Auth0's claim namespace on it
// (`_json['https://my-app.example.com/role']`, `/club`, `/stats`) and read back by those
// keys in utils/authz.js and four views. A Profile has no `email` (the address is in
// `emails[0].value`), so three callers read `undefined` for years; and the whole Profile,
// `_raw` included, was copied into localStorage on every logged-in page.
//
// Now the login strategy in app.js builds a SessionUser and the session stores that.
// test/session-user.test.js fails on the old reads coming back.
//
// Roles are read ONCE, at login, and kept for the session (~24h): a role change takes
// effect at the next login. Decided for both sites 24 Dec 2026: roles change too rarely
// to pay for a per-request read.

/**
 * @typedef {object} LinkedPlayer
 * @property {number} id            the player row this login is (player_auth_account)
 * @property {string | null} club   that player's club name; null at the No Club placeholder
 */

/**
 * @typedef {object} SessionUser
 * @property {string} id            Auth0 user id, e.g. 'auth0|abc' (the Management API key)
 * @property {string} email         login address, '' if Auth0 gave none
 * @property {string} name          display name ('' if none; a password login's is its address)
 * @property {boolean} emailVerified false only when Auth0 says the address is unverified
 * @property {'superadmin' | 'admin' | null} role  player.role; null for a plain member
 * @property {string | null} club   the club an admin acts for (a name); null for a
 *                                  superadmin, who has no one club, and for everyone else.
 *                                  It was the string 'All' for a superadmin until Dec 2026.
 * @property {LinkedPlayer | null} [player]  which player this login is. Three states, and
 *                                  middleware/secured.js linkedGate depends on all three:
 *                                  an object when linked, null when looked up and not
 *                                  linked, ABSENT when unknown (the lookup failed at login).
 *                                  Stockport has `playerId` only; ours carries the club,
 *                                  which the stats scoping and the member gate read.
 */

const ROLES = ['superadmin', 'admin'];
const NO_CLUB = 'No Club';
const CLAIM = 'https://my-app.example.com/';

/** @param {unknown} role @returns {'superadmin' | 'admin' | null} */
function asRole(role) {
  return ROLES.includes(/** @type {string} */ (role)) ? /** @type {'superadmin' | 'admin'} */ (role) : null;
}

/** @param {any} profile a passport-auth0 Profile @returns {string} */
function profileEmail(profile) {
  const fromProfile = Array.isArray(profile.emails) && profile.emails[0] && profile.emails[0].value;
  // `_json` is the raw Auth0 userinfo and carries `email` when that scope is granted.
  const fromClaims = profile._json && profile._json.email;
  return String(fromProfile || fromClaims || '').trim();
}

/**
 * A player row (Player.getLinkedPlayerByAuthId, or getAuthRoleByEmail's) as the link.
 * @param {{ id?: number | string, clubName?: string | null } | null | undefined} row
 * @returns {LinkedPlayer | null}
 */
function linkFrom(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    club: row.clubName && row.clubName !== NO_CLUB ? String(row.clubName) : null,
  };
}

/**
 * Build the session user at login.
 * @param {any} profile  the passport-auth0 Profile
 * @param {{ authRow?: { id?: number | string, role?: string | null, clubName?: string | null } | null,
 *           linkRow?: { id?: number | string, clubName?: string | null } | null,
 *           linkUnknown?: boolean }} found
 *   authRow: the player whose site role this login carries, or null for none.
 *   linkRow: the player linked to this account, or null for none.
 *   linkUnknown: the link could not be looked up; leaves `player` absent rather than null.
 * @returns {SessionUser}
 */
function fromLogin(profile, found) {
  const authRow = found.authRow || null;
  const role = asRole(authRow && authRow.role);
  /** @type {SessionUser} */
  const user = {
    id: String(profile.id || profile.user_id || ''),
    email: profileEmail(profile),
    name: String(profile.displayName || '').trim(),
    emailVerified: !(profile._json && profile._json.email_verified === false),
    role,
    club: role === 'admin' && authRow && authRow.clubName ? String(authRow.clubName) : null,
  };
  // A role-holder matched by address only is still a known player.
  const link = found.linkRow || authRow;
  if (!found.linkUnknown || link) user.player = linkFrom(link);
  return user;
}

/**
 * The session as stored, in either shape, as a SessionUser. Sessions written before
 * 24 Dec 2026 hold the enriched Profile, and the store is Postgres, so they survive the
 * deploy; this upgrades them so nobody is logged out. Sessions last ~24h: remove the
 * old-shape branch, and the tests that pin it, after 1 Jan 2027.
 * @param {any} stored
 * @returns {SessionUser | null}
 */
function upgrade(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (!stored._json) return /** @type {SessionUser} */ (stored);
  const claims = stored._json;
  const role = asRole(claims[CLAIM + 'role']);
  const club = claims[CLAIM + 'club'];
  /** @type {SessionUser} */
  const user = {
    id: String(stored.id || stored.user_id || ''),
    email: profileEmail(stored),
    name: String(stored.displayName || '').trim(),
    emailVerified: claims.email_verified !== false,
    role,
    club: role === 'admin' && club && club !== 'All' ? String(club) : null,
  };
  // The old `tameside` field had the same three states: { playerId, club }, null, absent.
  const t = stored.tameside;
  if (t === null) user.player = null;
  else if (t && typeof t === 'object') user.player = { id: Number(t.playerId), club: t.club || null };
  return user;
}

/** @param {SessionUser | null | undefined} user */
function userEmail(user) {
  return String((user && user.email) || '').trim();
}

module.exports = { fromLogin, upgrade, profileEmail, linkFrom, userEmail, NO_CLUB };
