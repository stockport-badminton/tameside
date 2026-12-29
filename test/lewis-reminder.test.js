// Lewis Shield reminder emails (controllers/lewisReminderController.js): which ties are
// mailed, what the email says about the next round, and GET /tasks/lewis-reminders, pinned
// by what reached Mailjet.

const { describe, it, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert')
const request = require('supertest')

const { app, setModel, clearModels } = require('./helpers/app')
const mailer = require('../utils/mailer')
const samples = require('./fixtures/email-samples')
const { _internal } = require('../controllers/lewisReminderController')

// The real first round, by shape: two prelims feeding the away sides of slots 3 and 7.
const T = { syddal: 1, hyde: 2, ghap: 3, manor: 4, mellor: 5, medlock: 6, cg: 7, shell: 8 }
const NAME = { 1: 'Syddal Park A', 2: 'Hyde A', 3: 'GHAP A', 4: 'Manor A', 5: 'Mellor A', 6: 'Medlock A', 7: 'College Green A', 8: 'Shell A' }
const meta = { prelimCount: 2, jValues: [1, 9] }
const row = (drawPos, homeTeam, awayTeam, extra = {}) => ({ drawPos, homeTeam, awayTeam, homeScore: null, awayScore: null, winningTeam: null, ...extra })
const bracketRows = () => [
  row(1, T.syddal, T.hyde), row(2, T.manor, T.mellor),
  row(3, T.ghap, 52), row(4, T.cg, T.shell),
  ...[5, 6].map(d => row(d, 52, 52)), row(7, T.medlock, 52),
  ...[8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map(d => row(d, 52, 52)),
]
const fx = (id, round, home, away, date) => ({ id, round, homeTeam: home, awayTeam: away, date: new Date(date), homeName: NAME[home], awayName: NAME[away], status: 'outstanding' })
const fixtures = () => [
  fx(101, 1, T.syddal, T.hyde, '2027-01-03T00:00:00'),
  fx(102, 1, T.manor, T.mellor, '2027-01-05T00:00:00'),
  fx(103, 2, T.ghap, T.hyde, '2027-01-12T00:00:00'),
  fx(104, 2, T.ghap, T.syddal, '2027-01-19T00:00:00'),
  fx(105, 2, T.cg, T.shell, '2027-01-07T00:00:00'),
]

describe('decidedTies', () => {
  it('a prelim is decided, and names both of the next round\'s possible matches', () => {
    const d = _internal.decidedTies({ bracket: bracketRows(), meta, fixtures: fixtures() })
    const prelim = d.get(101)
    assert.ok(prelim)
    assert.strictEqual(prelim.nextRound, 'Round 1')
    assert.deepStrictEqual(prelim.next.map(n => n.teams), ['GHAP A v Hyde A', 'GHAP A v Syddal Park A'])
    assert.strictEqual(prelim.next[0].date, 'Tuesday 12 January 2027')
  })

  it('a round-1 tie waiting on a prelim is NOT decided: neither possible fixture is mailed', () => {
    const d = _internal.decidedTies({ bracket: bracketRows(), meta, fixtures: fixtures() })
    assert.strictEqual(d.has(103), false)
    assert.strictEqual(d.has(104), false)
    assert.ok(d.has(105), 'College Green A v Shell A has both teams known')
  })

  it('once the prelim is played, its winner\'s fixture is the decided tie and the prelim is not', () => {
    const bracket = bracketRows()
    bracket[0] = row(1, T.syddal, T.hyde, { homeScore: 300, awayScore: 320, winningTeam: T.hyde })
    bracket[2] = row(3, T.ghap, T.hyde)
    const d = _internal.decidedTies({ bracket, meta, fixtures: fixtures().filter(f => f.id !== 104) })
    assert.ok(d.has(103))
    assert.strictEqual(d.has(101), false, 'a played tie gets no reminder')
  })
})

describe('buildReminder', () => {
  const tie = { id: 101, round: 1, dayLabel: 'Sunday 3 January', home: { name: 'Syddal Park A' }, away: { name: 'Hyde A' } }
  const context = { nextRound: 'Round 1', next: [{ date: 'Tuesday 12 January 2027', teams: 'GHAP A v Hyde A' }] }

  it('builds exactly the keys the template sample has', () => {
    const { data } = _internal.buildReminder(tie, 'week', context, 'Jonny Butler')
    assert.deepStrictEqual(Object.keys(data).sort(), Object.keys(samples['lewis-reminder']).sort())
  })

  it('the morning one says tonight; the week one names the day', () => {
    assert.match(_internal.buildReminder(tie, 'day', context, 'J').subject, /^Tonight: Syddal Park A v Hyde A/)
    const week = _internal.buildReminder(tie, 'week', context, 'J')
    assert.match(week.subject, /Sunday 3 January/)
    assert.match(week.text, /setting included/)
    assert.match(week.text, /DON'T REARRANGE/)
    assert.doesNotMatch(week.text, /rearrangements@/)
  })

  it('no secretary set still reads as English', () => {
    const { text } = _internal.buildReminder(tie, 'week', { nextRound: null, next: [] }, null)
    assert.match(text, /set by the Lewis secretary\. /)
    assert.match(text, /the Lewis secretary works it out/)
    assert.doesNotMatch(text, /null|undefined/)
  })
})

describe('GET /tasks/lewis-reminders', () => {
  const TOKEN = 'lewis-token'
  let saved
  let claims
  let sent

  const tie = (id, daysAway, home, away, extra = {}) => ({
    id, round: 1, daysAway, dayLabel: 'Sunday 3 January', handicapSet: false, date: new Date('2027-01-03T00:00:00'),
    home: { id: home, name: NAME[home], captain: `${NAME[home].replace(/\W/g, '').toLowerCase()}@example.com`, officers: [] },
    away: { id: away, name: NAME[away], captain: `${NAME[away].replace(/\W/g, '').toLowerCase()}@example.com`, officers: [] },
    ...extra,
  })

  beforeEach(() => {
    saved = process.env.LEWIS_REMINDER_TOKEN
    process.env.LEWIS_REMINDER_TOKEN = TOKEN
    claims = new Set()
    sent = []
    mock.method(mailer.client, 'post', () => ({
      request: (payload) => { sent.push(payload.Messages[0]); return Promise.resolve({ body: {} }) },
    }))
    setModel('Team', 'getLewisBracket', (done) => done(null, bracketRows()))
    setModel('Team', 'getLewisMeta', (done) => done(null, meta))
    setModel('Team', 'getLewisFixtures', async () => fixtures())
    setModel('LewisReminder', 'secretary', async () => ({ name: 'Jonny Butler', email: 'tameside.badders.results+jonnybutler@gmail.com' }))
    setModel('LewisReminder', 'claim', async (id, kind) => { const k = `${id}:${kind}`; if (claims.has(k)) return false; claims.add(k); return true })
    setModel('LewisReminder', 'recordSent', async () => {})
    setModel('LewisReminder', 'release', async (id, kind) => { claims.delete(`${id}:${kind}`) })
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.LEWIS_REMINDER_TOKEN; else process.env.LEWIS_REMINDER_TOKEN = saved
    clearModels(); mock.restoreAll()
  })

  it('404s and sends nothing without the token', async () => {
    let read = 0
    setModel('LewisReminder', 'upcoming', async () => { read++; return [tie(101, 5, T.syddal, T.hyde)] })
    for (const url of ['/tasks/lewis-reminders', '/tasks/lewis-reminders?t=guess']) {
      const res = await request(app).get(url)
      assert.strictEqual(res.status, 404, url)
      assert.strictEqual(res.headers.location, undefined)
    }
    assert.strictEqual(sent.length, 0)
    assert.strictEqual(read, 0)
  })

  it('mails a decided tie to both captains, Bcc the results mailbox and the secretary, once', async () => {
    setModel('LewisReminder', 'upcoming', async () => [tie(101, 5, T.syddal, T.hyde), tie(103, 7, T.ghap, T.hyde)])
    const res = await request(app).get(`/tasks/lewis-reminders?t=${TOKEN}`)
    assert.strictEqual(res.status, 200)
    assert.strictEqual(sent.length, 1, 'the undecided round-1 fixture is not mailed')
    const m = sent[0]
    assert.deepStrictEqual(m.To.map(r => r.Email).sort(), ['hydea@example.com', 'syddalparka@example.com'])
    assert.deepStrictEqual(m.Bcc.map(r => r.Email), [mailer.RESULTS_MAILBOX, 'tameside.badders.results+jonnybutler@gmail.com'])
    assert.match(m.Subject, /Lewis Shield: Syddal Park A v Hyde A/)
    assert.match(m.HTMLPart, /GHAP A v Syddal Park A/)
    assert.strictEqual(res.body.ties.find(t => t.fixture === 103).skipped, 'not decided by the draw yet')

    await request(app).get(`/tasks/lewis-reminders?t=${TOKEN}`)
    assert.strictEqual(sent.length, 1, 'a rerun sends nothing twice')
  })

  it('on the day it sends the "tonight" one, even after the week one went', async () => {
    claims.add('101:week')
    setModel('LewisReminder', 'upcoming', async () => [tie(101, 0, T.syddal, T.hyde)])
    await request(app).get(`/tasks/lewis-reminders?t=${TOKEN}`)
    assert.strictEqual(sent.length, 1)
    assert.match(sent[0].Subject, /^Tonight:/)
  })

  it('a team with no captain address falls back to its club secretaries', async () => {
    const t = tie(101, 3, T.syddal, T.hyde)
    t.home.captain = null
    t.home.officers = ['sec@example.com', 'sec@example.com']
    setModel('LewisReminder', 'upcoming', async () => [t])
    await request(app).get(`/tasks/lewis-reminders?t=${TOKEN}`)
    assert.deepStrictEqual(sent[0].To.map(r => r.Email).sort(), ['hydea@example.com', 'sec@example.com'])
  })

  it('no secretary address: still sent, Bcc the results mailbox only, and says so', async () => {
    setModel('LewisReminder', 'secretary', async () => ({ name: 'Jonny Butler', email: null }))
    setModel('LewisReminder', 'upcoming', async () => [tie(101, 3, T.syddal, T.hyde)])
    const res = await request(app).get(`/tasks/lewis-reminders?t=${TOKEN}`)
    assert.deepStrictEqual(sent[0].Bcc.map(r => r.Email), [mailer.RESULTS_MAILBOX])
    assert.strictEqual(res.body.secretaryCopied, false)
  })

  it('a failed send gives its claim back and answers 502', async () => {
    mock.restoreAll()
    mock.method(mailer.client, 'post', () => ({ request: () => Promise.reject(new Error('mailjet down')) }))
    setModel('LewisReminder', 'upcoming', async () => [tie(101, 3, T.syddal, T.hyde)])
    const res = await request(app).get(`/tasks/lewis-reminders?t=${TOKEN}`)
    assert.strictEqual(res.status, 502)
    assert.strictEqual(claims.has('101:week'), false)
  })
})
