// Lewis Shield reminder emails to the captains of a tie (Dec 2026).
//
// Cloud Scheduler calls GET /tasks/lewis-reminders?t=<LEWIS_REMINDER_TOKEN> each morning.
// A tie gets two emails, both from emails/lewis-reminder.mjml:
//
//   week  on the first run in the seven days before (so on the day it is decided, if that
//         is later): how the cup works, the handicap, the draw, where the winner goes next
//   day   on the morning of the match: the same, led by "tonight" and the handicap link
//
// To: both teams' captains (team.captain), or a club's secretaries where its captain has no
// address. Bcc: the results mailbox and the Lewis secretary (the `lewis_secretary` site
// setting's player, by their contact address).
//
// Only a tie the draw has DECIDED is mailed: the only fixture of a slot with one known team
// on each side (utils/lewisBracket.js). Before a prelim is played, both of the next round's
// possible fixtures are flagged, and telling two pairs of captains "this is your cup tie"
// would be wrong for one of them.
//
// Every send is claimed first (models/lewisReminder.js), so a repeated run sends nothing
// twice; a failed send gives its claim back for the next run.

const LewisReminder = require('../models/lewisReminder')
const Team = require('../models/teams')
const lewisBracket = require('../utils/lewisBracket')
const mailer = require('../utils/mailer')
const { absoluteUrl } = require('../utils/siteUrl')
const { assetUrl } = require('../utils/assets')
const { longDate } = require('../utils/ukDate')
const log = require('../utils/log')

const promisify = fn => (...args) => new Promise((resolve, reject) =>
  fn(...args, (err, result) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(result))))

const ROUND_LABELS = { 1: 'Preliminary round', 2: 'Round 1', 3: 'Quarter-final', 4: 'Semi-final', 5: 'Final' }

const unique = list => [...new Set(list.filter(Boolean).map(s => s.trim()).filter(Boolean))]

// Who to tell for one team: the captain, else the club's secretaries.
const teamRecipients = team => (team.captain ? [team.captain] : team.officers)

/**
 * For each tie fixture id that the draw has decided: its slot, and the next round's
 * possible fixtures for either team (what the winner plays, and when).
 */
function decidedTies({ bracket, meta, fixtures }) {
  const { slots } = lewisBracket.analyse({ bracket, prelimCount: meta.prelimCount, jValues: meta.jValues, fixtures })
  const out = new Map()
  for (const slot of slots.values()) {
    if (!slot.decided || slot.played || slot.candidates.length !== 1) continue
    const tie = slot.candidates[0]
    const ours = new Set([Number(tie.homeTeam), Number(tie.awayTeam)])
    const target = lewisBracket.advanceTarget(slot.drawPos, meta.prelimCount, meta.jValues)
    const next = target && slots.get(target.targetDrawPos)
    const nextFixtures = next
      ? next.candidates.filter(f => ours.has(Number(f.homeTeam)) || ours.has(Number(f.awayTeam)))
      : []
    out.set(Number(tie.id), {
      nextRound: next ? (ROUND_LABELS[next.round] || 'the next round') : null,
      next: nextFixtures.map(f => ({
        date: longDate(f.date),
        teams: `${f.homeName} v ${f.awayName}`,
      })),
    })
  }
  return out
}

const IMAGES = {
  handicap: '/static/images/emails/lewis-handicap-example.png',
  possibleDates: '/static/images/emails/lewis-possible-dates.png',
}

