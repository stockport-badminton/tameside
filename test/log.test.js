// utils/log.js (REARCH-09 part B). The logger is silent under NODE_ENV=test, so these run
// it in a child process configured as on Cloud Run and read the JSON lines it writes.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const path = require('path');

const log = require('../utils/log');

const ROOT = path.join(__dirname, '..');
const TRACE = '0123456789abcdef0123456789abcdef';

function run(body) {
  const script = `
    const log = require(${JSON.stringify(path.join(ROOT, 'utils/log'))});
    log.requestIds({ get: () => '${TRACE}/123;o=1' }, null, () => { ${body} });`;
  const out = execFileSync(process.execPath, ['-e', script], {
    env: { ...process.env, NODE_ENV: 'production', K_SERVICE: 'tameside-site', SENTRY_DSN: '' },
    encoding: 'utf8',
  });
  return out.trim().split('\n').map((l) => JSON.parse(l));
}

describe('utils/log.js on Cloud Run', () => {
  it('writes severity and message in Cloud Logging\'s names, with the request\'s trace', () => {
    const [line] = run(`log.warn({ fixtureId: 42 }, 'no draft for fixture')`);
    assert.strictEqual(line.severity, 'WARNING');
    assert.strictEqual(line.message, 'no draft for fixture');
    assert.strictEqual(line.fixtureId, 42);
    assert.strictEqual(line.requestId, TRACE);
    assert.strictEqual(line['logging.googleapis.com/trace'], `projects/avid-compound-429108-g9/traces/${TRACE}`);
    assert.strictEqual(line.pid, undefined);
  });

  // pino's default merge is Object.assign(mixinObject, mergeObject). Returning the
  // request's store from mixin let one line's fields ride on every later line of the
  // request — an `err` from a failed retry on the success line after it. Stockport's
  // utils/log.js does this.
  it('one line\'s fields do not leak into the next line of the same request', () => {
    const [first, second] = run(`log.error({ err: new Error('boom'), fixtureId: 42 }, 'first'); log.info('second')`);
    assert.strictEqual(first.fixtureId, 42);
    assert.strictEqual(second.err, undefined);
    assert.strictEqual(second.fixtureId, undefined);
    assert.strictEqual(second.requestId, TRACE);
  });

  it('drops debug in production', () => {
    assert.deepStrictEqual(run(`log.debug('quiet'); log.info('loud')`).map((l) => l.message), ['loud']);
  });
});

describe('the err serializer', () => {
  // Not pino's default, which copies every enumerable property onto the line.
  it('keeps type, message, stack, code and status, and nothing else', () => {
    const e = new Error('refused');
    e.code = 'ECONNRESET';
    e.response = { status: 403, headers: { authorization: 'Bearer secret' } };
    e.config = { url: 'https://graph.facebook.com/x?access_token=secret' };
    const out = log.serializeErr(e);
    assert.deepStrictEqual(Object.keys(out).sort(), ['code', 'message', 'stack', 'status', 'type']);
    assert.strictEqual(out.status, 403);
    assert.doesNotMatch(JSON.stringify(out), /secret/);
  });

  it('passes a non-Error through', () => {
    assert.strictEqual(log.serializeErr('a string'), 'a string');
  });
});

describe('contextFor', () => {
  it('uses the trace id from X-Cloud-Trace-Context, and a random id without one', () => {
    assert.strictEqual(log.contextFor(`${TRACE}/1;o=1`).requestId, TRACE);
    const local = log.contextFor(undefined);
    assert.match(local.requestId, /^[0-9a-f-]{36}$/);
    assert.strictEqual(local['logging.googleapis.com/trace'], undefined);
    assert.strictEqual(log.contextFor('not-a-trace/1').requestId.length, 36);
  });
});
