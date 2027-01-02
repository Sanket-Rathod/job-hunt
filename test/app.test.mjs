import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'

// Everything is written to a temporary folder, never to a real history.
const home = mkdtempSync(join(tmpdir(), 'job-hunt-app-'))
process.env.JOB_HUNT_HOME = home
const { serve } = await import('../src/app.mjs')
const { daily, makeResume, recordFolder, resumeFolder, sameCompany, sameRole } = await import('../src/cli.mjs')
const { hasLogin, keychain, openLogin } = await import('../src/login.mjs')
const { plist, readTimes } = await import('../src/schedule.mjs')
const { chooseSkills, parsePoints, parseSkills, tailorDocx } = await import('../src/docx.mjs')
const { docxHtml, onePagePdf, pageCount } = await import('../src/pdf.mjs')
const { readZip, writeZip } = await import('../src/zip.mjs')

const resumeText = readFileSync(new URL('../templates/resume.md', import.meta.url), 'utf8')
const read = (name) => JSON.parse(readFileSync(join(home, 'data', name), 'utf8'))
const row = (jobId, question, extra = {}) => ({ jobId, question, options: ['Yes', 'No'], ...extra })
let app, port
before(async () => {
  for (const folder of ['private', 'data']) mkdirSync(join(home, folder))
  writeFileSync(join(home, 'private', 'profile.yml'), 'name: Alex Example\nemail: a@b.co\nphone: "1"\ncountry: United States\nsearch: { titles: [Engineer] }\n')
  writeFileSync(join(home, 'private', 'resume.md'), resumeText)
  const job = (id, company) => ({ id, ats: 'ashby', company, title: 'Engineer', url: 'https://example.com', status: 'needs-answer', fit: true, score: 90 })
  writeFileSync(join(home, 'data', 'jobs.json'), JSON.stringify({ a: job('a', 'Acme'), b: job('b', 'Bolt') }))
  writeFileSync(join(home, 'data', 'questions.json'), JSON.stringify([row('a', 'Can you travel?'), row('b', 'Can you travel?'), row('b', 'Tell us more', { options: [], essay: true })]))
  app = await serve({ port: 0 })
  port = app.server.address().port
})
after(() => {
  app?.server.closeAllConnections()
  app?.server.close()
})

const ask = (method, path, { headers = {}, body } = {}) => new Promise((done, fail) => {
  const call = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (response) => {
    let text = ''
    response.on('data', (part) => (text += part)).on('end', () => done({ status: response.statusCode, text }))
  }).on('error', fail)
  call.end(body && JSON.stringify(body))
})
const post = (path, body, origin = `http://127.0.0.1:${port}`) => ask('POST', path, { body, headers: { origin, 'content-type': 'application/json' } })

