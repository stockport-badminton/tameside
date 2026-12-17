-- Season history: one table per archived entity, keyed (season, id), and a view per entity
-- that reads any season. Ported from Stockport's REARCH-02 (league-site migrations 030 and
-- 031, docs/hardening/2728-rearch/REARCH-02-season-history.md).
--
-- What it replaces: clone_season() copies club, division, lewis, player, team and venue
-- to <table><season> at each rollover (club20252026 …), and a past season's page joins its
-- fixtures to that season's copies. The idea stays (team ids are reused, and an old page
-- must show the names as they were); the representation changes. A table name cannot be a
-- bound parameter, so every reader splices the season into SQL as an identifier and
-- branches on current-versus-past; "which seasons exist" is asked of information_schema;
-- the copies have no key or index, drift from the live schema, and nothing records when
-- one was taken.
--
-- Additive. The archives stay as they are until a later migration drops them, a season
-- after nothing reads them. tools/season-history-backfill.js fills these tables from the
-- archives (and proves the copy exact); tools/season-archive.js is the rollover from now on.
--
-- What goes in each history table: every column any archive has, and every live column, in
-- the live table's type, so the next rollover copies the whole row. Except:
--   - contact and login details: player."playerEmail", "playerTel", "authEmail" (the
--     archive copies were cleared in the DB_ENCODE rotation; nothing ever read them), and
--     club."contactUs", an address. Stockport keeps contactUs; nothing reads it from an
--     archive here, and a history table holding no address is a rule a test can keep;
--   - site permissions, not facts about a season: player.role, "statsAccess".
-- tools/season-history-backfill.js holds that list (NOT_KEPT), and
-- test/integration/season-history.test.js fails when a live column is in neither.
-- club."matchNightText" is in the archives only (the live column went); kept as history.
--
-- Every column but the key is nullable: an older archive lacks columns the live table has.
-- `season` references season.name, so "which seasons have history" is a plain query and a
-- misspelt season cannot be written. No reference from a history row to the live tables:
-- a past season's team may since have been deleted, or its id reused.

CREATE UNIQUE INDEX IF NOT EXISTS season_name_key ON season (name);

CREATE TABLE IF NOT EXISTS team_season (
  season       TEXT NOT NULL REFERENCES season (name),
  id           BIGINT NOT NULL,
  name         TEXT,
  starttime    TEXT,
  endtime      TEXT,
  "matchDay"   TEXT,
  "matchNight" day_of_week,
  venue        INTEGER,
  courtspace   INTEGER,
  club         INTEGER,
  division     INTEGER,
  rank         INTEGER,
  "divRank"    INTEGER,
  penalties    INTEGER,
  section      TEXT,
  handicap     TEXT,
  draw         INTEGER,
  captain      INTEGER,
  PRIMARY KEY (season, id)
);

CREATE TABLE IF NOT EXISTS club_season (
  season            TEXT NOT NULL REFERENCES season (name),
  id                BIGINT NOT NULL,
  name              TEXT,
  venue             INTEGER,
  "matchVenue"      INTEGER,
  "otherVenues"     TEXT,
  "clubNight"       TEXT,
  "clubNightText"   TEXT,
  "clubNightCourts" INTEGER,
  "matchNightText"  TEXT,
  "clubWebsite"     TEXT,
  facebook          TEXT,
  instagram         TEXT,
  twitter           TEXT,
  "clubSec"         INTEGER,
  "matchSec"        INTEGER,
  registrations     BOOLEAN,
  PRIMARY KEY (season, id)
);

CREATE TABLE IF NOT EXISTS division_season (
  season TEXT NOT NULL REFERENCES season (name),
  id     BIGINT NOT NULL,
  name   TEXT,
  league INTEGER,
  rank   INTEGER,
  PRIMARY KEY (season, id)
);

CREATE TABLE IF NOT EXISTS player_season (
  season                 TEXT NOT NULL REFERENCES season (name),
  id                     BIGINT NOT NULL,
  first_name             TEXT,
  family_name            TEXT,
  gender                 TEXT,
  date_of_registration   TIMESTAMPTZ,
  team                   BIGINT,
  club                   BIGINT,
  rank                   BIGINT,
  rating                 BIGINT,
  "teamCaptain"          BIGINT,
  "clubSecretary"        BIGINT,
  "matchSecrertary"      BIGINT,
  treasurer              BIGINT,
  "otherComms"           BIGINT,
  PRIMARY KEY (season, id)
);

CREATE TABLE IF NOT EXISTS venue_season (
  season    TEXT NOT NULL REFERENCES season (name),
  id        BIGINT NOT NULL,
  name      TEXT,
  address   TEXT,
  "gMapUrl" TEXT,
  "Lat"     DOUBLE PRECISION,
  "Lng"     DOUBLE PRECISION,
  "placeId" TEXT,
  PRIMARY KEY (season, id)
);

