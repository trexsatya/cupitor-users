import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStats, countPlaylists, countSrts, countWordMaps, isHidden, withConfigOwners } from './user-stats.mjs'

const files = {
  'me/data/main/db/language/swedish/srts/index.json': [{ link: 'a' }, { link: 'b' }],
  'me/data/main/db/language/swedish/recordings.json': { format: 'cupitor-recordings-v1', playlists: [{ name: 'x' }] },
  'me/data/main/db/language/swedish/word-maps.json': { format: 'cupitor-word-maps-v1', maps: [{ id: 1 }, { id: 2 }, { id: 3 }] },
  'me/data/main/db/language/spanish/srts/index.json': [{ link: 'c' }],
}
const deps = repos => ({
  api: async original => {
    const path = original.toLowerCase()
    if (path === '/repos/me/data') return { private: repos.me }
    if (path === '/repos/hidden/data') return repos.hidden === undefined ? null : { private: repos.hidden }
    if (path.startsWith('/repos/me/data/contents/db/language')) {
      return ['swedish', 'spanish', 'shared'].map(name => ({ type: 'dir', name }))
    }
    return null
  },
  raw: async path => files[path.replace(/^Me\//, 'me/')] ?? null,
})

test('given a public repo, when counted, then SRTs, playlists and word maps are summed over languages', async () => {
  const stats = await buildStats([{ login: 'Me', repo: 'data', branch: 'main' }], deps({ me: false }))
  assert.deepEqual(stats.me, {
    login: 'Me', public: true, srts: 3, playlists: 1, wordMaps: 3,
    languages: { swedish: { srts: 2, playlists: 1, wordMaps: 3 }, spanish: { srts: 1, playlists: 0, wordMaps: 0 } },
  })
})

test('given a private or missing repo, then only "not public" is recorded', async () => {
  const stats = await buildStats([
    { login: 'me', repo: 'data', branch: 'main' },
    { login: 'hidden', repo: 'data', branch: 'main' },
  ], deps({ me: true }))
  assert.deepEqual(stats.me, { login: 'me', public: false })
  assert.deepEqual(stats.hidden, { login: 'hidden', public: false })
})

test('given unusable names, then nothing is fetched for that user', async () => {
  const stats = await buildStats([{ login: '../x', repo: 'data', branch: 'main' }], deps({}))
  assert.deepEqual(stats['../x'], { login: '../x', public: false })
})

test('counts tolerate missing or odd files', () => {
  assert.equal(countSrts(null), 0)
  assert.equal(countPlaylists({ a: {}, b: {} }), 2)
  assert.equal(countPlaylists({ format: 'x' }), 0)
  assert.equal(countWordMaps(undefined), 0)
})

test('isHidden: unflagged is shared, shared:false is hidden', () => {
  assert.equal(isHidden({}), false)
  assert.equal(isHidden(undefined), false)
  assert.equal(isHidden({ shared: true }), false)
  assert.equal(isHidden({ shared: false }), true)
})

test('isHidden: folder and ancestor folders hide, deleted folders do not', () => {
  const folders = { a: { shared: false }, 'b/c': { shared: false }, d: { shared: false, deleted: true }, e: {} }
  assert.equal(isHidden({ folder: 'a' }, folders), true)
  assert.equal(isHidden({ folder: 'a/x/y' }, folders), true)
  assert.equal(isHidden({ folder: 'b/c/z' }, folders), true)
  assert.equal(isHidden({ folder: 'b' }, folders), false)
  assert.equal(isHidden({ folder: 'd' }, folders), false)
  assert.equal(isHidden({ folder: 'e/f' }, folders), false)
  assert.equal(isHidden({ folder: '' }, folders), false)
})

test('manifest playlists: hidden ones are not counted', () => {
  const json = {
    format: 'cupitor-recordings-v1',
    playlists: [
      { name: 'plain', meta: {} },
      { name: 'nometa' },
      { name: 'off', meta: { shared: false } },
      { name: 'in-hidden', meta: { folder: 'h', shared: true } },
      { name: 'in-sub', meta: { folder: 'h/sub' } },
      { name: 'in-open', meta: { folder: 'open' } },
    ],
    folders: { h: { updatedAt: 1, shared: false }, open: { updatedAt: 1 } },
  }
  assert.equal(countPlaylists(json), 3)
})

test('legacy playlists: hidden ones are not counted', () => {
  assert.equal(countPlaylists({ a: { items: [] }, b: { shared: false }, c: { shared: true, folder: 'x' } }), 2)
})

test('word maps: list entries { id, path, shared? } count unless hidden', () => {
  const json = {
    format: 'cupitor-word-maps-v1',
    maps: [{ id: 'a', path: 'word-maps/a.json' }, { id: 'b', path: 'word-maps/b.json', shared: false }, { id: 'c', path: 'word-maps/c.json', shared: true }],
  }
  assert.equal(countWordMaps(json), 2)
})

test('word maps: inline maps with shared:false are not counted', () => {
  assert.equal(countWordMaps({ maps: [{ id: 1, name: 'x', nodes: [] }, { id: 2, shared: false }] }), 1)
})

test('config owners missing from users.json are added, deduped by login ignoring case', () => {
  const users = [{ login: 'Me', repo: 'data', branch: 'main' }]
  const config = { owners: {
    swedish: { login: 'me', name: 'Me', repo: 'other', branch: 'x' },
    spanish: { login: 'Ana', name: 'Ana', repo: 'ana-data', branch: 'main' },
    french: { login: 'ANA', repo: 'ana-data', branch: 'main' },
    bad: { name: 'no login' },
  } }
  assert.deepEqual(withConfigOwners(users, config), [users[0], config.owners.spanish])
  assert.deepEqual(withConfigOwners(users, {}), users)
  assert.deepEqual(withConfigOwners(undefined, null), [])
})
