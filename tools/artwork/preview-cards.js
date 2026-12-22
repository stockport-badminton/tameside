#!/usr/bin/env node
'use strict';

/**
 * preview-cards.js — draw candidate artwork with the REAL text on it, as a contact sheet.
 *
 * A background is chosen by looking at it under the panel and the type, not on its own:
 * that is where a clash shows (a bright patch behind white text, a player's head under the
 * numeral). Each candidate gets the result card (feed and story) with the league's longest
 * team names, and the fixtures card for a quiet week and a busy one.
 *
 * **Run it inside the container**, or every card is in the wrong typeface (CLAUDE.md,
 * Social Image Generation). `tools/` is not in the image, so mount it:
 *
 *   docker build --platform linux/amd64 -t tbl-cards .
 *   docker run --rm --platform linux/amd64 \
 *     -v "$PWD/tools/artwork:/usr/src/app/tools/artwork:ro" -v "$OUT:/out" tbl-cards \
 *     node tools/artwork/preview-cards.js /out/sheet-d1.jpg "Division 1" \
 *       /usr/src/app/static/images/bg/divisions/subjects/Division-1.png /out/bg-1.png /out/bg-2.png
 *
 * Arguments: out.jpg, division name, subject png, then one or more background pngs.
 */

const sharp = require('sharp');
const social = require('../../controllers/social_controller');

const RESULT = { homeTeam: 'Manchester Edgeley B', awayTeam: 'Hyde A', homeScore: 13, awayScore: 5 };
const QUIET = [{ dayLabel: 'Mon 12 Jan', homeTeam: 'GHAP B', awayTeam: 'Syddal Park A' }];
const BUSY = [
  { dayLabel: 'Mon 12 Jan', homeTeam: 'Manchester Edgeley B', awayTeam: 'College Green A' },
  { dayLabel: 'Mon 12 Jan', homeTeam: 'Hyde A', awayTeam: 'Medlock A' },
  { dayLabel: 'Tue 13 Jan', homeTeam: 'Alderley Park A', awayTeam: 'Disley A' },
  { dayLabel: 'Wed 14 Jan', homeTeam: 'GHAP B', awayTeam: 'Syddal Park A' },
  { dayLabel: 'Thu 15 Jan', homeTeam: 'Mellor A', awayTeam: 'Aerospace B' },
];

async function main() {
  const [out, division, subject, ...backgrounds] = process.argv.slice(2);
  if (!backgrounds.length) throw new Error('usage: preview-cards.js out.jpg <division> subject.png bg.png [bg.png…]');

  const TILE_W = 360;
  const rows = [];
  for (const background of backgrounds) {
    const art = { background, subject };
    const cards = [
      await social.buildResultCard({ ...RESULT, division }, 'png', { art }),
      await social.buildResultCard({ ...RESULT, division }, 'png', { art, layout: 'story' }),
      await social.buildFixturesCard(division, QUIET, 'png', { art }),
      await social.buildFixturesCard(division, BUSY, 'png', { art }),
    ];
    rows.push(await Promise.all(cards.map(c => sharp(c).resize({ width: TILE_W }).png().toBuffer())));
  }

  const GAP = 12;
  const tileH = [450, 640, 450, 450];            // 1350 and 1920 tall at 360 wide
  const rowH = Math.max(...tileH) + GAP;
  const composites = [];
  rows.forEach((tiles, r) => tiles.forEach((input, c) =>
    composites.push({ input, left: c * (TILE_W + GAP), top: r * rowH })));
  await sharp({ create: { width: 4 * (TILE_W + GAP), height: rows.length * rowH, channels: 3,
                          background: '#ffffff' } })
    .composite(composites).jpeg({ quality: 85 }).toFile(out);
  process.stderr.write(`  wrote ${out}\n`);
}

main().catch(e => { process.stderr.write('preview-cards: ' + e.stack + '\n'); process.exit(1); });
