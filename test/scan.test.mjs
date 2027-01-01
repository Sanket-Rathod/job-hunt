import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'job-hunt-'))
process.env.JOB_HUNT_HOME = home
const { nextPace, oneWorkday, scan, startPace, workdayMinute } = await import('../src/cli.mjs')
const { lock } = await import('../src/store.mjs')
const { pace, readBoard, workdayServers } = await import('../src/sources.mjs')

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

test('a cut connection gets one second try, and every failure is named with its reason', async () => {
  writeFileSync(join(home, 'private', 'sources.yml'), `sources:\n${['slept', 'gone', 'dead', 'fine'].map((board) => `  - { type: greenhouse, board: ${board} }`).join('\n')}\n`)
  writeFileSync(join(home, 'data', 'scans.json'), JSON.stringify({ boards: {} }))
  const visits = []
  const real = globalThis.fetch
  pace.siteMs = 1
  globalThis.fetch = async (url) => {
    const board = new URL(url).pathname.split('/')[3]
    visits.push(board)
    if (board === 'gone') return new Response('', { status: 404 })
    if (board === 'dead' || (board === 'slept' && visits.length === 1)) throw new Error('The operation was aborted due to timeout')
    return Response.json({ jobs: [] })
  }
  const said = []
  try {
    await scan((line) => said.push(line))
    assert.deepEqual(visits, ['slept', 'gone', 'dead', 'fine', 'slept', 'dead'])
    assert.match(said.join('\n'), /2 boards could not be read:\n {2}gone \(greenhouse:gone\): 404 from boards-api.greenhouse.io\n {2}dead \(greenhouse:dead\): The operation was aborted due to timeout/)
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
  assert.equal(pace.seconds, 30)
  pace = nextPace(pace, 'refused')
  assert.deepEqual([pace.seconds, pace.good], [45, 0])
  for (let turn = 0; turn < 9; turn++) pace = nextPace(pace, 'refused')
  assert.equal(pace.seconds, 300)
  assert.equal(nextPace(pace, 'failed').good, 0)
})

test('Workable, Recruitee and Rippling are read with few, slow visits', async () => {
  const visits = []
  const real = globalThis.fetch
  pace.smallMs = 300
  const rows = Array.from({ length: 12 }, (_, n) => ({ uuid: `u${n}`, name: n ? 'Software Engineer' : 'Nurse' }))
  globalThis.fetch = async (url) => {
    visits.push({ url, at: Date.now() })
    if (url.includes('workable')) return Response.json({ jobs: [{ title: 'Software Engineer', shortcode: 'AB1', published_on: '2026-12-30', url: 'https://apply.workable.com/j/AB1', application_url: 'https://apply.workable.com/j/AB1/apply', telecommuting: true, locations: [{ city: 'Austin', region: 'Texas', country: 'United States' }], description: '<p>Java</p>' }] })
    if (url.includes('recruitee')) return Response.json({ offers: [{ id: 7, title: 'Software Engineer', published_at: '2026-12-30 08:41:59 UTC', careers_url: 'https://two.recruitee.com/o/x', careers_apply_url: 'https://two.recruitee.com/o/x/c/new', location: 'Austin, Texas, United States', description: 'A', requirements: 'B' }] })
    const id = url.split('/jobs/')[1]
    return Response.json(id ? { uuid: id, name: 'Software Engineer', workLocations: ['CA', 'New York, NY'], createdOn: '2026-12-30T10:00:00-08:00', url: `https://ats.rippling.com/three/jobs/${id}`, description: { role: '<p>Go</p>' } } : [...rows, rows[1]])
  }
  const options = { wanted: (title) => /engineer/i.test(title), known: (id) => id === 'rippling:three:u1' }
  try {
    const [first] = await readBoard({ type: 'workable', board: 'one', company: 'One' }, options)
    assert.deepEqual([first.id, first.location, first.postedAt], ['workable:one:AB1', 'Austin, Texas, United States; Remote', '2026-12-30'])
    const [second] = await readBoard({ type: 'recruitee', board: 'two' }, options)
    assert.deepEqual([second.id, second.postedAt, second.description], ['recruitee:two:7', '2026-12-30T08:41:59.000Z', 'A\nB'])
    await readBoard({ type: 'recruitee', board: 'other' }, options)
    assert.ok(visits[2].at - visits[1].at >= 290, 'companies on Recruitee share one pace')
    const third = await readBoard({ type: 'rippling', board: 'three' }, options)
    // One visit for the list, and one for each of the first eight new jobs with a fitting title.
    assert.equal(visits.length, 3 + 1 + 8)
    assert.equal(third[0].id, 'rippling:three:u2')
    assert.equal(third[0].location, 'CA, US; New York, NY')
    assert.equal(third[0].applyUrl, 'https://ats.rippling.com/three/jobs/u2/apply')
    assert.ok(visits.slice(4).every((visit, index) => visit.at - visits[index + 3].at >= 290))
  } finally {
    globalThis.fetch = real
  }
})

test('companies on the same Workday servers are recognised', () => {
  assert.equal(workdayServers('https://acme.wd5.myworkdayjobs.com/Jobs'), 'wd5.myworkdayjobs.com')
  assert.equal(workdayServers('https://boards-api.greenhouse.io/v1'), null)
})

test('Eightfold career sites are read page by page until the jobs get old', async () => {
  const real = globalThis.fetch
  const now = Date.now() / 1000
  const asked = []
  pace.smallMs = 1
  const row = (id, hours, name = 'Software Engineer') => ({ id, name, postedTs: now - hours * 3600, standardizedLocations: ['Redmond, WA, US'] })
  globalThis.fetch = async (url) => {
    asked.push(url)
    if (url.includes('position_details')) return Response.json({ data: { jobDescription: '<p>Node.js</p>' } })
    if (url.includes('start=0')) return Response.json({ data: { positions: [...Array.from({ length: 8 }, (_, id) => row(id, 1, 'Nurse')), row(8, 2), row(9, 30)] } })
    throw new Error('should have stopped')
  }
  try {
    const source = { type: 'eightfold', host: 'jobs.example.com', board: 'example.com', company: 'Example' }
    const jobs = await readBoard(source, { maxAge: 1, wanted: (title) => /Engineer/.test(title) })
    assert.deepEqual(jobs.map((job) => [job.id, job.location, job.description.trim(), job.url]), [['eightfold:example.com:8', 'Redmond, WA, US', 'Node.js', 'https://jobs.example.com/careers/job/8']])
    assert.equal(asked.length, 2)
    globalThis.fetch = async () => new Response('Please try again later', { headers: { 'content-type': 'text/plain' } })
    await assert.rejects(readBoard(source, { maxAge: 1 }), /fewer visits/)
  } finally {
    globalThis.fetch = real
  }
})

test('sites that want few visits are skipped when a search starts again soon', async () => {
  const real = globalThis.fetch
  const visits = []
  Object.assign(pace, { smallMs: 1, siteMs: 1 })
  globalThis.fetch = async (url) => {
    visits.push(new URL(url).host)
    return Response.json({ jobs: [] })
  }
  try {
    writeFileSync(join(home, 'private', 'sources.yml'), 'sources:\n  - { type: greenhouse, board: acme }\n  - { type: workable, board: bolt }\n')
    await scan(() => {})
    assert.deepEqual([...visits].sort(), ['apply.workable.com', 'boards-api.greenhouse.io'])
    visits.length = 0
    await scan(() => {})
    assert.deepEqual(visits, ['boards-api.greenhouse.io'])
  } finally {
    globalThis.fetch = real
  }
})
