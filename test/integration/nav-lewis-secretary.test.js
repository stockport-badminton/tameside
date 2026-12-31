// The Admin menu offers "Lewis Handicaps" to the Lewis secretary (models/userInViews.js),
// who is a plain linked member, not a superadmin, so the menu had nothing for them.

const { describe, it, afterEach } = require('node:test')
const assert = require('node:assert')
const request = require('supertest')

const { app, setModel, clearModels } = require('../helpers/app')

const KEYS = ['DEV_MODE', 'DEV_ROLE', 'DEV_CLUB', 'DEV_PLAYER']
function asUser(env, fn) {
  return async () => {
    const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]))
    for (const k of KEYS) delete process.env[k]
    Object.assign(process.env, env)
    try { await fn() } finally {
      for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    }
  }
}

// /privacy-policy renders the nav and reads nothing else.
const PAGE = '/privacy-policy'
const LINK = 'href="/lewis-shield/handicaps"'

describe('nav: Lewis Handicaps for the Lewis secretary', () => {
  afterEach(clearModels)

  it('the secretary sees it', asUser({ DEV_MODE: 'true', DEV_ROLE: 'none', DEV_CLUB: 'Hyde', DEV_PLAYER: '424' }, async () => {
    setModel('LewisHandicap', 'navSecretaryId', async () => 424)
    const res = await request(app).get(PAGE)
    assert.strictEqual(res.status, 200)
    assert.ok(res.text.includes(LINK))
  }))

  it('another member does not', asUser({ DEV_MODE: 'true', DEV_ROLE: 'none', DEV_CLUB: 'Hyde', DEV_PLAYER: '425' }, async () => {
    setModel('LewisHandicap', 'navSecretaryId', async () => 424)
    const res = await request(app).get(PAGE)
    assert.ok(!res.text.includes(LINK))
  }))

  it('a failed lookup leaves it out and the page renders', asUser({ DEV_MODE: 'true', DEV_ROLE: 'none', DEV_CLUB: 'Hyde', DEV_PLAYER: '424' }, async () => {
    setModel('LewisHandicap', 'navSecretaryId', async () => { throw new Error('db down') })
    const res = await request(app).get(PAGE)
    assert.strictEqual(res.status, 200)
    assert.ok(!res.text.includes(LINK))
  }))

  it('an anonymous visitor costs no lookup', asUser({}, async () => {
    let asked = 0
    setModel('LewisHandicap', 'navSecretaryId', async () => { asked++; return 424 })
    const res = await request(app).get(PAGE)
    assert.strictEqual(res.status, 200)
    assert.strictEqual(asked, 0)
  }))

  it('a superadmin is not asked (it is on their shortlist and /admin)', asUser({ DEV_MODE: 'true', DEV_ROLE: 'superadmin', DEV_PLAYER: '424' }, async () => {
    let asked = 0
    setModel('LewisHandicap', 'navSecretaryId', async () => { asked++; return 424 })
    await request(app).get(PAGE)
    assert.strictEqual(asked, 0)
  }))
})

describe('LewisHandicap.navSecretaryId', () => {
  it('caches for a minute', async () => {
    // A fresh copy of the model, not the one the helper stubbed.
    const path = require.resolve('../../models/lewisHandicap')
    const cached = require.cache[path]
    delete require.cache[path]
    try {
      const fresh = require('../../models/lewisHandicap')
      let reads = 0
      fresh.secretaryId = async () => { reads++; return 424 }
      assert.strictEqual(await fresh.navSecretaryId(), 424)
      assert.strictEqual(await fresh.navSecretaryId(), 424)
      assert.strictEqual(reads, 1)
    } finally {
      require.cache[path] = cached
    }
  })
})
