import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { applyTo, fingerprint, HANDS_ON, openBrowser } from './apply.mjs'
import { known, Memory, offices, pick } from './answers.mjs'
import { cleanUp } from './cleanup.mjs'
import { draftWhy } from './draft.mjs'
import { matchEmail, open, readEmail } from './email.mjs'
import { hasLogin, openLogin } from './login.mjs'
import { notify, schedule } from './schedule.mjs'
import { parsePoints, tailorDocx } from './docx.mjs'
import { judge, payRange, titleWanted } from './match.mjs'
import { onePagePdf } from './pdf.mjs'
import { parseResume, tailor, writePdf } from './resume.mjs'
import { readBoard, readUrl, SlowDown, workdayServers } from './sources.mjs'
import { companyKey, openSponsors, sponsorBoards, sponsorProblem, sponsorRules, updateSponsors } from './sponsors.mjs'
import { at, giveWay, Jobs, lock, readJson, readYaml, ROOT, sleep, takeTurn, writeJson } from './store.mjs'

const HELP = `job-hunt

  npm start                 open the Job Hunt page
  npm start app             put a Job Hunt icon on the Desktop (Mac)
  npm start init            create your private files
  npm start sponsors        build the H-1B sponsor database (US Department of Labor)
  npm start sponsor <name>  look up one company in it
  npm start scan            find new jobs that fit
  npm start list            show matching jobs
  npm start add <url>       add one job by its web address
  npm start skip <number>   remove a job from the list
  npm start run             apply, one job at a time (skips sites that need an account)
  npm start signin          same, for sites where you sign in: Workday, Amazon, Netflix, iCIMS
  npm start workday         read one Workday company; runs by itself when limits.workday_seconds is set
  npm start daily           scan and apply without waiting for you
  npm start schedule 8:00 12:30 17:00   do that every day at these times ("schedule off" stops it)
  npm start questions       answer questions saved by an unattended run
  npm start status          show results so far
  npm start email           mark jobs as applied when Gmail has the confirmation (add -- --preview to change nothing)
  npm start cleanup         remove old pictures, old resumes and browser cache (add -- --preview to change nothing)

Options for run (put -- before them, for example: npm start run -- --limit 3)
  --practice                fill in forms but never submit
  --unattended              never wait for you; save questions for later
  --limit <n>               stop after this many jobs
  --only <number>           work on one job from the list`

