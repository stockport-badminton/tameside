// Tameside scorecard extraction: Google Vision DOCUMENT_TEXT_DETECTION response
// -> structured match data. Pure (no I/O) so it's unit-testable against cached
// Vision responses (test/fixtures/vision-*.json) without spending API calls.
//
// How it works (validated against real cards — see scorecard-poc/README.md):
//  1. Normalise orientation: some photos are 90°/180° rotated. We detect the
//     upright rotation from printed-anchor geometry (the header labels
//     Events/Points/Games must span X not Y, title above the grid) and rotate
//     the TEXT-BLOCK COORDINATES by k*90° — no re-OCR, no pixel warping.
//  2. Anchors: the printed form labels (Events, Points, Games, the 9 event
//     labels, Played at:, Date:, Div:) locate every region RELATIVE to the
//     card, so modest skew/scale is handled implicitly.
//  3. Scores: Vision merges each Points row into one token ("1621" = 16 & 21,
//     sometimes with the Games digits fused on: "92102" = 9,21 + games 0,2).
//     splitScores() enumerates the possible splits and disambiguates with the
//     badminton scoring rules (utils/scorecardValidation).
//  4. Games-won and RESULT are DERIVED from the point pairs, not OCR'd.
//
// The 9 card rows map 1:1 onto the entry form's Game1..Game18 (see GAME_MAP).

const { isValidGameScore } = require('./scorecardValidation');
const { OcrFailure } = require('./ocrFailure');

const EVENT_NAMES = ['Open A', 'Ladies', 'Open B', 'Mixed A', 'Mixed B', 'Mixed C', 'Mixed D', 'Open C', 'Open D'];
// event index -> [first game number, second game number] in the entry form.
const GAME_MAP = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18]];

/* ------------------------------------------------------------------ *
 * Vision-response plumbing
 * ------------------------------------------------------------------ */

// textAnnotations[0] is the whole-page blob; [1..] are word tokens with boxes.
function rawTokens(resp) {
  return ((resp && resp.textAnnotations) || []).slice(1).map((w) => {
    const v = w.boundingPoly.vertices;
    const xs = v.map((p) => p.x || 0);
    const ys = v.map((p) => p.y || 0);
    return {
      t: w.description,
      x0: Math.min(...xs), x1: Math.max(...xs),
      y0: Math.min(...ys), y1: Math.max(...ys),
    };
  });
}

const withCentres = (toks) => toks.map((w) => ({ ...w, cx: (w.x0 + w.x1) / 2, cy: (w.y0 + w.y1) / 2 }));

// Rotate token boxes by k*90° clockwise within a WxH page.
function rotateTokens(toks, k, W, H) {
  if (k === 0) return toks;
  const map = (x, y) => (k === 1 ? [H - y, x] : k === 2 ? [W - x, H - y] : [y, W - x]);
  return toks.map((w) => {
    const p0 = map(w.x0, w.y0);
    const p1 = map(w.x1, w.y1);
    return {
      t: w.t,
      x0: Math.min(p0[0], p1[0]), x1: Math.max(p0[0], p1[0]),
      y0: Math.min(p0[1], p1[1]), y1: Math.max(p0[1], p1[1]),
    };
  });
}

// Uprightness score for a candidate rotation: header labels should run
// horizontally (Events left of Games, low y-variance) with the title on top.
function uprightScore(toks) {
  const find = (re) => {
    const m = toks.find((w) => re.test(w.t));
    return m ? { cx: (m.x0 + m.x1) / 2, cy: (m.y0 + m.y1) / 2 } : null;
  };
  const ev = find(/^Events$/i);
  const pt = find(/^Points$/i);
  const gm = find(/^Games$/i);
  const ti = find(/^Tameside$/i);
  if (!ev || !pt || !gm) return -Infinity;
  const ys = [ev.cy, pt.cy, gm.cy];
  const xs = [ev.cx, pt.cx, gm.cx];
  let score = (Math.max(...xs) - Math.min(...xs)) - (Math.max(...ys) - Math.min(...ys));
  if (ev.cx < gm.cx) score += 300;
  if (ti && ti.cy < ev.cy) score += 200;
  return score;
}

