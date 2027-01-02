import { execFile } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { parseDocument } from 'yaml'
import { memoryKey } from './answers.mjs'
import { forgetLogin, hasLogin, saveLogin } from './login.mjs'
import { OWN_BROWSER } from './apply.mjs'
import { hunt, lastSearch, moveToApplied, recordFolder, resumeFolder, load, needsAccount, openMemory, queue, retryable, run, settleQuestions } from './cli.mjs'
import { currentTimes, schedule } from './schedule.mjs'
import { skillsAsked } from './match.mjs'
import { at, Jobs, readJson, ROOT, writeJson } from './store.mjs'

export const PORT = Number(process.env.JOB_HUNT_PORT ?? 4573)
const NOTES = () => at('private', 'work-points.md')
const openPage = (address) => execFile(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [address], () => {})

// What the "My details" form can change. Work permission answers are left to the file, where they are explained.
const DETAILS = ['email', 'phone', 'address', 'postal_code', 'linkedin', 'github', 'website', 'notice_period', 'heard_from']
const PROFILE = () => at('private', 'profile.yml')

function readDetails() {
  const profile = parseDocument(readFileSync(PROFILE(), 'utf8')).toJS() ?? {}
  return Object.fromEntries(DETAILS.map((key) => [key, [profile[key] ?? ''].flat().join(', ')]))
}

function saveDetails(details) {
  const doc = parseDocument(readFileSync(PROFILE(), 'utf8'))
  if (doc.errors.length) throw new Error('profile.yml has a mistake in it, so nothing was saved.')
  for (const key of DETAILS) {
    if (typeof details[key] !== 'string') continue
    const value = details[key].replace(/\s+/g, ' ').trim().slice(0, 300)
    if (key === 'email' && !/^\S+@\S+\.\S+$/.test(value)) throw new Error('Type a full email address.')
    if (key === 'phone' && value.replace(/\D/g, '').length < 7) throw new Error('Type a full phone number.')
    doc.set(key, key === 'heard_from' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value)
  }
  const temporary = `${PROFILE()}.tmp`
  writeFileSync(temporary, doc.toString({ lineWidth: 0 }), { mode: 0o600 })
  renameSync(temporary, PROFILE())
}

/** One piece of work at a time, with its messages and the question it is waiting on. */
class Worker {
  busy = null
  lines = []
  prompt = null
  stopping = false
  say = (text) => {
    this.lines.push(...String(text).split('\n').filter((line) => line.trim()))
    this.lines = this.lines.slice(-200)
  }
  running = []
  line = Promise.resolve()
  asking = Promise.resolve()
  /** One question at a time, also when a click is worked on next to a search. */
  wait(prompt) {
    return (this.asking = this.asking.then(() => new Promise((done) => (this.prompt = { id: Math.random().toString(36).slice(2), ...prompt, done }))))
  }
  answer(id, value) {
    if (this.prompt?.id !== id) return false
    const { done } = this.prompt
    this.prompt = null
    done(value)
    return true
  }
  stop() {
    this.stopping = true
    if (this.prompt) this.answer(this.prompt.id, null)
  }
  io() {
    return {
      say: this.say,
      stopped: () => this.stopping,
      ask: ({ question, options, multiple, essay, job }) => this.wait({ kind: 'question', title: `${job.company} asks`, message: question, options, multiple, essay }),
      human: async (message, job) => Boolean(await this.wait({ kind: 'done', title: job.company, message })),
      code: async (job) => (await this.wait({ kind: 'code', title: job.company, message: 'Check your email for a code from this company and type it here.' })) ?? '',
      menu: async (message, job) => (await this.wait({ kind: 'assist', title: `${job.company} - ${job.title}`, message })) ?? 's',
    }
  }
  /** With `next`, a click made during other work is not refused: clicks go one after another, each as soon as the work steps aside. */
  start(name, work, { next = false } = {}) {
    if (this.busy && !next) throw new Error('Something is already running. Wait for it to finish, or press Stop.')
    if (!this.busy) Object.assign(this, { lines: [], stopping: false })
    this.running.push(name)
    this.busy = name
    const going = next ? (this.line = this.line.then(work)) : work()
    const ended = going.catch((error) => this.say(`Problem: ${error.message}`)).finally(() => {
      this.running.splice(this.running.indexOf(name), 1)
      this.busy = this.running.at(-1) ?? null
      if (!this.busy) this.prompt = null
    })
    if (next) this.line = ended
  }
}

const view = (job) => ({ id: job.id, company: job.company, title: job.title, location: job.location, salary: job.salary, url: job.url, score: job.score || null, matched: job.matched ?? [], gaps: job.matched && job.description ? skillsAsked(job).filter((term) => !job.matched.includes(term)) : [], wage: job.wage, filed: job.filed, asking: job.asking, sponsor: job.sponsor, note: job.note, missing: job.missing, submittedAt: job.submittedAt, status: job.status, signin: needsAccount(job), own: OWN_BROWSER.includes(job.ats), folder: Boolean(resumeFolder(job)) })