const FILES = ['profile.yml', 'resume.md', 'sources.yml']
const flag = (args, name) => args.includes(`--${name}`)
const option = (args, name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
const safe = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
const localDay = (value) => new Date(value).toLocaleDateString('en-CA')
export const queue = (jobs) => jobs.list('new').filter((job) => job.fit).sort((a, b) => (b.rank ?? b.score) - (a.rank ?? a.score) || a.id.localeCompare(b.id))
/** Workday runs by itself once a password is saved. */
export const needsAccount = (job) => (job.ats === 'workday' && !hasLogin()) || HANDS_ON.includes(job.ats)
const DONE = ['applied', 'unconfirmed', 'submitting']

export function load() {
  const profile = readYaml(at('private', 'profile.yml'))
  const resumeText = readFileSync(at('private', 'resume.md'), 'utf8')
  const missing = ['name', 'email', 'phone', 'country'].filter((key) => !profile[key])
  if (missing.length || profile.email === 'you@example.com') throw new Error(`Finish private/profile.yml first${missing.length ? `: ${missing.join(', ')}` : ''}.`)
  return { profile, resumeText }
}

function init() {
  mkdirSync(at('private'), { recursive: true })
  for (const file of FILES) {
    const target = at('private', file)
    if (existsSync(target)) console.log(`Kept     private/${file}`)
    else {
      copyFileSync(join(ROOT, 'templates', file), target)
      console.log(`Created  private/${file}`)
    }
  }
  console.log('\nFill in these three files, then run: npm start scan')
}

// "Acme" and "Acme, Inc." are one company.
export const sameCompany = (a, b) => (companyKey(a.company) || safe(a.company)) === (companyKey(b.company) || safe(b.company))
export const sameRole = (a, b) => sameCompany(a, b) && safe(a.title) === safe(b.title)

/** What the company paid in its own filings, and whether that is usually below the wage level you want. */
function filedPay(job, profile, sponsors, company) {
  const filed = sponsors?.filed(company, sponsors.area(job, profile))
  const wanted = sponsorRules(profile).min_wage_level
  return filed ? { ...filed, wanted, below: filed.level < wanted } : null
}

/** Fit, then sponsorship history, then likely wage level. */
function assess(job, profile, resumeText, sponsors, now = Date.now()) {
  if (sponsors && job.location) job.location = sponsors.withState(job.location)
  const verdict = judge(job, profile, resumeText, Number(now))
  if (!verdict.fit) return verdict
  const rules = { ...sponsorRules(profile), ...(job.big && { max_filings: 0 }) }
  const no = (reason) => ({ ...verdict, fit: false, reason })
  if (rules.avoid.some((name) => companyKey(name) === companyKey(job.company))) return no('company is on your avoid list')
  if (!sponsors) return { ...verdict, rank: verdict.score }
  const company = sponsors.find(job.company)
  const problem = rules.required && sponsorProblem(company, rules)
  if (problem) return no(problem)
  const wage = sponsors.wage(job, payRange(job.salary) ?? payRange(job.description), profile)
  if (wage && wage.level < rules.min_wage_level) return no(`pay is likely wage level ${wage.level} in ${wage.county}`)
  // Without posted pay, the most this company has paid shows whether the level you want is possible.
  const filed = filedPay(job, profile, sponsors, company)
  if (!wage && filed && filed.best < rules.min_wage_level) return no(`its highest software pay is wage level ${filed.best}`)
  const level = wage?.level ?? filed?.level
  const rank = verdict.score + (level === undefined ? 0 : [-25, -15, 0, 15, 30][level]) + (company?.new_software ? 5 : 0)
  return { ...verdict, rank: job.big ? rank - 25 : rank, wage, filed, sponsor: company && { filings: company.software, fresh: company.new_software, moved: company.moved_software } }
}

function consider(jobs, job, profile, resumeText, sponsors) {
  if (jobs.all[job.id]) return null
  const verdict = assess(job, profile, resumeText, sponsors)
  const twin = jobs.list().find((other) => sameRole(other, job) && (other.fit || DONE.includes(other.status)))
  if (verdict.fit && twin) Object.assign(verdict, { fit: false, reason: 'same company and title as another job' })
  // Keep only what is needed to avoid reading a rejected posting again.
  jobs.add(verdict.fit ? { ...job, ...verdict } : { id: job.id, company: job.company, title: job.title, url: job.url, status: 'rejected', ...verdict })
  return verdict
}

const PAUSE = 4 * 3600000

// Seconds between two Workday companies. A run of good answers moves one step faster, a refusal one step slower.
const STEPS = [30, 45, 60, 120, 300]
const ENOUGH = 20
export const startPace = (seconds) => ({ seconds: STEPS.findLast((step) => step <= seconds) ?? STEPS[0], good: 0, at: 0 })
export function nextPace(pace, outcome, now = Date.now()) {
  const step = STEPS.indexOf(pace.seconds)
  if (outcome === 'refused') return { seconds: STEPS[Math.min(step + 1, STEPS.length - 1)], good: 0, at: now }
  const good = pace.good + (outcome === 'read' ? 1 : 0)
  return good >= ENOUGH && step > 0 ? { seconds: STEPS[step - 1], good: 0, at: now } : { ...pace, good, at: now }
}

/** A site that answers with an error number will do so again. A cut connection, for example when the computer slept, is worth a second try. */
const cutOff = (error) => !/^\d{3} from /.test(error.message)

/** With `workday`, read just one Workday company: the one waiting longest. Otherwise read all the other boards. */
const SELDOM = ['workable', 'rippling', 'recruitee', 'eightfold']

export async function scan(log = console.log, stopped = () => false, { workday = false, report = {} } = {}) {
  const { profile, resumeText } = load()
  const jobs = new Jobs()
  const rules = sponsorRules(profile)
  const sponsors = await openSponsors()
  if (rules.required && !sponsors) throw new Error('Build the sponsor database first: npm start sponsors')
  // When your rules change, look again at everything that has not been applied to.
  const rulesKey = JSON.stringify([profile.search, profile.sponsors, profile.work])
  const memo = readJson(at('data', 'scans.json'), { boards: {} })
  for (const job of jobs.list('new', 'rejected', 'needs-answer')) {
    if (job.status === 'rejected') memo.rulesKey !== rulesKey && delete jobs.all[job.id]
    // Its age was fine when it was found, so waiting for you does not remove it.
    else Object.assign(job, assess(job, { ...profile, search: { ...profile.search, max_age_days: 0 } }, resumeText, sponsors))
    if (jobs.all[job.id] && !job.fit) job.status = 'rejected'
  }
  // Do not keep asking about jobs that no longer fit.
  const asked = readJson(at('data', 'questions.json'), [])
  const current = asked.filter((row) => jobs.all[row.jobId]?.status === 'needs-answer')
  if (current.length !== asked.length) writeJson(at('data', 'questions.json'), current)
  memo.rulesKey = rulesKey
  const mine = readYaml(at('private', 'sources.yml')).sources ?? []
  const place = (source) => source.url || `${source.type}:${source.board}`
  // Servers that asked for fewer visits are left alone for a while. Their boards keep their place in line.
  const paused = Object.fromEntries(Object.entries(memo.paused ?? {}).filter(([, until]) => until > Date.now()))
  memo.paused = paused
  const servers = (source) => (source.type === 'workday' ? workdayServers(source.url) ?? source.url : source.type)
  const resting = (source) => paused[servers(source)] > Date.now()
  // Workday refuses many visits in a row, so its companies can be read one by one through the day instead.
  const slowly = profile.limits?.workday_seconds > 0
  const turn = (source) => (workday ? source.type === 'workday' : !slowly || source.type !== 'workday')
  const every = (rules.required ? sponsorBoards(sponsors, profile).filter((source) => !mine.some((own) => place(own) === place(source))) : []).filter(turn)
  // Greenhouse, Ashby and Lever publish their lists for programs. The other sites get fewer visits, however often a search starts.
  const early = (source) => SELDOM.includes(source.type) && Date.now() - (memo.boards[place(source)] ?? 0) < 7.5 * 36e5
  const extra = every.filter((source) => !resting(source) && !early(source))
  // Boards not read for the longest time come first, so repeated scans cover all of them.
  extra.sort((a, b) => (memo.boards[place(a)] ?? 0) - (memo.boards[place(b)] ?? 0))
  const useful = (rules.required ? mine.filter((source) => !source.company || source.big || !sponsorProblem(sponsors.find(source.company), rules)) : mine).filter(turn)
  const waited = (source) => memo.boards[place(source)] ?? 0
  const sources = workday ? [...useful, ...extra].filter((source) => !resting(source)).sort((a, b) => waited(a) - waited(b)).slice(0, 1) : [...useful, ...extra.slice(0, rules.boards_per_scan)]
  if (workday && !sources.length) return null
  const paced = (outcome) => {
    if (!workday) return
    const before = memo.workdayPace ?? startPace(profile.limits?.workday_seconds)
    memo.workdayPace = nextPace(before, outcome)
    if (memo.workdayPace.seconds !== before.seconds) log(`Now one Workday company every ${memo.workdayPace.seconds} seconds.`)
  }
  if (extra.length && !workday) log(`Reading ${useful.length} of your boards and ${sources.length - useful.length} of ${extra.length} sponsor boards.`)
  let fits = 0
  let left = every.filter(resting).length
  const failed = []
  const again = new Set()
  for (const [index, source] of sources.entries()) {
    const name = source.company || source.board || source.url
    if (resting(source)) {
      left++
      continue
    }
    if (!workday && early(source)) continue
    let outcome = 'read'
    try {
      const found = await readBoard(source, { titles: profile.search.titles, maxAge: profile.search.max_age_days, wanted: (title) => titleWanted(title, profile.search), known: (id) => Boolean(jobs.all[id]) })
      // Titles that never match are not stored: big boards would fill the history with noise.
      const good = found.map((job) => (source.big ? { ...job, big: true } : job)).filter((job) => titleWanted(job.title, profile.search)).filter((job) => consider(jobs, job, profile, resumeText, sponsors)?.fit).length
      fits += good
      if (good || workday || !extra.length || index % 25 === 24) log(`[${index + 1}/${sources.length}] ${name}: ${found.length} read, ${good} new fit`)
    } catch (error) {
      if (error instanceof SlowDown) {
        paused[servers(source)] = Date.now() + PAUSE
        paced('refused')
        left++
        log(`[${index + 1}/${sources.length}] ${servers(source)} asked for fewer visits, so its boards wait for a later search.`)
        writeJson(at('data', 'scans.json'), memo)
        continue
      }
      if (!workday && cutOff(error) && !again.has(source)) {
        again.add(source)
        sources.push(source)
        continue
      }
      failed.push({ name, place: place(source), reason: error.message })
      outcome = 'failed'
      if (workday || !extra.length) log(`[${index + 1}/${sources.length}] ${name}: skipped (${error.message})`)
    }
    memo.boards[place(source)] = Date.now()
    paced(outcome)
    jobs.save()
    writeJson(at('data', 'scans.json'), memo)
    if (stopped()) {
      log('\nStopped.')
      return fits
    }
    if (await giveWay()) jobs.reload()
    await sleep(200)
  }
  Object.assign(report, { fits, boards: sources.length, unread: failed.length + left })
  if (!workday || fits) await prepare(jobs, profile, resumeText)
  if (workday) return fits
  if (left) log(`\n${left} boards were not read, because their sites asked for fewer visits. They go first next time.`)
  if (failed.length) log(`${failed.length} boards could not be read:\n${failed.map(({ name, place, reason }) => `  ${name} (${place}): ${reason}`).join('\n')}`)
  log(`\n${fits} new matching job${fits === 1 ? '' : 's'}.`)
  return fits
}

const money = (amount) => `$${Math.round(amount).toLocaleString('en-US')}`

function list() {
  const rows = queue(new Jobs())
  if (!rows.length) return console.log('No matching jobs waiting. Run: npm start scan')
  rows.forEach((job, index) => console.log(`${String(index + 1).padStart(3)}. ${job.score}%  ${job.company} - ${job.title}${needsAccount(job) ? '  [sign-in]' : ''}\n         ${job.location}${job.salary ? ` | ${job.salary}` : ''}${job.wage ? `\n         Likely wage level ${job.wage.level} of 4 in ${job.wage.county} (${money(job.wage.pay)}, ${job.wage.basis}; level 4 starts at ${money(job.wage.levelFour)})` : ''}${job.sponsor ? `\n         Software H-1B filings last year: ${job.sponsor.filings} (${job.sponsor.fresh} new, ${job.sponsor.moved} from other employers)` : ''}\n         ${job.url}`))
}

async function add(url) {
  if (!url) throw new Error('Give a web address: npm start add <url>')
  const { profile, resumeText } = load()
  const jobs = new Jobs()
  const job = await readUrl(url)
  if (DONE.includes(jobs.all[job.id]?.status)) return console.log(`Already handled: ${jobs.all[job.id].status}`)
  delete jobs.all[job.id]
  const verdict = assess(job, profile, resumeText, await openSponsors())
  if (jobs.list(...DONE).some((other) => sameRole(other, job))) return console.log('You already applied to this role at this company.')
  jobs.add({ ...job, ...verdict, fit: true })
  jobs.save()
  console.log(`Added ${job.company} - ${job.title}${verdict.fit ? ` (${verdict.score}%)` : `\nNote: it would normally be skipped (${verdict.reason}).`}`)
}

/** Ask in the terminal. Empty input means "not now". */
export async function askPerson(io, { question, options, multiple, essay, job }) {
  io.say(`\n  ${job.company} asks:\n  ${question}`)
  options?.slice(0, 80).forEach((option, index) => io.say(`    ${index + 1}. ${option}`))
  for (;;) {
    const line = (await io.read(options?.length ? `  Type ${multiple ? 'the numbers, separated by commas' : 'a number'} (Enter to skip this job): ` : '  Your answer (Enter to skip this job): ')).trim()
    if (!line) return null
    let value = line
    if (options?.length) {
      const chosen = line.split(',').map((part) => options[Number(part) - 1])
      if (chosen.some((one) => !one) || (!multiple && chosen.length > 1)) {
        io.say('  That is not on the list.')
        continue
      }
      value = multiple ? chosen : chosen[0]
    }
    const shared = essay ? false : !/^n/i.test((await io.read('  Use this answer whenever this question comes up? [Y/n] ')).trim())
    return { value, shared }
  }
}

export function openMemory(resumeText) {
  const path = at('private', 'answers.json')
  return new Memory(readJson(path, {}), (data) => writeJson(path, data), parseResume(resumeText).work.map((entry) => entry.company))
}

/** Drop waiting questions that a saved answer or your details can answer by now. Jobs with none left can be filled in again. */
export function settleQuestions(jobs, profile, memory) {
  const pending = readJson(at('data', 'questions.json'), [])
  const left = pending.filter((row) => {
    const job = jobs.all[row.jobId]
    if (!job) return false
    if (memory.get(row.question, job) !== undefined) return false
    if (offices(row.question, row.options, row.multiple, profile, job)) return false
    const answer = known(row.question, profile)
    // Of a very long list only the first part was seen, so the answer may well be in the rest.
    return !(answer && (!row.options?.length || row.options.length >= 100 || pick(row.options, answer)))
  })
  if (left.length === pending.length) return
  writeJson(at('data', 'questions.json'), left)
  const touched = new Set(pending.map((row) => row.jobId))
  for (const job of jobs.list('needs-answer')) if (touched.has(job.id) && !left.some((row) => row.jobId === job.id)) jobs.set(job.id, { status: 'new', missing: [] })
}

const folderName = (job) => `${job.company} - ${job.title}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110).replace(/[. ]+$/, '')
export const jobFolder = (job, parent = 'To Apply') => at(parent, folderName(job))
/** Where the resume is now: it moves to "Applied" once the job is sent. */
export const resumeFolder = (job) => [jobFolder(job), jobFolder(job, 'Applied')].find((path) => existsSync(path))

/** Write the resume for one job into its own folder. Uses your Word file if there is one, so the design stays yours. */
export async function makeResume(job, profile, resumeText) {
  const resume = parseResume(resumeText)
  const folder = jobFolder(job)
  const name = `${profile.name.replace(/\s+/g, '_')}_Resume`
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'Job details.txt'), `${job.company}\n${job.title}\n${job.location}\n${job.salary || ''}\n\n${job.url}\n\n${job.description ?? ''}\n`)
  const word = at('private', 'resume.docx')
  if (existsSync(word)) {
    const notes = at('private', 'work-points.md')
    const points = parsePoints(existsSync(notes) ? readFileSync(notes, 'utf8') : '')
    // Always one page. If tighter lines are not enough, shorter points are chosen.
    for (const fill of [1.03, 0.95, 0.87, 0.8]) {
      const made = tailorDocx(readFileSync(word), resume, job, points, fill)
      const page = await onePagePdf(made.data, { channel: profile.browser })
      if (!page) continue
      const path = join(folder, `${name}.pdf`)
      writeFileSync(path, page.pdf)
      rmSync(join(folder, `${name}.docx`), { force: true })
      return { path, resume: made.resume }
    }
    throw new Error('Your resume does not fit on one page. Shorten private/resume.docx a little.')
  }
  const tailored = tailor(resume, job)
  return { path: await writePdf(tailored, profile, join(folder, `${name}.pdf`)), resume: tailored }
}

/** Keep one folder per waiting job in "To Apply", and tidy away the rest. */
async function prepare(jobs, profile, resumeText) {
  const waiting = [...queue(jobs), ...jobs.list('review', 'needs-answer', 'needs-code', 'needs-signin', 'blocked')]
  for (const job of waiting) if (!existsSync(jobFolder(job))) await makeResume(job, profile, resumeText)
  const keep = new Set(waiting.map(folderName))
  const parent = at('To Apply')
  for (const entry of existsSync(parent) ? readdirSync(parent, { withFileTypes: true }) : []) {
    // Only folders made here are removed, and only while they hold nothing else.
    const path = join(parent, entry.name)
    if (entry.isDirectory() && !keep.has(entry.name) && readdirSync(path).every((file) => /^(Job details\.txt|.*_Resume\.(docx|pdf)|\.DS_Store)$/.test(file))) rmSync(path, { recursive: true })
  }
}

export function moveToApplied(job) {
  const from = jobFolder(job)
  if (!existsSync(from)) return
  mkdirSync(at('Applied'), { recursive: true })
  let target = jobFolder(job, 'Applied')
  for (let copy = 2; existsSync(target); copy++) target = `${jobFolder(job, 'Applied')} (${copy})`
  renameSync(from, target)
}

/** Questions and messages in the terminal. The page in app.mjs offers the same functions. */
function terminal() {
  const reader = createInterface({ input: process.stdin, output: process.stdout })
  return {
    say: console.log,
    ask: (request) => askPerson({ say: console.log, read: (text) => reader.question(text) }, request),
    human: async (message) => !/^s/i.test((await reader.question(`\n  ${message} (press Enter when done, or type s to skip this job) `)).trim()),
    code: async (job) => (await reader.question(`\n  ${job.company} emailed you a code. Type it here (Enter to stop): `)).trim(),
    menu: async (message) => (await reader.question(`\n  ${message} Press Enter to fill in the page you are on, type d when you have submitted it, or s to stop: `)).trim().toLowerCase(),
    close: () => reader.close(),
  }
}

/** Where the answers and the picture of the filled form are kept. */
export const recordFolder = (job) => at('data', 'applications', `${safe(job.company)}-${safe(job.title)}-${safe(job.id).slice(-12)}`)

/** Chrome works without a window unless a person has something to do in it: sign in, fix a job that got stuck, or watch the real Submit. */
export const quiet = ({ interactive, reviewing, accounts, show }) => !interactive || (reviewing && !accounts && !show)

export async function run(args, { accounts = false, io: given, jobId, approved = false, show = false, first } = {}) {
  const { profile, resumeText } = load()
  const practice = flag(args, 'practice') || profile.submit === false
  // Fill in, then wait until the person has checked it and pressed Submit.
  const reviewing = !practice && !approved && profile.review_before_submit === true
  const interactive = !flag(args, 'unattended') && (Boolean(given) || Boolean(process.stdin.isTTY))
  const hidden = quiet({ interactive, reviewing, accounts, show })
  const limits = { per_day: 10, per_company: 2, seconds_between: 60, ...profile.limits }
  const io = given ?? (interactive ? terminal() : { say: console.log })
  const say = io.say
  // One job was clicked by a person, so it goes before work in the background.
  const unlock = jobId ? await takeTurn(say) : flag(args, 'unattended') ? await takeTurn(say, { ahead: false }) : lock()
  const sponsors = await openSponsors()
  let browser
  try {
    const jobs = new Jobs()
    first?.(jobs)
    // A job left in this state was interrupted around Submit, so it may have been sent.
    for (const job of jobs.list('submitting')) jobs.set(job.id, { status: 'unconfirmed', note: 'Interrupted while submitting. Check your email.' })
    const memory = openMemory(resumeText)
    const resume = parseResume(resumeText)
    if (!resume.work.length) throw new Error('private/resume.md has no work experience. See templates/resume.md for the layout.')
    settleQuestions(jobs, profile, memory)
    const pending = readJson(at('data', 'questions.json'), [])
    const waiting = queue(jobs)
    const only = option(args, 'only')
    let work = approved ? jobs.list('review').filter((job) => job.id === jobId) : jobId ? waiting.filter((job) => job.id === jobId) : only ? [waiting[Number(only) - 1]].filter(Boolean) : waiting.filter((job) => needsAccount(job) === accounts)
    if (accounts && !interactive) throw new Error('Signing in needs you at the terminal.')
    // Jobs at the same company stay together, so you sign in once.
    if (accounts) work = [...new Set(work.map((job) => job.company))].flatMap((company) => work.filter((job) => job.company === company))
    if (!work.length) return say(only ? 'There is no job with that number.' : 'No matching jobs are waiting.')
    const limit = Number(option(args, 'limit') ?? Infinity)
    const sentToday = () => jobs.list(...DONE, 'needs-code').filter((job) => job.submittedAt && localDay(job.submittedAt) === localDay(Date.now()))
    let tried = 0

    for (const job of work) {
      if (tried >= limit) break
      if (io.stopped?.()) {
        say('\nStopped.')
        break
      }
      // Chrome can use the saved sign-ins only once at a time, so close it before stepping aside.
      if (!jobId && (await giveWay(async () => { await browser?.close().catch(() => {}); browser = undefined }))) {
        jobs.reload()
        if (jobs.all[job.id]?.status !== job.status) continue
      }
      // 0 means no daily limit.
      if (!practice && limits.per_day && sentToday().length >= limits.per_day) {
        say(`\nReached today's limit of ${limits.per_day} applications.`)
        break
      }
      // A job the person picked is their own decision.
      if (!practice && !jobId && jobs.list(...DONE, ...(approved ? [] : ['review'])).filter((other) => sameCompany(other, job)).length >= limits.per_company) {
        jobs.set(job.id, { status: 'skipped', note: `Already applied to ${limits.per_company} jobs at this company.` })
        continue
      }
      const last = Math.max(0, ...jobs.list(...DONE).map((other) => new Date(other.submittedAt ?? 0).getTime()))
      const pause = last + limits.seconds_between * 1000 - Date.now()
      if (!practice && !reviewing && pause > 0) {
        say(`\nWaiting ${Math.ceil(pause / 1000)} seconds before the next application.`)
        await sleep(pause)
      }
      tried++
      say(`\n${practice ? 'Practising' : reviewing ? 'Filling in' : 'Applying'}: ${job.company} - ${job.title}`)
      const folder = recordFolder(job)
      const { path: resumePath, resume: tailored } = await makeResume(job, profile, resumeText)
      const company = sponsors?.find(job.company)
      const pay = !profile.salary_expectation && sponsors?.salary(job, payRange(job.salary) ?? payRange(job.description), profile, company, sponsorRules(profile).min_wage_level)
      if (pay) say(`  Salary answer if asked: ${money(pay.amount)} (${pay.basis})`)
      browser ??= await openBrowser(at('private', 'browser'), { channel: profile.browser, headless: hidden })
      let submitting = false
      const result = await applyTo(browser, job, {
        job, profile: pay ? { ...profile, salary_expectation: String(pay.amount) } : profile, memory, resume: tailored, resumePath, interactive: interactive && !hidden,
        // The password is read only for a Workday job. "chosen" means you clicked this one job and are there to help.
        login: job.ats === 'workday' ? openLogin() : null, chosen: Boolean(jobId) && interactive && !hidden,
        submit: !practice && !reviewing,
        approved: approved ? job.approval : null,
        say,
        picturePath: join(folder, 'last-page.png'),
        draft: profile.why_questions === 'draft' ? (question) => draftWhy({ question, job, resumeText }) : null,
        ask: async (request) => {
          if (!interactive) {
            if (!pending.some((row) => row.jobId === job.id && row.question === request.question)) pending.push({ jobId: job.id, question: request.question, options: request.options, multiple: request.multiple, essay: request.essay })
            return null
          }
          const reply = await io.ask(request)
          if (reply) memory.set(request.question, job, reply.value, reply.shared)
          return reply?.value ?? null
        },
        human: async (message) => {
          if (!interactive || hidden) return false
          return io.human(message, job)
        },
        code: async () => (interactive ? io.code(job) : ''),
        menu: async (message) => (interactive && !hidden ? io.menu(message, job) : null),
        onSubmitting: () => {
          submitting = true
          jobs.set(job.id, { status: 'submitting', submittedAt: new Date().toISOString() })
        },
        wasSubmitting: () => submitting,
      })
      mkdirSync(folder, { recursive: true })
      writeJson(join(folder, 'application.json'), { job: { ...job, description: undefined }, at: new Date().toISOString(), ...result })
      writeJson(at('data', 'questions.json'), pending)
      const { answers, missing, count, detail, ...outcome } = result
      if (outcome.status === 'filled' && !practice) {
        const again = approved ? outcome.note : undefined
        Object.assign(outcome, { status: 'review', note: again, approval: fingerprint(answers, tailored), filledAt: new Date().toISOString() })
      }
      jobs.set(job.id, ['filled', 'waiting'].includes(outcome.status) ? { status: 'new', note: outcome.note } : { ...outcome, missing, asking: pay || null, filed: filedPay(job, profile, sponsors, company) })
      if (outcome.status === 'applied') moveToApplied(job)
      if (outcome.status === 'closed') await prepare(jobs, profile, resumeText)
      say(`  ${outcome.status}${outcome.note ? `: ${outcome.note}` : ''}${missing?.length ? `\n  - ${missing.join('\n  - ')}` : ''}`)
      answers?.filter((row) => row.from === 'draft').forEach((row) => say(`  Drafted answer to "${row.question}":\n    ${row.value}`))
    }
    if (pending.length && !given) say('\nSome jobs need answers from you.')
  } finally {
    io.close?.()
    await browser?.close().catch(() => {})
    unlock()
  }
}