test('other websites cannot read or control the page', async () => {
  assert.equal((await ask('GET', '/api/state', { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await post('/api/apply', {}, 'https://evil.example')).status, 403)
  assert.equal((await ask('POST', '/api/apply', { body: {} })).status, 403)
  assert.equal((await post('/api/constructor', {})).status, 404)
})

test('one answer covers every company that asked the same thing', async () => {
  const state = JSON.parse((await ask('GET', '/api/state')).text)
  assert.equal(state.questions.length, 2)
  assert.deepEqual(state.questions[0].companies, ['Acme', 'Bolt'])
  assert.equal((await post('/api/answer', { key: state.questions[0].key, value: 'Maybe' })).status, 400)
  assert.equal((await post('/api/answer', { key: state.questions[0].key, value: 'Yes' })).status, 200)
  assert.equal(read('jobs.json').a.status, 'new')
  assert.equal(read('jobs.json').b.status, 'needs-answer')
  assert.equal(read('questions.json').length, 1)
})

test('the page passes questions to the person and Stop ends the wait', async () => {
  const io = app.worker.io()
  const job = { company: 'Acme', title: 'Engineer' }
  const waiting = io.ask({ question: 'Shoe size?', options: [], job })
  const { prompt } = JSON.parse((await ask('GET', '/api/state')).text)
  assert.equal(prompt.message, 'Shoe size?')
  await post('/api/reply', { id: prompt.id, value: '9', shared: false })
  assert.deepEqual(await waiting, { value: '9', shared: false })
  const code = io.code(job)
  await post('/api/stop', {})
  assert.equal(await code, '')
})

test('questions the details can answer are not asked again', async () => {
  const { settleQuestions } = await import('../src/cli.mjs')
  const { Jobs, readJson, writeJson } = await import('../src/store.mjs')
  const [jobsFile, questionsFile] = ['jobs.json', 'questions.json'].map((name) => join(home, 'data', name))
  const saved = [readJson(jobsFile, {}), readJson(questionsFile, [])]
  writeJson(jobsFile, { s: { id: 's', company: 'Acme', status: 'needs-answer' }, t: { id: 't', company: 'Bolt', status: 'needs-answer' } })
  writeJson(questionsFile, [{ jobId: 's', question: 'School*', options: Array(100).fill('Another School') }, { jobId: 's', question: 'Discipline*', options: ['Physics', 'Art'] }, { jobId: 't', question: 'Shoe size?', options: [] }])
  const jobs = new Jobs()
  settleQuestions(jobs, { education: [{ school: 'Example University', degree: 'Bachelor', field: 'Physics', to: 2015 }] }, { get: () => undefined })
  assert.deepEqual(readJson(questionsFile, []).map((row) => row.question), ['Shoe size?'])
  assert.deepEqual([jobs.all.s.status, jobs.all.t.status], ['new', 'needs-answer'])
  writeJson(jobsFile, saved[0])
  writeJson(questionsFile, saved[1])
})

test('only a job applied to in your own browser can be marked as sent by hand', async () => {
  const file = join(home, 'data', 'jobs.json')
  const before = readFileSync(file, 'utf8')
  writeFileSync(file, JSON.stringify({ g: { id: 'g', ats: 'google', company: 'Google', title: 'Engineer', status: 'new' }, r: { id: 'r', ats: 'rippling', company: 'Beta', title: 'Engineer', status: 'new' }, h: { id: 'h', ats: 'ashby', company: 'Acme', title: 'Engineer', status: 'new' } }))
  assert.equal((await post('/api/sent', { id: 'h' })).status, 400)
  assert.equal((await post('/api/own', { id: 'h' })).status, 400)
  assert.equal((await post('/api/sent', { id: 'g' })).status, 200)
  assert.equal((await post('/api/sent', { id: 'r' })).status, 200)
  assert.deepEqual([read('jobs.json').g.status, read('jobs.json').r.status], ['applied', 'applied'])
  writeFileSync(file, before)
})

test('a click during other work waits its turn instead of being refused', async () => {
  const { worker } = app
  const order = []
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  worker.start('Search', async () => { await pause(120); order.push('search') })
  assert.throws(() => worker.start('Search', async () => {}), /already running/)
  worker.start('Submit', async () => { await pause(40); order.push('first') }, { next: true })
  worker.start('Submit', async () => { throw new Error('no') }, { next: true })
  worker.start('Submit', async () => order.push('second'), { next: true })
  await pause(250)
  assert.deepEqual(order, ['first', 'second', 'search'])
  assert.equal(worker.busy, null)
  assert.match(worker.lines.join(), /Problem: no/)
})

const paragraph = (text, bullet) => `<w:p>${bullet ? '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>' : ''}<w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`
const word = (...rows) => writeZip([{ name: 'word/document.xml', data: Buffer.from(`<w:document><w:body>${rows.join('')}<w:sectPr/></w:body></w:document>`) }, { name: 'word/styles.xml', data: Buffer.from('<same/>') }])

test('a Word resume keeps its design and gets the best points', () => {
  const source = word(paragraph('Acme 2020'), paragraph('Built Java services for payments', true), paragraph('Wrote internal reports for the sales team', true), paragraph('SKILLS').replace('<w:p>', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'), paragraph('Java', true))
  const points = parsePoints('## Acme\n- Ran **Kafka** & streams\n## Other\n- Kafka at a different company')
  const made = tailorDocx(source, { work: [{ company: 'Acme', bullets: [] }] }, { title: 'Engineer', description: 'Kafka streams' }, points)
  const files = readZip(made.data)
  const xml = files[0].data.toString()
  assert.equal(files[1].data.toString(), '<same/>')
  assert.deepEqual(made.resume.work[0].bullets, ['Built Java services for payments', 'Ran Kafka & streams'], 'your first point stays on top')
  assert.match(xml, /<w:b\/><w:sz w:val="20"\/><\/w:rPr><w:t xml:space="preserve">Kafka</)
  assert.match(xml, /Built Java services/)
  assert.match(xml, />Java<\/w:t>/)
  assert.doesNotMatch(xml, /sales team|different company/)
  assert.ok(xml.endsWith('<w:sectPr/></w:body></w:document>'))
})

test('points cover different needs of the job, and wanted skills come first', () => {
  const skills = '<w:p><w:r><w:t>Languages:</w:t></w:r><w:r><w:t xml:space="preserve"> Java, C++, Python</w:t></w:r></w:p>'
  const cloud = '<w:p><w:r><w:t>Cloud:</w:t></w:r><w:r><w:t xml:space="preserve"> Azure, AWS (EC2, Lambda)</w:t></w:r></w:p>'
  const source = word(paragraph('Acme 2020'), paragraph('Led the core platform team and its many services', true), paragraph('Wrote reports for sales people, monthly', true), paragraph('Kept the office printers in good order', true), paragraph('SKILLS').replace('<w:p>', '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'), skills, cloud)
  const points = parsePoints('## Acme\n- Built Python tools and Python tests\n- Built Python jobs, more Python\n- Ran Redis caches')
  const resume = { work: [{ company: 'Acme', bullets: [] }], skills: [{ group: 'Languages', items: [] }, { group: 'Cloud', items: [] }] }
  const made = tailorDocx(source, resume, { title: 'Engineer', description: 'Python, Redis, AWS, Lambda' }, points)
  assert.deepEqual(made.resume.work[0].bullets.slice(1).sort(), ['Built Python tools and Python tests', 'Ran Redis caches'])
  const xml = readZip(made.data)[0].data.toString()
  assert.match(xml, /> Python, Java, C\+\+</)
  assert.match(xml, /> AWS \(Lambda, EC2\), Azure</)
})

test('each job gets a resume folder, whatever its name contains', async () => {
  writeFileSync(join(home, 'private', 'resume.docx'), word(paragraph('Example Company'), paragraph('Built things', true)))
  const { path } = await makeResume({ company: 'A/B: Co', title: '../../Engineer', location: '', url: '' }, { name: 'Alex Example' }, resumeText)
  assert.ok(path.startsWith(join(home, 'To Apply')) && existsSync(path))
  assert.match(path, /Alex_Example_Resume\.pdf$/)
  assert.equal(pageCount(readFileSync(path)), 1)
})

test('skill lines follow the job, with the same number of lines', () => {
  const bank = parseSkills(parsePoints('## Skills\n- AI [LLM, GenAI, machine learning]: OpenAI API, MCP, Docker\n- Backend: Kafka, Redis\n## Acme\n- AI: not a skill line'))
  assert.deepEqual(bank.map((group) => group.group), ['AI', 'Backend'])
  const rows = [{ group: 'Languages', items: ['Java', 'Python'] }, { group: 'Backend', items: ['Node.js', 'GraphQL'] }, { group: 'Frontend', items: ['React', 'CSS'] }, { group: 'Tools', items: ['Docker', 'Git'] }]
  const choose = (title, description) => chooseSkills(rows, bank, { title, description }, () => 0)
  const ai = choose('LLM Engineer', 'Python and Kafka')
  assert.equal(ai.length, rows.length)
  assert.deepEqual(ai.map((row) => row.group), ['Languages', 'Backend', 'AI', 'Tools'])
  assert.deepEqual(ai[1].items, ['Kafka', 'Node.js', 'GraphQL'])
  assert.deepEqual(ai[3].items, ['Git'], 'a skill is listed once')
  // One passing mention changes nothing.
  assert.deepEqual(choose('Engineer', 'We use an LLM to write notes. React, Docker.').map((row) => row.group), rows.map((row) => row.group))
  const long = chooseSkills([{ group: 'Backend', items: ['Node.js'] }], [{ group: 'Backend', also: [], items: Array.from({ length: 40 }, (_, index) => `Skill${index}`) }], { title: 'Engineer', description: Array.from({ length: 40 }, (_, index) => `Skill${index}`).join(' ') }, () => 0)
  assert.ok(`Backend: ${long[0].items.join(', ')}`.length <= 118)
})

test('a skill line that Word cut into pieces is still tailored', () => {
  const piece = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
  const made = tailorDocx(word(`<w:p>${['Dev', 'Ops', ':', ' Git, ', 'Docker', ', Kafka'].map(piece).join('')}</w:p>`), { work: [], skills: [{ group: 'DevOps', items: [] }] }, { title: 'Engineer', description: 'Kafka and Docker' })
  assert.deepEqual(made.resume.skills, [{ group: 'DevOps', items: ['Docker', 'Kafka', 'Git'] }])
  assert.match(readZip(made.data)[0].data.toString().replace(/<[^>]+>/g, ''), /^DevOps: Docker, Kafka, Git$/)
})

test('bullets keep the indent Word stores with the list', () => {
  const files = readZip(word(paragraph('Built things', true)))
  files.push({ name: 'word/numbering.xml', data: Buffer.from('<w:numbering><w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:pPr><w:ind w:left="400" w:hanging="260"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num></w:numbering>') })
  const { html } = docxHtml(writeZip(files))
  assert.match(html, /0pt 20pt;text-indent:-13pt/)
  assert.match(html, /<em style="width:13pt">/)
})

test('a resume always becomes one page, or is refused', async () => {
  const lines = (count) => word(...Array.from({ length: count }, (_, index) => paragraph(`Built service number ${index}`, true)))
  const short = await onePagePdf(lines(20))
  assert.equal(short.tight, 1)
  assert.equal(pageCount(short.pdf), 1)
  // One line too many for the page is solved by tighter lines.
  const long = await onePagePdf(lines(55))
  assert.ok(long.tight < 1)
  assert.equal(pageCount(long.pdf), 1)
  assert.equal(await onePagePdf(lines(90)), null)
})

test('a sent job still opens its resume folder', async () => {
  const job = { company: 'Sent Co', title: 'Engineer', location: '', url: '' }
  assert.equal(resumeFolder(job), undefined)
  await makeResume(job, { name: 'Alex Example' }, resumeText)
  const before = resumeFolder(job)
  assert.ok(before.startsWith(join(home, 'To Apply')))
  mkdirSync(join(home, 'Applied'), { recursive: true })
  renameSync(before, before.replace('To Apply', 'Applied'))
  assert.ok(resumeFolder(job).startsWith(join(home, 'Applied')))
})

test('several run times are accepted and bad ones are refused', () => {
  assert.deepEqual(readTimes(['8:00, 17:30']), [[8, 0], [17, 30]])
  assert.throws(() => readTimes(['25:00']), /not a time/)
  assert.equal(plist([[8, 0], [17, 30]]).match(/<key>Hour<\/key>/g).length, 2)
  const slow = plist([], { args: ['workday'], every: 120 })
  assert.match(slow, /<key>StartInterval<\/key><integer>120<\/integer>/)
  assert.doesNotMatch(slow, /StartCalendarInterval/)
})

test('the page tells how the last search ended, also when it failed or was cut off', async () => {
  const file = join(home, 'data', 'last-search.json')
  const code = readFileSync(new URL('../web/page.js', import.meta.url), 'utf8')
  const searchLine = new Function(`${code.slice(code.indexOf('function searchLine'), code.indexOf('function draw()'))}; return searchLine`)()
  const line = async () => searchLine({ ...JSON.parse((await ask('GET', '/api/state')).text), times: ['06:00', '18:00'] }, new Date(2027, 0, 1, 15))
  const startedAt = new Date(2027, 0, 1, 14).toISOString()
  const said = async (record) => {
    writeFileSync(file, JSON.stringify({ startedAt, ...record }))
    return line()
  }
  assert.equal(await line(), 'No search yet. Next: today 6:00 PM.')
  assert.equal(await said({ finishedAt: startedAt, fits: 1, unread: 12 }), 'Last search: today 2:00 PM, 1 new job, 12 boards not read. Next: today 6:00 PM.')
  assert.match(await said({ pid: process.pid }), /2:00 PM, still running\./)
  assert.match(await said({ pid: 99999999 }), /cut off before it finished\./)

  // A search that cannot start is recorded, and its error still ends the program.
  const profile = join(home, 'private', 'profile.yml')
  const text = readFileSync(profile, 'utf8')
  const { PATH } = process.env
  process.env.PATH = '' // No real notification during a test.
  try {
    writeFileSync(profile, 'name: ""\n')
    await assert.rejects(daily())
  } finally {
    process.env.PATH = PATH
    writeFileSync(profile, text)
  }
  assert.ok(read('last-search.json').error)
  assert.match(await line(), /but it failed: .+\. Next/)
})

test('details typed on the page are saved without losing the rest of the profile', async () => {
  const file = join(home, 'private', 'profile.yml')
  writeFileSync(file, `# keep me\n${readFileSync(file, 'utf8')}`)
  assert.equal((await post('/api/details', { email: 'nope' })).status, 400)
  assert.equal((await post('/api/details', { address: '1 Main: St #2', postal_code: '01234', heard_from: 'Careers page, LinkedIn', work: 'x' })).status, 200)
  const details = JSON.parse((await ask('GET', '/api/details')).text)
  assert.deepEqual([details.address, details.postal_code, details.heard_from, details.email], ['1 Main: St #2', '01234', 'Careers page, LinkedIn', 'a@b.co'])
  const saved = readFileSync(file, 'utf8')
  assert.match(saved, /# keep me/)
  assert.match(saved, /titles: \[ ?Engineer ?\]/)
  assert.doesNotMatch(saved, /work:/)
})

test('past applications match the same company under a longer name', () => {
  const past = { company: 'Acme', title: 'Senior Software Engineer, Billing' }
  assert.ok(sameRole(past, { company: 'Acme, Inc.', title: 'Senior Software Engineer - Billing' }))
  assert.ok(!sameRole(past, { company: 'Acme, Inc.', title: 'Data Engineer' }))
  assert.ok(!sameCompany(past, { company: 'Acme Robotics' }))
})

test('the Workday password goes to the Keychain only', async () => {
  const kept = {}
  Object.assign(keychain, { save: (email, password) => (kept[email] = password), read: (email) => kept[email], remove: (email) => delete kept[email] })
  assert.equal((await post('/api/login', { password: 'short' })).status, 400)
  assert.equal((await post('/api/login', { password: 'Long-enough-1' })).status, 200)
  assert.equal(openLogin().password, 'Long-enough-1')
  assert.doesNotMatch(readFileSync(join(home, 'data', 'login.json'), 'utf8') + (await ask('GET', '/api/state')).text, /Long-enough-1/)
  assert.equal((await post('/api/login', { password: null })).status, 200)
  assert.deepEqual([hasLogin(), openLogin(), kept], [false, null, {}])
})

test('a filled application waits in Review with its answers', async () => {
  const file = join(home, 'data', 'jobs.json')
  const kept = readFileSync(file, 'utf8')
  const job = { id: 'r1', ats: 'ashby', company: 'Review Co', title: 'Engineer', url: 'https://example.com', status: 'review', fit: true, score: 90 }
  writeFileSync(file, JSON.stringify({ ...JSON.parse(kept), r1: job }))
  mkdirSync(recordFolder(job), { recursive: true })
  writeFileSync(join(recordFolder(job), 'application.json'), JSON.stringify({ answers: [{ question: 'Name', value: 'Alex Example', from: 'profile' }] }))
  writeFileSync(join(recordFolder(job), 'last-page.png'), 'png')
  const state = JSON.parse((await ask('GET', '/api/state')).text)
  assert.deepEqual(state.review.map((row) => [row.company, row.answers[0].value, row.picture]), [['Review Co', 'Alex Example', true]])
  assert.equal(state.waiting.some((row) => row.id === 'r1'), false)
  assert.equal((await ask('GET', '/api/picture?id=r1')).status, 404, 'another website must not load the picture')
  assert.equal((await post('/api/submit', { id: 'a' })).status, 400)
  assert.equal((await post('/api/checks', { on: true })).status, 200)
  assert.equal(JSON.parse((await ask('GET', '/api/state')).text).checks, true)
  writeFileSync(file, kept)
})
