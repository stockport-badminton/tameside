#!/usr/bin/env node
'use strict';

/**
 * finish.js — polyart.js's subject -> the file the cards use.
 *
 *   node tools/artwork/finish.js subject.png out.png [--erode 2] [--height 1600]
 *
 * Erodes the alpha by a few pixels, which takes off the pale rim the white matte leaves
 * (it shows against a coloured background), trims, and sizes it.
 */

const sharp = require('sharp');

async function main() {
  const argv = process.argv.slice(2);
  const [input, output] = argv;
  let r = 2, height = 1600;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--erode') r = +argv[++i];
    else if (argv[i] === '--height') height = +argv[++i];
    else throw new Error('unknown option ' + argv[i]);
  }
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const a = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) a[i] = data[i * 4 + 3];
  // A square minimum filter, as two 1-D passes.
  const t = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 255;
    for (let d = -r; d <= r; d++) { const xx = x + d; v = Math.min(v, xx < 0 || xx >= w ? 0 : a[y * w + xx]); }
    t[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 255;
    for (let d = -r; d <= r; d++) { const yy = y + d; v = Math.min(v, yy < 0 || yy >= h ? 0 : t[yy * w + x]); }
    data[(y * w + x) * 4 + 3] = v;
  }
  await sharp(data, { raw: { width: w, height: h, channels: 4 } })
    .trim({ threshold: 0 }).resize({ height }).png({ compressionLevel: 9 }).toFile(output);
}

main().catch(e => { process.stderr.write('finish: ' + e.message + '\n'); process.exit(1); });