// Try all four rotations; return the upright token set (+ how far we rotated).
function normaliseOrientation(resp) {
  const page = resp.fullTextAnnotation && resp.fullTextAnnotation.pages && resp.fullTextAnnotation.pages[0];
  const W = page ? page.width : Math.max(...rawTokens(resp).map((w) => w.x1), 1);
  const H = page ? page.height : Math.max(...rawTokens(resp).map((w) => w.y1), 1);
  const base = rawTokens(resp);
  let best = { k: 0, score: -Infinity, toks: base };
  for (let k = 0; k < 4; k++) {
    const toks = rotateTokens(base, k, W, H);
    const score = uprightScore(toks);
    if (score > best.score) best = { k, score, toks };
  }
  return { tokens: withCentres(best.toks), rotationDegrees: best.k * 90 };
}

/* ------------------------------------------------------------------ *
 * Score parsing
 * ------------------------------------------------------------------ */

// Split a merged digit string into two 0-30 game scores, using the badminton
// rules to disambiguate ("121" -> 1-21, not 12-1). Handles the fused
// points+games case ("92102" = 9,21 + games 0,2) by preferring the longest
// valid prefix whose remainder looks like games-won digits (each 0-2).
function splitScores(str) {
  const s = String(str || '').replace(/\D/g, '');
  if (s.length < 2) return [null, null];

  const splitsOf = (digits) => {
    const out = [];
    for (let k = 1; k < digits.length; k++) {
      const a = digits.slice(0, k);
      const b = digits.slice(k);
      if (a.length > 2 || b.length > 2) continue;
      if (+a <= 30 && +b <= 30) out.push([+a, +b]);
    }
    return out;
  };
  const pick = (cands) =>
    cands.filter(([a, b]) => isValidGameScore(a, b))[0] ||
    cands.find(([a, b]) => a === 21 || b === 21) ||
    cands[0] || null;

  // Prefer a rule-valid split of the whole string.
  if (s.length <= 4) {
    const direct = splitsOf(s).filter(([a, b]) => isValidGameScore(a, b));
    if (direct.length) return direct[0];
  }

  // Fused points+games ("92102" = 9,21 + games 0,2 — or "2182" = 21,8 + a
  // leaked games digit): peel 1-2 trailing digits (games-won are each 0-2)
  // and take the longest prefix that forms a rule-valid game.
  for (let prefixLen = Math.min(4, s.length - 1); prefixLen >= 2; prefixLen--) {
    const remainder = s.slice(prefixLen);
    if (remainder.length > 2 || ![...remainder].every((d) => +d <= 2)) continue;
    const valid = splitsOf(s.slice(0, prefixLen)).filter(([a, b]) => isValidGameScore(a, b));
    if (valid.length) return valid[0];
  }
  // Two digits with no valid split is one score whose partner was not read — almost always
  // a lone "21", which split as 2-1. Over the 273-card corpus (Dec 2026) 239 games came from
  // such a line and none was right. Blank, so the captain types both. Placing the 21 on its side by position was
  // tried: right side 122 times, wrong side or not this game's score 43.
  if (s.length === 2) return [null, null];
  // No rule-valid interpretation: fall back to the least-bad direct split.
  return pick(splitsOf(s.slice(0, 4))) || [null, null];
}

/* ------------------------------------------------------------------ *
 * Extraction
 * ------------------------------------------------------------------ */

const findToken = (toks, re) => toks.find((w) => re.test(w.t));

