// /fixtures used to answer the raw fixture rows as JSON — every line-up's player ids,
// to anyone — and the homepage's "All fixtures" link went there (Dec 2026). The results
// page lists upcoming fixtures too, so /fixtures now redirects to it, filters kept.

const { test } = require('node:test');
const assert = require('node:assert');
const request = require('supertest');

const { app } = require('../helpers/app');

for (const [from, to] of [
  ['/fixtures', '/results/All'],
  ['/fixtures?club=Hyde', '/results/All?club=Hyde'],
  ['/fixtures/All', '/results/All'],
  ['/fixtures/Division%201?club=Hyde', '/results/Division%201?club=Hyde'],
]) {
  test(`${from} redirects to ${to}, never answers JSON`, async () => {
    const res = await request(app).get(from);
    assert.strictEqual(res.status, 301);
    assert.strictEqual(res.headers.location, to);
    assert.doesNotMatch(res.headers['content-type'] || '', /json/);
  });
}
