// Authorization lives on the player table, not in Auth0 app_metadata
// (migrations/player-auth-roles.sql). The login builds a SessionUser from it
// (utils/sessionUser.js, test/session-user.test.js); utils/authz.js is every question asked
// of that user. Until Dec 2026 these read Auth0-shaped claim keys off `req.user._json`.
const { describe, it } = require('node:test');
const assert = require('node:assert');

const authz = require('../utils/authz');

// A SessionUser, as fromLogin builds it. `player` is left absent unless given, which is
// the "unknown" state; pass null for "looked up, not linked".
function reqAs({ role = null, club = null, player, email = 'someone@example.com' } = {}) {
  const user = { id: 'auth0|x', email, name: 'Someone', emailVerified: true, role, club };
  if (player !== undefined) user.player = player;
  return { user };
}
const SUPER = { role: 'superadmin' };
const HYDE_ADMIN = { role: 'admin', club: 'Hyde' };

describe('role readers', () => {
  it('isSuperAdmin only for superadmin', () => {
    assert.strictEqual(authz.isSuperAdmin(reqAs(SUPER)), true);
    assert.strictEqual(authz.isSuperAdmin(reqAs(HYDE_ADMIN)), false);
    assert.strictEqual(authz.isSuperAdmin(reqAs()), false);
  });

  it('isAdmin is NOT true for a superadmin', () => {
    // Deliberate: the two branches differ everywhere they're used, so callers wanting
    // "any site role" have to say so.
    assert.strictEqual(authz.isAdmin(reqAs(HYDE_ADMIN)), true);
    assert.strictEqual(authz.isAdmin(reqAs(SUPER)), false);
  });

  it('role is undefined, not null, for no role (callers compare with !== undefined)', () => {
    assert.strictEqual(authz.role(reqAs()), undefined);
    assert.strictEqual(authz.role(reqAs(HYDE_ADMIN)), 'admin');
  });

  it('userClub is an admin\'s club only: a superadmin has none', () => {
    assert.strictEqual(authz.userClub(reqAs(HYDE_ADMIN)), 'Hyde');
    assert.strictEqual(authz.userClub(reqAs(SUPER)), undefined);
    assert.strictEqual(authz.userClub(reqAs({ role: null, club: 'Hyde' })), undefined);
  });

  it('survive an unauthenticated request without throwing', () => {
    for (const req of [undefined, {}, { user: null }, { user: {} }]) {
      assert.strictEqual(authz.isSuperAdmin(req), false);
      assert.strictEqual(authz.isAdmin(req), false);
      assert.strictEqual(authz.role(req), undefined);
      assert.strictEqual(authz.userClub(req), undefined);
      assert.strictEqual(authz.userEmail(req), undefined);
    }
  });
});

describe('hasClubAccess', () => {
  it('a superadmin reaches any club', () => {
    assert.strictEqual(authz.hasClubAccess(reqAs(SUPER), 'Hyde'), true);
    assert.strictEqual(authz.hasClubAccess(reqAs(SUPER), 'Aerospace'), true);
  });

  it('an admin reaches only their own club', () => {
    assert.strictEqual(authz.hasClubAccess(reqAs(HYDE_ADMIN), 'Hyde'), true);
    assert.strictEqual(authz.hasClubAccess(reqAs(HYDE_ADMIN), 'Aerospace'), false);
  });

  it('a missing club argument is never a match', () => {
    // Guards the shape where a route param is absent: an admin must not end up with
    // undefined === undefined counting as access.
    assert.strictEqual(authz.hasClubAccess(reqAs(HYDE_ADMIN), undefined), false);
    assert.strictEqual(authz.hasClubAccess(reqAs(), undefined), false);
    assert.strictEqual(authz.hasClubAccess(reqAs(), 'Hyde'), false);
  });

  it('the old sentinel is not a key to every club', () => {
    assert.strictEqual(authz.hasClubAccess(reqAs({ role: 'admin', club: 'All' }), 'Hyde'), false);
  });
});

