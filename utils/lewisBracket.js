// The Lewis Shield bracket against the fixture list. Pure: no database.
//
// The draw (`lewis` table) and the fixtures are separate records. The fixture generator
// flags (`fixture.lewis_round`) every pairing a round could produce, because a slot fed by
// an unplayed match could hold either team: the QF slot "winner of 3 v winner of 4" has
// six flagged fixtures before round 1 starts. Each flagged fixture is also one leg of a
// real league meeting between two teams in the same division, so a fixture the bracket
// rules out is still a league match; it just stops being the cup tie.
//
// A fixture is matched to a slot by its UNORDERED pair of teams: the generator chose the
// fixture's home side, not the draw, so a prelim winner is often at home.

// Team id standing for "not decided yet" in the `lewis` table.
const PLACEHOLDER = 52

// Rounds the fixture table knows about. The semi-finals and final have no fixture rows.
const ROUND_LABELS = { 1: 'Preliminary round', 2: 'Round 1', 3: 'Quarter-final', 4: 'Semi-final', 5: 'Final' }

// Bracket topology: where does the winner of `drawPos` go?
// Layout (standard 16-slot single elim, P = prelimCount):
//   prelims 1..P | R1 P+1..P+8 | QF P+9..P+12 | SF P+13..P+14 | Final P+15
// Prelims feed R1 via the season's j-values (lewisPrelims): a prelim at drawPos
// p (i = p-1) fills R1 drawPos floor(j/2)+P+1, home slot if j even else away
// (mirrors fixtureGenModel.getLewisConstraints). Returns {targetDrawPos, side}
// or null (final / no parent / off-bracket, e.g. a 3rd-place slot).
function advanceTarget(drawPos, prelimCount, jValues) {
  drawPos = Number(drawPos)
  prelimCount = Number(prelimCount) || 0
  jValues = jValues || []
  if (drawPos <= prelimCount) {
    const j = jValues[drawPos - 1]
    if (j === undefined) return null
    return { targetDrawPos: Math.floor(j / 2) + prelimCount + 1, side: (j % 2 === 0) ? 'home' : 'away' }
  }
  // Main draw: fixed sizes 8/4/2/1 regardless of prelimCount.
  const rounds = [
    { start: prelimCount + 1, size: 8 }, // R1
    { start: prelimCount + 9, size: 4 }, // QF
    { start: prelimCount + 13, size: 2 }, // SF
    { start: prelimCount + 15, size: 1 }, // Final
  ]
  for (let r = 0; r < rounds.length; r++) {
    const { start, size } = rounds[r]
    const end = start + size - 1
    if (drawPos >= start && drawPos <= end) {
      if (r === rounds.length - 1) return null // final: the winner is champion
      const idx = drawPos - start
      return { targetDrawPos: (end + 1) + Math.floor(idx / 2), side: (idx % 2 === 0) ? 'home' : 'away' }
    }
  }
  return null
}

/** The round of a draw position, numbered as `fixture.lewis_round`: 1 prelim, 2 R1, 3 QF, 4 SF, 5 final. */
function roundOf(drawPos, prelimCount) {
  const d = Number(drawPos)
  const P = Number(prelimCount) || 0
  if (d <= P) return 1
  if (d <= P + 8) return 2
  if (d <= P + 12) return 3
  if (d <= P + 14) return 4
  return 5
}

const known = id => id != null && Number(id) !== PLACEHOLDER

// The winner of a bracket row, if it has been played.
function winnerOf(row) {
  if (known(row.winningTeam)) return Number(row.winningTeam)
  if (row.homeScore != null && row.awayScore != null && Number(row.homeScore) !== Number(row.awayScore)) {
    return Number(Number(row.homeScore) > Number(row.awayScore) ? row.homeTeam : row.awayTeam)
  }
  return null
}

