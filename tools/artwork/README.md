# Division artwork

The layers the social cards are built from (BL-03): a generated low-poly **background** per
division and a de-identified **player** cut out of a photograph. `utils/socialCard.js` puts
them together per request, with the dark panel and the numeral on top. None of these tools
is wired into the app and none adds a dependency.

`polyart.js`, `lowpolybg.js` and `compose.js` are Stockport's (league-site `tools/artwork/`,
HARD-37), unchanged. The rest are ours: Stockport had a hand cut-out and recoverable
backgrounds, and we had neither.

```bash
./tools/artwork/backgrounds.sh   # the two backgrounds, from their seeds (byte-identical)
./tools/artwork/subjects.sh      # the two players, from the photos in source/ (macOS)
# then look at them with the text on, in the container — see preview-cards.js's header
```

## Why rebuild from photographs

The 2024 cards were one flattened PNG each, numeral and fade included. The `.xcf` files
(`~/Desktop/tameside-1.xcf`, `division2social.xcf`) hold only the numeral and one flattened
layer, so nothing could be separated. The original photos were found on 22 Dec 2026:
IMG_5235 is Division 1 (the mixed pair), IMG_5199 Division 2 (the man jumping).

## The player

`subjects.sh` runs five steps; its header says why each is there.

1. **`liftmask.swift`**: macOS Vision's "lift subject" mask. Good, not right: it took a
   basketball backboard strut and net as part of the Division 2 player and lost both men's
   rackets. The corrections are SVG shapes in `masks/`, in the photo's own pixels. To find
   coordinates, overlay a grid on a crop and look.
2. **`maskedit.js`**: applies them, then **rounds the outline around the heads** (`--soften`).
3. **`cutout.js`**: the transparent cut-out, matted on white.
4. **`polyart.js --preset subject-soft` at 1680 high.**
5. **`finish.js`**: erodes the matte's pale rim, trims, 1600 high.

### The abstraction is de-identification, not styling

Read the note at the top of `polyart.js`. More colours and less smoothing give a prettier,
**more identifiable** picture, so the obvious direction of improvement is the wrong one.

What we learned beyond Stockport's note: **colours were not the lever.** Going from 20
colours to 12 barely changed how recognisable the faces were. A profile, the line of nose,
lips and chin, comes straight from the mask's edge, and no polyart setting touches it. Our
photos are also sharper than theirs. So the head outlines are blurred and re-thresholded in
the mask (only there; doing it everywhere erases the racket shafts), and the filter runs at
1680 high instead of 2520, which coarsens features relative to its fixed radii. At 1260 the
faces went blotchy and "weirdly faceless", which draws the eye instead.

## The background

Generated, never per request: the generator is random, and the first person to see a bad
seed would be the public. `backgrounds.sh` holds the palettes and **seeds**, which are what
make a chosen render recoverable. Division 1's palette is sampled from its 2024 card;
Division 2's is by hand, because sampling took the player's red shirt and the background then
fought the player.

## Looking at it

`preview-cards.js` draws a contact sheet: per background, the result card, the story, and a
quiet and a busy fixtures week, with the league's longest team names. **Run it in the
container** or the type is wrong. Every fix in BL-03 came from looking, not from a test.

## What is not here

`source/` is **gitignored**: the original photos and the un-abstracted masks.