async function questions() {
  const { resumeText } = load()
  const path = at('data', 'questions.json')
  let pending = readJson(path, [])
  const jobs = new Jobs()
  if (!pending.length) return console.log('No questions waiting.')
  const memory = openMemory(resumeText)
  const reader = createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (const row of [...pending]) {
      const job = jobs.all[row.jobId]
      if (job && memory.get(row.question, job) === undefined) {
        const reply = await askPerson({ say: console.log, read: (text) => reader.question(text) }, { ...row, job })
        if (!reply) continue
        memory.set(row.question, job, reply.value, reply.shared)
      }
      pending = pending.filter((other) => other !== row)
      writeJson(path, pending)
      if (job?.status === 'needs-answer' && !pending.some((other) => other.jobId === job.id)) jobs.set(job.id, { status: 'new', missing: [] })
    }
  } finally {
    reader.close()
  }
  console.log('\nSaved. Run: npm start run')
}

function status() {
  const jobs = new Jobs()
  const groups = { applied: 'Applied', unconfirmed: 'Check these yourself (may have been sent)', 'needs-answer': 'Need an answer', 'needs-signin': 'Need you to sign in', 'needs-code': 'Need the code from your email', blocked: 'Stopped by a human check', failed: 'Did not work', closed: 'Closed' }
  for (const [key, label] of Object.entries(groups)) {
    const rows = jobs.list(key)
    if (!rows.length) continue
    console.log(`\n${label} (${rows.length})`)
    rows.forEach((job) => console.log(`  ${job.company} - ${job.title}${job.submittedAt ? `, ${localDay(job.submittedAt)}` : ''}${job.note ? `\n    ${job.note}` : ''}${key === 'applied' ? '' : `\n    ${job.url}`}`))
  }
  const emails = readJson(at('data', 'email.json'), {}).unclear?.filter((item) => item.jobs.some((id) => jobs.all[id] && open(jobs.all[id]))) ?? []
  if (emails.length) console.log(`\nConfirmation emails to check yourself (${emails.length})`)
  emails.forEach((item) => console.log(unclearLine(item, jobs)))
  console.log(`\nWaiting to apply: ${queue(jobs).length}`)
}

