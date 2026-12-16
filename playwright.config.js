// E2E coverage for the email-scorecard wizard's client-side behavior (step
// navigation, live score validation, OCR-photo reuse) — the parts the
// node:test/supertest integration suite can't reach since it never executes
// browser JS. Scoped to just this wizard, not the whole site.
const { defineConfig } = require('@playwright/test');

const PORT = process.env.PLAYWRIGHT_PORT || '8199';

module.exports = defineConfig({
  testDir: './test/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  // On the LOCAL database since BL-06 task 5 (Dec 2026), configured exactly as
  // `npm run dev:local` by the same preload: nothing from .env but what local.env
  // inherits, so the suite cannot reach production. `tools/local-db.sh up` first, which
  // does nothing if it is running; the copy must have been loaded once
  // (`tools/local-db.sh load`). The read-only guard in helpers/read-only.js is kept: a
  // spec that writes to the copy changes what the next run sees until the next load.
  webServer: {
    command: 'tools/local-db.sh up >/dev/null && node -r ./utils/localEnv.js server.js',
    url: `http://localhost:${PORT}/email-scorecard`,
    // Never reuse: a server already on this port could be one pointed at production,
    // and reusing it would run the whole suite there without a word.
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      PORT: PORT,
      DEV_MODE: 'true',
      NODE_ENV: 'development',
      // `CSP_ENFORCE=true npm run test:e2e` runs the suite with the CSP allowlist
      // enforced: prerequisite 4 in utils/securityHeaders.js.
      ...(process.env.CSP_ENFORCE ? { CSP_ENFORCE: process.env.CSP_ENFORCE } : {}),
    },
  },
});
