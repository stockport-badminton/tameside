#!/usr/bin/env bash
# Regenerate the division backgrounds.
#
# The generator is RANDOM, so the --seed values are the point of this file: they make a
# chosen background reproducible rather than a lucky render nobody can get back. Chosen
# 22 Dec 2026 from four of each, looked at with the text on (preview-cards.js).
#
# All generated: unlike Stockport's, our .xcf files hold only the numeral and one flattened
# layer, so there was no clean background to recover. Division 1's palette is sampled from
# its 2024 card; Division 2's is picked by hand, because sampling its card took the player's
# red shirt and the background then fought the player.
#
# Deliberately no fade and no numeral: both are drawn by the card (utils/socialCard.js).
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=static/images/bg/divisions

node tools/artwork/lowpolybg.js "$OUT/Division-1.png" \
  --from static/images/bg/social-Division-1.png --seed 8019

node tools/artwork/lowpolybg.js "$OUT/Division-2.png" \
  --palette '#f4a6c6,#c3a6ee,#9fdff0,#bdeca0,#f6e59a' --cell 120 --seed 8119