export function retryable(jobs) {
  // Sign-in and human-check stops happen before Submit, so they are safe to try again.
  for (const job of jobs.list('needs-signin', 'blocked')) if (!job.submittedAt) jobs.set(job.id, { status: 'new' })
  // The site holds the form back until the code is typed, so nothing was received yet.
  for (const job of jobs.list('needs-code')) jobs.set(job.id, { status: 'new', submittedAt: null })
}

const unclearLine = (item, jobs) => `  ${item.company}, ${localDay(item.date)}. It may be for:${item.jobs.map((id) => `\n    ${jobs.all[id]?.title}  ${jobs.all[id]?.url}`).join('')}`

/** Mark jobs you applied to yourself, when Gmail has the confirmation. Returns null when this is turned off. */
export async function checkEmail(say = console.log, { preview = false, ask } = {}) {
  if (load().profile.check_email !== true) return null
  const companies = new Jobs().list().filter(open).map((job) => job.company)
  const found = await readEmail(companies, { ask })
  // Gmail is read before taking the turn, so other work does not wait for it.
  const unlock = preview ? () => {} : await takeTurn(say, { ahead: false })
  try {
    const jobs = new Jobs()
    const { matches, unclear } = matchEmail(jobs.list(), found)
    for (const { job, date, messageId } of matches) {
      say(`${preview ? 'Would mark' : 'Marked'} as applied: ${job.company} - ${job.title}, ${localDay(date)}`)
      if (preview) continue
      jobs.set(job.id, { status: 'applied', submittedAt: job.submittedAt ?? date, note: 'Confirmation email found in Gmail.', missing: [], emailId: messageId })
      moveToApplied(job)
    }
    if (!preview) {
      const done = new Set(matches.map(({ job }) => job.id))
      const asked = readJson(at('data', 'questions.json'), [])
      if (asked.some((row) => done.has(row.jobId))) writeJson(at('data', 'questions.json'), asked.filter((row) => !done.has(row.jobId)))
      writeJson(at('data', 'email.json'), { checkedAt: new Date().toISOString(), unclear })
    }
    if (unclear.length) say(`Confirmation emails to check yourself:\n${unclear.map((item) => unclearLine(item, jobs)).join('\n')}`)
    say(`Email checked for ${new Set(companies).size} companies: ${matches.length} confirmed, ${unclear.length} unclear.`)
    return { matches, unclear }
  } finally {
    unlock()
  }
}

