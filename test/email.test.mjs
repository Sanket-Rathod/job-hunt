import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Everything is written to a temporary folder, never to a real history. All emails are invented.
const home = mkdtempSync(join(tmpdir(), 'job-hunt-email-'))
process.env.JOB_HUNT_HOME = home
const { ARGS, matchEmail, parseStream, readEmail, searches } = await import('../src/email.mjs')
const { checkEmail, jobFolder, tryEmail } = await import('../src/cli.mjs')

const GMAIL = 'mcp__claude_ai_Gmail__'
const now = new Date('2026-05-20T12:00:00Z').getTime()
const job = (id, company, title, extra = {}) => ({ id, ats: id.split(':')[0], company, title, url: 'https://example.com', status: 'new', fit: true, score: 90, ...extra })
const mail = (id, sender, subject, snippet, date = '2026-05-18T10:00:00Z') => ({ id, sender, subject, snippet, date })
const row = (messageId, company, title = '', jobId = '') => ({ messageId, company, title, jobId })

/** What the claude command prints. */
function stream(emails, rows, { queries = searches(['Acme']), tool = 'search_threads', tools = [`${GMAIL}search_threads`], error = false } = {}) {
  const events = [{ type: 'system', subtype: 'init', tools }]
  queries.forEach((query, index) => {
    events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${index}`, name: GMAIL + tool, input: { query } }] } })
    events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${index}`, is_error: error, content: JSON.stringify({ threads: emails.map((email) => ({ id: email.id, messages: [email] })) }) }] } })
  })
  events.push({ type: 'result', is_error: false, result: `\`\`\`json\n${JSON.stringify(rows)}\n\`\`\`` })
  return events.map((event) => JSON.stringify(event)).join('\n')
}
const match = (jobs, emails, rows) => {
  const { matches, unclear } = matchEmail(jobs, parseStream(stream(emails, rows)), now)
  return { sure: matches.map((item) => item.job.id), ask: unclear.flatMap((item) => item.jobs), matches }
}

const amazon = job('amazon:20001234', 'Amazon', 'Software Engineer II, Maps')
const thanks = mail('m1', 'noreply@mail.amazon.jobs', 'Thank you for Applying to Amazon!', 'We received your application for Software Engineer II, Maps (ID: 20001234).')

test('a confirmation with the job number, or the company and exact title, is a match', () => {
  const byNumber = match([amazon, job('amazon:20009999', 'Amazon', 'Software Engineer II, Maps')], [thanks], [row('m1', 'Amazon', 'Software Engineer II, Maps', '20001234')])
  assert.deepEqual(byNumber.sure, ['amazon:20001234'])
  assert.equal(byNumber.matches[0].date, '2026-05-18T10:00:00.000Z')
  const email = mail('m2', 'jobs@acme.example', 'Thanks for applying to Acme', 'Your application for Backend Engineer, R&amp;D was received.')
  assert.deepEqual(match([job('ashby:acme:1a', 'Acme, Inc.', 'Backend Engineer, R&D')], [email], [row('m2', 'Acme', 'Backend Engineer, R&D')]).sure, ['ashby:acme:1a'])
})

test('unclear confirmations are only listed', () => {
  const email = mail('m3', 'jobs@acme.example', 'Thank you for applying to Acme', 'We received your application for Backend Engineer.')
  const two = [job('ashby:acme:1a', 'Acme', 'Backend Engineer'), job('ashby:acme:1b', 'Acme', 'Backend Engineer')]
  assert.deepEqual(match(two, [email], [row('m3', 'Acme', 'Backend Engineer')]), { sure: [], ask: ['ashby:acme:1a', 'ashby:acme:1b'], matches: [] })
  const longer = match([job('ashby:acme:1c', 'Acme', 'Backend Engineer II')], [email], [row('m3', 'Acme', 'Backend Engineer')])
  assert.deepEqual([longer.sure, longer.ask], [[], ['ashby:acme:1c']])
  const untitled = match([two[0]], [mail('m4', 'jobs@acme.example', 'Thank you for applying to Acme', 'We will be in touch.')], [row('m4', 'Acme')])
  assert.deepEqual([untitled.sure, untitled.ask], [[], ['ashby:acme:1a']])
  const otherNumber = match([amazon], [mail('m5', 'noreply@amazon.jobs', 'Thank you for applying to Amazon', 'Software Engineer II, Maps (ID: 20005678)')], [row('m5', 'Amazon', 'Software Engineer II, Maps', '20005678')])
  assert.deepEqual([otherNumber.sure, otherNumber.ask], [[], ['amazon:20001234']])
  const older = match([{ ...two[0], postedAt: '2026-05-20T00:00:00Z' }], [email], [row('m3', 'Acme', 'Backend Engineer')])
  assert.deepEqual([older.sure, older.ask], [[], ['ashby:acme:1a']])
})

