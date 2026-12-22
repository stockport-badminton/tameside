'use strict';

// The layers a division's social card is built from: background, player, panel, letter.
//
// Ported from Stockport's `utils/socialCard.js` (league-site HARD-37) for BL-03. Until this,
// each division's artwork was one flattened PNG (`static/images/bg/social-Division-1.png`)
// with three decisions welded into its pixels: the player's position, the division numeral,
// and a fade to near-white across the bottom third so that dark text could sit there. That
// fixed the composition, which is why the 9:16 story had to inset the 4:5 picture over a
// blurred copy of itself: nothing in it could move.
//
// Now the background, the player and the numeral are separate, and each card places them.
// **Our `.xcf` sources were no help** (each holds the numeral and one flattened layer), so
// unlike Stockport's, where two backgrounds were recovered, ours are all generated and the
// players were cut out of the original photographs again. How: `tools/artwork/README.md`.
//
// **The order of the layers is the design**: background, then the player, then a
// translucent DARK panel, then white text. The panel darkens the player's legs rather than
// hiding them, which is what the 2024 fade did. The old cards wrote dark text onto that
// fade; on a clean background the same layout renders, passes every test, and cannot be
// read. That is Stockport's lesson and the reason the result card was redesigned with this.

const fs = require('fs').promises;
const sharp = require('sharp');
const card = require('./cardRender');

const CLEAN_DIR = './static/images/bg/divisions';
const SUBJECT_DIR = './static/images/bg/divisions/subjects';
const LEGACY_DIR = './static/images/bg';
const PLAIN_BACKGROUND = './static/images/bg/social.png';

// Dark at 0.80, as the fixtures card already was. A white panel has to be near-opaque to be
// legible, and then the artwork may as well not be there (Stockport tried 0.93, 0.97, 1.0).
// Do not answer a legibility complaint by making this lighter.
const PANEL_FILL = '#0d0d0f';
const PANEL_OPACITY = 0.80;

function panel({ x, y, width, height, radius = 10 }) {
  return card.rect(x, y, width, height, { fill: PANEL_FILL, opacity: PANEL_OPACITY, rx: radius });
}

/**
 * The numeral that stood for the division in the 2024 artwork. Null for anything that is
 * not "Division <n>", so a card for something unexpected draws no marker rather than a
 * guessed one.
 */
function divisionLetter(divisionName) {
  const name = String(divisionName || '').trim();
  if (/^premier$/i.test(name)) return 'P';
  const m = name.match(/^division\s+(\d+)$/i);
  return m ? m[1] : null;
}

// An SVG `y` is the BASELINE. A caller thinking "distance from the top of the card" loses
// the cap height off the top of the frame, which shipped on Stockport for one render. So
// callers give `top` and the baseline is derived.
const CAP_HEIGHT = 0.72;

/**
 * The big numeral, top-left, as the 2024 artwork had it. DARK and translucent, as
 * Stockport's: white at 0.55 all but vanished on Division 2's pastels, and dark reads as a
 * watermark on both palettes.
 */
function glyph(letter, { x = 64, top = 40, size = 260, fill = '#0d0d0f', opacity = 0.42 } = {}) {
  if (!letter) return '';
  return card.text(letter, { x, y: Math.round(top + size * CAP_HEIGHT), size,
                             family: card.HEAD, weight: 'bold', fill, opacity });
}

const slug = name => String(name).trim().replace(/\s+/g, '-');

// Division names reach here from URLs. Anything but letters, digits and spaces never
// touches the filesystem (TAMESIDE-NODE-8 was a 500 from exactly that).
const SAFE_NAME = /^[A-Za-z0-9 ]+$/;

async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

/**
 * Which artwork a division's card is drawn on: `{ file, clean }`, or null when there is
 * none at all.
 *
 * The clean background first; then the 2024 flattened artwork, still there for any division
 * without a clean version (and still drawn the old way, see `clean`); then null. The plain
 * grey background is the CALLER's decision, because the result card wants a 404 for an
 * unknown division where the fixtures card wants a duller picture.
 *
 * Tested on the PATH CHOSEN, never the bytes: the division name is printed on the card, so
 * two divisions differ in bytes whether or not their backgrounds do.
 */
async function backgroundFor(divisionName) {
  if (!SAFE_NAME.test(String(divisionName))) return null;
  const clean = `${CLEAN_DIR}/${slug(divisionName)}.png`;
  if (await exists(clean)) return { file: clean, clean: true };
  const legacy = `${LEGACY_DIR}/social-${slug(divisionName)}.png`;
  if (await exists(legacy)) return { file: legacy, clean: false };
  return null;
}

/**
 * The player: the polymerised cut-out, or null. This is the layer the whole exercise is
 * FOR, and the one Stockport's first pass forgot to put back. The files are abstracted so
 * the people in them are not identifiable; that is the point, not a style. See
 * `tools/artwork/README.md` before regenerating one.
 */
async function subjectFor(divisionName) {
  if (!SAFE_NAME.test(String(divisionName))) return null;
  const file = `${SUBJECT_DIR}/${slug(divisionName)}.png`;
  return (await exists(file)) ? file : null;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Resized subjects, cached like the backgrounds: the weekly video draws a card per result
// inside a 60-second request. Holds the promise, evicted on failure.
const subjects = new Map();

/**
 * A sharp composite entry for the player, scaled and placed, in fractions of the card so the
 * same numbers work at 1080x1350 and 1080x1920.
 *
 * `bottom` anchors the FEET, not the middle, because a player stands on something. A wide
 * subject (Division 1 is a PAIR of players) is sized by width by `fit: inside`, comes out
 * short, and would sink behind the panel; so a subject that misses its target height is
 * lifted by most of the shortfall. Stockport's numbers, and their reasoning.
 */
async function subjectLayer(file, { W, H, height = 0.70, x = 0.60, bottom = 0.79, maxWidth = 1.0 }) {
  const key = `${file}@${W}x${H}:${height}:${x}:${bottom}:${maxWidth}`;
  if (!subjects.has(key)) {
    const pending = (async () => {
      const targetH = Math.round(H * height);
      const { data, info } = await sharp(file)
        .resize({ height: targetH, width: Math.round(W * maxWidth), fit: 'inside' })
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const lift = Math.round(Math.max(0, targetH - info.height) * 0.55);
      return {
        input: data,
        raw: { width: info.width, height: info.height, channels: info.channels },
        left: clamp(Math.round(x * W - info.width / 2), 0, Math.max(0, W - info.width)),
        top: clamp(Math.round(bottom * H - info.height) - lift, 0, Math.max(0, H - info.height)),
      };
    })();
    pending.catch(() => { if (subjects.get(key) === pending) subjects.delete(key); });
    subjects.set(key, pending);
  }
  return subjects.get(key);
}

function resetSubjectCache() { subjects.clear(); }

module.exports = {
  CLEAN_DIR, SUBJECT_DIR, LEGACY_DIR, PLAIN_BACKGROUND, PANEL_FILL, PANEL_OPACITY,
  panel, divisionLetter, glyph, backgroundFor, subjectFor, subjectLayer, resetSubjectCache,
};