/** The template data, subject and plain text for one tie. Pure. */
function buildReminder(tie, kind, context, secretaryName) {
  const match = `${tie.home.name} v ${tie.away.name}`
  const round = ROUND_LABELS[tie.round] || 'Lewis Shield'
  const tonight = kind === 'day'
  const subject = tonight
    ? `Tonight: ${match} is a Lewis Shield tie`
    : `Lewis Shield: ${match}, ${tie.dayLabel}`
  const handicapUrl = absoluteUrl('/lewis-shield/handicap')
  const drawUrl = absoluteUrl('/lewis-shield')
  const contactUrl = absoluteUrl('/contact-us')
  const secretary = secretaryName || 'the Lewis secretary'
  const setBy = secretaryName ? `the Lewis secretary, ${secretaryName}` : 'the Lewis secretary'
  const next = context.next
  const nextLine = next.length
    ? `If you win, you go into ${context.nextRound}. ${next.length === 1 ? 'That match is' : 'It will be one of these'}:`
    : null

  const data = {
    tonight, match, round, dayLabel: tie.dayLabel,
    homeTeamName: tie.home.name, awayTeamName: tie.away.name,
    handicapUrl, drawUrl, contactUrl, secretary, setBy,
    nextLine, next,
    images: Object.fromEntries(Object.entries(IMAGES).map(([k, p]) => [k, absoluteUrl(assetUrl(p))])),
    whyReceiving: `You are receiving this because you are listed as the captain or a club secretary of ${tie.home.name} or ${tie.away.name}, who play each other in the Lewis Shield.`,
  }

  const text = [
    'Hi both,',
    '',
    tonight
      ? `Tonight's match, ${match}, is also a Lewis Shield tie (${round}). The handicap will be at ${handicapUrl} from 9:30pm.`
      : `Your match on ${tie.dayLabel}, ${match}, is also a Lewis Shield tie (${round}). Here's how it works.`,
    '',
    'IN SHORT',
    '1. A Lewis tie is one of your normal league matches. Play it as normal.',
    '2. The cup goes to the side with more points (not games), once the handicap is added.',
    '3. The handicap appears on the website from 9:30pm on the night.',
    '4. Send your scorecard in as normal. That\'s it.',
    '',
    'ONE MATCH, TWO COMPETITIONS',
    'There are no extra matches. It counts twice:',
    '- League: games won, as always.',
    '- Lewis Shield: total points over all 18 games, plus the handicap.',
    '',
    'Play every game as normal, setting included. At 20-all, play on until someone is two points clear (or reaches 30). Don\'t stop at 21-20: every point counts towards the cup.',
    '',
    'So you can win one and lose the other. In September, Edgeley A beat College Green A 13-5 in games and 351-285 in points. With a 70-point handicap, College Green would have won the cup tie 355-351.',
    '',
    'THE HANDICAP',
    `The handicap is points added to one side's total, set by ${setBy}. It stays hidden until 9:30pm on the night, so nobody can pick a team to suit it.`,
    `To see it, log in at ${handicapUrl}. Both captains and both clubs' secretaries can see it. If you're captaining on the night but aren't the registered captain, ask your club secretary.`,
    '',
    'AFTER THE MATCH',
    `Send your scorecard in as normal, with every game's score. You don't need to add anything up: ${secretary} works it out from the scorecard and updates the draw. Every point counts, so please check the scores.`,
    '',
    'THE DRAW, AND "POSSIBLE DATES"',
    drawUrl,
    '"No Team" on the draw means "the winner of an earlier tie". Where a winner could meet more than one team, the draw lists every league match that could be the tie. Once the result is in, the right one becomes the Lewis tie and the others are played as ordinary league matches.',
    ...(nextLine ? ['', nextLine, ...next.map(n => `  ${n.date}: ${n.teams}`)] : []),
    '',
    'PLEASE DON\'T REARRANGE LEWIS TIES',
    'Each round depends on the one before. Until a tie is played, we can\'t tell which fixture is the next round\'s tie. If you really can\'t play on the date, contact the results secretary as soon as possible.',
    '',
    `Questions: reply to this email, or choose "Lewis Shield Secretary" at ${contactUrl}.`,
    '',
    'Good luck!',
    'Tameside Badminton League',
  ].join('\n')

  return { subject, data, text }
}

/**
 * Send what is due. Returns what it did, per tie; a day with nothing due sends nothing.
 */
async function sendLewisReminders() {
  const [ties, bracket, meta, fixtures, secretary] = await Promise.all([
    LewisReminder.upcoming(),
    promisify(Team.getLewisBracket)(),
    promisify(Team.getLewisMeta)(),
    Team.getLewisFixtures(),
    LewisReminder.secretary(),
  ])
  const decided = decidedTies({ bracket, meta, fixtures })
  const bcc = unique([mailer.RESULTS_MAILBOX, secretary.email])
  const results = []

  for (const tie of ties) {
    const match = `${tie.home.name} v ${tie.away.name}`
    const kind = tie.daysAway === 0 ? 'day' : 'week'
    const context = decided.get(tie.id)
    if (!context) { results.push({ fixture: tie.id, match, kind, skipped: 'not decided by the draw yet' }); continue }

    const to = unique([...teamRecipients(tie.home), ...teamRecipients(tie.away)])
    const missing = [tie.home, tie.away].filter(t => !teamRecipients(t).length).map(t => t.name)
    if (!to.length) { results.push({ fixture: tie.id, match, kind, skipped: 'no address for either team' }); continue }

    if (!await LewisReminder.claim(tie.id, kind)) { results.push({ fixture: tie.id, match, kind, skipped: 'already sent' }); continue }

    const { subject, data, text } = buildReminder(tie, kind, context, secretary.name)
    try {
      await mailer.send({
        template: 'lewis-reminder', subject, text, data, to, bcc,
        customId: `lewis-${kind}-${tie.id}`,
      })
      await LewisReminder.recordSent(tie.id, kind, to.length)
      results.push({ fixture: tie.id, match, kind, sent: to.length, missing, handicapSet: tie.handicapSet })
      log.info({ fixture: tie.id, kind, recipients: to.length, missing }, `[lewis-reminder] sent ${kind}: ${match}`)
    } catch (err) {
      await LewisReminder.release(tie.id, kind).catch(e => log.error({ err: e }, '[lewis-reminder] could not release claim'))
      log.error({ err, fixture: tie.id, kind }, `[lewis-reminder] send failed: ${match}`)
      results.push({ fixture: tie.id, match, kind, failed: err.message })
    }
  }

  if (!secretary.email) log.warn('[lewis-reminder] the Lewis secretary has no contact address, so is not copied in')
  return { ties: results, secretaryCopied: !!secretary.email }
}

exports.run = async function (req, res, next) {
  try {
    const out = await sendLewisReminders()
    res.status(out.ties.some(t => t.failed) ? 502 : 200).json(out)
  } catch (err) { next(err) }
}

exports.sendLewisReminders = sendLewisReminders
exports._internal = { buildReminder, decidedTies, teamRecipients }
