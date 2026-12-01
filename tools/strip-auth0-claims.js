#!/usr/bin/env node
// Strip the stale authorization keys from app_metadata across the SHARED Auth0 tenant.
//
//   node tools/strip-auth0-claims.js            # dry run: what would change, nothing written
//   node tools/strip-auth0-claims.js --commit   # do it
//
// WHY. Until Aug 2026 (here) and Nov 2026 (Stockport) the site-wide role lived in Auth0's
// app_metadata as `role` / `club` / `stats`, copied into the ID token by the "add metadata"
// post-login Action. Both sites now set every claim they read from their own database at
// login (utils/authz.js applyRoleClaims here; league-site app.js's Auth0Strategy callback,
// which fails the login rather than fall back). The Action was detached 5 Nov and deleted
// 1 Dec 2026. So these keys are read by nothing, and stale: a role revoked in the DB is
// still "admin" in Auth0, which misleads anyone reading the dashboard.
//
// WHAT IT TOUCHES. Only STALE_KEYS. app_metadata is merged on PATCH, and a key set to null
// is removed, so every other key survives untouched — in particular:
//   betaAccess   the login gate (the Preapproval Action reads it). Never remove.
//   league       where someone signed up; the login cull reads it (docs/login-cull.md).
//   messeradmin, team   Stockport's.
//
// SAFETY. The tenant is Stockport's too: this is a two-site change, agreed with them.
// Before writing, the old values are saved to scripts/ (gitignored) so any account can be
// put back by hand. A 429 waits and retries. Afterwards the tenant is read back and every
// stale key counted again; anything left is listed.

const fs = require('fs');
const path = require('path');

const STALE_KEYS = ['role', 'club', 'stats'];
// Never touched, named so a mistaken edit to STALE_KEYS fails loudly rather than locking
// the whole league out (betaAccess) or breaking the cull (league).
const PROTECTED_KEYS = ['betaAccess', 'league', 'messeradmin', 'team'];

// Pure: which accounts carry a stale key, and the PATCH that removes exactly those.
function plan(users) {
  for (const k of STALE_KEYS) {
    if (PROTECTED_KEYS.includes(k)) throw new Error(`refusing: ${k} is protected`);
  }
  const out = [];
  for (const u of users) {
    const md = u.app_metadata || {};
    const present = STALE_KEYS.filter(k => Object.prototype.hasOwnProperty.call(md, k));
    if (!present.length) continue;
    const before = {};
    const patch = {};
    for (const k of present) { before[k] = md[k]; patch[k] = null; }
    out.push({ user_id: u.user_id, before, patch: { app_metadata: patch } });
  }
  return out;
}

async function patchUser(domain, apiKey, userId, body, sleep) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`https://${domain}/api/v2/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return 'stripped';
    if (res.status === 404) return 'gone';
    if (res.status !== 429) {
      throw new Error(`PATCH ${userId}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    await sleep(1000 * (attempt + 1));
  }
  throw new Error(`PATCH ${userId}: still rate-limited after 5 attempts`);
}

function summarise(items) {
  const counts = {};
  for (const k of STALE_KEYS) counts[k] = items.filter(i => k in i.before).length;
  const roles = {};
  for (const i of items) if ('role' in i.before) roles[String(i.before.role)] = (roles[String(i.before.role)] || 0) + 1;
  return { accounts: items.length, keys: counts, roleValues: roles };
}

async function main() {
  const commit = process.argv.includes('--commit');
  const Auth = require('../models/auth');
  const domain = process.env.AUTH0_DOMAIN;
  if (!domain) throw new Error('AUTH0_DOMAIN is not set (source .env first)');

  const users = await Auth.listUsers({ refresh: true });
  const items = plan(users);
  console.log(`Tenant: ${users.length} accounts. Carrying a stale key: ${items.length}.`);
  console.log(JSON.stringify(summarise(items), null, 2));
  const keptBeta = users.filter(u => (u.app_metadata || {}).betaAccess === true).length;
  console.log(`betaAccess=true on ${keptBeta} accounts (untouched).`);

  if (!commit) {
    console.log('\nDry run. Nothing was written. Re-run with --commit to strip them.');
    return;
  }
  if (!items.length) { console.log('Nothing to do.'); return; }

  const dir = path.join(__dirname, '..', 'scripts');
  fs.mkdirSync(dir, { recursive: true });
  const backup = path.join(dir, `auth0-app-metadata-before-strip-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, JSON.stringify(items.map(i => ({ user_id: i.user_id, before: i.before })), null, 2));
  console.log(`Old values saved to ${backup}`);

  const apiKey = await Auth.getManagementAPIKey();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const result = { stripped: 0, gone: 0, failed: [] };
  for (const i of items) {
    try {
      result[await patchUser(domain, apiKey, i.user_id, i.patch, sleep)]++;
    } catch (err) {
      result.failed.push(`${i.user_id}: ${err.message}`);
    }
    await sleep(120); // well under the Management API's per-second limit
  }
  console.log(JSON.stringify(result, null, 2));

  // Read back. Proof, not trust: the PATCH answering 200 is not the key being gone.
  // The writes spend the tenant's rate limit, and the first real run's read-back got a
  // 429 ("Global limit has been reached"), so wait and try again.
  let after;
  for (let attempt = 0; ; attempt++) {
    try { after = await Auth.listUsers({ refresh: true }); break; } catch (err) {
      if (attempt >= 4 || !/429|Too Many/.test(err.message)) throw err;
      await sleep(5000 * (attempt + 1));
    }
  }
  const left = plan(after);
  const betaAfter = after.filter(u => (u.app_metadata || {}).betaAccess === true).length;
  console.log(`Read back: ${left.length} accounts still carry a stale key; betaAccess=true on ${betaAfter} (was ${keptBeta}).`);
  for (const l of left) console.log('  left:', l.user_id, JSON.stringify(l.before));
  if (left.length || betaAfter !== keptBeta || result.failed.length) process.exitCode = 1;
}

module.exports = { plan, STALE_KEYS, PROTECTED_KEYS };

if (require.main === module) {
  main().catch(err => { console.error(err.message); process.exit(1); });
}
