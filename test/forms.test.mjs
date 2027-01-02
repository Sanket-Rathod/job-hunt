import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { Memory } from '../src/answers.mjs'
import { fingerprint } from '../src/apply.mjs'
import { differs } from '../src/form.mjs'
import { isWorkday } from '../src/login.mjs'
import { applyTo, openBrowser } from '../src/apply.mjs'
import { pages } from './pages.mjs'

let server, browser, base, resumePath
const received = []
before(async () => {
  server = createServer((request, response) => {
    if (request.url === '/save') return setTimeout(() => response.end('{}'), 1200)
    if (request.method === 'POST') {
      let body = ''
      request.on('data', (part) => (body += part)).on('end', () => (received.push({ path: request.url, ...JSON.parse(body) }), response.end('{}')))
      return
    }
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(pages[request.url.slice(1)] ?? 'This job is no longer available')
  }).listen(0, '127.0.0.1')
  await new Promise((done) => server.once('listening', done))
  base = `http://127.0.0.1:${server.address().port}`
  const folder = mkdtempSync(join(tmpdir(), 'job-hunt-'))
  resumePath = join(folder, 'alex-resume.pdf')
  writeFileSync(resumePath, '%PDF-1.4')
  browser = await openBrowser(join(folder, 'browser'), { headless: true })
})
after(async () => {
  await browser?.close()
  server?.closeAllConnections()
  server?.close()
})

const profile = {
  name: 'Alex Example', email: 'a@b.co', phone: '5550100', country: 'United States', city: 'Austin', state_name: 'Texas', linkedin: 'linkedin.com/in/alex',
  work: { country: 'United States', authorized: true, needs_sponsorship: true }, eeo: { gender: 'decline' },
  current_company: 'Example Company', current_title: 'Engineer', heard_from: ['Careers page'],
  education: [{ school: 'Example University', degree: 'Master', field: 'Computer Science', field_as: ['Computer Engineering'], gpa: '3.8', from: 2021, to: 2023 }],
}
const resume = { work: [{ company: 'Example Company', title: 'Engineer', location: 'Austin', dates: 'Jan 2022 - Present', bullets: ['Built things'] }, { company: 'Sample Studio', title: 'Developer', location: 'Remote', dates: 'Jun 2019 - Dec 2021', bullets: ['Made pages'] }] }

async function go(name, { answers = {}, ats, ...extra } = {}) {
  const asked = []
  let submitting = 0
  const job = { id: name, ats: ats ?? (name.startsWith('workday') ? 'workday' : 'greenhouse'), company: 'Acme', title: 'Engineer', applyUrl: `${base}/${name}` }
  const result = await applyTo(browser, job, {
    job, profile, resume, resumePath, memory: new Memory({}, () => {}), submit: true, interactive: true, settleMs: 250, formMs: 1000, uploadWait: 200, confirmMs: 2500, signInMs: 6000,
    say() {}, human: async () => false, draft: null,
    ask: async ({ question, options }) => (asked.push({ question, options }), Object.entries(answers).find(([key]) => question.includes(key))?.[1] ?? null),
    onSubmitting: () => submitting++, wasSubmitting: () => submitting > 0, ...extra,
  })
  return { result, asked, submitting, sent: received.filter((row) => row.path === `/${name}`) }
}

test('Ashby layout: fills, asks one unknown question, submits once', async () => {
  const { result, asked, sent } = await go('ashby', { answers: { 'time zone': 'Yes' } })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.deepEqual(asked.map((row) => row.question), ['Are you in an Americas time zone?'])
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].data, { name: 'Alex Example', email: 'a@b.co', auth: 'Yes', sponsor: 'Yes', zone: 'Yes', country: 'United States', file: 'alex-resume.pdf' })
})

test('Submit waits until the form has saved every answer', async () => {
  const { result, sent, submitting } = await go('saving', { answers: { 'time zone': 'Yes' } })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.deepEqual([sent.length, submitting], [1, 1])
})

