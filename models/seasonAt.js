// A season's teams, clubs, divisions, players, venues or Lewis draw, as one relation to join:
// history for a past season, the live table for the current one (the <entity>_at views,
// migrations/season-history.sql).
//
//   join ${seasonAt.team(season)} "homeTeam" on fixture."homeTeam" = "homeTeam".id
//
// Each is a fragment with the season as a BOUND PARAMETER. Readers used to splice it into a
// table name (team<season>), which no parameter can carry, so the only defence was checking
// the name first, and a name without an archive was `relation does not exist`. A season with
// no history now simply has no rows. test/no-season-table-names.test.js keeps it that way.
//
// A season the views don't know (no history, not current) gives an empty relation, never an
// error and never another season's rows; a caller that wants "the current season instead"
// still has to say so.
const { sql } = require('../utils/db_connect');

const at = view => season => sql`(SELECT * FROM ${sql(view)} WHERE season = ${String(season)})`;

module.exports = {
  team: at('team_at'),
  club: at('club_at'),
  division: at('division_at'),
  player: at('player_at'),
  venue: at('venue_at'),
  lewis: at('lewis_at'),
};