describe('scopeToAdminClub', () => {
  it('pins a club admin to their own club', () => {
    const searchObj = { division: '1' };
    authz.scopeToAdminClub(reqAs(HYDE_ADMIN), searchObj);
    assert.deepStrictEqual(searchObj, { division: '1', club: 'Hyde' });
  });

  it('leaves a superadmin and a no-role user unscoped', () => {
    for (const who of [SUPER, {}]) {
      const searchObj = {};
      authz.scopeToAdminClub(reqAs(who), searchObj);
      assert.deepStrictEqual(searchObj, {});
    }
  });
});

describe('userEmail', () => {
  it('is the session user\'s address', () => {
    assert.strictEqual(authz.userEmail(reqAs({ email: 'a@x.test' })), 'a@x.test');
    assert.strictEqual(authz.userEmail(reqAs({ email: '' })), undefined);
  });

  it('nothing in the app reads req.user.email except through it', () => {
    // It was undefined on a passport-auth0 Profile for years (Stockport 4188bb8). It is
    // real now, but one reader keeps "who did this" in one place.
    const fs = require('fs'), path = require('path');
    const root = path.join(__dirname, '..');
    const files = ['app.js', ...['controllers', 'utils', 'middleware', 'models']
      .flatMap(d => fs.readdirSync(path.join(root, d)).filter(f => f.endsWith('.js')).map(f => d + '/' + f))];
    const hits = files.filter(f => /req\.user\.email\b|req\.user && req\.user\.email\b/.test(
      fs.readFileSync(path.join(root, f), 'utf8').replace(/^\s*\/\/.*$/gm, '')));
    assert.deepStrictEqual(hits, []);
  });
});

// Own-club stats for members (Nov 2026). The player link is a separate field from `club`
// on purpose: hasClubAccess reads `club`, so a member carrying it would get a club admin's
// roster and registration-form access too.
describe('the player link and own-club stats', () => {
  const linked = (club, extra = {}) => reqAs({ ...extra, player: club === undefined ? null : { id: 7, club } });

  it('does not grant club access', () => {
    const req = linked('Hyde');
    assert.strictEqual(authz.userClub(req), undefined);
    assert.strictEqual(authz.hasClubAccess(req, 'Hyde'), false);
  });

  it('memberClub: the linked club, or nothing', () => {
    assert.strictEqual(authz.memberClub(linked('Hyde')), 'Hyde');
    assert.strictEqual(authz.memberClub(linked(null)), undefined);       // at No Club
    assert.strictEqual(authz.memberClub(linked(undefined)), undefined);  // unlinked
    assert.strictEqual(authz.memberClub({}), undefined);
  });

  it('memberClub: a club admin whose link is unknown falls back to their club', () => {
    assert.strictEqual(authz.memberClub(reqAs(HYDE_ADMIN)), 'Hyde');
    assert.strictEqual(authz.memberClub(reqAs({ role: 'admin', club: 'No Club' })), undefined);
    assert.strictEqual(authz.memberClub(reqAs(SUPER)), undefined);
    // A lookup that found no player is an answer, not a missing field: no fallback.
    assert.strictEqual(authz.memberClub(linked(undefined, HYDE_ADMIN)), undefined);
  });

  it('scopeStats: superadmin unscoped, member forced to own club, unlinked refused', () => {
    const all = {};
    assert.strictEqual(authz.scopeStats(reqAs(SUPER), all), true);
    assert.strictEqual(all.club, undefined);

    // The model matches club with LIKE, so a filter of '%' would be every club.
    const filters = { club: '%' };
    assert.strictEqual(authz.scopeStats(linked('Hyde'), filters), true);
    assert.strictEqual(filters.club, 'Hyde');

    const none = {};
    assert.strictEqual(authz.scopeStats(linked(undefined), none), false);
    assert.strictEqual(authz.scopeStats(reqAs(), none), false);
  });

  it('mayViewClubs: superadmin any, own club via link or admin role, else nothing', () => {
    assert.strictEqual(authz.mayViewClubs(reqAs(SUPER), ['Hyde']), true);
    assert.strictEqual(authz.mayViewClubs(linked('Hyde'), ['Medlock', 'Hyde']), true);
    assert.strictEqual(authz.mayViewClubs(linked('Hyde'), ['Medlock']), false);
    assert.strictEqual(authz.mayViewClubs(reqAs(HYDE_ADMIN), ['Hyde']), true);
    assert.strictEqual(authz.mayViewClubs(linked(undefined), ['Hyde']), false);
  });
});
