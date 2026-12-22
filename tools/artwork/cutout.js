#!/usr/bin/env node
'use strict';

/**
 * cutout.js — photo + mask -> the transparent cut-out polyart.js takes.
 *
 *   node tools/artwork/cutout.js photo.jpg mask.png out.png
 *
 * Matted onto WHITE under the transparency (polyart's Kuwahara pass mixes in what sits under
 * transparent pixels, and black gives a dark fringe), cropped to the subject. The photo must
 * already be upright: Vision's mask is, and sharp ignores EXIF orientation unless asked.
 */

const sharp = require('sharp');

async function main() {
  const [photo, mask, output] = process.argv.slice(2);
  const { data: m, info } = await sharp(mask).toColourspace('b-w').extractChannel(0).raw()
    .toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (m[y * w + x] > 32) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  const pad = 20;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);

  const p = await sharp(photo).rotate().removeAlpha().raw().toBuffer();
  if (p.length !== w * h * 3) throw new Error('photo and mask differ in size; is the photo upright?');
  const o = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const a = m[i] / 255;
    for (let c = 0; c < 3; c++) o[i * 4 + c] = Math.round(p[i * 3 + c] * a + 255 * (1 - a));
    o[i * 4 + 3] = m[i];
  }
  await sharp(o, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 }).png().toFile(output);
}

main().catch(e => { process.stderr.write('cutout: ' + e.message + '\n'); process.exit(1); });
