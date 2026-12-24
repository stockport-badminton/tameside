// POST /client-error (controllers/clientErrorController.js), through the real router. The
// browser side is test/browser-error-reporter.test.js. Ported from Stockport's
// __tests__/integration/client-error.test.js (f70fa7d), plus the per-instance log budget,
// which is ours: Stockport has a rate limiter and we don't.

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app } = require('../helpers/app');
const collector = require('../../controllers/clientErrorController');

const { captureLog } = require('../helpers/captureLog');

let cap;
const lines = () => cap.lines('warn');
beforeEach(() => {
  cap = captureLog(['warn']);
  collector._resetBudgetForTesting();
});
afterEach(() => { cap.restore(); });

const logged = () => lines().map((l) => JSON.parse(l)).filter((l) => l.clientError);

// sendBeacon posts a string, which the browser labels text/plain.
const beacon = (body) => request(app).post('/client-error')
  .set('Content-Type', 'text/plain;charset=UTF-8').send(JSON.stringify(body));

const REPORT = {
  kind: 'error',
  message: 'Uncaught TypeError: x is undefined',
  source: 'https://tameside-badminton.co.uk/static/js/conceded-events.js',
  line: 12,
  column: 3,
  stack: 'TypeError: x is undefined\n    at f (https://tameside-badminton.co.uk/static/js/conceded-events.js:12:3)',
  page: '/email-scorecard',
  environment: 'production',
  account: 'auth0|abc',
};

describe('POST /client-error', () => {
  test('answers 204 and logs one structured warning', async () => {
    const res = await beacon(REPORT).set('User-Agent', 'Mozilla/5.0 test');
    assert.strictEqual(res.status, 204);
    const all = logged();
    assert.strictEqual(all.length, 1);
    assert.strictEqual(all[0].severity, 'WARNING');
    assert.strictEqual(all[0].message, 'client-error: Uncaught TypeError: x is undefined');
    const e = all[0].clientError;
    assert.strictEqual(e.kind, 'error');
    assert.strictEqual(e.source, REPORT.source);
    assert.strictEqual(e.line, 12);
    assert.strictEqual(e.page, '/email-scorecard');
    assert.strictEqual(e.account, 'auth0|abc');
    assert.strictEqual(e.userAgent, 'Mozilla/5.0 test');
    assert.deepStrictEqual(e.stack, [
      'TypeError: x is undefined',
      'at f (https://tameside-badminton.co.uk/static/js/conceded-events.js:12:3)',
    ]);
  });

  test('takes application/json as well', async () => {
    const res = await request(app).post('/client-error').send(REPORT);
    assert.strictEqual(res.status, 204);
    assert.strictEqual(logged().length, 1);
  });

  test('keeps no query string: not in the page, the source, the message or the stack', async () => {
    await beacon({
      ...REPORT,
      message: 'failed https://tameside-badminton.co.uk/results/All?utm_source=SECRET1',
      page: '/populated-scorecard-beta/9?x=SECRET2',
      source: 'https://tameside-badminton.co.uk/populated-scorecard-beta/9?x=SECRET3#y',
      stack: 'Error\n    at g (https://tameside-badminton.co.uk/populated-scorecard-beta/9?x=SECRET4:801:17)\n'
        + '    h@https://tameside-badminton.co.uk/populated-scorecard-beta/9?x=SECRET5:9:2',
    });
    assert.doesNotMatch(lines().join(' '), /SECRET/);
    const e = logged()[0].clientError;
    assert.strictEqual(e.page, '/populated-scorecard-beta/9');
    assert.strictEqual(e.source, 'https://tameside-badminton.co.uk/populated-scorecard-beta/9');
    // The line and column survive, which is what makes a frame worth having.
    assert.strictEqual(e.stack[1], 'at g (https://tameside-badminton.co.uk/populated-scorecard-beta/9:801:17)');
    assert.strictEqual(e.stack[2], 'h@https://tameside-badminton.co.uk/populated-scorecard-beta/9:9:2');
  });

  test('cannot inject a line into the log, and caps what it keeps', async () => {
    await beacon({
      ...REPORT,
      message: 'real\n\rclient-error: forged ' + 'x'.repeat(5000),
      stack: Array.from({ length: 100 }, (_, i) => 'at frame' + i).join('\n'),
    });
    assert.strictEqual(lines().length, 1);
    assert.doesNotMatch(lines()[0], /[\n\r]/);
    const e = logged()[0].clientError;
    assert.ok(e.message.length <= 500);
    assert.strictEqual(e.stack.length, 20);
  });

  test("logs nothing for an extension's script, an empty report or nonsense", async () => {
    const answers = [
      await beacon({ ...REPORT, source: 'chrome-extension://abcdef/content.js' }),
      await beacon({ ...REPORT, source: 'moz-extension://abcdef/content.js' }),
      await beacon({ kind: 'error' }),
      await beacon(['an', 'array']),
      await beacon({ ...REPORT, message: { not: 'a string' } }),
      await request(app).post('/client-error').set('Content-Type', 'text/plain').send('not json'),
    ];
    assert.deepStrictEqual(answers.map((r) => r.status).slice(0, 5), [204, 204, 204, 204, 204]);
    assert.deepStrictEqual(logged(), []);
  });

  test('refuses a body over 16 KB', async () => {
    const res = await beacon({ ...REPORT, stack: 'x'.repeat(20 * 1024) });
    assert.strictEqual(res.status, 413);
    assert.deepStrictEqual(logged(), []);
  });
});

// No rate limiter here, so a flood is bounded by a per-instance budget of log lines.
describe('the log budget', () => {
  test('stops logging past the budget, then says how many it dropped', () => {
    const t0 = 1_000_000;
    const max = collector.LOG_BUDGET.perMinute;
    let allowed = 0;
    for (let i = 0; i < max + 25; i++) if (collector.withinBudget(t0 + i)) allowed++;
    assert.strictEqual(allowed, max);
    assert.ok(collector.withinBudget(t0 + 60_000), 'a new minute starts afresh');
    const summary = lines().map((l) => JSON.parse(l)).find((l) => /dropped/.test(l.message));
    assert.match(summary.message, /^client-error: 25 report\(s\) dropped over budget$/);
  });
});