// A score token's digits, or null if it isn't one. Vision often reads a handwritten 0 as a
// LETTER — Latin O, or as often Cyrillic О (U+041E), which no \d matches — and a token with
// no digit used to be dropped, leaving the line as just "21", which split as 2-1. Row 2369
// (2 Dec 2026) lost four 0-21 games that way. Only short tokens made wholly of digits and
// O-shapes are read like this, so a name poking into the column is not.
const ZERO_LIKE = /[OoОоΟοØø]/g;
function scoreDigits(t) {
  if (/^[0-9OoОоΟοØø]{1,5}$/.test(t)) return t.replace(ZERO_LIKE, '0');
  return /\d/.test(t) ? t.replace(/\D/g, '') : null;
}
const NOISE = /^[|.,:;'"“”‘’!_\-–—=~*()\[\]{}\/\\]+$/;

// Division is a handwritten "1" or "2" next to the printed "Div:". Vision
// often reads a handwritten 1 as | I l / ( ) and a 2 as z/Z — normalise the
// lookalikes and resolve a token to '1', '2', or null.
function divisionDigit(t) {
  const tail = String(t).replace(/^div[.:]*/i, '').trim(); // "Div:1" -> "1"
  if (/^1$/.test(tail) || /^[|Il/()\[\]!]$/.test(tail)) return '1';
  if (/^2$/.test(tail) || /^[zZ]$/.test(tail)) return '2';
  const m = /^[:.\s]*([12])[:.\s]*$/.exec(tail);
  return m ? m[1] : null;
}

// Words printed on every real card (old and current revision) and on none of the
// home-made sheets. Measured 3 Oct 2026 over 313 readable uploads: all four hand-drawn
// sheets have none of them; every printed card that failed the anchors (cropped, small in
// frame) still has some. Only consulted once the anchors have already failed, so a card
// that reads is never affected.
const PRINTED_WORDS = [/^played$/i, /^register$/i, /^captain/i, /^players$/i];

// Which failure to report when the card's layout can't be found. Naming a hand-drawn
// sheet matters for the same reason it did at Stockport: the generic message blames the
// photo, and a captain retakes a perfectly good one.
function notOurCard(toks, detail) {
  const printed = PRINTED_WORDS.some((re) => toks.some((w) => re.test(w.t)));
  return new OcrFailure(printed ? 'not-a-card' : 'hand-drawn', detail);
}

// Score lines, found over the whole Points column at once.
//
// Each event has two handwritten game lines, and the obvious reading — cut a band round
// each printed event label and take the two digit rows inside it — was the single biggest
// source of plausible WRONG scores. Measured Oct 2026 over 273 filed cards: handwriting
// sits about a quarter-row either side of its label, and on many cards the whole column is
// written up to 0.8 of a row high or low, so a band catches the event's second game plus
// the next event's first. 55% of the scores that were filled in wrong but looked valid
// were this.
//
// So: cluster the digit tokens into lines over the whole column, then fit the 18 lines to
// the 18 expected positions (label ± a quarter-row) with ONE vertical offset per card,
// choosing the offset and the assignment together. Lines that fit nowhere are dropped and
// positions with no line stay blank. On the corpus: games right 63% -> 74%, wrong-but-valid
// 906 -> 606, winner flipped 261 -> 132; 120 cards better, 9 worse. Not sensitive to these
// constants (swept ±50%).
//
// Needs all nine labels to know the row pitch; returns null otherwise and the caller falls
// back to per-label bands.
const LINE = {
  clusterTol: 0.28,  // tokens within this × pitch vertically are one written line
  halfRow: 0.25,     // a game line's expected distance above/below its label, × pitch
  window: 0.45,      // furthest a line may sit from its expected position, × pitch
  maxShift: 0.6,     // the per-card offset searched, ± × pitch
  shiftStep: 0.02,
  skipLine: 2,       // cost of a written line assigned to no game (stray digits)
  skipSlot: 1,       // cost of a game with no line (unplayed, or not read)
  shiftCost: 4,      // cost of the offset itself: prefer the printed positions
};

function alignScoreLines(toks, rowAnchors, resultAnchor, ptsLo, ptsHi) {
  if (rowAnchors.length !== 9) return null;
  const pitch = (rowAnchors[8].cy - rowAnchors[0].cy) / 8;
  if (!(pitch > 0)) return null;
  const areaTop = rowAnchors[0].cy - 0.85 * pitch;
  const areaBot = resultAnchor && resultAnchor.cy > rowAnchors[8].cy
    ? Math.min(resultAnchor.y0 - 2, rowAnchors[8].cy + 0.95 * pitch)
    : rowAnchors[8].cy + 0.85 * pitch;

  const tol = LINE.clusterTol * pitch;
  const digitToks = toks
    .filter((w) => scoreDigits(w.t) != null && w.x1 > ptsLo && w.x0 < ptsHi && w.cy > areaTop && w.cy < areaBot)
    .sort((a, b) => a.cy - b.cy);
  const clusters = [];
  for (const t of digitToks) {
    const c = clusters.find((r) => Math.abs(r.cy - t.cy) < tol);
    if (c) { c.toks.push(t); c.cy = c.toks.reduce((sum, x) => sum + x.cy, 0) / c.toks.length; } else clusters.push({ cy: t.cy, toks: [t] });
  }
  // Fewer than two digits is a games-won digit leaking left, not a score.
  const lines = clusters
    .map((c) => ({ cy: c.cy, digits: c.toks.sort((a, b) => a.cx - b.cx).map((t) => scoreDigits(t.t)).join('') }))
    .filter((l) => l.digits.length >= 2)
    .sort((a, b) => a.cy - b.cy);

  // For each offset, an order-preserving alignment of lines to the 18 positions (edit-
  // distance style), costed by squared distance in quarter-rows.
  const n = lines.length;
  let best = null;
  for (let d = -LINE.maxShift; d <= LINE.maxShift + 1e-9; d += LINE.shiftStep) {
    const expected = [];
    for (let k = 0; k < 18; k++) expected.push(rowAnchors[k >> 1].cy + ((k & 1) ? LINE.halfRow : -LINE.halfRow) * pitch + d * pitch);
    const cost = Array.from({ length: n + 1 }, () => new Array(19).fill(Infinity));
    const step = Array.from({ length: n + 1 }, () => new Array(19).fill(null));
    cost[0][0] = 0;
    for (let i = 0; i <= n; i++) {
      for (let k = 0; k <= 18; k++) {
        const c0 = cost[i][k];
        if (c0 === Infinity) continue;
        if (i < n && c0 + LINE.skipLine < cost[i + 1][k]) { cost[i + 1][k] = c0 + LINE.skipLine; step[i + 1][k] = 'line'; }
        if (k < 18 && c0 + LINE.skipSlot < cost[i][k + 1]) { cost[i][k + 1] = c0 + LINE.skipSlot; step[i][k + 1] = 'slot'; }
        if (i < n && k < 18) {
          const off = (lines[i].cy - expected[k]) / pitch;
          if (Math.abs(off) < LINE.window) {
            const c = c0 + (off / LINE.halfRow) ** 2;
            if (c < cost[i + 1][k + 1]) { cost[i + 1][k + 1] = c; step[i + 1][k + 1] = 'match'; }
          }
        }
      }
    }
    const total = cost[n][18] + LINE.shiftCost * d * d;
    if (!best || total < best.total) {
      const assign = new Array(18).fill(null);
      for (let i = n, k = 18; i > 0 || k > 0;) {
        const s = step[i][k];
        if (s === 'match') { assign[k - 1] = lines[i - 1].digits; i--; k--; } else if (s === 'line') i--; else k--;
      }
      best = { total, assign };
    }
  }
  return best.assign;
}

// The nine event rows, fitted from whichever printed labels were read (Stockport's HARD-54,
// in our card's terms). Events are assigned to rows in reading order, so one unread label
// used to shift every later event onto the wrong row, and a stray one did the same the
// other way. Measured Dec 2026 over 313 cached cards: 9 read other than nine labels (5, 7,
// 8 or 10) and scored 22 of 126 games right; fitted, 78, no other card changed.
//
// The rows are printed evenly spaced in a known order of types, so: try every pair of read
// labels as two rows of matching type, keep the grid that the most labels agree with (within
// a fifth of a row, type matching), drop labels that fit nowhere, and place a missing row
// by interpolating between the read rows either side (photos are tilted and in perspective;
// a single straight-line grid is only the fallback at the ends). A card that read all nine
// in order is returned untouched. Fewer than four agreeing labels: left as read.
const ROW_TYPES = ['M', 'L', 'M', 'X', 'X', 'X', 'X', 'M', 'M']; // Open/Men's, Ladies, Mixed
const ROW_TOL = 0.2;
const rowType = (t) => (/^ladies$/i.test(t) ? 'L' : /^mixed$/i.test(t) ? 'X' : 'M');

function fitEventRows(cands) {
  const types = cands.map((c) => rowType(c.t));
  if (cands.length === 9 && types.every((t, i) => t === ROW_TYPES[i])) return cands;
  if (cands.length < 2) return cands;

  let best = null;
  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      for (let ki = 0; ki < 9; ki++) {
        if (ROW_TYPES[ki] !== types[i]) continue;
        for (let kj = ki + 1; kj < 9; kj++) {
          if (ROW_TYPES[kj] !== types[j]) continue;
          const pitch = (cands[j].cy - cands[i].cy) / (kj - ki);
          if (!(pitch > 0)) continue;
          const y0 = cands[i].cy - ki * pitch;
          const slot = new Array(9).fill(null);
          cands.forEach((c, n) => {
            const k = Math.round((c.cy - y0) / pitch);
            if (k < 0 || k > 8 || ROW_TYPES[k] !== types[n]) return;
            const off = Math.abs(c.cy - (y0 + k * pitch)) / pitch;
            if (off <= ROW_TOL && (!slot[k] || off < slot[k].off)) slot[k] = { c, off };
          });
          const fits = slot.filter(Boolean);
          const err = fits.reduce((s, x) => s + x.off, 0);
          if (!best || fits.length > best.n || (fits.length === best.n && err < best.err)) {
            best = { n: fits.length, err, pitch, found: slot.map((s) => (s ? s.c : null)) };
          }
        }
      }
    }
  }
  if (!best || best.n < 4) return cands;

  const { found, pitch } = best;
  const read = found.map((f, k) => (f ? k : -1)).filter((k) => k >= 0);
  const h = found[read[0]].y1 - found[read[0]].y0;
  return found.map((f, k) => {
    if (f) return f;
    const lo = read.filter((x) => x < k).pop();
    const hi = read.find((x) => x > k);
    const cy = lo != null && hi != null
      ? found[lo].cy + ((found[hi].cy - found[lo].cy) * (k - lo)) / (hi - lo)
      : found[lo != null ? lo : hi].cy + (k - (lo != null ? lo : hi)) * pitch;
    const ref = found[lo != null ? lo : hi];
    return {
      t: { M: 'Open', L: 'Ladies', X: 'Mixed' }[ROW_TYPES[k]], placed: true,
      cx: ref.cx, cy, x0: ref.x0, x1: ref.x1, y0: cy - h / 2, y1: cy + h / 2,
    };
  });
}

