import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'job-hunt-'))
process.env.JOB_HUNT_HOME = home
const { nextPace, oneWorkday, scan, startPace, workdayMinute } = await import('../src/cli.mjs')
const { lock } = await import('../src/store.mjs')
const { pace, workdayServers } = await import('../src/sources.mjs')

test('Workday is read gently and left alone when it asks for fewer visits', async () => {
  for (const folder of ['private', 'data']) mkdirSync(join(home, folder))
  writeFileSync(join(home, 'private', 'profile.yml'), 'name: Alex Example\nemail: a@b.co\nphone: "1"\ncountry: United States\nsearch: { titles: [Senior Software Engineer, Software Engineer, Backend Engineer], max_age_days: 1, min_score: 0 }\n')
  writeFileSync(join(home, 'private', 'resume.md'), readFileSync(new URL('../templates/resume.md', import.meta.url)))
  writeFileSync(join(home, 'private', 'sources.yml'), `sources:\n${['one.wd1', 'two.wd1', 'three.wd1', 'four.wd5'].map((name) => `  - { type: workday, url: "https://${name}.myworkdayjobs.com/Jobs", company: ${name.split('.')[0]} }`).join('\n')}\n`)
  const old = new Date(Date.now() - 3 * 864e5).toISOString()
  writeFileSync(join(home, 'data', 'jobs.json'), JSON.stringify({ kept: { id: 'kept', company: 'Acme', title: 'Software Engineer', location: 'Austin, TX', url: 'https://example.com', status: 'new', fit: true, score: 90, postedAt: old, foundAt: new Date().toISOString(), description: 'Node.js' } }))
  const visits = []
  const real = globalThis.fetch
  let refuse = true
  pace.workdayMs = 5
  globalThis.fetch = async (url, options) => {
    const { host } = new URL(url)
    visits.push({ host, search: options.body && JSON.parse(options.body).searchText })
    if (refuse && host.startsWith('two.')) return new Response('<html>', { status: 429 })
    return Response.json({ jobPostings: [] })
  }
  const said = []
  try {
    await scan((line) => said.push(line))
    assert.deepEqual(visits, ['one.wd1', 'two.wd1', 'four.wd5'].map((name) => ({ host: `${name}.myworkdayjobs.com`, search: 'Software Engineer' })))
    assert.match(said.join('\n'), /2 boards were not read/)
    const memo = () => JSON.parse(readFileSync(join(home, 'data', 'scans.json'), 'utf8'))
    assert.deepEqual(Object.keys(memo().boards).map((url) => new URL(url).host.split('.')[0]), ['one', 'four'])
    // A job found under a wider age rule stays until the person decides.
    assert.equal(JSON.parse(readFileSync(join(home, 'data', 'jobs.json'), 'utf8')).kept.status, 'new')

    refuse = false
    visits.length = 0
    await scan(() => {})
    assert.deepEqual(visits.map(({ host }) => host.split('.')[0]), ['four'])

    writeFileSync(join(home, 'data', 'scans.json'), JSON.stringify({ ...memo(), paused: { 'wd1.myworkdayjobs.com': Date.now() - 1 } }))
    visits.length = 0
    await scan(() => {})
    assert.equal(visits.length, 4)
  } finally {
    globalThis.fetch = real
  }
})

