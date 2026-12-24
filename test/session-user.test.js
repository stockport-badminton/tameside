// req.user is our own SessionUser (utils/sessionUser.js), built at login — Stockport's
// REARCH-09 A (league-site 9485000), ported 24 Dec 2026.
//
// Before that it was the raw passport-auth0 Profile with our roles written into Auth0's
// claim namespace (`_json['https://my-app.example.com/role']`), a Profile has no `email`,
// and header.ejs copied the whole thing into localStorage on every logged-in page. These
// tests pin the new shape against the real dependency, the upgrade of sessions stored in
// the old shape, and a guard against the old reads coming back.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { fromLogin, upgrade } = require('../utils/sessionUser');

// Built with passport-auth0's own constructor, not a hand-written object: a test against my
// description of the shape proves only that I described it consistently.
const Profile = require('passport-auth0/lib/Profile');
function profileOf(info) { return new Profile(info, JSON.stringify(info)); }
const JANE = { sub: 'auth0|abc123', name: 'Jane Captain', email: 'jane.captain@example.com', email_verified: true };

describe('fromLogin, against the real Profile', () => {
  it('the Profile itself still has no `email` — the reason for our own shape', () => {
    assert.strictEqual(profileOf(JANE).email, undefined);
  });

  it('builds a club admin, linked to their player', () => {
    const row = { id: 42, role: 'admin', clubName: 'Hyde' };
    assert.deepStrictEqual(fromLogin(profileOf(JANE), { authRow: row, linkRow: row }), {
      id: 'auth0|abc123', email: 'jane.captain@example.com', name: 'Jane Captain', emailVerified: true,
      role: 'admin', club: 'Hyde', player: { id: 42, club: 'Hyde' },
    });
  });

  // A superadmin has no one club. It used to be the string 'All', which Stockport built
  // /manage-players/club-All out of (their ce6250d, Sentry NODE-S).
  it('gives a superadmin no club', () => {
    const user = fromLogin(profileOf(JANE), { authRow: { id: 1, role: 'superadmin', clubName: 'Aerospace' }, linkRow: null });
    assert.strictEqual(user.role, 'superadmin');
    assert.strictEqual(user.club, null);
  });

  // `club` is what hasClubAccess grants on, so only the admin role carries one. A member's
  // club is on the player link, which grants stats and scorecards, not the roster.
  it('gives a linked member no role and no club, and the link', () => {
    const user = fromLogin(profileOf(JANE), { authRow: null, linkRow: { id: 7, clubName: 'Hyde' } });
    assert.deepStrictEqual([user.role, user.club, user.player], [null, null, { id: 7, club: 'Hyde' }]);
  });

  it('records a player at No Club as linked, with no club', () => {
    const user = fromLogin(profileOf(JANE), { linkRow: { id: 7, clubName: 'No Club' } });
    assert.deepStrictEqual(user.player, { id: 7, club: null });
  });

  // The three link states, which middleware/secured.js linkedGate depends on.
  it('unlinked is null; a failed lookup is absent, never null', () => {
    assert.strictEqual(fromLogin(profileOf(JANE), { authRow: null, linkRow: null }).player, null);
    const unknown = fromLogin(profileOf(JANE), { authRow: null, linkUnknown: true });
    assert.ok(!('player' in unknown));
    // Absent survives the session store, which is JSON.
    assert.ok(!('player' in JSON.parse(JSON.stringify(unknown))));
  });

  it('a role-holder matched by address is a known player even when the link lookup failed', () => {
    const user = fromLogin(profileOf(JANE), { authRow: { id: 9, role: 'admin', clubName: 'Hyde' }, linkUnknown: true });
    assert.deepStrictEqual(user.player, { id: 9, club: 'Hyde' });
  });

  it('ignores a role it does not know, and the DB-failure path grants nothing', () => {
    assert.strictEqual(fromLogin(profileOf(JANE), { authRow: { role: 'captain', clubName: 'Hyde' } }).role, null);
    const failed = fromLogin(profileOf(JANE), { authRow: null, linkUnknown: true });
    assert.deepStrictEqual([failed.role, failed.club], [null, null]);
  });

  it('records an unverified address', () => {
    assert.strictEqual(fromLogin(profileOf({ ...JANE, email_verified: false }), {}).emailVerified, false);
  });

  it('is plain data, so the session store can keep it', () => {
    const user = fromLogin(profileOf(JANE), { authRow: { id: 3, role: 'admin', clubName: 'Hyde' } });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(user)), user);
  });
});

