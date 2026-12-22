#!/usr/bin/env bash
# Rebuild the two division subjects (the de-identified players) from the original photos.
#
# The photos are NOT in git (tools/artwork/source/ is ignored): they are the un-abstracted
# originals, and the abstraction is there so the people in them are not identifiable. Put
# them in source/ to run this. macOS only, for Vision's subject lift (liftmask.swift).
#
# Each step, and why:
#   1. liftmask.swift  Vision's "lift subject" mask. Close, not right: see masks/*.svg.
#   2. maskedit.js     the corrections, then the head outlines rounded off (--soften), because
#                      a profile is what identifies someone and comes straight from the mask.
#   3. cutout.js       the transparent cut-out, matted on white.
#   4. polyart.js      subject-soft at 1680 high: lower than Stockport's 2520 on purpose, since
#                      these photos are sharper and the faces came out too readable at theirs.
#                      1260 went "weirdly faceless", which draws the eye instead.
#   5. finish.js       erode the matte's pale rim, trim, 1600 high.
set -euo pipefail
cd "$(dirname "$0")"
SRC=source
OUT=../../static/images/bg/divisions/subjects
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

build() {   # photo division width-at-2520 maskfile soften...
  local photo=$1 division=$2 w2520=$3 shapes=$4; shift 4
  local soften=(); for e in "$@"; do soften+=(--soften "$e"); done
  swift liftmask.swift "$SRC/$photo" "$TMP/mask.png"
  node maskedit.js "$TMP/mask.png" "$TMP/mask-fixed.png" --shapes "$shapes" "${soften[@]}"
  node cutout.js "$SRC/$photo" "$TMP/mask-fixed.png" "$TMP/cutout.png"
  node polyart.js "$TMP/cutout.png" "$TMP/subject.png" --preset subject-soft \
    --width $(( w2520 * 1680 / 2520 )) --height 1680
  node finish.js "$TMP/subject.png" "$OUT/$division.png" --erode 2 --height 1600
}

# Division 2: the man jumping (portrait once EXIF-rotated).
build IMG_5199_cqjhcf.jpg Division-2 1380 masks/IMG_5199.svg 1795,1215,260,320
# Division 1: the mixed pair.
build IMG_5235_oqkx2n.jpg Division-1 3336 masks/IMG_5235.svg 2410,1185,300,330 4600,975,380,380