function extractScorecard(resp) {
  const warnings = [];
  const { tokens: toks, rotationDegrees } = normaliseOrientation(resp);

  const A = {
    events: findToken(toks, /^Events$/i),
    // "Paints": Vision's reading of a small-in-frame card (row 1979), which otherwise read fine.
    points: findToken(toks, /^P[oa]ints$/i),
    games: findToken(toks, /^Games$/i),
    played: findToken(toks, /^Played$/i),
    date: findToken(toks, /^Date/i),
    div: findToken(toks, /^Div/i),
    home: null,
    away: null,
  };
  for (const [name, tok] of Object.entries({ events: A.events, points: A.points, games: A.games })) {
    if (!tok) throw notOurCard(toks, `Scorecard anchors missing: could not find "${name}" — is this a Tameside scorecard photo?`);
  }
  // "Home"/"Away" sub-headers under Players (between Events and Points, above the rows).
  const headerY = A.points.cy;
  A.home = toks.find((w) => /^Home$/i.test(w.t) && Math.abs(w.cy - headerY) < 60 && w.cx > A.events.x0 && w.cx < A.points.x0);
  A.away = toks.find((w) => /^Away$/i.test(w.t) && Math.abs(w.cy - headerY) < 60 && w.cx > A.events.x0 && w.cx < A.points.x0);

  const eventsRight = A.events.x1 + 30;
  const ptsLo = A.points.x0 - 45;
  const ptsHi = A.games.x0 - 18;

  // Row anchors: the 9 printed event labels down the Events column. Older
  // cards print "Open A-D", the current revision prints "Men's A-D" — accept
  // both (Vision emits "Men's" as a single token).
  const rowAnchors = fitEventRows(toks
    .filter((w) => /^(Open|Ladies|Mixed|Men'?s)$/i.test(w.t) && w.cx < eventsRight)
    .sort((a, b) => a.cy - b.cy));
  const placed = rowAnchors.filter((r) => r.placed).length;
  if (placed) warnings.push(`${placed} event-row label${placed > 1 ? 's' : ''} not read; placed where printed.`);
  if (rowAnchors.length !== 9) {
    warnings.push(`Expected 9 event-row anchors, found ${rowAnchors.length} — extraction may be incomplete.`);
  }
  if (rowAnchors.length < 2) throw notOurCard(toks, 'Could not locate the event rows on the scorecard.');

  /* ---- metadata ---- */
  const sameLine = (w, anchor, tol) => Math.abs(w.cy - anchor.cy) < tol;
  const byX = (a, b) => a.cx - b.cx;

  const gridTop = rowAnchors[0].cy - (rowAnchors[1].cy - rowAnchors[0].cy) / 2;

  let dateText = A.date
    ? toks.filter((w) => sameLine(w, A.date, 20) && w.cx > A.date.x1 && /^[\d/.\-:]+$/.test(w.t))
        .sort(byX).map((w) => w.t).join('').replace(/^[:.\-/]+/, '')
    : '';
  if (!/\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}/.test(dateText)) {
    // The handwritten date often floats well away from the printed "Date:"
    // label — fall back to any date-shaped token above the grid.
    const anyDate = toks.find((w) => w.cy < gridTop && /^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}$/.test(w.t));
    if (anyDate) dateText = anyDate.t;
  }
  const divisionText = A.div
    ? (toks.filter((w) => sameLine(w, A.div, 22) && w.x1 > A.div.x0 && w.cx < A.div.x1 + 200)
        .sort(byX).map((w) => divisionDigit(w.t)).find(Boolean) || '')
    : '';
  const playedAtText = A.played
    ? toks.filter((w) =>
        sameLine(w, A.played, 18) && w.cx > A.played.x1 &&
        !/^(at|Date)$/i.test(w.t) && !NOISE.test(w.t) &&
        !(A.date && sameLine(A.date, A.played, 25) && w.cx > A.date.x0 - 20))
        .sort(byX).map((w) => w.t).join(' ').trim()
    : '';

  // Team names: the handwritten "<home> v <away>" line between the printed
  // title and the grid. Handwriting slopes across the page (40px+ of baseline
  // drift on real cards) and the "Played at" handwriting can rise above its
  // printed label, so a fixed y-band is unreliable. Instead: seed on the "v"
  // and CHAIN-WALK outward token by token, following the sloped baseline —
  // each next token must sit within 28px of the previously accepted one.
  let homeTeamText = '';
  let awayTeamText = '';
  const headerCeiling = A.played ? A.played.y1 + 12 : gridTop - 30;
  const vTok = toks
    .filter((w) => /^v$/i.test(w.t) && w.cy < headerCeiling)
    .sort((a, b) => a.cy - b.cy).pop();
  const headerCands = toks.filter((w) =>
    w !== vTok && w.cy < headerCeiling && !NOISE.test(w.t) &&
    !/^\d/.test(w.t) && !/^(Div|v|Played|at|Date|Tameside|Badminton|League)$/i.test(w.t) &&
    (!A.div || w.cx < A.div.x0 - 10) &&
    // the venue is handwritten ON the "Played at" row: its vertical span
    // always overlaps the printed label's span, while team names end above
    // it (measured repeatedly at 1px of clearance — distance rules fail)
    !(A.played && w.y0 < A.played.y1 && w.y1 > A.played.y0));
  if (vTok) {
    const walk = (side, ordered) => {
      const out = [];
      let refY = vTok.cy;
      for (const w of ordered) {
        // 35px: big enough for sloped handwriting (a real card drifted 29px
        // between adjacent words), small enough to reject the next line down.
        if (Math.abs(w.cy - refY) < 35) { out.push(w); refY = w.cy; }
      }
      return out.sort(byX).map((w) => w.t).join(' ').trim();
    };
    homeTeamText = walk('home', headerCands.filter((w) => w.cx < vTok.cx).sort((a, b) => b.cx - a.cx));
    awayTeamText = walk('away', headerCands.filter((w) => w.cx > vTok.cx).sort((a, b) => a.cx - b.cx));
  }
  if (!homeTeamText || !awayTeamText) {
    // Vision often misses the tiny handwritten "v" entirely — fall back to
    // splitting the header-band tokens at the largest horizontal gap between
    // the two team names.
    const line = headerCands.slice().sort(byX);
    if (line.length >= 2) {
      let splitAt = -1;
      let widest = 60; // require a real gap, not word spacing
      for (let i = 0; i < line.length - 1; i++) {
        const gap = line[i + 1].x0 - line[i].x1;
        if (gap > widest) { widest = gap; splitAt = i; }
      }
      if (splitAt >= 0) {
        homeTeamText = line.slice(0, splitAt + 1).map((w) => w.t).join(' ').trim();
        awayTeamText = line.slice(splitAt + 1).map((w) => w.t).join(' ').trim();
      }
    }
  }

  /* ---- per-event rows ---- */
  const nameMid = A.home && A.away ? (A.home.cx + A.away.cx) / 2 : (eventsRight + ptsLo) / 2;

  // The last row's bottom extends to the printed RESULT line when we can find
  // it (handwriting in Open D often sits below the midpoint extrapolation).
  const resultAnchor = findToken(toks, /^RESULT/i);
  const lineDigits = alignScoreLines(toks, rowAnchors, resultAnchor, ptsLo, ptsHi);

  const events = rowAnchors.map((row, i) => {
    const top = i === 0 ? row.cy - (rowAnchors[1].cy - row.cy) / 2 : (rowAnchors[i - 1].cy + row.cy) / 2;
    const bot = i === rowAnchors.length - 1
      ? (resultAnchor && resultAnchor.cy > row.cy ? resultAnchor.y0 - 4 : row.cy + (row.cy - rowAnchors[i - 1].cy) / 2)
      : (row.cy + rowAnchors[i + 1].cy) / 2;
    const inBand = (w) => w.cy > top && w.cy < bot;

    // Points: digit tokens overlapping the points block (overlap, not centre —
    // a fused points+games blob like "92102" straddles the column boundary),
    // clustered into (up to) 2 game rows by y, each row's digits concatenated
    // then split into H-A. Rows with fewer than 2 digits are dropped: they're
    // games-won digits that leaked left into the points band, and would
    // otherwise consume one of the two game slots.
    //
    // Only when the card's nine labels weren't all found — otherwise alignScoreLines has
    // already placed every line, and better.
    let digits;
    if (lineDigits) {
      digits = [lineDigits[2 * i], lineDigits[2 * i + 1]];
    } else {
      const pointToks = toks.filter((w) => scoreDigits(w.t) != null && w.x1 > ptsLo && w.x0 < ptsHi && inBand(w)).sort((a, b) => a.cy - b.cy);
      const yRows = [];
      for (const t of pointToks) {
        const g = yRows.find((r) => Math.abs(r.cy - t.cy) < 24);
        if (g) { g.toks.push(t); g.cy = (g.cy + t.cy) / 2; } else yRows.push({ cy: t.cy, toks: [t] });
      }
      digits = yRows
        .map((r) => r.toks.sort(byX).map((t) => scoreDigits(t.t)).join(''))
        .filter((d) => d.length >= 2)
        .slice(0, 2);
      while (digits.length < 2) digits.push(null);
    }
    const gameScores = digits.map((d) => (d ? splitScores(d) : [null, null]));

    const gamesWon = [0, 0];
    let complete = 0;
    for (const [h, a] of gameScores) {
      if (h != null && a != null) { gamesWon[h > a ? 0 : 1]++; complete++; }
    }
    if (complete < 2) warnings.push(`${EVENT_NAMES[i] || 'row ' + i}: only ${complete}/2 game scores read.`);

    // Player-name tokens split into home/away by the Home/Away column centres.
    const nameToks = toks.filter((w) => !/\d/.test(w.t) && !NOISE.test(w.t) && w.cx > eventsRight && w.cx < ptsLo && inBand(w));
    const sortNames = (a, b) => a.cy - b.cy || a.cx - b.cx;
    const joinNames = (arr) => arr.sort(sortNames).map((w) => w.t).join(' ').trim();

    return {
      event: EVENT_NAMES[i] || `row ${i}`,
      games: GAME_MAP[i] || null,
      home: { playersRaw: joinNames(nameToks.filter((w) => w.cx < nameMid)), g1: gameScores[0][0], g2: gameScores[1][0] },
      away: { playersRaw: joinNames(nameToks.filter((w) => w.cx >= nameMid)), g1: gameScores[0][1], g2: gameScores[1][1] },
      gamesWon: { home: gamesWon[0], away: gamesWon[1] },
    };
  });

  const result = events.reduce(
    (acc, e) => ({ home: acc.home + e.gamesWon.home, away: acc.away + e.gamesWon.away }),
    { home: 0, away: 0 }
  );

  // Flat Game1..Game18 map for the entry-form handoff.
  const games = {};
  events.forEach((e, i) => {
    const [g1, g2] = GAME_MAP[i] || [];
    if (g1) { games[`Game${g1}homeScore`] = e.home.g1; games[`Game${g1}awayScore`] = e.away.g1; }
    if (g2) { games[`Game${g2}homeScore`] = e.home.g2; games[`Game${g2}awayScore`] = e.away.g2; }
  });
  // The printed card, found, with not one score on it: the blank template (row 1891 is
  // one). Reporting it as a successful read would leave a captain wondering why nothing
  // filled in. No card that read in the Oct 2026 scan read zero cells, so a real card
  // whose scores were all unreadable is not expected to land here — but the message
  // allows for it.
  if (Object.values(games).every((v) => v == null)) {
    throw new OcrFailure('blank-card', 'Card layout found but no score cells read.');
  }

  return {
    rotationDegrees,
    meta: { date: dateText, division: divisionText, playedAt: playedAtText, homeTeam: homeTeamText, awayTeam: awayTeamText },
    result,
    events,
    games,
    warnings,
  };
}

