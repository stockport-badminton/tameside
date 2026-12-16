// Refuse to start a development server against the production database (BL-06 task 6,
// Stockport's HARD-13, utils/devDatabaseGuard.js there).
//
// Until Dec 2026 there was no local database, so every `npm run dev` ran against the live
// league, and with DEV_MODE=true as a mock superadmin: one wrong click on an admin page
// wrote to the real fixtures, with no request in Cloud Run's logs to say where it came
// from. Stockport found three rows nobody could explain that way. Now that
// `npm run dev:local` exists, the production one is a deliberate choice or nothing.
//
// A refusal, not a warning: a warning at startup is read once and then scrolls past.
//
// Ours differs from Stockport's in one way. Their app reads DATABASE_URL, so they test the
// host; utils/db_connect.js here always connects to production unless LOCAL_DATABASE_URL
// is honoured, so "not local" IS "production", decided by utils/localDatabase.js for both.
//
// Only server.js runs it. The tools (rehearsals, migrations, re-rates) exist to work on
// production and start no server; the test suite requires app.js, never server.js.
const OVERRIDE = 'i-know-what-i-am-doing';

const isDeployed = (env) => env.NODE_ENV === 'production' || !!env.K_SERVICE;

/**
 * @param {object} env      process.env
 * @param {boolean} isLocal is this process on the local copy? (utils/localDatabase.js)
 * @returns {string|null}   the reason to refuse, or null to proceed
 */
function refusalReason(env, isLocal) {
  if (isDeployed(env) || isLocal) return null;
  // The deliberate escape hatch, e.g. the demo-video recorder, which films the real
  // league's public pages. It has to be typed out, which is the point.
  if (env.ALLOW_PRODUCTION_DB === OVERRIDE) return null;
  return [
    '',
    'Refusing to start: this is a development server pointed at the PRODUCTION database.',
    '',
    `  NODE_ENV : ${env.NODE_ENV || '(unset)'}`,
    `  DEV_MODE : ${env.DEV_MODE || '(unset)'}${env.DEV_MODE === 'true' ? '  (a mock superadmin, on the live league)' : ''}`,
    '',
    'Run on the local copy instead:',
    '',
    '  tools/local-db.sh up && tools/local-db.sh load   (load once; it copies and scrubs production)',
    '  npm run dev:local',
    '',
    'To run the whole app on production anyway, which is rarely the right answer, set:',
    '',
    `  ALLOW_PRODUCTION_DB=${OVERRIDE}`,
    '',
  ].join('\n');
}

/** The banner when the override is actually bypassing something; null otherwise. */
function overrideWarning(env, isLocal) {
  if (isDeployed(env) || isLocal || env.ALLOW_PRODUCTION_DB !== OVERRIDE) return null;
  return [
    '',
    '  ****************************************************************',
    '  *  THIS DEVELOPMENT SERVER IS ON THE PRODUCTION DATABASE       *',
    '  *  ALLOW_PRODUCTION_DB is set, so the guard was bypassed.      *',
    '  ****************************************************************',
    '',
  ].join('\n');
}

module.exports = { refusalReason, overrideWarning, OVERRIDE };
