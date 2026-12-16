// BL-06 task 6 (Stockport's HARD-13): a development server on the production database
// refuses to start unless the override is typed out.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { refusalReason, overrideWarning, OVERRIDE } = require('../utils/devDatabaseGuard');
const { localDatabaseUrl } = require('../utils/localDatabase');

const LOCAL = 'postgresql://tbl:tbl@127.0.0.1:5434/tbl';

test('a development process on production is refused, with the way out', () => {
  for (const env of [{ NODE_ENV: 'development', DEV_MODE: 'true' }, { NODE_ENV: 'development' }, {}]) {
    const reason = refusalReason(env, false);
    assert.match(reason, /PRODUCTION database/);
    assert.match(reason, /npm run dev:local/);
    assert.match(reason, new RegExp(`ALLOW_PRODUCTION_DB=${OVERRIDE}`));
  }
  assert.match(refusalReason({ DEV_MODE: 'true' }, false), /mock superadmin/);
});

test('allowed: the local copy, the deployed service, and the typed-out override', () => {
  assert.strictEqual(refusalReason({ NODE_ENV: 'development' }, true), null);
  assert.strictEqual(refusalReason({ NODE_ENV: 'production' }, false), null);
  assert.strictEqual(refusalReason({ K_SERVICE: 'tameside-site' }, false), null);
  assert.strictEqual(refusalReason({ NODE_ENV: 'development', ALLOW_PRODUCTION_DB: OVERRIDE }, false), null);
  // Anything short of the exact phrase is no override.
  for (const v of ['1', 'true', 'yes', OVERRIDE.toUpperCase()]) {
    assert.ok(refusalReason({ NODE_ENV: 'development', ALLOW_PRODUCTION_DB: v }, false), v);
  }
});

test('the override is announced only when it is doing something', () => {
  assert.match(overrideWarning({ NODE_ENV: 'development', ALLOW_PRODUCTION_DB: OVERRIDE }, false), /PRODUCTION DATABASE/);
  assert.strictEqual(overrideWarning({ NODE_ENV: 'development', ALLOW_PRODUCTION_DB: OVERRIDE }, true), null);
  assert.strictEqual(overrideWarning({ NODE_ENV: 'production', ALLOW_PRODUCTION_DB: OVERRIDE }, false), null);
  assert.strictEqual(overrideWarning({ NODE_ENV: 'development' }, false), null);
});

test('localDatabaseUrl: honoured only outside production', () => {
  assert.strictEqual(localDatabaseUrl({ NODE_ENV: 'development', LOCAL_DATABASE_URL: LOCAL }), LOCAL);
  assert.strictEqual(localDatabaseUrl({ LOCAL_DATABASE_URL: LOCAL }), LOCAL);
  assert.strictEqual(localDatabaseUrl({ NODE_ENV: 'production', LOCAL_DATABASE_URL: LOCAL }), undefined);
  assert.strictEqual(localDatabaseUrl({ NODE_ENV: 'development', LOCAL_DATABASE_URL: '' }), undefined);
});

test('server.js refuses before app.js loads: it exits at once, having connected to nothing', () => {
  const env = { PATH: process.env.PATH, NODE_ENV: 'development', DEV_MODE: 'true', PGPASSWORD: 'not-a-password' };
  // A cwd with no .env, so dotenv adds nothing; server.js is required by absolute path.
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'server.js')],
    { env, cwd: __dirname, encoding: 'utf8', timeout: 15000 });
  assert.strictEqual(r.status, 1, r.stderr);
  assert.match(r.stderr, /Refusing to start/);
  assert.doesNotMatch(r.stdout + r.stderr, /App listening|Season resolved|\[db\]/);
});