// Parse a handwritten card date ("9/9/24", "17-12-2024", "21.4.26") into
// yyyy-mm-dd for an <input type="date">. UK order (d/m/y); 2-digit year -> 20xx.
// Returns null when it doesn't look like a date.
function parseCardDate(text) {
  const m = /(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/.exec(String(text || ''));
  if (!m) return null;
  const d = +m[1];
  const mo = +m[2];
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// The card's date, as of `now` (ms). Day and month are what a captain writes carefully and
// Vision reads well; the YEAR is the part that goes wrong ("29" for 24, "25" for 26, "277").
// A card is filed on or after match day — sometimes weeks late, occasionally a few days
// early — so take the written day and month and choose the year that puts them between
// 200 days ago and 14 days ahead. A written year that agrees is preferred; one that
// disagrees is overruled rather than trusted; no year at all ("27/10") is fine. Nothing in
// the window -> null, and the caller falls back to the fixture's date.
//
// Replaces parseCardDate + a 60-days-ahead / 450-days-back window, which threw away every
// misread year. Measured Oct 2026 over 271 dated cards: right 178 -> 193, null 84 -> 68.
const CARD_DATE_BACK_DAYS = 200;
const CARD_DATE_AHEAD_DAYS = 14;

function cardDateNear(text, now) {
  const iso = (y, mo, d) => `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const re = /(?<!\d)(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](\d{2,4}))?(?!\d)/g;
  const found = [];
  let m;
  while ((m = re.exec(String(text || '')))) {
    const d = +m[1];
    const mo = +m[2];
    if (d < 1 || d > 31 || mo < 1 || mo > 12) continue;
    const thisYear = new Date(now).getUTCFullYear();
    let best = null;
    for (const y of [thisYear - 1, thisYear, thisYear + 1]) {
      const t = Date.parse(iso(y, mo, d));
      // Date.parse accepts 31 Feb and rolls it over; reject anything that isn't itself.
      if (isNaN(t) || new Date(t).getUTCDate() !== d) continue;
      const days = (t - now) / 86400e3;
      if (days > CARD_DATE_AHEAD_DAYS || days < -CARD_DATE_BACK_DAYS) continue;
      if (!best || Math.abs(days) < Math.abs(best.days)) best = { y, days };
    }
    if (!best) continue;
    const written = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : m[3].length === 4 ? +m[3] : null) : null;
    found.push({ value: iso(best.y, mo, d), rank: written === best.y ? 0 : written == null ? 1 : 2 });
  }
  found.sort((a, b) => a.rank - b.rank);
  return found.length ? found[0].value : null;
}

// The date for the form: what the card says when it is plausible, else the matched
// fixture's. Ported from Stockport (league-site 1796ff6, Nov 2026), where two cards were
// filed as 2016 off a misread date box and nobody noticed. cardDateNear already stops a
// year that far out here, but a misread day or month still lands anywhere in its window.
//
// With a fixture, a written date has to fall between CARD_DATE_EARLY_DAYS before the
// listed date (played early) and today (rearranged and not yet entered); otherwise the
// fixture's own date wins. Without one, anything up to today stands. Never the future.
// All three are YYYY-MM-DD London days, so they compare as strings.
const CARD_DATE_EARLY_DAYS = 14;

function chooseCardDate(written, fixtureDay, today) {
  if (written && written > today) written = null;
  if (!fixtureDay) return written || null;
  const [y, m, d] = fixtureDay.split('-').map(Number);
  const earliest = new Date(Date.UTC(y, m - 1, d - CARD_DATE_EARLY_DAYS)).toISOString().slice(0, 10);
  return written && written >= earliest ? written : fixtureDay;
}

module.exports = { extractScorecard, splitScores, normaliseOrientation, divisionDigit, parseCardDate, cardDateNear, chooseCardDate, EVENT_NAMES, GAME_MAP };