/**
 * Every slot of the draw, with who could still be on each side and which fixtures could
 * be its tie.
 *
 *   bracket  rows of `lewis`: drawPos, homeTeam, awayTeam, homeScore, awayScore, winningTeam
 *   fixtures this season's Lewis fixtures: { id, homeTeam, awayTeam, round, ... }; any
 *            other fields are passed through on the candidates
 *
 * Returns { slots: Map(drawPos -> slot), possible: Set(fixture id) }, where a slot is
 *   { drawPos, round, home: [team ids], away: [team ids], decided, played, candidates }
 * `decided` means one known team on each side; `candidates` are sorted by date.
 */
function analyse({ bracket, prelimCount, jValues, fixtures }) {
  const rows = new Map(bracket.map(r => [Number(r.drawPos), r]))

  // drawPos -> { home: feeder drawPos, away: feeder drawPos }
  const feeders = new Map()
  for (const d of rows.keys()) {
    const t = advanceTarget(d, prelimCount, jValues)
    if (!t || !rows.has(t.targetDrawPos)) continue
    if (!feeders.has(t.targetDrawPos)) feeders.set(t.targetDrawPos, {})
    feeders.get(t.targetDrawPos)[t.side] = d
  }

  const memo = new Map()
  // Teams that could come out of slot d.
  function couldWin(d) {
    if (memo.has(d)) return memo.get(d)
    memo.set(d, new Set()) // cycle guard; the topology has none, but a bad j-value list might
    const row = rows.get(d)
    const w = winnerOf(row)
    const out = w != null ? new Set([w]) : new Set([...side(d, 'home'), ...side(d, 'away')])
    memo.set(d, out)
    return out
  }
  // Teams that could be on one side of slot d.
  function side(d, which) {
    const row = rows.get(d)
    const team = which === 'home' ? row.homeTeam : row.awayTeam
    if (known(team)) return new Set([Number(team)])
    const f = feeders.get(d) && feeders.get(d)[which]
    return f != null ? couldWin(f) : new Set()
  }

  const byDate = (a, b) => (new Date(a.date) - new Date(b.date)) || (Number(a.id) - Number(b.id))
  const slots = new Map()
  const possible = new Set()
  for (const d of [...rows.keys()].sort((a, b) => a - b)) {
    const round = roundOf(d, prelimCount)
    const home = side(d, 'home')
    const away = side(d, 'away')
    const candidates = fixtures.filter(f => {
      if (Number(f.round) !== round) return false
      const h = Number(f.homeTeam)
      const a = Number(f.awayTeam)
      return (home.has(h) && away.has(a)) || (home.has(a) && away.has(h))
    }).sort(byDate)
    candidates.forEach(f => possible.add(Number(f.id)))
    slots.set(d, {
      drawPos: d,
      round,
      home: [...home],
      away: [...away],
      decided: home.size === 1 && away.size === 1,
      played: winnerOf(rows.get(d)) != null,
      candidates,
    })
  }
  return { slots, possible }
}

/**
 * How to label each flagged fixture in a list: Map(fixture id -> { kind, round }).
 *   tie       the draw has decided this slot and this is its only fixture
 *   possible  a tie only if an earlier result goes a certain way (or one of two legs)
 * A flagged fixture the draw has ruled out, or a slot already played, gets nothing:
 * it is a plain league match.
 */
function fixtureLabels({ bracket, prelimCount, jValues, fixtures }) {
  const { slots } = analyse({ bracket, prelimCount, jValues, fixtures })
  const out = new Map()
  for (const slot of slots.values()) {
    if (slot.played) continue
    const kind = slot.decided && slot.candidates.length === 1 ? 'tie' : 'possible'
    for (const f of slot.candidates) {
      const id = Number(f.id)
      if (out.has(id) && out.get(id).kind === 'tie') continue
      out.set(id, { kind, round: ROUND_LABELS[slot.round] || 'Lewis Shield' })
    }
  }
  return out
}

module.exports = { PLACEHOLDER, ROUND_LABELS, advanceTarget, roundOf, winnerOf, analyse, fixtureLabels }