// Sessions stored before the deploy hold the enriched Profile. They last ~24h: remove the
// old-shape branch of upgrade(), and these tests, after 1 Jan 2027.
describe('upgrade, for sessions stored in the old shape', () => {
  const C = 'https://my-app.example.com/';
  function oldShape(claims, tameside) {
    const profile = JSON.parse(JSON.stringify(profileOf(JANE)));   // as the store returns it
    Object.assign(profile._json, claims);
    if (tameside !== undefined) profile.tameside = tameside;
    return profile;
  }

  it('upgrades a club admin with a link', () => {
    assert.deepStrictEqual(upgrade(oldShape({ [C + 'role']: 'admin', [C + 'club']: 'Hyde', [C + 'stats']: true }, { playerId: 42, club: 'Hyde' })), {
      id: 'auth0|abc123', email: 'jane.captain@example.com', name: 'Jane Captain', emailVerified: true,
      role: 'admin', club: 'Hyde', player: { id: 42, club: 'Hyde' },
    });
  });

  it('drops a superadmin\'s "All"', () => {
    const user = upgrade(oldShape({ [C + 'role']: 'superadmin', [C + 'club']: 'All' }, null));
    assert.deepStrictEqual([user.role, user.club, user.player], ['superadmin', null, null]);
  });

  it('keeps all three link states', () => {
    assert.strictEqual(upgrade(oldShape({}, null)).player, null);
    assert.ok(!('player' in upgrade(oldShape({}))));
    assert.deepStrictEqual(upgrade(oldShape({}, { playerId: 7, club: null })).player, { id: 7, club: null });
  });

  it('leaves a new-shaped session alone, and nothing as nothing', () => {
    const user = fromLogin(profileOf(JANE), { authRow: { id: 3, role: 'admin', clubName: 'Hyde' } });
    assert.strictEqual(upgrade(user), user);
    assert.strictEqual(upgrade(undefined), null);
  });
});

// The old shape must not come back. Comments are stripped first, so the history in them
// can stay.
describe('nothing reads the Auth0 shape off the session user', () => {
  const root = path.join(__dirname, '..');
  const walk = (dir, ext) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name), ext) : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []);
  const files = ['app.js', ...['controllers', 'utils', 'middleware', 'models'].flatMap((d) => walk(d, '.js')),
    ...walk('views', '.ejs')].filter((f) => f !== path.join('utils', 'sessionUser.js'));
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<%#[\s\S]*?%>/g, '').replace(/^\s*\/\/.*$/gm, '');

  // In JS only `req.user` is the session user: the cull and link code hold Auth0
  // Management API records in a local `user`, whose `user_id` is real. In a view `user` is
  // res.locals.user; `e.user.user_id` on the Link Logins page is again an API record.
  const FIELD = String.raw`\s*(?:\.\s*(?:_json|_raw|emails|displayName|nickname|user_id|tameside)\b|\[\s*['"]_json)`;
  const IN_JS = new RegExp(String.raw`my-app\.example\.com|\breq\.user` + FIELD);
  const IN_VIEW = new RegExp(String.raw`my-app\.example\.com|(?<![.\w])(?:locals\.)?user` + FIELD);
  const guardFor = (f) => (f.endsWith('.ejs') ? IN_VIEW : IN_JS);

  it('no claim URL, and no Profile field read from req.user or a view\'s user', () => {
    const hits = files.filter((f) => guardFor(f).test(strip(fs.readFileSync(path.join(root, f), 'utf8'))));
    assert.deepStrictEqual(hits, []);
  });

  it('the guard catches what it is for', () => {
    for (const s of ["req.user._json['x']", 'req.user.nickname', "req.user['_json']", "'https://my-app.example.com/role'"]) {
      assert.match(s, IN_JS, s);
    }
    for (const s of ['locals.user.tameside', "user['_json']", 'user.user_id', 'user.nickname']) {
      assert.match(s, IN_VIEW, s);
    }
    assert.doesNotMatch('const x = user.user_id', IN_JS);
    assert.doesNotMatch('e.user.user_id', IN_VIEW);
  });
});
