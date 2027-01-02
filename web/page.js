const $ = (id) => document.getElementById(id)
// All text goes in as plain text, so nothing in a job posting can run as code.
const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props)
  el.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false && child !== ''))
  return el
}
const money = (amount) => `$${Math.round(amount).toLocaleString('en-US')}`
let state = null
let tab = ['settings', 'review'].find((name) => location.hash === `#${name}`) ?? 'waiting'
let shown = ''
let shownNow = ''

async function call(name, body = {}) {
  $('error').textContent = ''
  const response = await fetch(`/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) $('error').textContent = result.error
  await refresh()
  return response.ok
}

/** An answer box for one question: choices, tick boxes or text. */
function answerBox({ options, multiple, essay }, label) {
  const name = Math.random().toString(36)
  if (options?.length > 12 && !multiple) {
    const select = make('select', { ariaLabel: label }, make('option', { value: '', textContent: 'Choose' }), options.map((option) => make('option', { value: option, textContent: option })))
    return { el: select, value: () => select.value }
  }
  if (options?.length) {
    const inputs = options.map((option) => make('input', { type: multiple ? 'checkbox' : 'radio', name, value: option }))
    const picked = () => inputs.filter((input) => input.checked).map((input) => input.value)
    return { el: make('div', { role: 'group', ariaLabel: label }, inputs.map((input) => make('label', { className: 'pick' }, input, input.value))), value: () => (multiple ? picked() : picked()[0] ?? '') }
  }
  const box = essay ? make('textarea', { ariaLabel: label }) : make('input', { type: 'text', ariaLabel: label })
  return { el: box, value: () => box.value.trim() }
}

const reuse = () => make('input', { type: 'checkbox', checked: true })
const empty = (value) => !value || !value.length

function jobCard(job, buttons) {
  const facts = [
    [job.location, job.salary].filter(Boolean).join(' | '),
    job.wage && `Likely wage level ${job.wage.level} of 4 (level 4 starts at ${money(job.wage.levelFour)} in ${job.wage.county})`,
    job.sponsor && `${job.sponsor.filings} software H-1B filings in the last year, ${job.sponsor.fresh} for new hires`,
    job.filed && `Its own filings: ${job.filed.count} software job${job.filed.count === 1 ? '' : 's'} at ${money(job.filed.low)} to ${money(job.filed.high)}, usually wage level ${job.filed.level}`,
    job.asking && `Salary if asked: ${money(job.asking.amount)}, from ${job.asking.basis}`,
    job.matched?.length && `Skills you have: ${job.matched.join(', ')}`,
    job.gaps?.length && `Asked for, not on your resume: ${job.gaps.join(', ')}`,
    job.submittedAt && `Sent ${new Date(job.submittedAt).toLocaleString()}`,
  ]
  return make('article', { className: 'card' },
    make('div', { className: 'title' }, make('h3', { textContent: `${job.company}: ${job.title}` }), job.score && make('span', { className: job.score >= 85 ? 'fit high' : 'fit', textContent: `${job.score}% fit`, title: 'How many of the skills named in the posting are on your resume' })),
    facts.filter(Boolean).map((fact) => make('p', { className: 'soft', textContent: fact })),
    job.filed?.below && make('p', { className: 'soft warn', textContent: `This company usually files below the wage level ${job.filed.wanted} you want.` }),
    job.note && make('p', { className: 'soft warn', textContent: job.note }),
    make('div', { className: 'row' }, buttons, make('a', { href: job.url, target: '_blank', rel: 'noreferrer', textContent: 'Open job' })))
}
const button = (text, click, main) => make('button', { textContent: text, onclick: click, className: main ? 'main' : '' })
const own = (job) => [button('Apply in my browser', () => call('own', { id: job.id }), true), button('I sent it', () => call('sent', { id: job.id }))]
const helpCard = (job, extra) => jobCard({ ...job, note: job.note || (job.status === 'needs-answer' ? '' : HELP[job.status]) }, [extra, ['needs-code', 'needs-signin', 'blocked'].includes(job.status) && button('Try again', () => call('apply', { id: job.id }), true), folder(job), button('Remove', () => call('skip', { id: job.id }))])
const folder = (job) => job.folder && button('Resume folder', () => call('folder', { id: job.id }))
const nothing = (text) => make('p', { className: 'card soft', textContent: text })
const HELP = { 'needs-answer': 'Needs an answer. See Questions.', 'needs-code': 'Needs the code from your email.', 'needs-signin': 'Needs you to sign in.', blocked: 'The site showed a human check.', unconfirmed: 'May have been sent. Check your email before applying again.', failed: 'Did not work.' }

const DETAILS = [['address', 'Street address', 'street-address'], ['postal_code', 'ZIP code', 'postal-code'], ['email', 'Email', 'email'], ['phone', 'Phone', 'tel'], ['linkedin', 'LinkedIn', 'url'], ['github', 'GitHub (leave empty to leave it out)', 'off'], ['website', 'Website', 'off'], ['notice_period', 'Notice period', 'off'], ['heard_from', 'How did you hear about us? (first choice first, separated by commas)', 'off']]
function detailsCard() {
  const inputs = Object.fromEntries(DETAILS.map(([key, , autocomplete]) => [key, make('input', { type: 'text', id: `my-${key}`, autocomplete, disabled: true })]))
  const saved = make('span', { className: 'soft', role: 'status' })
  const save = button('Save', async () => {
    saved.textContent = ''
    if (await call('details', Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value])))) saved.textContent = 'Saved on this computer.'
  }, true)
  save.disabled = true
  fetch('/api/details').then((response) => response.json()).then((details) => {
    if (details.error) return ($('error').textContent = details.error)
    for (const [key, input] of Object.entries(inputs)) Object.assign(input, { value: details[key] ?? '', disabled: false })
    save.disabled = false
  })
  return make('article', { className: 'card' }, make('h2', { textContent: 'My details' }), make('p', { className: 'soft', textContent: 'Used to fill in applications. Kept on this computer.' }),
    DETAILS.map(([key, label]) => [make('label', { className: 'field', htmlFor: `my-${key}`, textContent: label }), inputs[key]]).flat(), make('div', { className: 'row' }, save, saved))
}

/** One password for Workday, where every company wants its own account. */
function loginCard() {
  const password = make('input', { type: 'password', id: 'login', autocomplete: 'new-password', placeholder: state.login ? 'Saved. Type here to change it.' : '' })
  const saved = make('span', { className: 'soft', role: 'status' })
  const suggest = () => {
    const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'
    const random = crypto.getRandomValues(new Uint32Array(16))
    Object.assign(password, { type: 'text', value: `${[...random].map((n) => letters[n % letters.length]).join('')}!A7k` })
  }
  const save = async () => { if (await call('login', { password: password.value })) { Object.assign(password, { type: 'password', value: '', placeholder: 'Saved. Type here to change it.' }); saved.textContent = 'Saved in your Keychain.' } }
  const forget = async () => { if (await call('login', { password: null })) { password.placeholder = ''; saved.textContent = 'Removed.' } }
  return make('article', { className: 'card' }, make('h2', { textContent: 'Workday password' }),
    make('p', { className: 'soft', textContent: 'Job Hunt uses this password and your email to create an account at each company on Workday, accept its privacy notice, and sign in. Choose one you use nowhere else. It is kept in your Mac\'s Keychain.' }),
    make('label', { htmlFor: 'login', textContent: 'Password' }), password,
    make('div', { className: 'row' }, button('Save', save, true), button('Suggest one', suggest), state.login && button('Remove', forget), saved))
}

const tabs = {
  waiting: { name: () => `To apply (${state.waiting.length})`, draw: () => (state.waiting.length ? state.waiting.map((job) => jobCard(job, [...(job.own ? own(job) : [button(job.signin ? 'Sign in and apply' : 'Apply', () => call('apply', { id: job.id }), true)]), folder(job), button('Skip', () => call('skip', { id: job.id }))])) : [nothing('No jobs are waiting. Press "Find jobs and fill them in".')]) },
  review: {
    name: () => `Review (${state.review.length})`,
    draw: () => (state.review.length ? state.review.map((job) => {
      const card = jobCard(job, [button('Submit', () => call('submit', { id: job.id }), true), folder(job), button('Fill in again', () => call('redo', { id: job.id })), button('Skip', () => call('skip', { id: job.id }))])
      const list = make('dl', { className: 'answers' }, job.answers.map((row) => [make('dt', { textContent: row.question }), make('dd', { textContent: row.from === 'tailored resume' ? 'Attached. Press Resume folder to read it.' : row.value })]).flat())
      const picture = job.picture && make('a', { href: `/api/picture?id=${encodeURIComponent(job.id)}&at=${encodeURIComponent(job.filledAt)}`, target: '_blank', textContent: 'See a picture of the filled form' })
      card.append(make('details', { open: true }, make('summary', { textContent: `What will be sent (${job.answers.length} answers)` }), list), make('p', {}, picture))
      return card
    }) : [nothing('Nothing to check. Filled applications wait here until you press Submit.')]),
  },
  questions: {
    name: () => `Questions (${state.questions.length})`,
    draw: () => (state.questions.length ? state.questions.map((row) => {
      const box = answerBox(row, row.question)
      const everywhere = reuse()
      return make('article', { className: 'card' }, make('h3', { textContent: row.question }), make('p', { className: 'soft', textContent: `Asked by ${row.companies.join(', ')}` }), box.el,
        make('div', { className: 'row' }, button('Save', () => (empty(box.value()) ? ($('error').textContent = 'Choose or type an answer first.') : call('answer', { key: row.key, value: box.value(), everywhere: everywhere.checked })), true), !row.essay && make('label', {}, everywhere, ' Use for every company')))
    }) : [nothing('No questions are waiting.')]),
  },
  help: {
    name: () => `Need you (${state.help.length})`,
    draw: () => (state.help.length ? state.help.map((job) => {
      const asked = job.status === 'needs-answer' ? state.questions.filter((row) => row.companies.includes(job.company)) : []
      const card = helpCard(job, asked.length > 0 && button('Answer now', () => { tab = 'questions'; draw() }, true))
      if (asked.length) card.append(make('p', { className: 'soft', textContent: 'Still needs your answer to:' }), make('ul', {}, asked.map((row) => make('li', { textContent: row.question }))))
      return card
    }) : [nothing('Nothing needs you.')]),
  },
  applied: { name: () => `Applied (${state.applied.length})`, draw: () => (state.applied.length ? state.applied.map((job) => jobCard(job, [folder(job)])) : [nothing('Nothing sent yet.')]) },
  settings: {
    name: () => 'Settings',
    draw: () => {
      const times = make('input', { type: 'text', id: 'times', value: state.times.join(', '), placeholder: '08:00, 12:30, 17:00' })
      const points = make('textarea', { id: 'points', placeholder: '## Company name\n- Something you built or improved, with real numbers\n- Another point\n\n## Skills\n- AI [LLM, GenAI]: Skills you have, one group per line' })
      points.style.minHeight = '320px'
      fetch('/api/points').then((response) => response.json()).then(({ text }) => (points.value = text))
      const saved = make('span', { className: 'soft', role: 'status' })
      return [
        detailsCard(),
        loginCard(),
        make('article', { className: 'card' }, make('h2', { textContent: 'Check before sending' }), make('p', { className: 'soft', textContent: state.checks ? 'On. Every application waits in Review until you press Submit.' : 'Off. Applications are sent by themselves.' }), make('div', { className: 'row' }, button(state.checks ? 'Turn off' : 'Turn on', async () => { if (await call('checks', { on: !state.checks })) location.reload() }))),
        make('article', { className: 'card' }, make('h2', { textContent: 'More of my work' }), make('p', { className: 'soft', textContent: 'List everything you did at each company. The best points for each job are swapped into your resume, and its design stays the same. Use your real work only. Put **stars** around words to make them bold.' }), make('label', { htmlFor: 'points', textContent: 'Points' }), points, make('div', { className: 'row' }, button('Save', async () => { if (await call('points', { text: points.value })) saved.textContent = 'Saved. New resumes will use these.' }, true), saved)),
        make('article', { className: 'card' }, make('h2', { textContent: 'Automatic runs' }), make('p', { className: 'soft', textContent: 'Finds jobs and applies every day at these times. Leave empty to turn it off.' }), make('label', { htmlFor: 'times', textContent: 'Times (24-hour)' }), times, make('div', { className: 'row' }, button('Save', () => call('schedule', { times: times.value }), true))),
      ]
    },
  },
}

function promptCard(prompt) {
  const reply = (value, shared) => call('reply', { id: prompt.id, value, shared })
  const card = (...parts) => make('article', { className: 'card now' }, make('h2', { textContent: prompt.title }), make('p', { className: 'message', textContent: prompt.message }), parts)
  if (prompt.kind === 'question') {
    const box = answerBox(prompt, prompt.message)
    const everywhere = reuse()
    return card(box.el, make('div', { className: 'row' }, button('Continue', () => (empty(box.value()) ? ($('error').textContent = 'Choose or type an answer first.') : reply(box.value(), everywhere.checked)), true), button('Skip this job', () => reply(null)), !prompt.essay && make('label', {}, everywhere, ' Use for every company')))
  }
  if (prompt.kind === 'code') {
    const box = make('input', { type: 'text', ariaLabel: 'Code', autocomplete: 'one-time-code' })
    return card(box, make('div', { className: 'row' }, button('Continue', () => reply(box.value.trim()), true), button('Skip this job', () => reply(''))))
  }
  if (prompt.kind === 'assist') return card(make('div', { className: 'row' }, button('Fill in this page', () => reply(''), true), button('I submitted it', () => reply('d')), button('Stop', () => reply('s'))))
  return card(make('div', { className: 'row' }, button('Done, continue', () => reply(true), true), button('Skip this job', () => reply(null))))
}

/** Such as "Last search: today 2:00 PM, 0 new jobs, 12 boards not read. Next: today 6:00 PM." */
function searchLine({ search, times }, now = new Date()) {
  const day = (date) => {
    const midnight = (value) => new Date(value).setHours(0, 0, 0, 0)
    const away = Math.round((midnight(date) - midnight(now)) / 864e5)
    return `${{ '-1': 'yesterday', 0: 'today', 1: 'tomorrow' }[away] ?? date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
  }
  const count = (number, name) => `${number} ${name}${number === 1 ? '' : 's'}`
  const ended = () => {
    if (search.running) return ', still running'
    if (!search.finishedAt) return ', but it was cut off before it finished'
    if (search.error) return `, but it failed: ${search.error.replace(/\.$/, '')}`
    if (search.stopped) return ', stopped by you'
    return `, ${count(search.fits, 'new job')}${search.unread ? `, ${count(search.unread, 'board')} not read` : ''}`
  }
  const next = [0, 1].flatMap((later) => times.map((time) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + later, ...time.split(':').map(Number)))).filter((time) => time > now).sort((a, b) => a - b)[0]
  return `${search ? `Last search: ${day(new Date(search.startedAt))}${ended()}.` : 'No search yet.'} ${next ? `Next: ${day(next)}.` : 'Automatic searches are off.'}`
}

