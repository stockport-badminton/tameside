// Which database a process uses, decided in one place for utils/db_connect.js and for the
// dev-database guard in server.js, which must answer before db_connect (and the postgres
// driver) is loaded: instrument.js has to come first in app.js.
//
// LOCAL_DATABASE_URL is honoured only when NODE_ENV is not 'production', so no setting can
// move the deployed service off Supabase (the Dockerfile sets NODE_ENV=production).
function localDatabaseUrl(env) {
  return env.NODE_ENV !== 'production' && env.LOCAL_DATABASE_URL ? env.LOCAL_DATABASE_URL : undefined
}

module.exports = { localDatabaseUrl }