-- The Lewis Shield draw (Stockport's messer).
CREATE TABLE IF NOT EXISTS lewis_season (
  season        TEXT NOT NULL REFERENCES season (name),
  id            BIGINT NOT NULL,
  "drawPos"     BIGINT,
  "homeTeam"    BIGINT,
  "awayTeam"    BIGINT,
  "homeScore"   BIGINT,
  "awayScore"   BIGINT,
  "winningTeam" BIGINT,
  PRIMARY KEY (season, id)
);

-- One row per rollover by tools/season-archive.js, written in the same transaction as the
-- copy, so a second run of a season fails on the key. clone_season kept no record, so
-- nothing could say whether a season's names were taken before or after someone began
-- editing the next season's teams. The backfilled seasons have history and no row here.
-- Not schema_migrations: that is keyed by migration file, and --status would report a
-- rollover as a missing file.
CREATE TABLE IF NOT EXISTS season_archive_run (
  season     TEXT PRIMARY KEY REFERENCES season (name),
  ran_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  ran_by     TEXT NOT NULL DEFAULT current_user,
  row_counts JSONB NOT NULL
);

-- RLS on and no policy, as strength_run: only the app (which bypasses it) reads these.
ALTER TABLE team_season ENABLE ROW LEVEL SECURITY;
ALTER TABLE club_season ENABLE ROW LEVEL SECURITY;
ALTER TABLE division_season ENABLE ROW LEVEL SECURITY;
ALTER TABLE player_season ENABLE ROW LEVEL SECURITY;
ALTER TABLE venue_season ENABLE ROW LEVEL SECURITY;
ALTER TABLE lewis_season ENABLE ROW LEVEL SECURITY;
ALTER TABLE season_archive_run ENABLE ROW LEVEL SECURITY;

-- <entity>_at: every season's rows with the season as a column, so a reader joins
-- `t.id = f."homeTeam" AND t.season = ${season}` whatever the season, with the season bound.
--
-- The current season is the one whose startDate most recently passed, season.init()'s
-- rule. Its rows always come from the live table, and history rows for it are left out:
-- the next season's row is added ahead of time, so a snapshot taken before its startDate
-- is of the season still current, and would otherwise appear twice.
--
-- A column a table lacks is NULL in that arm. security_invoker, so a view never reads with
-- its owner's rights (the Supabase advisor's security_definer_view).

CREATE OR REPLACE VIEW team_at WITH (security_invoker = true) AS
  SELECT season, id, name, starttime, endtime, "matchDay", "matchNight", venue, courtspace,
         club, division, rank, "divRank", penalties, section, handicap, draw, captain
    FROM team_season
   WHERE season IS DISTINCT FROM (SELECT name FROM season WHERE "startDate" <= now()
                                   ORDER BY "startDate" DESC LIMIT 1)
  UNION ALL
  SELECT (SELECT name FROM season WHERE "startDate" <= now() ORDER BY "startDate" DESC LIMIT 1),
         id, name, starttime, endtime, "matchDay", "matchNight", venue, courtspace,
         club, division, rank, "divRank", penalties, section, handicap, draw, captain
    FROM team;

CREATE OR REPLACE VIEW club_at WITH (security_invoker = true) AS
  SELECT season, id, name, venue, "matchVenue", "otherVenues", "clubNight", "clubNightText",
         "clubNightCourts", "matchNightText", "clubWebsite", facebook, instagram, twitter,
         "clubSec", "matchSec", registrations
    FROM club_season
   WHERE season IS DISTINCT FROM (SELECT name FROM season WHERE "startDate" <= now()
                                   ORDER BY "startDate" DESC LIMIT 1)
  UNION ALL
  SELECT (SELECT name FROM season WHERE "startDate" <= now() ORDER BY "startDate" DESC LIMIT 1),
         id, name, venue, "matchVenue", "otherVenues", "clubNight", "clubNightText",
         "clubNightCourts", NULL::TEXT, "clubWebsite", facebook, instagram, twitter,
         "clubSec", "matchSec", registrations
    FROM club;

CREATE OR REPLACE VIEW division_at WITH (security_invoker = true) AS
  SELECT season, id, name, league, rank
    FROM division_season
   WHERE season IS DISTINCT FROM (SELECT name FROM season WHERE "startDate" <= now()
                                   ORDER BY "startDate" DESC LIMIT 1)
  UNION ALL
  SELECT (SELECT name FROM season WHERE "startDate" <= now() ORDER BY "startDate" DESC LIMIT 1),
         id, name, league, rank
    FROM division;

CREATE OR REPLACE VIEW player_at WITH (security_invoker = true) AS
  SELECT season, id, first_name, family_name, gender, date_of_registration, team, club,
         rank, rating, "teamCaptain", "clubSecretary", "matchSecrertary", treasurer,
         "otherComms"
    FROM player_season
   WHERE season IS DISTINCT FROM (SELECT name FROM season WHERE "startDate" <= now()
                                   ORDER BY "startDate" DESC LIMIT 1)
  UNION ALL
  SELECT (SELECT name FROM season WHERE "startDate" <= now() ORDER BY "startDate" DESC LIMIT 1),
         id, first_name, family_name, gender, date_of_registration, team, club,
         rank, rating, "teamCaptain", "clubSecretary", "matchSecrertary", treasurer,
         "otherComms"
    FROM player;

CREATE OR REPLACE VIEW venue_at WITH (security_invoker = true) AS
  SELECT season, id, name, address, "gMapUrl", "Lat", "Lng", "placeId"
    FROM venue_season
   WHERE season IS DISTINCT FROM (SELECT name FROM season WHERE "startDate" <= now()
                                   ORDER BY "startDate" DESC LIMIT 1)
  UNION ALL
  SELECT (SELECT name FROM season WHERE "startDate" <= now() ORDER BY "startDate" DESC LIMIT 1),
         id, name, address, "gMapUrl", "Lat", "Lng", "placeId"
    FROM venue;

CREATE OR REPLACE VIEW lewis_at WITH (security_invoker = true) AS
  SELECT season, id, "drawPos", "homeTeam", "awayTeam", "homeScore", "awayScore", "winningTeam"
    FROM lewis_season
   WHERE season IS DISTINCT FROM (SELECT name FROM season WHERE "startDate" <= now()
                                   ORDER BY "startDate" DESC LIMIT 1)
  UNION ALL
  SELECT (SELECT name FROM season WHERE "startDate" <= now() ORDER BY "startDate" DESC LIMIT 1),
         id, "drawPos", "homeTeam", "awayTeam", "homeScore", "awayScore", "winningTeam"
    FROM lewis;
