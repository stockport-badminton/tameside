// What the app logged during a test (REARCH-09 part B, as Stockport's helper).
//
// utils/log.js is silent under NODE_ENV=test, so a test that cares about a log line spies
// on the logger rather than on console. `text()` is every call at the chosen levels, one
// per line, fields serialised as JSON. `strings()` is every string value the calls carried
// — message and fields alike, unescaped — which is what a test about log-line injection
// has to look at: JSON would hide a raw newline behind `\n`.
const { mock } = require('node:test');
const log = require('../../utils/log');

const LEVELS = ['debug', 'info', 'warn', 'error', 'fatal'];
const SEVERITY = { debug: 'DEBUG', info: 'INFO', warn: 'WARNING', error: 'ERROR', fatal: 'CRITICAL' };

// One call as the JSON line utils/log.js writes in production: `severity`, `message`, the
// fields, and `err` through the same serializer. No time or request ids.
function asLine(level, args) {
  const [first, second] = args;
  const fields = first && typeof first === 'object' && !(first instanceof Error) ? { ...first } : {};
  if (fields.err) fields.err = log.serializeErr(fields.err);
  const message = typeof first === 'string' ? first : (typeof second === 'string' ? second : undefined);
  return JSON.stringify({ severity: SEVERITY[level], ...fields, message });
}

function leaves(value, out) {
  if (typeof value === 'string') out.push(value);
  else if (value instanceof Error) out.push(value.message);
  else if (value && typeof value === 'object') Object.values(value).forEach(v => leaves(v, out));
  return out;
}

// A call's message: what a `console.` spy used to see, for tests that assert on the text.
function messageOf(args) {
  const [first, second] = args;
  return typeof first === 'string' ? first : (typeof second === 'string' ? second : '');
}

function captureLog(levels = LEVELS) {
  const spies = levels.map(level => ({ level, spy: mock.method(log, level, () => {}) }));
  const calls = (only) => spies.filter(s => !only || s.level === only).flatMap(s => s.spy.mock.calls.map(c => c.arguments));
  return {
    calls,
    text: (only) => calls(only)
      .map(args => args.map(a => (typeof a === 'string' ? a : JSON.stringify(a, (k, v) =>
        v instanceof Error ? { message: v.message } : v))).join(' '))
      .join('\n'),
    strings: (only) => calls(only).flatMap(args => leaves(args, [])),
    lines: (only) => spies.filter(s => !only || s.level === only)
      .flatMap(s => s.spy.mock.calls.map(c => asLine(s.level, c.arguments))),
    restore: () => spies.forEach(s => s.spy.mock.restore()),
  };
}

module.exports = { captureLog, messageOf };