function draw() {
  $('last').textContent = searchLine(state)
  $('search').disabled = $('apply').disabled = Boolean(state.busy)
  $('stop').hidden = !state.busy
  const now = JSON.stringify([state.busy, state.prompt?.id, state.prompt ? 0 : state.lines])
  if (now !== shownNow) {
    shownNow = now
    const log = make('pre', { textContent: state.lines.slice(-40).join('\n') })
    $('now').replaceChildren(...(state.prompt ? [promptCard(state.prompt)] : state.busy || state.lines.length ? [make('article', { className: 'card' }, make('h2', { textContent: state.busy ? `${state.busy}...` : 'Last run' }), log)] : []))
    log.scrollTop = log.scrollHeight
  }
  $('tabs').replaceChildren(...Object.entries(tabs).map(([key, item]) => make('button', { role: 'tab', textContent: item.name(), ariaSelected: String(key === tab), onclick: () => { tab = key; draw() } })))
  // Redraw only when something changed, so typing is never interrupted.
  const content = JSON.stringify([tab, tab === 'settings' ? [state.times, state.checks] : tab === 'questions' ? state.questions : tab === 'help' ? [state.help, state.questions] : state[tab]])
  if (content !== shown) {
    shown = content
    $('view').replaceChildren(...tabs[tab].draw())
  }
}

async function refresh() {
  try {
    state = await (await fetch('/api/state')).json()
    draw()
  } catch {
    $('error').textContent = 'Job Hunt has closed. Open it again from the Job Hunt icon.'
  }
}

$('search').onclick = () => call('search')
$('apply').onclick = () => {
  const count = state.waiting.filter((job) => !job.signin).length
  if (!count) $('error').textContent = 'No jobs can be sent without signing in. Use the button on a job below.'
  else if (confirm(`Send applications to ${count} job${count === 1 ? '' : 's'} now?`)) call('apply')
}
$('stop').onclick = () => call('stop')
refresh()
setInterval(refresh, 2000)