test('Greenhouse layout: menus, checkboxes and follow-up questions', async () => {
  const { result, asked, sent } = await go('greenhouse', { answers: { 'hands-on': ['MCP', 'Tracing'], 'Which visa': 'CPT' } })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.deepEqual(sent[0].data, { first: 'Alex', last: 'Example', country: 'United States +1', phone: '5550100', sponsor: 'Yes', which: 'CPT', skills: ['MCP', 'Tracing'], gender: 'Decline To Self Identify', file: 'alex-resume.pdf' })
  assert.equal(asked.length, 2)
})

test('Workable layout: finds the resume box by its label', async () => {
  const { result, asked, sent } = await go('workable', { ats: 'workable' })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.deepEqual(sent[0].data, { first: 'Alex', last: 'Example', cover: '', file: 'alex-resume.pdf' })
  assert.equal(asked.length, 0)
})

test('Lever layout: text answers, radio buttons, optional survey left alone', async () => {
  const { result, asked, sent } = await go('lever')
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.deepEqual(sent[0].data, { name: 'Alex Example', auth: 'Yes', sponsor: 'Yes', relocate: '', age: '', file: 'alex-resume.pdf' })
  assert.equal(asked.length, 0)
})

test('an unanswered question stops the application before Submit', async () => {
  const { result, submitting, sent } = await go('ashby')
  assert.equal(result.status, 'needs-answer')
  assert.equal(submitting, 0)
  assert.equal(sent.length, 1, 'only the earlier test may have sent this form')
})

test('a practice run never submits', async () => {
  const { result, submitting } = await go('lever', { submit: false })
  assert.equal(result.status, 'filled')
  assert.equal(submitting, 0)
})

test('no confirmation is reported as unconfirmed and Submit is clicked once', async () => {
  const { result, sent } = await go('silent')
  assert.equal(result.status, 'unconfirmed')
  assert.equal(sent.length, 1)
})

test('a page with some other form on it is never submitted', async () => {
  const { result, submitting, sent } = await go('newsletter')
  assert.equal(result.status, 'failed')
  assert.equal(submitting, 0)
  assert.equal(sent.length, 0)
})

test('human checks, sign-in pages and closed jobs are not pushed through', async () => {
  assert.equal((await go('challenge')).result.status, 'blocked')
  assert.equal((await go('signin')).result.status, 'needs-signin')
  assert.equal((await go('gone')).result.status, 'closed')
})

test('an emailed code is typed by the person, and nothing is sent without it', async () => {
  const without = await go('code', { code: async () => '' })
  assert.equal(without.result.status, 'needs-code')
  assert.equal(without.sent.length, 0)
  const { result, sent } = await go('code', { code: async () => 'AB12' })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.equal(sent.length, 1)
})

test('assisted sites: fills a form inside a frame and leaves Submit to the person', async () => {
  const choices = ['', 's']
  const said = []
  const { result, submitting } = await go('framed', { ats: 'other', menu: async () => choices.shift(), say: (line) => said.push(line) })
  assert.equal(result.status, 'waiting')
  assert.equal(submitting, 0)
  assert.match(said.join(), /Filled 5 answers/)
})

test('assisted sites: a closed window is not an error', async () => {
  const { result } = await go('framed', { ats: 'other', menu: async () => { const spare = browser.pages; browser.pages = () => []; setTimeout(() => (browser.pages = spare), 300); return '' } })
  assert.equal(result.status, 'waiting', JSON.stringify(result))
})

test('Workday layout: waits for sign-in, fills each page from the resume, submits once', async () => {
  const { result, asked, sent } = await go('workday')
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.equal(asked.length, 0)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].data, {
    first: 'Alex', phoneType: 'Mobile', source: 'Careers Site', file: 'alex-resume.pdf',
    jobs: [['Engineer', 'Example Company', true, '01/2022'], ['Developer', 'Sample Studio', false, '06/2019']],
    schools: [['Example University', "Master's Degree", 'Computer Science', '2021', '2023']], sponsor: 'Yes',
  })
})

