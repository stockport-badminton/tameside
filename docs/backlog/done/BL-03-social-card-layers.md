# BL-03: Build the social cards from layers

**Size:** large (artwork as well as code) · **Parked:** 2 Oct 2026 · **Upstream:** league-site
`docs/hardening/done/HARD-37-social-card-artwork.md`, `tools/artwork/README.md`

## Why

Each division's card background is one flattened PNG, with the numeral and the fade baked
in (`static/images/bg/social-Division-1.png`, `social-Division-2.png`, `social.png`). That
fixes the composition. The 9:16 story had to inset the 4:5 artwork over a blurred copy of
itself because nothing could be moved. With the background, the foreground players, the
division numeral, the text and the text panel kept as separate layers, each format could
place them where they fit.

## What Stockport learned (HARD-37)

- **The layers were never lost.** Subject, background, letter and fade are separate in the
  GIMP `.xcf` and are only welded together at export.
- Where a clean background could not be recovered from the `.xcf`, they **generated** one
  (`tools/artwork/lowpolybg.js`, seeded so a render can be reproduced). `polyart.js`
  reproduces the subject filter. The abstraction is there to de-identify the players, so
  "sharper" is the wrong direction.
- **Re-pointing the background and redesigning the text layout are one job.** The old cards
  put dark text where the artwork faded to white. On a clean background that renders and
  passes the tests, but the text is unreadable.
- Source photos and `.xcf` files stay **out of git**. They are the un-abstracted originals.

## Where to start

- The layered sources are probably `~/Desktop/tameside-1.xcf` and
  `~/Desktop/division2social.xcf` (Aug 2024). Nobody has inspected them yet. List their
  layers first. GIMP 2.10 is installed.
- The cards are drawn in `controllers/social_controller.js` on `utils/cardRender.js`.
- **Look at every render inside the container.** Fonts resolve only there (see CLAUDE.md,
  Social Image Generation).

## Landed 22 Dec 2026

The premise held, the starting point did not. **The `.xcf` files are no help**: each holds
the numeral and one flattened "Pasted Layer", so there was nothing to separate. The owner
found the two original photographs (IMG_5199, Division 2; IMG_5235, Division 1) and both
layers were rebuilt from them with Stockport's tools. Everything is in `tools/artwork/`;
its README has the steps and the reasons.

- **The cut-out is macOS Vision's subject lift** (`liftmask.swift`), not a hand cut-out.
  Close, not right: it took a basketball backboard strut and net as part of the Division 2
  player and lost both men's rackets. The corrections are SVG shapes in `masks/`.
- **De-identification needed more than Stockport's setting.** Fewer colours changed almost
  nothing; the PROFILE (nose, lips, chin) comes straight from the mask edge and no polyart
  setting touches it, and our photos are sharper. So the head outlines are rounded off in the
  mask (`maskedit.js --soften`) and the subject is abstracted at 1680 high, not 2520, with
  `subject-soft`. 1260 went weirdly faceless.
- **Both backgrounds are generated** (`backgrounds.sh`, seeds 8019 and 8119), chosen with the
  text on by `preview-cards.js`. Division 2's palette is by hand: sampled from its 2024
  card, it took the player's red shirt.
- **The result card was redesigned in the same change**, as Stockport's had to be: white on a
  dark panel over the player, "RESULT · DIVISION n", the numeral drawn at render time (dark,
  as theirs; white vanished on the pastels). The story covers the frame with clean art and
  places the player for 9:16; only the 2024 fallback is still inset. The fixtures card and
  the weekly video slides take the new layers with no change of their own.
- **Found by looking**: the fixtures list reserved each night heading's height and drew 1.3x
  it, so a week over four nights ran its last fixture into the footer. Pre-existing.
- Division 1's numeral sits on the man's racket, as it did in 2024. Left so, by decision.
- `test/social-card-layers.test.js` asserts the paths chosen, that the player is composited,
  and the WCAG contrast behind the white text off the rendered pixels (fails at 2.35 and 1.82
  with the panel removed).
