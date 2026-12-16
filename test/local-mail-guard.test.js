// BL-06 task 3: outside production, mail goes only to the results mailbox and its
// +aliases, and the local preload lets nothing from .env through that it doesn't name.
const test = require('node:test');
const assert = require('node:assert');

process.env.MAILJET_KEY = process.env.MAILJET_KEY || 'test-key';
process.env.MAILJET_SECRET = process.env.MAILJET_SECRET || 'test-secret';
const mailer = require('../utils/mailer');
process.env.LOCAL_ENV_NO_AUTOLOAD = '1';
const { plan } = require('../utils/localEnv');

const ALIAS = 'tameside.badders.results+markgodber@gmail.com';
const message = (to, extra) => ({ template: 'contact-us', subject: 's', text: 't', to, data: { senderName: 'n', senderEmail: 'e', messageHtml: 'm' }, ...extra });

function withEnv(nodeEnv, fn) {
  return async () => {
    const before = process.env.NODE_ENV;
    const post = mailer.client.post;
    const sent = [];
    mailer.client.post = () => ({ request: async (body) => { sent.push(body); return { body: {} }; } });
    if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
    try { await fn(sent); } finally {
      mailer.client.post = post;
      if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before;
    }
  };
}

test('locally, any recipient but the results mailbox or an alias is refused before Mailjet', withEnv('development', async (sent) => {
  await assert.rejects(mailer.send(message('captain@hyde.com')), /captain@hyde\.com is not the results mailbox/);
  await assert.rejects(mailer.send(message(ALIAS, { bcc: ['someone@gmail.com'] })), /someone@gmail\.com/);
  await assert.rejects(mailer.forward({ subject: 's', text: 't', to: ALIAS, bcc: [{ Email: 'real@example.com' }] }), /real@example\.com/);
  // Lookalikes: another gmail user, the mailbox at another domain, an alias of a different box.
  for (const bad of ['tameside.badders.results@gmail.com.evil.com', 'tameside.badders.results+x@example.com', 'xtameside.badders.results@gmail.com']) {
    await assert.rejects(mailer.send(message(bad)), /refused outside production/, bad);
  }
  assert.strictEqual(sent.length, 0);
}));

test('locally, the mailbox and its aliases are sent, Bcc true included', withEnv('development', async (sent) => {
  await mailer.send(message(ALIAS, { bcc: true }));
  await mailer.send(message(mailer.RESULTS_MAILBOX));
  await mailer.forward({ subject: 's', text: 't', to: ALIAS, bcc: ['tameside.badders.results+hyde@gmail.com'] });
  assert.strictEqual(sent.length, 3);
}));

test('an unset NODE_ENV counts as local: plain npm run dev reads production addresses', withEnv(undefined, async (sent) => {
  await assert.rejects(mailer.send(message('captain@hyde.com')), /refused outside production/);
  assert.strictEqual(sent.length, 0);
}));

test('production and the test suite send to anyone', async () => {
  for (const env of ['production', 'test']) {
    await withEnv(env, async (sent) => {
      await mailer.send(message('captain@hyde.com'));
      assert.strictEqual(sent.length, 1, env);
    })();
  }
});

test('the dev-mode mock logs in as a results-mailbox alias, so its own mail arrives', () => {
  const devMode = require('../middleware/devMode');
  const env = { DEV_MODE: process.env.DEV_MODE, NODE_ENV: process.env.NODE_ENV };
  process.env.DEV_MODE = 'true'; process.env.NODE_ENV = 'development';
  try {
    const req = {};
    devMode(req, {}, () => {});
    assert.match(req.user.emails[0].value, mailer.LOCAL_RECIPIENT);
  } finally {
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('localEnv: every .env key is blocked unless inherited; the shell beats local.env beats .env', () => {
  const prod = { PGPASSWORD: 'prod-pw', AWS_SECRET_ACCESS_KEY: 'aws', MAILJET_KEY: 'mj', DB_ENCODE: 'prod-key', NEW_SECRET: 'x' };
  const local = { LOCAL_ENV_INHERIT: 'MAILJET_KEY, NOT_IN_ENV', DB_ENCODE: 'local-key', DEV_ROLE: 'superadmin' };
  const r = plan(local, prod, { DEV_ROLE: 'admin' });
  assert.strictEqual(r.set.PGPASSWORD, '');
  assert.strictEqual(r.set.AWS_SECRET_ACCESS_KEY, '');
  assert.strictEqual(r.set.NEW_SECRET, '', 'a key added to .env later is blocked by default');
  assert.strictEqual(r.set.MAILJET_KEY, 'mj');
  assert.strictEqual(r.set.DB_ENCODE, 'local-key', 'local.env wins over .env');
  assert.ok(!('DEV_ROLE' in r.set), 'the shell wins over local.env');
  assert.deepStrictEqual(r.missing, ['NOT_IN_ENV']);
});

test('local.env names no production secret', () => {
  const fs = require('fs');
  const path = require('path');
  const dotenv = require('dotenv');
  const local = dotenv.parse(fs.readFileSync(path.join(__dirname, '..', 'local.env')));
  const inherit = local.LOCAL_ENV_INHERIT.split(',').map(s => s.trim());
  for (const key of ['PGPASSWORD', 'DATABASE_URL', 'AWS_SECRET_ACCESS_KEY', 'S3_LOGS_STORAGE_SECRET', 'AUTH0_CLIENT_SECRET',
    'RESEND_API_KEY', 'VAPID_PRIVATE_KEY', 'SENTRY_DSN', 'POSTHOG_KEY', 'VISION_API_KEY']) {
    assert.ok(!inherit.includes(key), `${key} must not be inherited`);
  }
  assert.match(local.LOCAL_DATABASE_URL, /@127\.0\.0\.1:/);
  assert.strictEqual(local.NODE_ENV, 'development');
});