/** The same question from several companies is shown once. */
function openQuestions(jobs) {
  const groups = new Map()
  for (const row of readJson(at('data', 'questions.json'), [])) {
    const job = jobs.all[row.jobId]
    if (!job) continue
    const key = row.essay ? `${row.jobId}:${row.question}` : `${memoryKey(row.question, job)}:${(row.options ?? []).join('|')}`
    const group = groups.get(key) ?? { key, question: row.question, options: row.options, multiple: row.multiple, essay: row.essay, companies: [] }
    group.companies.push(job.company)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => ({ ...group, companies: [...new Set(group.companies)] })).sort((a, b) => b.companies.length - a.companies.length)
}

function answerQuestion({ key, value, everywhere }) {
  const jobs = new Jobs()
  const group = openQuestions(jobs).find((row) => row.key === key)
  if (!group) throw new Error('That question was already answered.')
  const values = [value].flat()
  if (!values.length || values.some((one) => typeof one !== 'string' || !one.trim() || (group.options?.length && !group.options.includes(one)))) throw new Error('Choose or type an answer first.')
  const memory = openMemory(load().resumeText)
  const pending = readJson(at('data', 'questions.json'), [])
  const left = pending.filter((row) => {
    const job = jobs.all[row.jobId]
    if (!job) return false
    const mine = row.essay ? `${row.jobId}:${row.question}` : `${memoryKey(row.question, job)}:${(row.options ?? []).join('|')}`
    if (mine !== key) return true
    memory.set(row.question, job, value, everywhere !== false && !row.essay)
    return false
  })
  writeJson(at('data', 'questions.json'), left)
  for (const job of jobs.list('needs-answer')) if (!left.some((row) => row.jobId === job.id)) jobs.set(job.id, { status: 'new', missing: [] })
  return jobs.list('new').filter((job) => pending.some((row) => row.jobId === job.id))
}

/** What was filled in, for the person to check before it is sent. */
const answersOf = (job) => readJson(join(recordFolder(job), 'application.json'), {}).answers?.map((row) => ({ question: row.question, value: [row.value].flat().join(', '), from: row.from })) ?? []

