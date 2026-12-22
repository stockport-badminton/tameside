// Result Stories: a 9:16 card for Instagram Stories, posted beside the feed post when
// SOCIAL_POST_STORY=true. Ported from Stockport (league-site ed74712).
const { describe, it, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const sharp = require('sharp');
const request = require('supertest');

const { app, setModel, clearModels } = require('./helpers/app');
const { installFakeResultQueue } = require('./helpers/fakeResultQueue');
const paths = require('../utils/socialPaths');
const meta = require('../utils/metaPublisher');
const social = require('../controllers/social_controller');
const card = require('../utils/cardRender');
const socialCard = require('../utils/socialCard');
const Fixture = require('../models/fixture');

const ENV_KEYS = ['META_TAMESIDE_PAGE_ID', 'META_TAMESIDE_PAGE_TOKEN', 'META_IG_USER_ID', 'SITE_URL',
  'META_GRAPH_ORIGIN', 'SOCIAL_POST_DIRECT', 'SOCIAL_POST_STORY', 'SOCIAL_RESULTS_META_TOKEN'];
let saved;
beforeEach(() => { saved = {}; for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => { clearModels(); mock.restoreAll(); for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const RESULT = { homeTeam: 'Hyde A', awayTeam: 'Manchester Edgeley B', homeScore: 13, awayScore: 5, division: 'Division 1' };

describe('the story card', () => {
  it('has its own percent-encoded path, ending story.jpg so the Instagram JPEG guard passes', () => {
    assert.strictEqual(paths.resultStoryImagePath(RESULT),
      '/resultImage/Hyde%20A/Manchester%20Edgeley%20B/13/5/Division%201/story.jpg');
  });

  it('is 9:16, and the feed card is still 4:5', async () => {
    const storyMeta = await sharp(await social.buildResultCard(RESULT, 'jpeg', { layout: 'story' })).metadata();
    const feedMeta = await sharp(await social.buildResultCard(RESULT, 'jpeg')).metadata();
    assert.deepStrictEqual([storyMeta.width, storyMeta.height], [1080, 1920]);
    assert.deepStrictEqual([feedMeta.width, feedMeta.height], [1080, 1350]);
  });

  // The feed panel runs nearly to the bottom edge; on a story that is under Instagram's reply box.
  it('lifts the panel to end at 80% of the height, clear of the reply box', async () => {
    let body;
    mock.method(card, 'render', async (args) => { body = args.body; return Buffer.alloc(0); });
    await social.buildResultCard(RESULT, 'jpeg', { layout: 'story' });
    const [, y, h] = body.match(/<rect x="40" y="(\d+)" width="1000" height="(\d+)"/).map(Number);
    assert.strictEqual(y + h, Math.round(1920 * social.STORY.panelEnd));
    assert.ok(y > 1920 * 0.12, 'and starts below the account header');
  });

  // Clean artwork is a uniform mesh, so a 9:16 crop of it loses nothing (BL-03). Only the
  // 2024 flattened artwork is inset, because covering cropped its numeral and second player.
  it('covers the frame with clean artwork, and insets only the flattened 2024 artwork', async () => {
    let args;
    mock.method(card, 'render', async (a) => { args = a; return Buffer.alloc(0); });
    await social.buildResultCard(RESULT, 'jpeg', { layout: 'story' });
    assert.strictEqual(args.file, './static/images/bg/divisions/Division-1.png');
    assert.strictEqual(args.inset, undefined);

    mock.method(socialCard, 'backgroundFor',
      async () => ({ file: './static/images/bg/social-Division-1.png', clean: false }));
    await social.buildResultCard(RESULT, 'jpeg', { layout: 'story' });
    assert.deepStrictEqual(args.inset, { top: Math.round(1920 * social.STORY.panelEnd) - 1350 });
    assert.deepStrictEqual(args.layers, [], 'the 2024 artwork already has its player');
  });

  it('is served as a JPEG from its route', async () => {
    const res = await request(app).get(paths.resultStoryImagePath(RESULT));
    assert.strictEqual(res.status, 200);
    assert.match(res.headers['content-type'], /image\/jpeg/);
    const m = await sharp(res.body).metadata();
    assert.deepStrictEqual([m.width, m.height], [1080, 1920]);
  });
});

// TAMESIDE-NODE-8: `/resultImage/a/b/1/2/D/story.jpg` reached sharp with a background file
// that does not exist and went out as a 500 and a Sentry event.
describe('a result card for a division with no artwork', () => {
  const BAD = { ...RESULT, division: 'D' };

  for (const [name, path] of [['story', paths.resultStoryImagePath(BAD)], ['feed', paths.resultImagePath(BAD)]]) {
    it(`is an uncached 404 on the ${name} route, not a 500`, async () => {
      const res = await request(app).get(path);
      assert.strictEqual(res.status, 404);
      assert.strictEqual(res.headers['cache-control'], 'no-store');
    });
  }

  it('never lets a path-like division near the filesystem', async () => {
    const res = await request(app).get('/resultImage/a/b/1/2/..%2Fsocial/story.jpg');
    assert.strictEqual(res.status, 404);
  });
});

describe('the background cache', () => {
  afterEach(() => card.resetBackgroundCache());

  // The cache holds the promise, so a failed load used to stay cached until the instance
  // restarted, breaking every card drawn on that background.
  it('forgets a failed load, so the next request tries again', async () => {
    const file = './static/images/bg/does-not-exist.png';
    const attempt = () => card.background(file, 10, 10).then(() => null, err => err);
    const first = await attempt();
    await new Promise(setImmediate);
    const second = await attempt();
    assert.ok(first && second, 'both fail, since the file is still missing');
    // A cached rejection would hand back the identical Error object.
    assert.notStrictEqual(second, first);
  });
});

describe('posting a story', () => {
  let server, origin, calls;
  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => {
        calls.push({ url: req.url, body });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ id: 'id-' + calls.length, post_id: 'p', status_code: 'FINISHED' }));
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());
  beforeEach(() => { calls = []; });

  const params = c => Object.fromEntries(new URLSearchParams(c.body.startsWith('{') ? '' : c.body));
  const sentStories = () => calls.filter(c => /media_type=STORIES|"media_type":"STORIES"/.test(c.body) || /media_type=STORIES/.test(c.url));

  it('creates a STORIES container with the story image and no caption, as its own target', async () => {
    process.env.META_GRAPH_ORIGIN = origin;
    const out = await meta.publishEverywhere(
      [{ name: 'Instagram story', kind: 'instagram-story', id: '2', token: 't' }],
      { imageUrls: ['https://tameside-badminton.co.uk/feed.jpg'], message: 'm',
        storyImageUrl: 'https://tameside-badminton.co.uk/resultImage/a/b/1/2/D/story.jpg' });
    assert.strictEqual(out.ok, true, JSON.stringify(out.failed.map(f => f.error.message)));
    assert.deepStrictEqual(out.posted.map(p => p.kind), ['instagram-story']);
    const story = sentStories();
    assert.strictEqual(story.length, 1, JSON.stringify(calls));
    assert.match(story[0].body + story[0].url, /story\.jpg/);
    assert.doesNotMatch(story[0].body + story[0].url, /caption=m\b|"caption":"m"/);
  });

  it('a story target with no story image fails on its own, without throwing', async () => {
    process.env.META_GRAPH_ORIGIN = origin;
    const out = await meta.publishEverywhere(
      [{ name: 'Instagram story', kind: 'instagram-story', id: '2', token: 't' }],
      { imageUrls: ['https://tameside-badminton.co.uk/feed.jpg'], message: 'm' });
    assert.deepStrictEqual(out.failed.map(f => f.target), ['Instagram story']);
    assert.strictEqual(calls.length, 0);
  });

  // Publishing queues the post (models/socialResultPost.js) and the results job posts it.
  const publish = async () => {
    installFakeResultQueue(setModel, { results: { 1: { ...RESULT, status: 'complete' } } });
    await new Promise(resolve => Fixture.sendResultZap(
      { fixtureId: 1, ...RESULT, host: 'tameside-badminton.co.uk' }, (err, r) => resolve(r)));
    const res = await request(app).post('/admin/social/results/meta?t=tok');
    return res.body.results.filter(r => r.outcome === 'posted').map(r => r.target);
  };
  const directEnv = () => {
    Object.assign(process.env, { META_GRAPH_ORIGIN: origin, SOCIAL_POST_DIRECT: 'true',
      SOCIAL_RESULTS_META_TOKEN: 'tok',
      META_TAMESIDE_PAGE_ID: '1', META_TAMESIDE_PAGE_TOKEN: 't', META_IG_USER_ID: '2' });
  };

  it('a published result posts NO story while SOCIAL_POST_STORY is unset', async () => {
    directEnv();
    assert.deepStrictEqual(await publish(), ['page', 'instagram']);
    assert.strictEqual(sentStories().length, 0);
  });

  it('a published result posts the story card too when SOCIAL_POST_STORY=true', async () => {
    directEnv();
    process.env.SOCIAL_POST_STORY = 'true';
    assert.deepStrictEqual(await publish(), ['page', 'instagram', 'instagram-story']);
    const story = sentStories();
    assert.strictEqual(story.length, 1);
    // Still percent-encoded when it reaches Meta: a raw space is what made Facebook answer
    // "Missing or invalid image file (324)" before socialPaths existed.
    const sent = new URLSearchParams(story[0].body).get('image_url');
    assert.strictEqual(sent, 'https://tameside-badminton.co.uk' + paths.resultStoryImagePath(RESULT));
  });
});
