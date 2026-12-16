// Network guard: makes "this test doesn't write" an enforced property.
//
// Any mutating request the browser makes is aborted, recorded, and fails the test via
// assertNoWrites(). The Playwright server has run on the local copy since BL-06 task 5, so
// this no longer protects production; it keeps runs repeatable, since a write to the copy
// would change what the next run sees until the next `tools/local-db.sh load`. A test that needs to exercise a write answers it itself with
// page.route() registered AFTER this guard — Playwright runs the most recently added
// matching route first, so the test's handler wins and nothing reaches the server.
//
// What this cannot see is a write the server makes on its own; the roster pages make none
// on a GET. Ported from Stockport's e2e/helpers/read-only.js.
const { expect } = require('@playwright/test');

const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];
// Same-origin endpoints with a mutating verb that only read.
const READ_ONLY_POSTS = [/^\/teams$/];

async function readOnly(page, baseURL) {
  const origin = new URL(baseURL).origin;
  const attempted = [];
  await page.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin || READ_METHODS.includes(req.method())
        || READ_ONLY_POSTS.some((re) => re.test(url.pathname))) {
      return route.continue();
    }
    attempted.push(req.method() + ' ' + url.pathname);
    return route.abort();
  });
  return {
    assertNoWrites() {
      expect(attempted, 'the page attempted a write: ' + attempted.join(', ')).toEqual([]);
    },
  };
}

module.exports = { readOnly };
