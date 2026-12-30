// The homepage's Upcoming Fixtures list flags Lewis Shield ties (utils/lewisBracket.js
// fixtureLabels): "Lewis Shield" for a tie the draw has decided, "Possible Lewis tie" for a
// fixture that is one only if an earlier result goes its way, nothing for a plain match.

const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert')
const request = require('supertest')

const { app, setModel, clearModels } = require('./helpers/app')
const { fixtureLabels } = require('../utils/lewisBracket')

// Same shape as the real first round (test/lewis-reminder.test.js).
const T = { syddal: 1, hyde: 2, ghap: 3, manor: 4, mellor: 5, cg: 7, shell: 8, disley: 9, ap: 10 }
const NAME = { 1: 'Syddal Park A', 2: 'Hyde A', 3: 'GHAP A', 4: 'Manor A', 5: 'Mellor A', 7: 'College Green A', 8: 'Shell A', 9: 'Disley A', 10: 'Alderley Park TS' }
const meta = { prelimCount: 2, jValues: [1, 9] }
const row = (drawPos, homeTeam, awayTeam, extra = {}) => ({ drawPos, homeTeam, awayTeam, homeScore: null, awayScore: null, winningTeam: null, ...extra })
const bracketRows = () => [
  row(1, T.syddal, T.hyde), row(2, T.manor, T.mellor),
  row(3, T.ghap, 52), row(4, T.cg, T.shell),
  ...[5, 6, 7].map(d => row(d, 52, 52)),
  ...[8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map(d => row(d, 52, 52)),
]
const fx = (id, round, home, away, date) => ({ id, round, homeTeam: home, awayTeam: away, date: new Date(date), homeName: NAME[home], awayName: NAME[away], status: 'outstanding' })
const lewisFixtures = () => [
  fx(101, 1, T.syddal, T.hyde, '2027-01-03T00:00:00'),
  fx(103, 2, T.ghap, T.hyde, '2027-01-12T00:00:00'),
  fx(104, 2, T.ghap, T.syddal, '2027-01-19T00:00:00'),
  fx(105, 2, T.cg, T.shell, '2027-01-07T00:00:00'),
]

describe('fixtureLabels', () => {
  it('a decided tie is a tie; a fixture waiting on a prelim is possible', () => {
    const l = fixtureLabels({ bracket: bracketRows(), ...meta, fixtures: lewisFixtures() })
    assert.deepStrictEqual(l.get(101), { kind: 'tie', round: 'Preliminary round' })
    assert.deepStrictEqual(l.get(105), { kind: 'tie', round: 'Round 1' })
    assert.strictEqual(l.get(103).kind, 'possible')
    assert.strictEqual(l.get(104).kind, 'possible')
  })

  it('once the prelim is played: the winner\'s fixture is the tie, the ruled-out one and the played one are plain', () => {
    const bracket = bracketRows()
    bracket[0] = row(1, T.syddal, T.hyde, { homeScore: 300, awayScore: 320, winningTeam: T.hyde })
    bracket[2] = row(3, T.ghap, T.hyde)
    const l = fixtureLabels({ bracket, ...meta, fixtures: lewisFixtures() })
    assert.strictEqual(l.get(103).kind, 'tie')
    assert.strictEqual(l.has(104), false, 'GHAP A v Syddal Park A is a league match now')
    assert.strictEqual(l.has(101), false, 'a played tie is not upcoming')
  })
})

describe('GET / Upcoming Fixtures', () => {
  const upcoming = [
    { id: 101, date: new Date('2027-01-03T00:00:00'), homeTeam: 'Syddal Park A', awayTeam: 'Hyde A', lewis_round: 1 },
    { id: 103, date: new Date('2027-01-12T00:00:00'), homeTeam: 'GHAP A', awayTeam: 'Hyde A', lewis_round: 2 },
    { id: 200, date: new Date('2027-01-04T00:00:00'), homeTeam: 'Disley A', awayTeam: 'Alderley Park TS', lewis_round: null },
  ]
  let drawReads
  beforeEach(() => {
    drawReads = 0
    setModel('Fixture', 'getOutstandingScorecards', done => done(null, []))
    setModel('Fixture', 'getRecent', done => done(null, []))
    setModel('Fixture', 'getupComing', done => done(null, upcoming))
    setModel('HomepageContent', 'getActive', done => done(null, []))
    setModel('Team', 'getLewisBracket', done => { drawReads++; done(null, bracketRows()) })
    setModel('Team', 'getLewisMeta', done => done(null, meta))
    setModel('Team', 'getLewisFixtures', async () => lewisFixtures())
  })
  afterEach(clearModels)

  const item = (html, teams) => {
    const i = html.indexOf(teams, html.indexOf('<ul class="home-list">'))
    assert.ok(i > 0, `${teams} listed`)
    return html.slice(i, html.indexOf('</li>', i))
  }

  it('labels a decided tie, a possible one, and leaves a league match alone', async () => {
    const res = await request(app).get('/')
    assert.strictEqual(res.status, 200)
    assert.match(item(res.text, 'Syddal Park A'), /class="home-list-lewis"[^>]*>.*Lewis Shield<\/span>/s)
    assert.match(item(res.text, 'GHAP A'), /home-list-lewis-possible[^>]*>Possible Lewis tie/)
    assert.doesNotMatch(item(res.text, 'Disley A'), /home-list-lewis/)
  })

  it('reads no draw when nothing listed is flagged', async () => {
    setModel('Fixture', 'getupComing', done => done(null, [upcoming[2]]))
    const res = await request(app).get('/')
    assert.strictEqual(res.status, 200)
    assert.strictEqual(drawReads, 0)
    assert.doesNotMatch(res.text, /home-list-lewis/)
  })

  it('a failed draw read costs the labels, not the page', async () => {
    setModel('Team', 'getLewisFixtures', async () => { throw new Error('db down') })
    const res = await request(app).get('/')
    assert.strictEqual(res.status, 200)
    assert.ok(res.text.includes('Syddal Park A'))
    assert.doesNotMatch(res.text, /class="home-list-lewis/)
  })
})
