// The points rating's weekly snapshots (migrations/strength-week.sql, Stockport 88de0ee,
// 3dbfd9e, f9e1ac0, d02a3c0): what the nightly run refreshes, and that only a superadmin
// ever sees a rating, on /api/player-strength, /elo-chart, /playerStats and /player-stats.
// Models stubbed; what reached them is asserted, not only the status.
const { describe, it, afterEach } = require('node:test')
const assert = require('node:assert')
const request = require('supertest')

const { app, setModel, clearModels } = require('../helpers/app')
const controller = require('../../controllers/teamStrengthController')
const model = require('../../utils/teamStrength')

afterEach(() => clearModels())

function asUser(env, fn) {
  return async () => {
    const keys = ['DEV_MODE', 'DEV_ROLE', 'DEV_CLUB']
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]))
    for (const k of keys) delete process.env[k]
    Object.assign(process.env, env)
    try { await fn() } finally {
      for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    }
  }
}
const SUPERADMIN = { DEV_MODE: 'true', DEV_ROLE: 'superadmin' }
const HYDE = { DEV_MODE: 'true', DEV_ROLE: 'none', DEV_CLUB: 'Hyde' }
const HYDE_ADMIN = { DEV_MODE: 'true', DEV_ROLE: 'admin', DEV_CLUB: 'Hyde' }

const at = (y, m, d) => new Date(y, m - 1, d).getTime()
const game = (t, ps, hs = 21, as = 15) => ({ t, mixed: false, h1: ps[0], h2: ps[1], a1: ps[2], a2: ps[3], hs, as, divs: [1, 1, 1, 1] })
// Games on three Wednesdays: 11, 18 and 25 Nov 2026.
const INPUT = {
  games: [
    game(at(2026, 11, 11), [1, 2, 3, 4]),
    game(at(2026, 11, 18), [1, 2, 3, 4], 18, 21),
    game(at(2026, 11, 25), [1, 3, 2, 4]),
  ],
  genderOf: () => 'Male',
}

describe('the nightly refresh', () => {
  it('snapshots each recent Monday with games before it, and what each fit saw', async () => {
    const stored = []
    setModel('TeamStrength', 'weeks', async () => [])
    setModel('TeamStrength', 'saveWeek', async w => { stored.push(w) })
    const done = await controller.refreshWeeks(INPUT, at(2026, 12, 1), 'scheduler')
    assert.deepStrictEqual(done.map(w => w.asOf), ['2026-11-16', '2026-11-23', '2026-11-30'])
    assert.deepStrictEqual(stored.map(w => [w.asOf, w.games, w.caller]),
      [['2026-11-16', 1, 'scheduler'], ['2026-11-23', 2, 'scheduler'], ['2026-11-30', 3, 'scheduler']])
    assert.deepStrictEqual(stored[0].rows.map(r => r.player), [1, 2, 3, 4])
  })

  it('leaves a week whose fit would see the same games, and refits one that changed', async () => {
    const stored = []
    setModel('TeamStrength', 'weeks', async () => [
      { asOf: '2026-11-16', games: 1 }, { asOf: '2026-11-23', games: 1 }, { asOf: '2026-11-30', games: 3 },
    ])
    setModel('TeamStrength', 'saveWeek', async w => { stored.push(w) })
    // 23 Nov was stored before the 18 Nov result came in late.
    const done = await controller.refreshWeeks(INPUT, at(2026, 12, 1), 'scheduler')
    assert.deepStrictEqual(done.map(w => [w.asOf, w.was, w.games]), [['2026-11-23', 1, 2]])
    assert.deepStrictEqual(stored.map(w => w.asOf), ['2026-11-23'])
  })

  it('looks back four Mondays only', async () => {
    setModel('TeamStrength', 'weeks', async () => [])
    setModel('TeamStrength', 'saveWeek', async () => {})
    // From 15 Dec: 14 Dec, 7 Dec, 30 Nov and 23 Nov; the 16th is a fifth.
    const done = await controller.refreshWeeks(INPUT, at(2026, 12, 15), 'scheduler')
    assert.deepStrictEqual(done.map(w => w.asOf), ['2026-11-23', '2026-11-30'])
  })

  it('a dry run fits and stores nothing', async () => {
    setModel('TeamStrength', 'weeks', async () => [])
    setModel('TeamStrength', 'saveWeek', async () => { throw new Error('must not be reached') })
    const done = await controller.snapshotWeeks(INPUT, controller.weeksBetween(INPUT, at(2026, 11, 1), at(2026, 12, 1)),
      { caller: 'strength-history', dryRun: true })
    assert.strictEqual(done.length, 3)
    assert.ok(done.every(w => w.players === null))
  })

  it('a snapshot failure is the snapshot\'s, not the run\'s', asUser({}, async () => {
    process.env.STRENGTH_RUN_TOKEN = 'tok'
    const saves = []
    setModel('TeamStrength', 'games', async () => [])
    setModel('TeamStrength', 'registrations', async () => [])
    setModel('TeamStrength', 'squads', async () => ({ teams: [], players: [] }))
    setModel('TeamStrength', 'remainingFixtures', async () => [])
    setModel('League', 'getRunIn', async () => [])
    setModel('League', 'movingPlaces', async () => 2)
    setModel('TeamStrength', 'save', async run => { saves.push(run); return 9 })
    setModel('TeamStrength', 'weeks', async () => { throw new Error('relation "strength_week" does not exist') })
    try {
      const res = await request(app).post('/admin/team-strength/run?t=tok')
      assert.strictEqual(res.status, 200)
      assert.strictEqual(saves.length, 1)
      assert.match(res.body.weeks.error, /strength_week/)
    } finally { delete process.env.STRENGTH_RUN_TOKEN }
  }))
})

