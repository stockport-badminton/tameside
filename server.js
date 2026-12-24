// Before app.js, which connects at boot: a development server on the production database
// refuses to start (utils/devDatabaseGuard.js). dotenv first, so the guard sees what the
// app will; it never overrides, so the dev:local preload's settings stand.
require('dotenv').config()
const devDbGuard = require('./utils/devDatabaseGuard')
const IS_LOCAL = !!require('./utils/localDatabase').localDatabaseUrl(process.env)
const devDbRefusal = devDbGuard.refusalReason(process.env, IS_LOCAL)
// These two are written to the terminal by hand, not through utils/log.js: a refusal is a
// multi-line message for the person who typed `npm run dev`, and comes before anything else.
if (devDbRefusal) {
  process.stderr.write(devDbRefusal + '\n')
  process.exit(1)
}
const devDbWarning = devDbGuard.overrideWarning(process.env, IS_LOCAL)
if (devDbWarning) process.stderr.write(devDbWarning + '\n')

const app = require('./app')
const log = require('./utils/log')

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  log.info({ port: Number(PORT) }, `App listening on port ${PORT}`);
});
