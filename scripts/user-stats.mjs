// Writes stats.json: for every user in users.json, whether their data repo
// is public, and how many SRTs, playlists and word maps it holds. Apps read
// stats.json to list only users with a public repo and to sort the list.
// A private or missing repo is recorded only as { login, public: false }.
//
// Counts, summed over db/language/<language>/ (the shared folder is not a
// language):
//   SRTs       entries in srts/index.json
//   playlists  entries of "playlists" in recordings.json
//   word maps  entries of "maps" in word-maps.json
// Playlists and word maps hidden from other learners (see isHidden) are not
// counted.
//
// Users are those in users.json plus the owners in config.json.
//
// Run: GITHUB_TOKEN=... node scripts/user-stats.mjs [users.json] [stats.json] [config.json]

import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export function countSrts(json) {
  return Array.isArray(json) ? json.length : 0
}

// An item is hidden from other learners when it has shared: false, or when
// it sits in a folder (or under a folder path) marked shared: false.
// `folders` is the folder catalog { '<path>': { shared?, deleted? } }; a
// deleted folder no longer hides anything. An unflagged item counts as shared.
export function isHidden(item, folders) {
  if (item?.shared === false) return true
  const path = typeof item?.folder === 'string' ? item.folder : ''
  if (!path || !folders || typeof folders !== 'object') return false
  const parts = path.split('/').filter(Boolean)
  for (let i = 1; i <= parts.length; i++) {
    const folder = folders[parts.slice(0, i).join('/')]
    if (folder && folder.shared === false && !folder.deleted) return true
  }
  return false
}

export function countPlaylists(json) {
  if (Array.isArray(json?.playlists)) {
    return json.playlists.filter(entry => !isHidden(entry?.meta, json.folders)).length
  }
  // Older files are an object of playlists keyed by name; they have no
  // folder catalog.
  if (json && typeof json === 'object' && !Array.isArray(json) && !json.format) {
    return Object.values(json).filter(entry => !isHidden(entry)).length
  }
  return 0
}

// word-maps.json lists maps as { id, path, shared? } (the map itself is in a
// part file); older files hold the maps inline. Either way each entry carries
// its own shared flag, and there is no folder catalog for word maps.
export function countWordMaps(json) {
  return Array.isArray(json?.maps) ? json.maps.filter(map => !isHidden(map)).length : 0
}

const SAFE = /^[\w.-]+$/
const isSafe = value => typeof value === 'string' && SAFE.test(value) && value !== '.' && value !== '..'
const isSafeBranch = value => typeof value === 'string' && value.split('/').every(isSafe)

export async function userStats(user, { api, raw }) {
  const login = user.login
  if (!isSafe(login) || !isSafe(user.repo) || !isSafeBranch(user.branch)) return { login, public: false }
  const repo = await api(`/repos/${login}/${user.repo}`)
  if (!repo || repo.private !== false) return { login, public: false }
  const listing = await api(`/repos/${login}/${user.repo}/contents/db/language?ref=${encodeURIComponent(user.branch)}`)
  const languages = (Array.isArray(listing) ? listing : [])
    .filter(entry => entry?.type === 'dir' && isSafe(entry.name) && entry.name !== 'shared')
    .map(entry => entry.name)
  const totals = { srts: 0, playlists: 0, wordMaps: 0 }
  const byLanguage = {}
  for (const language of languages) {
    const base = `${login}/${user.repo}/${user.branch}/db/language/${language}`
    const [srts, playlists, wordMaps] = await Promise.all([
      raw(`${base}/srts/index.json`).then(countSrts),
      raw(`${base}/recordings.json`).then(countPlaylists),
      raw(`${base}/word-maps.json`).then(countWordMaps),
    ])
    if (srts || playlists || wordMaps) byLanguage[language] = { srts, playlists, wordMaps }
    totals.srts += srts
    totals.playlists += playlists
    totals.wordMaps += wordMaps
  }
  return { login, public: true, ...totals, languages: byLanguage }
}

// Users from users.json plus the owners listed in config.json
// ("owners": { "<language>": { login, name, repo, branch } }) that are not
// already there. Logins are compared case-insensitively.
export function withConfigOwners(users, config) {
  const merged = Array.isArray(users) ? [...users] : []
  const seen = new Set(merged.map(user => typeof user?.login === 'string' ? user.login.toLowerCase() : null))
  const owners = config?.owners && typeof config.owners === 'object' ? Object.values(config.owners) : []
  for (const owner of owners) {
    if (!owner || typeof owner.login !== 'string') continue
    const key = owner.login.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(owner)
  }
  return merged
}

export async function buildStats(users, deps) {
  const out = {}
  for (const user of users) {
    if (!user || typeof user.login !== 'string') continue
    try {
      out[user.login.toLowerCase()] = await userStats(user, deps)
    } catch (error) {
      // Leave this user out rather than guess; the app then treats them as
      // not yet counted.
      console.warn(`stats for ${user.login} failed: ${error.message}`)
    }
  }
  return out
}

function githubDeps(token) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  if (token) headers.Authorization = `Bearer ${token}`
  return {
    async api(path) {
      const response = await fetch(`https://api.github.com${path}`, { headers })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`${path} answered ${response.status}`)
      return response.json()
    },
    async raw(path) {
      const response = await fetch(`https://raw.githubusercontent.com/${path}`)
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`${path} answered ${response.status}`)
      try { return JSON.parse(await response.text()) } catch (_) { return null }
    },
  }
}

async function main() {
  const [usersPath = 'users.json', statsPath = 'stats.json', configPath = 'config.json'] = process.argv.slice(2)
  const users = JSON.parse(await readFile(usersPath, 'utf8'))
  let config = null
  try { config = JSON.parse(await readFile(configPath, 'utf8')) } catch (_) {}
  const counted = await buildStats(withConfigOwners(users, config), githubDeps(process.env.GITHUB_TOKEN))
  let previous = null
  try { previous = JSON.parse(await readFile(statsPath, 'utf8')) } catch (_) {}
  // Only a change of counts or visibility is written, so the daily run does
  // not commit when nothing changed. updatedAt is when they last changed.
  if (previous && JSON.stringify(previous.users) === JSON.stringify(counted)) {
    console.log('stats unchanged')
    return
  }
  const stats = { format: 'cupitor-user-stats-v1', updatedAt: new Date().toISOString(), users: counted }
  await writeFile(statsPath, JSON.stringify(stats, null, 2) + '\n')
  console.log(`stats written for ${Object.keys(counted).length} users`)
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => { console.error(error); process.exit(1) })
}
