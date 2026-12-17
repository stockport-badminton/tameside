// Step 2. Read-only: one batch of SELECTs (what captains filed, the fixtures and games it
// became, rosters now and at the time), dumped to generated/data.json for offline eval.
// Holds player names: generated/ is gitignored and must stay so.
const path = require('path');
const REPO = path.resolve(__dirname, '../..');
require(REPO + '/node_modules/dotenv').config({ path: REPO + '/.env' });
const { sql } = require(REPO + '/utils/db_connect');
const fs = require('fs');
const GEN = path.join(__dirname, 'generated');
const scan = require(GEN + '/results.json');
(async()=>{
  const ids = scan.filter(r=>r.cls==='OK').map(r=>Number(r.id));
  const rows = await sql`select * from scorecardstore where id = any(${ids})`;
  rows.forEach(r=>{ delete r.email; });
  // nearest fixture for the same pairing within 120 days
  const fx = await sql`select s.id as sid, f.* from scorecardstore s
    join lateral (select * from fixture f where f."homeTeam"=s."homeTeam" and f."awayTeam"=s."awayTeam"
      and abs(extract(epoch from (f.date - s.date))) < 120*86400 order by abs(extract(epoch from (f.date - s.date))) limit 1) f on true
    where s.id = any(${ids})`;
  const fids = fx.map(f=>f.id);
  const games = await sql`select id, fixture, "gameType"::text as "gameType", "homePlayer1","homePlayer2","awayPlayer1","awayPlayer2","homeScore","awayScore" from game where fixture = any(${fids}) order by fixture, id`;
  const teams = await sql`select id,name,division,club,rank from team`;
  const divisions = await sql`select * from division`;
  const players = await sql`select id,first_name,family_name,gender,team,club from player`;
  const arch = {};
  for (const s of ['20242025','20252026']) {
    arch[s] = {
      teams: await sql`select id,name,division,club,rank from team_season where season = ${s} order by id`,
      players: await sql`select id,first_name,family_name,gender,team,club from player_season where season = ${s} order by id`,
    };
  }
  const outstanding = await sql`select f.id, f."homeTeam", f."awayTeam", f.date, f.status from fixture f join season on season.name='20262027' and f.date > season."startDate" where status like 'outstanding'`;
  fs.writeFileSync(GEN + '/data.json', JSON.stringify({rows, fx, games, teams, divisions, players, arch, outstanding}));
  console.log({rows:rows.length, fx:fx.length, games:games.length, teams:teams.length, players:players.length});
  await sql.end();
})().catch(e=>{console.error(e.message);process.exit(1)});