/** For automatic work, which goes on without email. */
export async function tryEmail(say = console.log, options) {
  try {
    return await checkEmail(say, options)
  } catch (error) {
    say(`Email was not checked: ${error.message}`)
    return null
  }
}

/** Look for new jobs, then fill in every match. Questions are kept for later, so nothing stops in the middle. */
export async function hunt(io) {
  const unlock = await takeTurn(io?.say, { ahead: false })
  const report = { startedAt: new Date().toISOString(), pid: process.pid }
  const save = (more) => writeJson(LAST_SEARCH(), Object.assign(report, more))
  const finish = (more) => {
    save({ finishedAt: new Date().toISOString(), ...more })
    return report
  }
  try {
    try {
      save()
      await scan(io?.say, io?.stopped, { report })
    } finally {
      unlock()
    }
    if (io?.stopped()) return finish({ stopped: true })
    await tryEmail(io?.say)
    if (io?.stopped()) return finish({ stopped: true })
    await run(['--unattended'], { io })
    return finish()
  } catch (error) {
    finish({ error: error.message })
    throw error
  }
}

const LAST_SEARCH = () => at('data', 'last-search.json')

/** The latest search and how it ended. One that has no end and no running program was cut off, for example by a shutdown. */
export function lastSearch() {
  const { pid, ...last } = readJson(LAST_SEARCH(), {})
  if (!last.startedAt) return null
  let running = false
  if (!last.finishedAt) {
    try {
      process.kill(pid, 0)
      running = true
    } catch {} // That program is gone.
  }
  return { ...last, running }
}

