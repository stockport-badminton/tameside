// POST /client-error: browser errors, reported by the listener in views/header.ejs and
// written to Cloud Logging. Replaced Sentry's browser SDK in Dec 2026, as Stockport's
// f70fa7d (their utils/clientErrors.js; the parsing below is theirs, nearly verbatim).
//
// Why our own: Sentry's browser SDK reported to STOCKPORT's `javascript` project (our
// errors were indistinguishable from theirs), only for logged-in users, and loaded after
// the page, so it missed anything that failed while the page was loading. Stockport
// measured 3 issues in 90 days for 33 KB gzipped on every logged-in page. The listener is
// inline in <head> and reports from every production visitor.
//
// One line per report, as structured JSON, like /csp-report:
//   jsonPayload.message =~ "client-error:"
// WARNING, not ERROR: a browser error is as likely to be an extension's or an old phone's
// as ours, and at ERROR it would sit among the server's own failures.
//
// Public and unauthenticated, and this site has no rate limiter (CLAUDE.md, Spam and abuse
// controls). The bounds: the 16kb body cap in app.js, the browser's own ten a page, and
// LOG_BUDGET below, a per-instance ceiling on lines a minute, so a flood costs a bounded
// amount of Cloud Logging and nothing else. Mounted above the session middleware, so there
// is no req.user: the account id is the one the header rendered into the page, a label,
// not an identity.

const MAX_FIELD = 500;
const MAX_STACK_LINES = 20;
const LOG_BUDGET = { perMinute: 120 };

// A newline in a logged value would forge a line of its own in a terminal.
function logSafe(value, max = MAX_FIELD) {
  if (typeof value !== 'string' || value === '') return undefined;
  return value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max);
}

// No query string or fragment survives, in the page, the source or any stack frame: a
// URL's parameters are where anything private in it would be. A frame ends
// `…/page?x=1:12:34`, so a trailing line:column is kept.
function withoutQuery(value) {
  if (!value) return value;
  return value.replace(/[?#][^\s)]*/g, (run) => {
    const position = run.match(/(?::\d+){1,2}$/);
    return position ? position[0] : '';
  });
}

// Injected scripts, not ours (the same list as /csp-report's).
const EXTENSION = /^(?:(?:chrome|moz|safari|safari-web|ms-browser)-extension|webkit-masked-url):/i;

const KINDS = new Set(['error', 'rejection', 'console']);

// The log fields for one report, or null if there is nothing worth logging.
function describe(body, userAgent) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const message = logSafe(body.message);
  if (!message) return null;
  const source = withoutQuery(logSafe(body.source));
  if (source && EXTENSION.test(source)) return null;
  const stack = typeof body.stack === 'string'
    ? body.stack.split('\n').slice(0, MAX_STACK_LINES)
      .map((line) => withoutQuery(logSafe(line.trim(), 300)))
      .filter(Boolean)
    : undefined;
  return {
    kind: KINDS.has(body.kind) ? body.kind : 'error',
    message: withoutQuery(message),
    source,
    line: Number.isInteger(body.line) ? body.line : undefined,
    column: Number.isInteger(body.column) ? body.column : undefined,
    stack: stack && stack.length ? stack : undefined,
    page: withoutQuery(logSafe(body.page, 300)),
    environment: logSafe(body.environment, 40),
    account: logSafe(body.account, 100),
    userAgent: logSafe(userAgent, 300),
  };
}

let windowStart = 0;
let windowCount = 0;
let windowDropped = 0;

// True if this report may be logged. Fixed one-minute windows; the first line of a new
// window says how many the last one dropped, so a flood is visible without being logged.
function withinBudget(now = Date.now()) {
  if (now - windowStart >= 60000) {
    if (windowDropped) {
      console.warn(JSON.stringify({
        severity: 'WARNING',
        message: `client-error: ${windowDropped} report(s) dropped over budget`,
      }));
    }
    windowStart = now;
    windowCount = 0;
    windowDropped = 0;
  }
  if (windowCount >= LOG_BUDGET.perMinute) { windowDropped++; return false; }
  windowCount++;
  return true;
}

function receive(req, res) {
  // Answer first and unconditionally, as /csp-report does: there is nothing for the
  // browser to do with the answer, and a collector that can 4xx is a probe.
  res.status(204).end();
  const report = describe(req.body, req.get('user-agent'));
  if (!report || !withinBudget()) return;
  // A single-line JSON object on stdout becomes a structured jsonPayload in Cloud Logging.
  console.warn(JSON.stringify({
    severity: 'WARNING',
    message: 'client-error: ' + report.message.slice(0, 200),
    clientError: report,
  }));
}

function _resetBudgetForTesting() { windowStart = 0; windowCount = 0; windowDropped = 0; }

module.exports = { receive, describe, withoutQuery, withinBudget, LOG_BUDGET, _resetBudgetForTesting };
