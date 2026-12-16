// Before app.js, which connects at boot: a development server on the production database
// refuses to start (utils/devDatabaseGuard.js). dotenv first, so the guard sees what the
// app will; it never overrides, so the dev:local preload's settings stand.
require('dotenv').config()
const devDbGuard = require('./utils/devDatabaseGuard')
const IS_LOCAL = !!require('./utils/localDatabase').localDatabaseUrl(process.env)
const devDbRefusal = devDbGuard.refusalReason(process.env, IS_LOCAL)
if (devDbRefusal) {
  console.error(devDbRefusal)
  process.exit(1)
}
const devDbWarning = devDbGuard.overrideWarning(process.env, IS_LOCAL)
if (devDbWarning) console.warn(devDbWarning)

const app = require('./app')

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`App listening on port ${PORT}`);
  console.log('Press Ctrl+C to quit.');
});
