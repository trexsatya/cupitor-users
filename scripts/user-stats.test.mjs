import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStats, countPlaylists, countSrts, countWordMaps } from './user-stats.mjs'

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