/** Read one Workday company, and fill in what fits. Returns null when it could not: other work is going on, or every server rests. */
export async function oneWorkday(log = console.log) {
  let unlock
  try {
    unlock = lock()
  } catch {
    return null
  }
  let fits = 0
  try {
    fits = await scan((line) => log(`${new Date().toLocaleString()} ${line.trim()}`), undefined, { workday: true })
  } finally {
    unlock()
  }
  if (!fits) return fits
  await tryEmail(log)
  await run(['--unattended'])
  const review = new Jobs().list('review').length
  if (review) notify(`${review} job${review === 1 ? '' : 's'} to check in Job Hunt.`)
  return fits
}

/** Started every minute: read the companies that are due in this minute, each after its own wait. */
export async function workdayMinute(log = console.log, { minuteMs = 60000 } = {}) {
  const end = Date.now() + minuteMs - 5000
  const start = startPace(load().profile.limits?.workday_seconds)
  for (;;) {
    const { seconds, at: before } = readJson(at('data', 'scans.json'), {}).workdayPace ?? start
    const due = before + seconds * 1000
    if (due > end) return
    await sleep(Math.max(0, due - Date.now()))
    if ((await oneWorkday(log)) === null) return
  }
}

/** Removes files that are no longer needed. What was applied to, when, and with which answers always stays. */
export async function cleanup({ preview = false, say = console.log } = {}) {
  const unlock = preview ? () => {} : await takeTurn(say, { ahead: false })
  try {
    return cleanUp(new Jobs(), { preview, say, resumeOf: (job) => [jobFolder(job, 'Applied')].find((path) => existsSync(path)), recordOf: recordFolder })
  } finally {
    unlock()
  }
}

