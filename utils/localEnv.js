// Preload for running against the LOCAL database (BL-06 task 3):
//
//   npm run dev:local                                   (the site)
//   node -r ./utils/localEnv tools/run-migration.js x.sql --commit
//
// Loads local.env (committed: it holds no secret) and then makes sure .env cannot fill in
// anything else. That second half is the point. dotenv is loaded from twenty-odd files and
// never overrides a variable that is already set, so a plain "load local.env first" would
// still let .env supply every key local.env doesn't mention: the production database
// password, S3 write credentials, the Auth0 client secret, Resend, the VAPID private key.
// So every .env key is set to '' here, except the ones local.env names in
// LOCAL_ENV_INHERIT, which are copied across. A secret added to .env tomorrow is blocked by
// default rather than leaked by default.
//
// Precedence: the shell wins (DEV_ROLE=admin npm run dev:local works), then local.env,
// then the inherited .env keys. Refuses under NODE_ENV=production.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

const ROOT = path.join(__dirname, '..');
const LOCAL_FILE = path.join(ROOT, 'local.env');
const PROD_FILE = path.join(ROOT, '.env');

const readEnv = (file) => (fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {});

// Pure, so the test can check it without touching process.env.
function plan(local, prod, shell) {
  const inherit = new Set(String(local.LOCAL_ENV_INHERIT || '').split(',').map(s => s.trim()).filter(Boolean));
  const set = {};
  const inherited = [];
  const blocked = [];
  for (const key of Object.keys(prod)) {
    if (key in shell || key in local) continue;
    if (inherit.has(key)) { set[key] = prod[key]; inherited.push(key); } else { set[key] = ''; blocked.push(key); }
  }
  for (const [key, value] of Object.entries(local)) {
    if (!(key in shell)) set[key] = value;
  }
  const missing = [...inherit].filter(k => !(k in prod) && !(k in shell));
  return { set, inherited, blocked, missing };
}

function load() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('utils/localEnv refuses to run under NODE_ENV=production');
  }
  if (!fs.existsSync(LOCAL_FILE)) throw new Error(`utils/localEnv: no ${LOCAL_FILE}`);
  const result = plan(readEnv(LOCAL_FILE), readEnv(PROD_FILE), { ...process.env });
  Object.assign(process.env, result.set);
  // Straight to the terminal, not utils/log.js: this is a -r preload that runs before the
  // app, and its job is to set the environment that logger reads.
  process.stdout.write(`[local-env] local database, ${result.inherited.length} keys from .env ` +
    `(${result.inherited.join(', ') || 'none'}), ${result.blocked.length} blocked\n`);
  if (result.missing.length) process.stdout.write(`[local-env] not in .env, so unset: ${result.missing.join(', ')}\n`);
  return result;
}

if (require.main !== module && !process.env.LOCAL_ENV_NO_AUTOLOAD) load();

module.exports = { plan, load };