const actions = (worker) => ({
  submit: ({ id }) => {
    if (new Jobs().all[id]?.status !== 'review') throw new Error('That job is not ready to submit.')
    worker.start('Submitting', async () => {
      await run([], { io: worker.io(), jobId: id, approved: true })
      worker.say('Finished.')
    }, { next: true })
  },
  redo: ({ id }) => {
    if (new Jobs().all[id]?.status !== 'review') throw new Error('That job is not ready to check.')
    worker.start('Filling in again', async () => {
      await run([], { io: worker.io(), jobId: id, first: (jobs) => jobs.set(id, { status: 'new', note: undefined }) })
      worker.say('Finished.')
    }, { next: true })
  },
  search: () => worker.start('Finding jobs and filling them in', async () => {
    await hunt(worker.io())
    worker.say('Finished. Jobs that are ready wait under Review.')
  }),
  apply: ({ id }) => {
    const job = new Jobs().all[id] ?? {}
    const signin = id && needsAccount(job)
    // A job that got stuck before is opened in a window, so you can finish it.
    const show = Boolean(id) && ['needs-answer', 'needs-code', 'needs-signin', 'blocked', 'failed'].includes(job.status)
    worker.start('Applying', async () => {
      await run([], { io: worker.io(), jobId: id, accounts: signin, show, first: retryable })
      worker.say('Finished.')
    })
  },
  // The job opens in your everyday browser, next to the resume to attach.
  own: ({ id }) => {
    const job = new Jobs().all[id]
    if (!OWN_BROWSER.includes(job?.ats) || !/^https:\/\//.test(job.applyUrl)) throw new Error('This job is not applied to in your own browser.')
    const path = resumeFolder(job)
    if (path) openPage(path)
    openPage(job.applyUrl)
  },
  sent: ({ id }) => {
    const jobs = new Jobs()
    const job = jobs.all[id]
    if (!OWN_BROWSER.includes(job?.ats) || !['new', 'failed'].includes(job.status)) throw new Error('That job cannot be marked as sent.')
    jobs.set(id, { status: 'applied', submittedAt: new Date().toISOString(), note: 'You submitted this one.' })
    moveToApplied(job)
  },
  stop: () => worker.stop(),
  reply: ({ id, value, shared }) => worker.answer(id, value === null || typeof value === 'boolean' || worker.prompt?.kind !== 'question' ? value : { value, shared: shared !== false && !worker.prompt.essay }),
  answer: (request) => {
    const ready = answerQuestion(request)
    // The last question of a job was answered, so fill it in for review. Without the review step this would send it, so then it waits for you.
    if (load().profile.review_before_submit !== true) return
    for (const job of ready.filter((job) => !needsAccount(job))) worker.start(`Filling in ${job.company}`, () => run([], { io: worker.io(), jobId: job.id }), { next: true })
  },
  skip: ({ id }) => {
    const jobs = new Jobs()
    if (!jobs.all[id]) throw new Error('That job is gone.')
    jobs.set(id, { status: 'skipped', note: 'Skipped by you.' })
    writeJson(at('data', 'questions.json'), readJson(at('data', 'questions.json'), []).filter((row) => row.jobId !== id))
  },
  details: saveDetails,
  checks: ({ on }) => {
    const doc = parseDocument(readFileSync(PROFILE(), 'utf8'))
    doc.set('review_before_submit', on === true)
    writeFileSync(PROFILE(), doc.toString({ lineWidth: 0 }), { mode: 0o600 })
  },
  login: ({ password }) => (password === null ? forgetLogin() : saveLogin(load().profile.email, password)),
  points: ({ text }) => writeFileSync(NOTES(), String(text).slice(0, 200000), { mode: 0o600 }),
  schedule: ({ times }) => schedule(String(times).trim() ? [times] : ['off'], () => {}),
  folder: ({ id }) => {
    const job = id && new Jobs().all[id]
    const path = job ? resumeFolder(job) : at('To Apply')
    if (path && existsSync(path)) openPage(path)
  },
})

export function serve({ port = PORT, idleMs = 30 * 60000 } = {}) {
  const worker = new Worker()
  try {
    const { profile, resumeText } = load()
    settleQuestions(new Jobs(), profile, openMemory(resumeText))
  } catch {
    // Nothing is set up yet. The page itself says what is missing.
  }
  const doing = actions(worker)
  let seen = Date.now()
  const server = createServer(async (request, response) => {
    const send = (status, body, type = 'application/json') => response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" }).end(type === 'application/json' ? JSON.stringify(body) : body)
    // Only this computer's own page may talk to it, not a website open in another tab.
    const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`]
    if (!own.includes(request.headers.host)) return send(403, { error: 'Not allowed.' })
    seen = Date.now()
    try {
      if (request.method === 'GET') {
        if (request.url === '/') return send(200, readFileSync(join(ROOT, 'web', 'index.html')), 'text/html')
        if (request.url === '/page.js') return send(200, readFileSync(join(ROOT, 'web', 'page.js')), 'text/javascript')
        if (request.url === '/api/state') {
          const jobs = new Jobs()
          const { done, ...prompt } = worker.prompt ?? {}
          return send(200, {
            busy: worker.busy, lines: worker.lines, prompt: worker.prompt ? prompt : null, questions: openQuestions(jobs), times: currentTimes(), search: lastSearch(), login: hasLogin(),
            waiting: queue(jobs).map(view), review: jobs.list('review').map((job) => ({ ...view(job), answers: answersOf(job), filledAt: job.filledAt, picture: existsSync(join(recordFolder(job), 'last-page.png')) })), checks: parseDocument(readFileSync(PROFILE(), 'utf8')).get('review_before_submit') === true, help: jobs.list('needs-answer', 'needs-code', 'needs-signin', 'blocked', 'unconfirmed', 'failed').map(view),
            applied: jobs.list('applied').map(view).sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt))),
          })
        }
        if (request.url.startsWith('/api/picture?')) {
          // The picture shows personal details, so only this page may load it.
          const job = new Jobs().all[new URL(request.url, 'http://x').searchParams.get('id')]
          const path = job && join(recordFolder(job), 'last-page.png')
          if (!['same-origin', 'none'].includes(request.headers['sec-fetch-site']) || !path || !existsSync(path)) return send(404, { error: 'Not found.' })
          return response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }).end(readFileSync(path))
        }
        if (request.url === '/api/details') return send(200, readDetails())
        if (request.url === '/api/points') return send(200, { text: existsSync(NOTES()) ? readFileSync(NOTES(), 'utf8') : '' })
        return send(404, { error: 'Not found.' })
      }
      if (request.method !== 'POST' || !own.some((host) => request.headers.origin === `http://${host}`) || !/^application\/json/.test(request.headers['content-type'] ?? '')) return send(403, { error: 'Not allowed.' })
      const action = Object.hasOwn(doing, request.url.slice(5)) && request.url.startsWith('/api/') ? doing[request.url.slice(5)] : null
      if (!action) return send(404, { error: 'Not found.' })
      let body = ''
      for await (const part of request) if ((body += part).length > 1e6) return send(413, { error: 'Too long.' })
      await action(JSON.parse(body || '{}'))
      send(200, { ok: true })
    } catch (error) {
      send(400, { error: error.message })
    }
  })
  // Close by itself when the page has been shut for a while.
  const timer = setInterval(() => {
    if (!worker.busy && Date.now() - seen > idleMs) {
      clearInterval(timer)
      server.close()
      server.closeAllConnections()
    }
  }, 60000)
  timer.unref()
  return new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', () => done({ server, worker })))
}

export async function open({ quiet = false } = {}) {
  const address = `http://127.0.0.1:${PORT}/`
  try {
    await serve()
    console.log(`Job Hunt is open at ${address}`)
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error
  }
  if (!quiet) openPage(address)
}
