// BL-03: the social cards are built from layers (background, player, panel, numeral) rather
// than one flattened PNG per division. Ported from Stockport's HARD-37.
const { describe, it, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const sharp = require('sharp');

const socialCard = require('../utils/socialCard');
const card = require('../utils/cardRender');
const social = require('../controllers/social_controller');

afterEach(() => mock.restoreAll());

const RESULT = { homeTeam: 'Manchester Edgeley B', awayTeam: 'Hyde A', homeScore: 13, awayScore: 5,
                 division: 'Division 1' };

describe('which artwork a division gets', () => {
  // Asserted on the PATH, never the bytes: the division name is printed on the card, so two
  // divisions differ in bytes whether or not their backgrounds do.
  it('prefers the clean background, and its player', async () => {
    for (const d of ['Division 1', 'Division 2']) {
      const slug = d.replace(' ', '-');
      assert.deepStrictEqual(await socialCard.backgroundFor(d),
        { file: `./static/images/bg/divisions/${slug}.png`, clean: true });
      assert.strictEqual(await socialCard.subjectFor(d),
        `./static/images/bg/divisions/subjects/${slug}.png`);
    }
  });

  it('answers null for an unknown or path-like division, never touching the filesystem', async () => {
    for (const d of ['Division 9', 'D', '../social', 'Division%201', null]) {
      assert.strictEqual(await socialCard.backgroundFor(d), null, String(d));
      assert.strictEqual(await socialCard.subjectFor(d), null, String(d));
    }
  });

  it('the fixtures card falls back to the plain background rather than failing', async () => {
    let args;
    mock.method(card, 'render', async (a) => { args = a; return Buffer.alloc(0); });
    await social.buildFixturesCard('Division 9',
      [{ dayLabel: 'Mon 12 Jan', homeTeam: 'GHAP B', awayTeam: 'Syddal Park A' }]);
    assert.strictEqual(args.file, socialCard.PLAIN_BACKGROUND);
    assert.deepStrictEqual(args.layers, []);
  });
});

describe('the layers', () => {
  // Stockport's first pass shipped the background, panel and text and NO player: every test
  // passed and the card was a coloured mesh with a box on it.
  for (const layout of ['feed', 'story']) {
    it(`the ${layout} result card composites the player, under the text`, async () => {
      let args;
      mock.method(card, 'render', async (a) => { args = a; return Buffer.alloc(0); });
      await social.buildResultCard(RESULT, 'jpeg', { layout });
      assert.strictEqual(args.layers.length, 1);
      const p = args.layers[0];
      assert.ok(p.raw.width <= 1080 && p.left >= 0 && p.left + p.raw.width <= 1080, 'inside the frame');
      assert.ok(p.top >= 0 && p.top + p.raw.height <= args.height, 'inside the frame');
    });
  }

  it('the fixtures card composites the player too', async () => {
    let args;
    mock.method(card, 'render', async (a) => { args = a; return Buffer.alloc(0); });
    await social.buildFixturesCard('Division 2',
      [{ dayLabel: 'Mon 12 Jan', homeTeam: 'GHAP B', awayTeam: 'Syddal Park A' }]);
    assert.strictEqual(args.file, './static/images/bg/divisions/Division-2.png');
    assert.strictEqual(args.layers.length, 1);
  });

  it('draws the numeral for "Division <n>" only', () => {
    assert.strictEqual(socialCard.divisionLetter('Division 1'), '1');
    assert.strictEqual(socialCard.divisionLetter('Lewis Shield'), null);
    assert.strictEqual(socialCard.glyph(null), '');
    // `top` is the top of the glyph; the SVG baseline sits a cap height below it.
    assert.match(socialCard.glyph('2', { top: 40, size: 100 }), /y="112"/);
  });
});

describe('legibility', () => {
  // The old card wrote DARK text where the 2024 artwork faded to white. On a clean background
  // that renders, passes every other test, and cannot be read. This measures the contrast of
  // the white text's surroundings off the rendered pixels.
  //
  // `.toBuffer()` before `.stats()`: sharp computes stats from the INPUT and ignores the
  // pipeline, so `extract(...).stats()` silently returns whole-image figures (Stockport).
  const lum = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const contrastWithWhite = ({ r, g, b }) => 1.05 / (0.2126 * lum(r) + 0.7152 * lum(g) + 0.0722 * lum(b) + 0.05);

  for (const division of ['Division 1', 'Division 2']) {
    it(`white text has at least 4.5:1 behind it on ${division}`, async () => {
      let args;
      const real = card.render;
      mock.method(card, 'render', async (a) => { args = a; return real(a); });
      const jpeg = await social.buildResultCard({ ...RESULT, division }, 'jpeg');
      const top = Number(args.body.match(/<rect x="40" y="(\d+)"/)[1]);
      // A band through the score line, left of the digits: panel over artwork, no glyphs.
      const band = await sharp(jpeg).extract({ left: 60, top: top + 40, width: 200, height: 300 }).toBuffer();
      const { channels } = await sharp(band).stats();
      const mean = { r: channels[0].mean, g: channels[1].mean, b: channels[2].mean };
      assert.ok(contrastWithWhite(mean) >= 4.5, `contrast ${contrastWithWhite(mean).toFixed(2)}`);
    });
  }
});
