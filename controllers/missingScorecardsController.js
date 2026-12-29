// The daily "missing scorecards" email to the results secretary.
//
// Ported from Stockport's getLateScorecards (league-site controllers/fixtureController.js,
// gated in their 1dd78f2). Cloud Scheduler calls GET /tasks/missing-scorecards?t=<token>
// each morning; see docs/missing-scorecards.md.
//
// Differences from Stockport, each deliberate:
// - Gate is `?t=` + 404 via requireCronCaller, like this repo's other scheduler endpoints,
//   not their X-Late-Scorecard-Token header + 403.
// - Recipients come from MISSING_SCORECARDS_TO, not a hardcoded list.
// - No month-based "out of season" check. The query is a one-day slice of actual fixtures,
//   so in summer it is simply empty — and inlined month math is what models/season.js
//   exists to stop.

const Fixture = require('../models/fixture');
const SocialResultPost = require('../models/socialResultPost');
const LewisHandicap = require('../models/lewisHandicap');
const { absoluteUrl } = require('../utils/siteUrl');
const seasonModel = require('../models/season');
const mailer = require('../utils/mailer');
const log = require('../utils/log');

// Report a match this many days after it was played. Same as Stockport.
const DAYS_AGO = 6;

// Warn about a Lewis tie with no handicap from this many days before it.
const HANDICAP_DAYS_AHEAD = 3;

const recipients = () => (process.env.MISSING_SCORECARDS_TO || '')
  .split(',').map(s => s.trim()).filter(Boolean);

exports.DAYS_AGO = DAYS_AGO;
exports.HANDICAP_DAYS_AHEAD = HANDICAP_DAYS_AHEAD;

exports.run = async function (req, res, next) {
  try {
    res.json(await exports.sendMissingScorecards());
  } catch (err) { next(err); }
};

/**
 * Result posts that did not reach Facebook or Instagram (models/socialResultPost.js). They
 * ride on this email rather than getting one of their own: it already goes to the results
 * secretary every morning, and a second daily email is how both become a filter rule.
 *
 * Fails soft. A broken queue read must not cost the missing-scorecards half, which is the
 * one with a deadline; it is logged and the section left out.
 */
async function socialPostsNeedingAttention() {
  try {
    const rows = await SocialResultPost.needingAttention();
    return rows.map(r => ({
      match: r.homeTeam && r.awayTeam ? `${r.homeTeam} v ${r.awayTeam}` : `fixture ${r.fixtureId}`,
      target: r.target,
      problem: r.problem,
    }));
  } catch (err) {
    log.error({ err }, '[missing-scorecards] could not read the result-post queue');
    return [];
  }
}

/**
 * Lewis ties in the next few days with no handicap set (models/lewisHandicap.js). Without
 * one, both captains see "No handicap has been set" at 21:30 on the night. Fails soft, like
 * the queue read above.
 */
async function lewisHandicapsUnset() {
  try {
    const rows = await LewisHandicap.unsetSoon(HANDICAP_DAYS_AHEAD);
    return rows.map(t => ({ date: t.dayLabel, match: `${t.home.name} v ${t.away.name}` }));
  } catch (err) {
    log.error({ err }, '[missing-scorecards] could not check the Lewis handicaps');
    return [];
  }
}

/**
 * A season rollover due or missed (models/season.js rolloverDue), as one line of text, or
 * null. Fails soft, like the queue read above.
 */
async function rolloverNotice() {
  try {
    const r = await seasonModel.rolloverDue();
    if (!r) return null;
    const label = `${r.season.slice(0, 4)}/${r.season.slice(6)}`;
    return r.overdue
      ? `${label} has no season history, so its past-season pages are empty. Run `
        + `node tools/season-archive.js ${r.season} --late, if nobody has edited teams or `
        + `squads for the new season yet (see the tool's header if they have).`
      : `The next season starts on ${r.startsOn}. Archive ${label} before then, after the `
        + `last squad change and before anyone edits teams for the next one: `
        + `node tools/season-archive.js ${r.season}.`;
  } catch (err) {
    log.error({ err }, '[missing-scorecards] could not check the season rollover');
    return null;
  }
}

/**
 * Build and send the email. Returns what it did; a day with nothing missing is a
 * successful run that sends nothing.
 */
exports.sendMissingScorecards = async function () {
  const rows = await Fixture.getCardsDueToday(DAYS_AGO);
  const fixtures = rows.map(r => ({ date: r.dateLabel, homeTeam: r.homeTeam, awayTeam: r.awayTeam }));
  const socialPosts = await socialPostsNeedingAttention();
  const rollover = await rolloverNotice();
  const handicaps = await lewisHandicapsUnset();
  const handicapsUrl = absoluteUrl('/lewis-shield/handicaps');

  // Nothing outstanding is not worth an email. Stockport's original 500'd here — the daily
  // job failed precisely on the days when everything was in order.
  if (!fixtures.length && !socialPosts.length && !rollover && !handicaps.length) {
    return { sent: false, reason: 'no missing scorecards', fixtures: 0, socialPosts: 0, rollover: null, handicaps: 0 };
  }

  const n = fixtures.length;
  const p = socialPosts.length;
  const h = handicaps.length;
  const to = recipients();
  const subject = [
    n && `${n} missing scorecard${n === 1 ? '' : 's'}`,
    p && `${p} result post${p === 1 ? '' : 's'} to check`,
    rollover && 'season rollover',
    h && `${h} Lewis handicap${h === 1 ? '' : 's'} not set`,
  ].filter(Boolean).join(', ');
  const text = [
    ...(n ? [
      `${n} fixture${n === 1 ? '' : 's'} played ${DAYS_AGO} days ago with no scorecard entered:`,
      '',
      ...fixtures.map(f => `  ${f.date}: ${f.homeTeam} v ${f.awayTeam}`),
    ] : []),
    ...(n && p ? [''] : []),
    ...(p ? [
      `${p} result post${p === 1 ? '' : 's'} did not reach Facebook or Instagram. Check before re-queueing: one the run did not finish may be live.`,
      '',
      ...socialPosts.map(s => `  ${s.match} (${s.target}): ${s.problem}`),
    ] : []),
    ...(rollover ? [...((n || p) ? [''] : []), rollover] : []),
    ...(h ? [
      ...((n || p || rollover) ? [''] : []),
      `${h} Lewis Shield tie${h === 1 ? '' : 's'} in the next ${HANDICAP_DAYS_AHEAD} days with no handicap set. Without one, both captains see "No handicap has been set" at 9:30pm. Set ${h === 1 ? 'it' : 'them'} at ${handicapsUrl}`,
      '',
      ...handicaps.map(x => `  ${x.date}: ${x.match}`),
    ] : []),
  ].join('\n');

  await mailer.send({
    template: 'missing-scorecards',
    to: to.length ? to : mailer.RESULTS_MAILBOX,
    replyTo: mailer.RESULTS_MAILBOX,
    subject,
    text,
    data: {
      fixtures,
      socialPosts,
      rollover,
      handicaps,
      handicapsUrl,
      handicapDaysAhead: HANDICAP_DAYS_AHEAD,
      daysAgo: DAYS_AGO,
      whyReceiving: 'You are receiving this because you are the league&rsquo;s results '
        + 'secretary and a scorecard or a result post needs attention.',
    },
    customId: 'MissingScorecards',
  });

  return { sent: true, fixtures: n, socialPosts: p, rollover, handicaps: h };
};
