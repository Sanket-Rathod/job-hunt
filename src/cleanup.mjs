import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { at } from './store.mjs'

const DAY = 86400000
export const KEEP = { picture: 30, declined: 30, resume: 180, cacheMb: 100, quarters: 4 }

// Chrome makes these again when it needs them. Sign-ins are in other files and are never touched.
const CACHES = ['Code Cache', 'Cache', 'GPUCache', 'DawnWebGPUCache', 'DawnGraphiteCache'].map((name) => join('Default', name)).concat('GraphiteDawnCache', 'ShaderCache', 'GrShaderCache')
const OURS = /^(Job details\.txt|.*_Resume\.(docx|pdf)|\.DS_Store)$/

const size = (path) => {
  const info = lstatSync(path)
  return info.isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : info.size
}
const exists = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined

/** What can go, and why. Every application keeps its entry in the history and its saved answers. */
export function leftovers(jobs, { resumeOf, recordOf, now = Date.now() }) {
  const found = []
  const add = (path, why) => found.push({ path, why, bytes: size(path) })
  for (const job of jobs.list('applied')) {
    const days = (now - new Date(job.submittedAt ?? NaN)) / DAY
    if (!(days > Math.min(KEEP.picture, KEEP.declined))) continue
    const picture = join(recordOf(job), 'last-page.png')
    if (days > KEEP.picture && existsSync(picture)) add(picture, 'picture of a form sent over a month ago')
    const folder = resumeOf(job)
    const declined = /^declined\b/i.test(job.note ?? '')
    // A folder with anything of yours in it stays.
    if (days > (declined ? KEEP.declined : KEEP.resume) && folder && statSync(folder).isDirectory() && readdirSync(folder).every((file) => OURS.test(file))) add(folder, declined ? 'resume for a job that was declined' : 'resume sent over six months ago')
  }
  const browser = at('private', 'browser')
  // Chrome keeps this file while it is open.
  if (!exists(join(browser, 'SingletonLock'))) {
    const caches = CACHES.map((name) => join(browser, name)).filter(existsSync).map((path) => ({ path, why: 'browser cache', bytes: size(path) }))
    if (caches.reduce((sum, item) => sum + item.bytes, 0) > KEEP.cacheMb * 1e6) found.push(...caches)
  }
  const sheets = at('data', 'lca')
  const old = (existsSync(sheets) ? readdirSync(sheets) : []).filter((name) => /^\d{4}Q\d\.xlsx$/.test(name)).sort().reverse().slice(KEEP.quarters)
  for (const name of old) add(join(sheets, name), 'sponsor file older than the last four quarters')
  return found
}

export const megabytes = (items) => `${(items.reduce((sum, item) => sum + item.bytes, 0) / 1e6).toFixed(1)} MB`

export function cleanUp(jobs, { preview = false, say = console.log, ...places }) {
  const found = leftovers(jobs, places)
  for (const why of new Set(found.map((item) => item.why))) {
    const items = found.filter((item) => item.why === why)
    say(`${preview ? 'Would remove' : 'Removed'}: ${why}, ${items.length} item${items.length === 1 ? '' : 's'}, ${megabytes(items)}`)
  }
  if (!preview) for (const { path } of found) rmSync(path, { recursive: true, force: true })
  return found
}