describe('GET /api/player-strength', () => {
  const WEEKS = [
    { player: 7, asOf: '2026-11-16', rating: 1612, se: 41 },
    { player: 7, asOf: '2026-11-23', rating: 1630, se: 40 },
    { player: 9, asOf: '2026-11-23', rating: 1480, se: 88 },
  ]

  it('a stranger gets a 401; a member or club admin a 403, and nothing is read', async () => {
    const asked = []
    setModel('TeamStrength', 'playerWeeks', async ids => { asked.push(ids); return WEEKS })
    await asUser({}, async () => assert.strictEqual((await request(app).get('/api/player-strength?players=7')).status, 401))()
    for (const env of [HYDE, HYDE_ADMIN]) {
      await asUser(env, async () => assert.strictEqual((await request(app).get('/api/player-strength?players=7')).status, 403))()
    }
    assert.deepStrictEqual(asked, [])
  })

  it('a superadmin gets one series per player, uncached', asUser(SUPERADMIN, async () => {
    const asked = []
    setModel('TeamStrength', 'playerWeeks', async ids => { asked.push(ids); return WEEKS })
    const res = await request(app).get('/api/player-strength?players=7,9,x')
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(asked, [[7, 9]])
    assert.match(res.headers['cache-control'], /no-store/)
    assert.deepStrictEqual(res.body, [
      { id: 7, data: [{ x: '2026-11-16', y: 1612, se: 41 }, { x: '2026-11-23', y: 1630, se: 40 }] },
      { id: 9, data: [{ x: '2026-11-23', y: 1480, se: 88 }] },
    ])
  }))
})

