// tools/strip-auth0-claims.js: the plan touches only the stale keys, never the login gate.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { plan, STALE_KEYS, PROTECTED_KEYS } = require('../tools/strip-auth0-claims');

describe('strip-auth0-claims plan', () => {
  it('nulls exactly the stale keys an account carries, and nothing else', () => {
    const items = plan([
      { user_id: 'a', app_metadata: { role: 'admin', club: 'Hyde', betaAccess: true, league: 'tameside' } },
      { user_id: 'b', app_metadata: { stats: true, messeradmin: true, team: 'x' } },
      { user_id: 'c', app_metadata: { betaAccess: true } },
      { user_id: 'd' },
    ]);
    assert.deepStrictEqual(items, [
      { user_id: 'a', before: { role: 'admin', club: 'Hyde' }, patch: { app_metadata: { role: null, club: null } } },
      { user_id: 'b', before: { stats: true }, patch: { app_metadata: { stats: null } } },
    ]);
  });

  it('a key present with a falsy value is still stripped', () => {
    const [i] = plan([{ user_id: 'a', app_metadata: { stats: false, role: null } }]);
    assert.deepStrictEqual(i.patch.app_metadata, { stats: null, role: null });
  });

  it('never names betaAccess (the login gate) or the cull\'s league tag', () => {
    for (const k of PROTECTED_KEYS) assert.ok(!STALE_KEYS.includes(k), k);
    assert.deepStrictEqual(STALE_KEYS, ['role', 'club', 'stats']);
  });
});
