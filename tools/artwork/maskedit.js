#!/usr/bin/env node
'use strict';

/**
 * maskedit.js — correct a subject mask, then round off the outline around the heads.
 *
 *   node tools/artwork/maskedit.js mask.png out.png --shapes masks/IMG_5199.svg \
 *     --soften 1795,1215,260,320 [--soften cx,cy,rx,ry …] [--sigma 30]
 *
 * --shapes  SVG elements in the mask's own pixel coordinates, drawn over it: black erases,
 *           white adds. For what Vision's subject lift got wrong (liftmask.swift).
 * --soften  an ellipse (centre and radii) where the outline is blurred and re-thresholded.
 *           For the HEADS. A profile (nose, lips, chin) comes straight from the mask edge,
 *           and no setting of polyart.js touches it; it was what kept the 2026 subjects
 *           recognisable. Only round the heads: done everywhere it erases the racket shafts.
 */

const fs = require('fs');
const sharp = require('sharp');

async function main() {
  const argv = process.argv.slice(2);
  const [input, output] = argv;
  let shapes = null, sigma = 30;
  const heads = [];
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--shapes') shapes = argv[++i];
    else if (argv[i] === '--soften') heads.push(argv[++i].split(',').map(Number));
    else if (argv[i] === '--sigma') sigma = +argv[++i];
    else throw new Error('unknown option ' + argv[i]);
  }

  let img = sharp(input).toColourspace('b-w');
  const { width: w, height: h } = await sharp(input).metadata();
  if (shapes) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${fs.readFileSync(shapes, 'utf8')}</svg>`;
    img = sharp(await sharp(input).composite([{ input: Buffer.from(svg) }]).png().toBuffer()).toColourspace('b-w');
  }
  // extractChannel: a blurred greyscale PNG can come back as three channels, and indexing it
  // as one read the wrong pixels (it deleted the heads, the first time).
  const m = await img.extractChannel(0).raw().toBuffer();
  const b = await sharp(m, { raw: { width: w, height: h, channels: 1 } }).blur(sigma).extractChannel(0).raw().toBuffer();

  const out = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let k = 0;   // 1 inside an ellipse, fading to 0 over its outer quarter
    for (const [cx, cy, rx, ry] of heads) {
      const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
      k = Math.max(k, Math.min(1, Math.max(0, (1.25 - d) / 0.25)));
    }
    const soft = Math.max(0, Math.min(255, (b[i] - 128) * 4 + 128));
    out[i] = Math.round(m[i] * (1 - k) + soft * k);
  }
  await sharp(out, { raw: { width: w, height: h, channels: 1 } }).png().toFile(output);
}

main().catch(e => { process.stderr.write('maskedit: ' + e.message + '\n'); process.exit(1); });
