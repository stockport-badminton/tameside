// Step 1. Read-only scan of the bucket: every tameside- scorecard photo -> Vision (our S3
// cache first, else a live call) -> extractScorecard. Everything it fetches is cached in
// generated/, so a re-run spends no Vision calls. Writes generated/results.json.
const fs = require('fs');
const path = require('path');
const REPO = path.resolve(__dirname, '../..');
const OUT = path.join(__dirname, 'generated');
process.chdir(REPO);
require(REPO + '/node_modules/dotenv').config({ path: REPO + '/.env' });
const { GetObjectCommand } = require(REPO + '/node_modules/@aws-sdk/client-s3');
const { s3Client } = require(REPO + '/utils/s3');
const { sql } = require(REPO + '/utils/db_connect');
const { photoKeyFromStored } = require(REPO + '/utils/scorecardPhoto');
const { extractEmbeddedImage } = require(REPO + '/utils/documentImage');
const vision = require(REPO + '/utils/scorecardVision');
const { extractScorecard } = require(REPO + '/utils/scorecardExtraction');

const BUCKET = 'badmintontemp';
const s3 = s3Client();
const dirs = ['vision', 'images', 'failed'].map((d) => path.join(OUT, d));
dirs.forEach((d) => fs.mkdirSync(d, { recursive: true }));
const safe = (k) => k.replace(/[^A-Za-z0-9._-]+/g, '_');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getObj(key) {
  const o = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return Buffer.from(await o.Body.transformToByteArray());
}

async function main() {
  const rows = await sql`select id, date, "scoresheet-url" as url from scorecardstore
    where "scoresheet-url" is not null and "scoresheet-url" <> '' order by id`;
  const items = [];
  for (const r of rows) {
    const key = photoKeyFromStored(r.url);
    if (key && key.startsWith('tameside-')) items.push({ id: r.id, date: r.date, key });
  }
  console.log(`rows with url: ${rows.length}, tameside keys: ${items.length}`);
  const results = [];
  for (const it of items) {
    const res = { id: it.id, date: it.date, key: it.key };
    results.push(res);
    const ext = (it.key.split('.').pop() || '').toLowerCase();
    const imgPath = path.join(OUT, 'images', safe(it.key));
    let buf = null;
    const loadBytes = async () => {
      if (buf) return buf;
      if (fs.existsSync(imgPath)) buf = fs.readFileSync(imgPath);
      else { buf = await getObj(it.key); fs.writeFileSync(imgPath, buf); }
      return buf;
    };
    try {
      let visionKey = it.key;
      let bytes = null;
      if (ext === 'pdf' || ext === 'docx' || ext === 'doc') {
        res.doc = true;
        const raw = await loadBytes();
        const got = extractEmbeddedImage(raw, it.key);
        if (!got) { res.cls = 'DOC_DECLINED'; continue; }
        bytes = got.buffer;
        visionKey = it.key + '-photo.' + got.extension; // local cache name only
        fs.writeFileSync(path.join(OUT, 'images', safe(visionKey)), bytes);
      }
      const localV = path.join(OUT, 'vision', safe(visionKey) + '.json');
      let v = null;
      if (fs.existsSync(localV)) { v = JSON.parse(fs.readFileSync(localV)); res.visionSrc = 'local'; }
      if (!v && !res.doc) {
        try {
          const c = await getObj(`scorecard-ocr-cache/${it.key}.vision.json`);
          v = JSON.parse(c.toString()); res.visionSrc = 's3cache';
        } catch (e) { /* miss */ }
      }
      if (!v) {
        if (!bytes) bytes = await loadBytes();
        try { await vision.enhanceImage(bytes); } catch (e) {
          res.cls = 'SHARP_ERROR'; res.err = e.message;
          // try original bytes to see if the fallback would help (not via annotateScorecard, which enhances)
          continue;
        }
        try { v = await vision.annotateScorecard(bytes); res.visionSrc = 'live'; await sleep(300); }
        catch (e) {
          res.cls = /No text detected/.test(e.message) ? 'NO_TEXT' : 'VISION_ERROR'; res.err = e.message; continue;
        }
      }
      fs.writeFileSync(localV, JSON.stringify(v));
      res.visionFile = path.basename(localV); // name within generated/vision/
      if (!v.fullTextAnnotation) { res.cls = 'NO_TEXT'; continue; }
      try {
        const x = extractScorecard(v);
        res.cls = 'OK';
        res.warnings = x.warnings.length;
        res.warningList = x.warnings;
        res.scoreCells = Object.values(x.games).filter((v) => v != null).length;
        res.meta = x.meta;
      } catch (e) {
        res.err = e.message;
        res.cls = /anchors missing/.test(e.message) ? 'ANCHORS_MISSING' : /event rows/.test(e.message) ? 'ROWS_NOT_FOUND' : 'EXTRACT_ERROR';
      }
    } catch (e) {
      res.cls = 'FETCH_ERROR'; res.err = e.message;
    } finally {
      process.stdout.write(`${it.id} ${res.cls} ${res.visionSrc || ''}\n`);
    }
  }
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  await sql.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