export async function daily() {
  console.log(`\n=== ${new Date().toLocaleString()}`)
  const before = new Set(new Jobs().list('applied').map((job) => job.id))
  let search
  try {
    search = await hunt()
  } catch (error) {
    notify(`The job search failed: ${error.message}`)
    throw error
  }
  try {
    await cleanup()
  } catch (error) {
    console.log(`Nothing was cleaned up: ${error.message}`)
  }
  const jobs = new Jobs()
  const sent = jobs.list('applied').filter((job) => !before.has(job.id) && !job.emailId).length
  const help = readJson(at('data', 'questions.json'), []).length + jobs.list('needs-code').length
  const review = jobs.list('review').length
  notify(`Applied to ${sent} job${sent === 1 ? '' : 's'}.${review ? ` ${review} to check in Job Hunt.` : ''}${help ? ` ${help} item${help === 1 ? '' : 's'} need you.` : ''}${search.unread > search.boards / 2 ? ` ${search.unread} boards could not be read.` : ''}`)
}

export async function main([command, ...args]) {
  if (command === 'init') return init()
  if (command === 'scan') {
    const unlock = lock()
    try {
      return await scan()
    } finally {
      unlock()
    }
  }
  if (command === 'sponsors') return updateSponsors(console.log)
  if (command === 'sponsor') {
    const sponsors = await openSponsors()
    if (!sponsors) throw new Error('Build the sponsor database first: npm start sponsors')
    const row = sponsors.find(args.join(' '))
    return console.log(row ? `${row.name}\n  Certified H-1B positions in the last year: ${row.workers}\n  Software and data roles: ${row.software} (${row.new_software} new, ${row.moved_software} from other employers)${row.dependent ? '\n  Marked as H-1B dependent' : ''}` : 'No certified H-1B filings found under that name in the last year. Try the legal company name.')
  }
  if (command === 'list') return list()
  if (command === 'add') return add(args[0])
  if (command === 'skip') {
    const jobs = new Jobs()
    const job = queue(jobs)[Number(args[0]) - 1]
    if (!job) throw new Error('Give a number from: npm start list')
    jobs.set(job.id, { status: 'skipped', note: 'Skipped by you.' })
    return console.log(`Skipped ${job.company} - ${job.title}`)
  }
  if (command === 'run') {
    if (process.stdin.isTTY && !flag(args, 'unattended')) retryable(new Jobs())
    return run(args)
  }
  if (command === 'signin') return run(args, { accounts: true })
  if (command === 'daily') return daily()
  if (command === 'workday') return workdayMinute()
  if (command === 'schedule') return schedule(args)
  if (command === 'app') return (await import('./schedule.mjs')).installApp()
  if (command === undefined || command === 'page') return (await import('./app.mjs')).open({ quiet: args.includes('--quiet') })
  if (command === 'questions') return questions()
  if (command === 'status') return status()
  if (command === 'cleanup') {
    if (!(await cleanup({ preview: flag(args, 'preview') })).length) console.log('Nothing to clean up.')
    return
  }
  if (command === 'email') {
    if ((await checkEmail(console.log, { preview: flag(args, 'preview') })) === null) throw new Error('Set check_email: true in private/profile.yml first.')
    return
  }
  console.log(HELP)
}