test('what Claude claims counts only when the email itself says it', () => {
  const invented = { ...row('m1', 'Amazon', 'Software Engineer II, Maps', '20001234') }
  assert.deepEqual(match([amazon], [], [invented]).sure, [])
  assert.deepEqual(match([job('ashby:bolt:1', 'Bolt', 'Engineer')], [thanks], [row('m1', 'Bolt', 'Engineer')]).sure, [])
  const reminder = mail('m6', 'noreply@amazon.jobs', 'Amazon: one step left', 'Finish your application for Software Engineer II, Maps (ID: 20001234).')
  assert.deepEqual(match([amazon], [reminder], [row('m6', 'Amazon', 'Software Engineer II, Maps', '20001234')]).sure, [])
  // A result of a tool that is not allowed is not read.
  assert.deepEqual(parseStream(stream([thanks], [], { tool: 'get_draft' })).messages, {})
})

test('applications already on record are left alone', () => {
  const done = { ...amazon, status: 'applied', submittedAt: '2026-05-18T09:00:00Z' }
  const rows = [row('m1', 'Amazon', 'Software Engineer II, Maps', '20001234')]
  assert.deepEqual(match([done], [thanks], rows), { sure: [], ask: [], matches: [] })
  const untitled = mail('m7', 'noreply@amazon.jobs', 'Thank you for applying to Amazon', 'We will be in touch.')
  assert.deepEqual(match([done, job('amazon:20007777', 'Amazon', 'Engineer')], [untitled], [row('m7', 'Amazon')]).ask, [])
})

test('Claude may only search and read, and a search that did not happen is an error', async () => {
  const allowed = ARGS[ARGS.indexOf('--allowedTools') + 1].split(',')
  assert.deepEqual(allowed, [`${GMAIL}search_threads`, `${GMAIL}get_message`])
  assert.equal(ARGS[ARGS.indexOf('--permission-mode') + 1], 'dontAsk')
  assert.equal(ARGS[ARGS.indexOf('--tools') + 1], '')
  assert.ok(!ARGS.some((arg) => /bypass|skip-permissions/.test(arg)))
  await assert.rejects(readEmail(['Acme'], { ask: async () => stream([], [], { queries: [] }) }), /did not finish/)
  await assert.rejects(readEmail(['Acme'], { ask: async () => stream([], [], { error: true }) }), /did not finish/)
  await assert.rejects(readEmail(['Acme'], { ask: async () => stream([], [], { tools: [] }) }), /not connected/)
  assert.deepEqual(await readEmail([], { ask: () => assert.fail('nothing to look for') }), { rows: [], messages: {} })
})

test('the command marks the job once, moves its folder, and a preview changes nothing', async () => {
  const path = (name) => join(home, 'data', name)
  const read = () => JSON.parse(readFileSync(path('jobs.json'), 'utf8'))
  const profile = (extra) => writeFileSync(join(home, 'private', 'profile.yml'), `name: Alex Example\nemail: a@b.co\nphone: "1"\ncountry: United States\n${extra}`)
  for (const folder of ['private', 'data']) mkdirSync(join(home, folder))
  writeFileSync(join(home, 'private', 'resume.md'), '# Alex')
  writeFileSync(path('jobs.json'), JSON.stringify({ [amazon.id]: amazon }))
  writeFileSync(path('questions.json'), JSON.stringify([{ jobId: amazon.id, question: 'Why?' }]))
  mkdirSync(jobFolder(amazon), { recursive: true })
  const date = new Date(Date.now() - 864e5).toISOString()
  let calls = 0
  const ask = async () => {
    calls++
    return stream([{ ...thanks, date }], [row('m1', 'Amazon', 'Software Engineer II, Maps', '20001234')], { queries: searches(['Amazon']) })
  }
  const quiet = () => {}

  profile('')
  assert.equal(await checkEmail(quiet, { ask }), null)
  assert.equal(calls, 0)

  profile('check_email: true\n')
  await checkEmail(quiet, { ask, preview: true })
  assert.equal(read()[amazon.id].status, 'new')
  assert.ok(!existsSync(path('email.json')))

  const lines = []
  assert.equal(await tryEmail((line) => lines.push(line), { ask: async () => { throw new Error('offline') } }), null)
  assert.deepEqual(lines, ['Email was not checked: offline'])
  assert.equal(read()[amazon.id].status, 'new')

  await checkEmail(quiet, { ask })
  const saved = read()[amazon.id]
  assert.deepEqual([saved.status, saved.submittedAt, saved.emailId], ['applied', date, 'm1'])
  assert.ok(existsSync(jobFolder(amazon, 'Applied')))
  assert.deepEqual(JSON.parse(readFileSync(path('questions.json'), 'utf8')), [])
  await checkEmail(quiet, { ask })
  assert.deepEqual(read()[amazon.id], saved)
  assert.equal(calls, 2)
})
