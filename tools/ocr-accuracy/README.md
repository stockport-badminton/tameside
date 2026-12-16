# OCR accuracy harness

Measures how well the scorecard photo reader (`utils/scorecardExtraction.js` and
`utils/scorecardMatch.js`) does on real cards. It replays the wizard's pipeline over every
filed card with a photo and grades the result against what the captain actually submitted.
Every accuracy figure in CLAUDE.md's *Scorecard OCR* section came from it. Run it before and
after any change to extraction or matching.

The scripts are committed. Their data lives in `generated/`, which is **gitignored and must
stay so**: it holds photos of scorecards, Vision's reading of them and a dump of players.

## Running it

```bash
TEAMS=fixture MODES=live node tools/ocr-accuracy/eval.js
```

This takes about 5 seconds, runs offline (no database, no Vision calls), and prints cells,
games, teams, division, slots and players right, wrong and blank. `TEAMS=fixture` matches
teams as a pair against the outstanding fixtures, as the wizard does.

To compare a change, run it before and after, or point it at a modified copy of a module:

```bash
EXT=/path/to/patched/scorecardExtraction.js NAME=patched TEAMS=fixture MODES=live \
  node tools/ocr-accuracy/eval.js
```

| Variable | Effect |
|---|---|
| `EXT`, `MATCH` | Module paths to test in place of `utils/scorecardExtraction` / `utils/scorecardMatch` |
| `NAME` | Output name (default `baseline`) |
| `MODES` | `live`, `attime` (rosters at the time), `oracle`; default all three |
| `CSV=1` | Also writes per-card, per-event and per-game rows to `generated/out/<NAME>-*.csv` |
| `NO_CHOOSE=1` | Skips `chooseCardDate`, so the card's written date is used as read |

## Rebuilding `generated/`

The data only needs rebuilding to add cards filed since the last scan, or if the folder is
lost. Both steps are read-only against production.

```bash
node tools/ocr-accuracy/scan.js    # 1. bucket -> Vision -> generated/results.json
node tools/ocr-accuracy/fetch.js   # 2. database -> generated/data.json
```

1. `scan.js` lists every `tameside-` photo in `scorecardstore`. For each one it uses the
   cached Vision response in `generated/vision/` if there is one. Otherwise it tries the
   reader's own S3 cache (`scorecard-ocr-cache/`), and only then calls Vision live, billed to
   `VISION_API_KEY`. It extracts a PDF's embedded image the way the wizard does. Photos are
   kept in `generated/images/`. A full scan from nothing is about 340 Vision calls; a
   re-scan only calls Vision for new photos.
2. `fetch.js` dumps the filed scorecards, the fixtures and games they became, and the
   rosters, both now and from the season archives.

**Season names are hardcoded**: the archive list in `fetch.js` (`20242025`, `20252026`),
the outstanding-fixtures season (`20262027`), and `seasonOf` in `eval.js`. Add the new
season to each when one starts.