test('Workday companies are read one by one when that is asked for', async () => {
  const profile = join(home, 'private', 'profile.yml')
  writeFileSync(profile, readFileSync(profile, 'utf8') + 'limits: { workday_seconds: 45 }\n')
  writeFileSync(join(home, 'data', 'scans.json'), JSON.stringify({ boards: { 'https://one.wd1.myworkdayjobs.com/Jobs': 5 } }))
  const visits = []
  const real = globalThis.fetch
  globalThis.fetch = async (url) => {
    const name = new URL(url).host.split('.')[0]
    visits.push(name)
    return name === 'two' ? new Response('<html>', { status: 429 }) : Response.json({ jobPostings: [] })
  }
  try {
    await scan(() => {})
    assert.deepEqual(visits, [])
    for (let turn = 0; turn < 4; turn++) await oneWorkday(() => {})
    // "two" refused, so its servers rest, and "four" is the only one left.
    assert.deepEqual(visits, ['two', 'four', 'four', 'four'])
    const unlock = lock()
    assert.equal(await oneWorkday(() => {}), null)
    unlock()
    assert.equal(visits.length, 4)
    // One refusal made it a step slower, so the next one is not due within this minute.
    const file = join(home, 'data', 'scans.json')
    const memo = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual([memo.workdayPace.seconds, memo.workdayPace.good], [60, 3])
    await workdayMinute(() => {}, { minuteMs: 30000 })
    assert.equal(visits.length, 4)
    // Due now: one is read, then it waits for the next minute.
    writeFileSync(file, JSON.stringify({ ...memo, workdayPace: { ...memo.workdayPace, at: 0 } }))
    await workdayMinute(() => {}, { minuteMs: 30000 })
    assert.equal(visits.length, 5)
    // Every server rests: it stops instead of trying on.
    writeFileSync(file, JSON.stringify({ ...memo, workdayPace: { ...memo.workdayPace, at: 0 }, paused: { 'wd1.myworkdayjobs.com': Date.now() + 1e6, 'wd5.myworkdayjobs.com': Date.now() + 1e6 } }))
    await workdayMinute(() => {}, { minuteMs: 30000 })
    assert.equal(visits.length, 5)
  } finally {
    globalThis.fetch = real
  }
})

test('every site gets time between requests, and rests after a refusal', async () => {
  const boards = (type, ...names) => names.map((board) => `  - { type: ${type}, board: ${board} }`).join('\n')
  writeFileSync(join(home, 'private', 'sources.yml'), `sources:\n${boards('greenhouse', 'a', 'b')}\n${boards('ashby', 'c', 'd')}\n`)
  writeFileSync(join(home, 'data', 'scans.json'), JSON.stringify({ boards: {} }))
  const visits = []
  const real = globalThis.fetch
  pace.siteMs = 600
  globalThis.fetch = async (url) => {
    const { host } = new URL(url)
    visits.push({ host, at: Date.now() })
    return host.includes('ashby') ? new Response('', { status: 429 }) : Response.json({ jobs: [] })
  }
  const said = []
  try {
    await scan((line) => said.push(line))
    assert.deepEqual(visits.map(({ host }) => host), ['boards-api.greenhouse.io', 'boards-api.greenhouse.io', 'api.ashbyhq.com'])
    assert.ok(visits[1].at - visits[0].at >= 590, String(visits[1].at - visits[0].at))
    assert.match(said.join('\n'), /ashby asked for fewer visits[\s\S]*2 boards were not read/)
  } finally {
    globalThis.fetch = real
  }
})

test('the Workday pace follows the answers', () => {
  let pace = startPace(45)
  assert.equal(pace.seconds, 45)
  for (let turn = 0; turn < 20; turn++) pace = nextPace(pace, 'read')
  assert.equal(pace.seconds, 30)
  for (let turn = 0; turn < 50; turn++) pace = nextPace(pace, 'read')
  assert.equal(pace.seconds, 15)
  // Refused at 15: back to 30, and 15 is not tried again until a day later.
  const now = Date.now()
  pace = nextPace(pace, 'refused', now)
  assert.deepEqual([pace.seconds, pace.good], [30, 0])
  for (let turn = 0; turn < 50; turn++) pace = nextPace(pace, 'read', now + 1000)
  assert.equal(pace.seconds, 30)
  assert.equal(nextPace(pace, 'read', now + 25 * 3600000).seconds, 15)
  for (let turn = 0; turn < 9; turn++) pace = nextPace(pace, 'refused')
  assert.equal(pace.seconds, 300)
  assert.equal(nextPace(pace, 'failed').good, 0)
})

test('companies on the same Workday servers are recognised', () => {
  assert.equal(workdayServers('https://acme.wd5.myworkdayjobs.com/Jobs'), 'wd5.myworkdayjobs.com')
  assert.equal(workdayServers('https://boards-api.greenhouse.io/v1'), null)
})