describe('the pages', () => {
  function stubPlayerPage() {
    const asked = []
    setModel('Player', 'getClubNameById', async () => 'Hyde')
    setModel('Player', 'getPlayerGameData', (id, done) => done(null, [
      { date: new Date(2026, 10, 25), partnerName: 'A', oppName1: 'B', oppName2: 'C', score: 21, vsScore: 15, gameType: 'FirstMens', before: 1500, after: 1510, adjustment: 10 },
    ]))
    setModel('TeamStrength', 'playerWeeks', async ids => {
      asked.push(ids)
      return [
        { player: 7, asOf: '2026-11-09', rating: 1590, se: 45 }, // before the 16th: left out
        { player: 7, asOf: '2026-11-16', rating: 1600, se: 43 }, // the week they came in with
        { player: 7, asOf: '2026-11-30', rating: 1631, se: 40 },
      ]
    })
    return asked
  }

  it('/playerStats: a superadmin sees the latest week and the dashed line', asUser(SUPERADMIN, async () => {
    stubPlayerPage()
    const res = await request(app).get('/playerStats/7/Dave-Lee')
    assert.strictEqual(res.status, 200)
    assert.match(res.text, /id="points-rating"[^]*1631<\/strong>\s*±40, week of 2026-11-30/)
    assert.match(res.text, /var points = \[\{"x":"2026-11-16","y":1600,"se":43\},\{"x":"2026-11-30","y":1631,"se":40\}\]/)
    assert.match(res.headers['cache-control'], /private, no-store/)
  }))

  it('/playerStats: the club\'s own member sees no rating and none is read', asUser(HYDE, async () => {
    const asked = stubPlayerPage()
    const res = await request(app).get('/playerStats/7/Dave-Lee')
    assert.strictEqual(res.status, 200)
    assert.doesNotMatch(res.text, /id="points-rating"|1631/)
    assert.match(res.text, /var points = \[\];/)
    assert.deepStrictEqual(asked, [])
  }))

  function stubStats() {
    const asked = []
    setModel('Player', 'newGetPlayerStats', (q, done) => done(null, [
      { playerId: 7, playername: 'Dave Lee', playergender: 'Male', teamName: 'Hyde A', clubName: 'Hyde', rating: 1510 },
    ]))
    setModel('TeamStrength', 'ratingsAt', async season => { asked.push(['ratingsAt', season]); return [{ player: 7, rating: 1631, se: 40, asOf: '2026-11-30' }] })
    setModel('TeamStrength', 'divisionBands', async () => { asked.push(['bands']); return [{ rank: 1, division: 'Division 1', gender: 'Male', players: 40, p10: 1550, median: 1700, p90: 1850 }] })
    return asked
  }

  it('/player-stats: a superadmin gets the column, the explainer and the bands', asUser(SUPERADMIN, async () => {
    const asked = stubStats()
    const res = await request(app).get('/player-stats')
    assert.strictEqual(res.status, 200)
    assert.match(res.text, /<th[^>]*>Points rating<\/th>/)
    assert.match(res.text, /title="±40, week of 2026-11-30">1631<\/td>/)
    assert.match(res.text, /About these ratings[^]*admin only[^]*<strong>1700<\/strong>/)
    assert.deepStrictEqual(asked, [['ratingsAt', null], ['bands']])
    assert.match(res.headers['cache-control'], /private, no-store/)
  }))

  it('/player-stats: an earlier season reads the last week before it ended', asUser(SUPERADMIN, async () => {
    const asked = stubStats()
    await request(app).get('/player-stats/season-20232024')
    assert.deepStrictEqual(asked[0], ['ratingsAt', '20232024'])
  }))

  it('/player-stats: a member gets the ELO explainer only, and no rating is read', asUser(HYDE, async () => {
    const asked = stubStats()
    const res = await request(app).get('/player-stats')
    assert.strictEqual(res.status, 200)
    assert.match(res.text, /About these ratings/)
    assert.doesNotMatch(res.text, /Points rating|1631/)
    assert.deepStrictEqual(asked, [])
  }))

  function stubChart() {
    setModel('Division', 'getAll', cb => cb(null, []))
    setModel('Club', 'getAll', cb => cb(null, []))
    setModel('Team', 'getAll', cb => cb(null, []))
  }

  it('/elo-chart: a superadmin can switch to the points rating', asUser(SUPERADMIN, async () => {
    stubChart()
    setModel('TeamStrength', 'divisionBands', async () => [])
    const res = await request(app).get('/elo-chart')
    assert.strictEqual(res.status, 200)
    assert.match(res.text, /id="rating-mode"/)
    assert.match(res.text, /var SHOW_STRENGTH = true;/)
  }))

  it('/elo-chart: a member cannot, and no rating is read', asUser(HYDE, async () => {
    stubChart()
    setModel('TeamStrength', 'divisionBands', async () => { throw new Error('must not be reached') })
    const res = await request(app).get('/elo-chart')
    assert.strictEqual(res.status, 200)
    assert.doesNotMatch(res.text, /id="rating-mode"|admin only/)
    assert.match(res.text, /var SHOW_STRENGTH = false;/)
  }))
})

describe('the explainer', () => {
  // Its figures are docs/team-strength.md's backtest (2026/27, the test season).
  it('quotes our backtest, not Stockport\'s', () => {
    const fs = require('node:fs')
    const text = fs.readFileSync(require.resolve('../../views/ratings-explainer.ejs'), 'utf8')
    assert.match(text, /79% of games against the ELO's 76%/)
    assert.doesNotMatch(text, /2018|Manchester|Premier/)
    assert.strictEqual(model.SETTINGS.halfLifeDays, 365, 'the explainer says a year-old game counts half')
  })
})