test('Workday without a person present never waits or submits', async () => {
  const { result, sent } = await go('workday', { interactive: false })
  assert.equal(result.status, 'needs-signin')
  assert.equal(sent.length, 1, 'only the earlier test may have sent this form')
})

const login = (accounts = {}, trusted = () => true) => ({ email: 'a@b.co', password: 'Job-hunt-pass-1', trusted, state: () => accounts.state, remember: (_, state) => (accounts.state = state) })

test('a form that shows a different choice is noticed', () => {
  assert.equal(differs({ type: 'menu', value: 'Recently separated veteran' }, 'I do not wish to self-identify'), true)
  assert.equal(differs({ type: 'menu', value: 'Yes' }, 'Yes'), false)
  assert.equal(differs({ type: 'combobox', value: '+1' }, 'United States +1'), false)
  assert.equal(differs({ type: 'radio', value: 'No' }, 'Yes'), true)
})

test('Workday with a saved password: creates the account, signs in and submits with nobody there', async () => {
  const accounts = {}
  const { result, sent } = await go('workday-new', { interactive: false, login: login(accounts) })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.equal(sent.length, 1)
  assert.equal(accounts.state, 'created')
  assert.doesNotMatch(JSON.stringify(result), /Job-hunt-pass-1/)
})

test('Workday with an older account: stops after one try and does not try again by itself', async () => {
  const accounts = {}
  const first = await go('workday-old', { interactive: false, login: login(accounts) })
  assert.equal(first.result.status, 'needs-signin')
  assert.match(first.result.note, /different password/)
  assert.equal(accounts.state, 'wrong')
  const said = []
  const second = await go('workday-old', { interactive: false, login: login(accounts), say: (line) => said.push(line) })
  assert.equal(second.result.status, 'needs-signin')
  assert.deepEqual(said, [], 'nothing was typed the second time')
})

test('the saved password is never typed outside Workday', async () => {
  const { result } = await go('workday-new', { interactive: false, login: login({}, isWorkday) })
  assert.equal(result.status, 'needs-signin')
  assert.match(result.note, /not on Workday/)
  for (const bad of ['http://acme.wd1.myworkdayjobs.com/x', 'https://myworkdayjobs.com.evil.com/', 'https://evilmyworkdayjobs.com/']) assert.equal(isWorkday(bad), false, bad)
  assert.equal(isWorkday('https://acme.wd1.myworkdayjobs.com/x'), true)
})

test('Workday: a press the page ignored is repeated', async () => {
  const other = { ...login({}), email: 'slow@b.co' }
  const { result, sent } = await go('workday-slow', { interactive: false, login: other })
  assert.equal(result.status, 'applied', JSON.stringify(result))
  assert.equal(sent.length, 1)
})

test('a checked application is sent only if nothing changed since', async () => {
  const seen = await go('workday-new', { interactive: false, submit: false, login: { ...login({}), email: 'check@b.co' } })
  assert.equal(seen.result.status, 'filled')
  assert.ok(seen.result.answers.some((row) => row.question === 'Work experience 1' && /Example Company/.test(row.value)))
  const approved = fingerprint(seen.result.answers, resume)
  const known = () => login({ state: 'created' })
  const before = seen.sent.length
  const changed = await go('workday-new', { interactive: false, approved: 'something else', login: { ...known(), email: 'check@b.co' } })
  assert.equal(changed.result.status, 'filled')
  assert.match(changed.result.note, /changed since you checked/)
  assert.equal(changed.sent.length, before, 'nothing was sent')
  const same = await go('workday-new', { interactive: false, approved, login: { ...known(), email: 'check@b.co' } })
  assert.equal(same.result.status, 'applied', JSON.stringify(same.result))
  assert.equal(same.sent.length, before + 1)
})

test('Workday: a choice missing from the last page stops the application', async () => {
  const { result, sent } = await go('workday-wrong')
  assert.equal(result.status, 'needs-answer')
  assert.match(result.missing.join(), /last page does not show "Yes"/)
  assert.equal(sent.length, 0)
})
