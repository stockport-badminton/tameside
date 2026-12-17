// The weekly snapshots' arithmetic (utils/teamStrength.js, Stockport 88de0ee): which Mondays
// get one, what a fixture on a Monday counts towards, and who is in one.
// Local-time constructors throughout, as the module works in the process's local frame.
const { describe, it } = require('node:test')
const assert = require('node:assert')

const model = require('../utils/teamStrength')

const at = (y, m, d, h = 0) => new Date(y, m - 1, d, h).getTime()

describe('Mondays', () => {
  it('mondayOf is local midnight on the Monday on or before', () => {
    assert.strictEqual(model.isoDay(model.mondayOf(at(2026, 11, 25, 20))), '2026-11-23') // a Wednesday
    assert.strictEqual(model.isoDay(model.mondayOf(at(2026, 11, 23, 0))), '2026-11-23') // the Monday itself
    assert.strictEqual(model.isoDay(model.mondayOf(at(2026, 11, 29, 23))), '2026-11-23') // the Sunday
  })

  it('nextMonday steps a calendar week across a clock change', () => {
    // 25 Oct 2026 is the UK clock change; the week after is 169 hours in London.
    assert.strictEqual(model.isoDay(model.nextMonday(at(2026, 10, 19))), '2026-10-26')
    assert.strictEqual(model.isoDay(model.nextMonday(at(2027, 3, 22))), '2027-03-29')
  })

  it('isoDay and dayMs round-trip', () => {
    assert.strictEqual(model.isoDay(model.dayMs('2025-01-06')), '2025-01-06')
  })
})

describe('snapshotMondays', () => {
  it('only Mondays with a game in the week before; none over a summer', () => {
    const times = [at(2026, 5, 6), at(2026, 9, 9), at(2026, 9, 16)]
    const got = model.snapshotMondays(times, at(2026, 5, 1), at(2026, 9, 30)).map(model.isoDay)
    assert.deepStrictEqual(got, ['2026-05-11', '2026-09-14', '2026-09-21'])
  })

  it('a fixture on a Monday counts towards the NEXT Monday', () => {
    const got = model.snapshotMondays([at(2026, 11, 23)], at(2026, 11, 16), at(2026, 12, 7)).map(model.isoDay)
    assert.deepStrictEqual(got, ['2026-11-30'])
  })

  it('stops at `to`', () => {
    const got = model.snapshotMondays([at(2026, 11, 25)], at(2026, 11, 1), at(2026, 11, 29)).map(model.isoDay)
    assert.deepStrictEqual(got, [])
  })
})

describe('snapshotRows', () => {
  const game = (t, [h1, h2, a1, a2], hs = 21, as = 15) => ({ t, mixed: false, h1, h2, a1, a2, hs, as, divs: [1, 1, 1, 1] })
  it('everyone with a game in the year before, on the display scale', () => {
    const monday = at(2026, 11, 30)
    const games = [
      game(at(2025, 9, 1), [1, 2, 3, 4]), // over a year before: 1-4 fitted but not listed
      game(at(2026, 11, 25), [5, 6, 7, 8]),
      game(at(2026, 11, 25), [5, 6, 7, 8], 21, 18),
    ]
    const { fit, games: seen } = model.fitAt({ games, genderOf: () => 'Male' }, monday)
    const rows = model.snapshotRows(fit, seen, monday)
    assert.deepStrictEqual(rows.map(r => r.player), [5, 6, 7, 8])
    assert.ok(rows[0].rating > rows[2].rating, 'the winners rate higher')
    for (const r of rows) {
      assert.ok(Number.isInteger(r.rating) && Number.isInteger(r.se) && r.se > 0, JSON.stringify(r))
    }
  })
})
