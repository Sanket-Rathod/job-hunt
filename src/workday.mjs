import { norm } from './answers.mjs'
import { challenged, hold, submitOnce } from './apply.mjs'
import { fillForm, readPage } from './form.mjs'
import { parseDates } from './resume.mjs'

const id = (name) => `[data-automation-id="${name}"]`
const STEP = `${id('progressBarActiveStep')}, ${id('progressBar')} [aria-current="step"]`
const NEXT = `${id('pageFooterNextButton')}, ${id('bottom-navigation-next-button')}`

const stepName = async (page) => ((await page.locator(STEP).first().innerText({ timeout: 1500 }).catch(() => '')) || '').replace(/\s+/g, ' ').replace(/^current step \d+ of \d+\s*/i, '').trim()
const ready = async (page) => (await page.locator(NEXT).count()) > 0 && !(await page.locator('input[type="password"]:visible').count())

const PASSWORD = 'input[type="password"]:visible'
const WITH_EMAIL = id('SignInWithEmailButton')

/**
 * Fill in the account form and press its button. Workday can redraw the page and empty the boxes, or ignore an
 * early press, so both are checked. It presses again only when nothing was sent: there is still one real try.
 */
async function send(page, login, button, label) {
  const email = page.locator(`${id('email')}:visible`).first()
  const holds = async () => (await email.inputValue()) === login.email && (await Promise.all((await page.locator(PASSWORD).all()).map((box) => box.inputValue()))).every((value) => value === login.password)
  let sent = false
  const watch = (request) => request.method() === 'POST' && /\/(register|login|signin)\b/i.test(new URL(request.url()).pathname) && (sent = true)
  const errors = async () => (await page.locator(`${id('errorMessage')}:visible, [role="alert"]:visible`).allInnerTexts()).join(' ')
  page.on('request', watch)
  try {
    for (let turn = 0; turn < 4 && !sent; turn++) {
      for (let steady = 0, wait = 0; steady < 3 && wait < 20; wait++) {
        if (await holds()) steady++
        else {
          steady = 0
          await email.fill(login.email)
          for (const box of await page.locator(PASSWORD).all()) await box.fill(login.password)
        }
        await page.waitForTimeout(250)
      }
      const consent = page.locator(id('createAccountCheckbox'))
      if ((await consent.count()) && !(await consent.first().isChecked())) await consent.first().check({ force: true })
      const layer = page.locator(`${id('click_filter')}[aria-label="${label}"]:visible`)
      const target = (await layer.count()) ? layer.first() : page.locator(id(button)).first()
      const before = await page.locator('body').innerText()
      await target.click({ timeout: 8000 })
      for (let wait = 0; wait < 10 && !sent; wait++) {
        await page.waitForTimeout(300)
        if ((await page.locator('body').innerText()) !== before && !/please enter|required/i.test(await errors())) return
      }
    }
  } finally {
    page.off('request', watch)
  }
}

/** What the page says after a button was pressed. */
async function outcome(page, context, creating) {
  for (const end = Date.now() + (context.accountMs ?? 20000); Date.now() < end; ) {
    await page.waitForTimeout(Math.min(1000, context.settleMs ?? 1000))
    if (await ready(page)) return 'in'
    if (await challenged(page)) return 'blocked'
    const errors = (await page.locator(`${id('errorMessage')}:visible, [role="alert"]:visible`).allInnerTexts()).join(' ')
    if (/verif(y|ied|ication)|activat|check your e-?mail/i.test(errors)) return 'verify'
    if (/already|in use|exists/i.test(errors)) return 'exists'
    if (errors.trim()) return 'refused'
    if (!creating) continue
    if (/(verify|activate) your (account|e-?mail)|verification e-?mail|check your e-?mail/i.test(await page.locator('body').innerText())) return 'verify'
    if ((await page.locator(PASSWORD).count()) === 1) return 'created'
  }
  return 'refused'
}

/** Create the account or sign in with the saved password. One try each, so an account is never locked. */
async function useLogin(page, job, context) {
  const { login, say } = context
  if (!login.trusted(page.url())) return { note: 'This sign-in page is not on Workday, so the saved password was not used.' }
  const stops = {
    verify: `${job.company} emailed you a link to confirm your account. Click it, then press Try again.`,
    wrong: `You already have a ${job.company} account with a different password. Reset it there to your Job Hunt password, then press Try again.`,
    refused: `${job.company} did not accept the new account. Press Try again to finish it yourself.`,
    blocked: 'The site asked for a human check.',
  }
  let state = login.state(page.url())
  if (['verify', 'wrong'].includes(state) && !context.chosen) return { note: stops[state] }
  if (!(await page.locator(PASSWORD).count()) && (await page.locator(WITH_EMAIL).count())) await page.locator(WITH_EMAIL).first().click()
  await page.locator(PASSWORD).first().waitFor({ timeout: 8000 })
  if (!state) {
    if ((await page.locator(PASSWORD).count()) < 2) await page.locator(id('createAccountLink')).first().click()
    await page.locator(id('verifyPassword')).waitFor({ timeout: 8000 })
    say(`  Creating your ${job.company} account`)
    await send(page, login, 'createAccountSubmitButton', 'Create Account')
    const result = await outcome(page, context, true)
    if (['in', 'created', 'verify', 'exists'].includes(result)) login.remember(page.url(), (state = result === 'verify' ? 'verify' : 'created'))
    if (result === 'in') return { ok: true }
    if (['verify', 'refused', 'blocked'].includes(result)) return { note: stops[result] }
  }
  if ((await page.locator(PASSWORD).count()) > 1) await page.locator(id('signInLink')).first().click()
  await page.locator(id('verifyPassword')).waitFor({ state: 'hidden', timeout: 8000 })
  say(`  Signing in to ${job.company}`)
  await send(page, login, 'signInSubmitButton', 'Sign In')
  const result = await outcome(page, context, false)
  if (result === 'in') login.remember(page.url(), 'created')
  else if (result !== 'blocked') login.remember(page.url(), result === 'verify' ? 'verify' : 'wrong')
  return result === 'in' ? { ok: true } : { note: stops[result] && result !== 'refused' ? stops[result] : stops.wrong }
}

export async function enter(page, job, context) {
  await page.waitForTimeout(context.settleMs ?? 2500)
  if (await ready(page)) return { ok: true }
  if (context.login) {
    const result = await useLogin(page, job, context).catch(() => ({ note: `The ${job.company} sign-in page is different from usual. Press Try again to sign in yourself.` }))
    if (result.ok || !context.chosen) return result
    context.say(`  ${result.note}`)
  }
  return { ok: await waitForSignIn(page, job, context), note: 'Workday needs you to sign in. Open it from the Job Hunt page.' }
}

/** Without a saved password, the person signs in. */
async function waitForSignIn(page, job, context) {
  await page.waitForTimeout(context.settleMs ?? 2500)
  if (await ready(page)) return true
  if (!context.interactive) return false
  context.say(`\n  Sign in to ${job.company} in the browser window (or create an account). I will carry on by myself once you are in.`)
  for (const end = Date.now() + (context.signInMs ?? 10 * 60000); Date.now() < end; ) {
    await page.waitForTimeout(1000)
    if (await ready(page)) return true
  }
  return false
}

/** Put text in a box if the box is there. */
async function setText(root, selector, value) {
  const box = root.locator(selector).first()
  if (!value || !(await box.count()) || (await box.inputValue().catch(() => value)) === String(value)) return
  await box.fill(String(value))
}

const DATE_PARTS = (date) => [['Month', date?.month], ['Year', date?.year]].filter(([, value]) => value)
/** Workday keeps a date in a spoken label, not in the box. */
const dateValue = async (box) => Number((((await box.getAttribute('aria-valuetext')) || (await box.inputValue())).match(/\d+/) ?? [0])[0])

async function setDate(root, label, date) {
  const area = root.locator(`${id(`formField-${label}`)}`).first()
  if (!date || !(await area.count())) return
  for (const [part, value] of DATE_PARTS(date)) {
    const box = area.locator(id(`dateSection${part}-input`)).first()
    if (!(await box.count())) continue
    for (let turn = 0; turn < 3 && (await dateValue(box)) !== Number(value); turn++) {
      // The real box is hidden, so it cannot be clicked. The page may also move the cursor, so check before typing.
      await box.focus()
      await box.page().waitForTimeout(150)
      if (!(await box.evaluate((el) => el === document.activeElement))) continue
      await box.pressSequentially(part === 'Month' ? String(value).padStart(2, '0') : String(value), { delay: 40 })
      await box.page().waitForTimeout(150)
    }
  }
}

/** Compare what the form holds with the resume. Wrong history must never be sent. */
async function mismatches(panel, name, texts, dates) {
  const wrong = []
  for (const [selector, value] of texts) {
    const box = panel.locator(selector).first()
    if (!value || !(await box.count())) continue
    if ((await box.inputValue()).trim() !== value.trim()) wrong.push(`${name}: should be "${value}"`)
  }
  for (const [label, date] of dates) {
    for (const [part, value] of DATE_PARTS(date)) {
      const box = panel.locator(`${id(`formField-${label}`)} ${id(`dateSection${part}-input`)}`).first()
      if ((await box.count()) && (await dateValue(box)) !== Number(value)) wrong.push(`${name}: ${/^(start|first)/.test(label) ? 'start' : 'end'} ${part.toLowerCase()} should be ${value}`)
    }
  }
  return wrong
}

/** Add an entry per job and school. Saved entries can be old or in another order, so they are removed first. */
async function addEntries(page, heading, prefix, items, write, check) {
  const section = page.locator('[role="group"]').filter({ has: page.getByRole('heading', { name: heading }) }).last()
  const wrong = []
  if (!items.length || !(await section.count())) return wrong
  const panels = section.locator(`[data-fkit-id^="${prefix}-"][role="group"], [data-automation-id^="${prefix}-"], [role="group"][aria-labelledby$="-panel"]`)
  for (let left = await panels.count(); left > 0; left--) {
    const remove = panels.last().getByRole('button', { name: /^(delete|remove)/i })
    if (!(await remove.count())) break
    await remove.first().click()
    for (let wait = 0; wait < 20 && (await panels.count()) >= left; wait++) await page.waitForTimeout(150)
    if ((await panels.count()) >= left) break
  }
  for (let index = 0; index < items.length; index++) {
    if ((await panels.count()) <= index) {
      const add = section.getByRole('button', { name: /^add( another)?$/i }).last()
      if (!(await add.count())) break
      // A list that is still open swallows the first press. Press again only while no new entry appeared.
      for (let press = 0; press < 3 && (await panels.count()) <= index; press++) {
        await add.click()
        await panels.nth(index).waitFor({ timeout: 2500 }).catch(() => {})
      }
      if ((await panels.count()) <= index) {
        wrong.push(`${items.length - index} of your ${prefix === 'education' ? 'schools' : 'jobs'} could not be added`)
        break
      }
      // A new entry takes the cursor for a moment.
      await page.waitForTimeout(400)
    }
    await write(panels.nth(index), items[index])
  }
  // Mark every entry, so the general form filler leaves it alone.
  await panels.evaluateAll((all, name) => all.forEach((panel, index) => panel.setAttribute('data-jh-entry', `${name} ${index + 1}`)), prefix === 'education' ? 'Education' : 'Work experience')
  const name = prefix === 'education' ? 'Education' : 'Work experience'
  const count = await panels.count()
  for (let index = 0; index < Math.min(count, items.length); index++) wrong.push(...(await check(panels.nth(index), items[index], `${name} ${index + 1}`)))
  // Entries that are not on the resume, or not in its order, would be caught above. Extra ones are caught here.
  if (count > items.length) wrong.push(`${name}: ${count - items.length} more than on your resume`)
  return wrong
}

/** Your exact degree first ("as" in profile.yml, in order), then the only option of the same level. */
export function degreeOption(options, { degree, as = [] }) {
  const plain = (value) => value.toLowerCase().replace(/[.'’]/g, '').replace(/\s+/g, ' ').trim()
  const rows = options.map(plain)
  for (const name of [as].flat()) {
    const index = rows.indexOf(plain(name))
    if (index >= 0) return index
  }
  const level = rows.flatMap((row, index) => (new RegExp(`\\b${plain(degree)}`).test(row) ? [index] : []))
  return level.length === 1 ? level[0] : -1
}

async function chooseDegree(page, panel, school) {
  const button = panel.locator('button[name="degree"], [data-automation-id="formField-degree"] button').first()
  if (!school.degree || !(await button.count()) || !/select one/i.test(await button.innerText())) return
  const choices = page.locator('[role="option"]:visible')
  await button.click()
  // The list fills in little by little. Wait until it stops growing.
  let options = []
  for (let wait = 0, same = 0; wait < 20 && same < 3; wait++) {
    await page.waitForTimeout(200)
    const now = await choices.allInnerTexts()
    same = now.length > 1 && now.join() === options.join() ? same + 1 : 0
    options = now
  }
  const index = degreeOption(options, school)
  // Several similar degrees: leave it for the person instead of guessing.
  if (index >= 0) await choices.nth(index).click()
  else await page.keyboard.press('Escape')
  // The next menu must not open while this one is still there.
  await choices.first().waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})
}

/** Field of study is a searchable list. Only the same subject is chosen; if it is not listed, the box stays empty. */
export async function chooseStudy(page, panel, school) {
  const names = [school.field, ...(school.field_as ?? [])].filter(Boolean)
  const area = panel.locator('[data-automation-id^="formField-fieldOfStudy"], [data-automation-id^="formField-field-of-study"]').first()
  if (!names.length || !(await area.count())) return
  const chosen = area.locator(id('selectedItem'))
  const menu = area.locator('button[aria-haspopup="listbox"]')
  const box = area.locator('input').first()
  const search = !(await menu.count())
  if ((await chosen.count()) || (!search && !/select one/i.test(await menu.first().innerText()))) return
  if (search && !(await area.locator(id('multiSelectContainer')).count())) {
    if (!(await box.inputValue())) await box.fill(names[0])
    return
  }
  const same = (text) => text.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]+/g, ' ').trim()
  const options = page.locator('[role="option"]:not([data-automation-id="selectedItem"]):visible')
  const close = async () => {
    await page.keyboard.press('Escape')
    if (await options.count()) await page.locator('h1:visible, h2:visible, h3:visible').first().click({ timeout: 2000 }).catch(() => {})
  }
  // Workday chooses by itself when a search finds one thing. That is right only if it holds every word searched for.
  const taken = async (name) => {
    if (!search || !(await chosen.count())) return null
    const words = same(await chosen.first().innerText()).split(' ')
    return same(name).split(' ').every((word) => words.includes(word))
  }
  for (const name of names) {
    await (search ? box : menu.first()).click({ timeout: 5000 })
    // A search typed before the list has opened is lost, and the whole list is shown instead.
    if (search) await options.first().waitFor({ timeout: 1500 }).catch(() => {})
    let index = -1
    let picked = null
    for (let turn = 0; turn < (search ? 2 : 1) && index < 0 && picked === null; turn++) {
      if (search) {
        await box.fill(name)
        await box.press('Enter')
      }
      let shown = []
      for (let wait = 0; wait < 8 && index < 0 && picked === null; wait++) {
        await page.waitForTimeout(300)
        picked = await taken(name)
        shown = await options.allInnerTexts()
        index = shown.findIndex((text) => same(text) === same(name))
      }
      const words = same(name).split(' ')
      if (shown.every((text) => words.some((word) => same(text).includes(word)))) break
    }
    if (picked === null && index >= 0) {
      const inner = options.nth(index).locator(id('promptOption'))
      await ((await inner.count()) ? inner.first() : options.nth(index)).click({ timeout: 5000 })
      await page.waitForTimeout(500)
      picked = true
    }
    await close()
    if (picked) return
    if (picked === false) await chosen.first().locator(id('DELETE_charm')).click({ timeout: 2000 })
    if (search) await box.fill('').catch(() => {})
  }
}

/** A saved draft keeps an older resume. Remove it, so this job's own resume is the one that is sent. */
async function clearFiles(page) {
  const remove = page.locator(`${id('delete-file')}:visible`)
  for (let left = await remove.count(); left > 0; left--) {
    await remove.first().click({ timeout: 5000 })
    for (let wait = 0; wait < 15 && (await remove.count()) >= left; wait++) await page.waitForTimeout(200)
  }
}

/** The first and last year at a school, for forms that ask. */
const schoolYears = (school) => [['firstYearAttended', school.from], ['lastYearAttended', school.to]].filter(([, year]) => year).map(([label, year]) => [label, { year: Number(year) }])

/** Fill in jobs and schools. Returns everything that does not match the resume. */
async function experience(page, { resume, profile, studies = {} }) {
  const jobs = await addEntries(page, /^work experience$/i, 'workExperience', resume.work, async (panel, job) => {
    const dates = parseDates(job.dates)
    await setText(panel, '[name="location"]', job.location)
    const current = panel.locator('[name="currentlyWorkHere"]')
    if (dates.current && (await current.count()) && !(await current.isChecked())) await current.check({ force: true })
    await setDate(panel, 'startDate', dates.start)
    if (!dates.current) await setDate(panel, 'endDate', dates.end)
    await setText(panel, '[name="jobTitle"]', job.title)
    await setText(panel, '[name="companyName"], [name="company"]', job.company)
    await setText(panel, `${id('formField-roleDescription')} textarea, textarea`, job.bullets.map((line) => `- ${line}`).join('\n'))
  }, (panel, job, name) => {
    const dates = parseDates(job.dates)
    return mismatches(panel, name, [['[name="jobTitle"]', job.title], ['[name="companyName"], [name="company"]', job.company]], [['startDate', dates.start], ...(dates.current ? [] : [['endDate', dates.end]])])
  })
  const schools = await addEntries(page, /^education$/i, 'education', profile.education ?? [], async (panel, school) => {
    await setText(panel, '[name="schoolName"]', school.school)
    await setText(panel, '[name="gradeAverage"]', school.gpa)
    await chooseDegree(page, panel, school)
    for (const [label, year] of schoolYears(school)) await setDate(panel, label, year)
    // Not required anywhere so far, so a problem here must not stop the application.
    await chooseStudy(page, panel, school).catch(() => {})
  }, async (panel, school, name) => {
    const wrong = await mismatches(panel, name, [['[name="schoolName"]', school.school]], schoolYears(school))
    const button = panel.locator('button[name="degree"], [data-automation-id="formField-degree"] button').first()
    const shown = (await button.count()) ? (await button.innerText()).trim() : ''
    if (shown && !/select one/i.test(shown) && degreeOption([shown], school) < 0) wrong.push(`${name}: degree shows "${shown}"`)
    const study = panel.locator(`[data-automation-id^="formField-field"] ${id('selectedItem')}`).first()
    studies[school.school] = (await study.count()) ? (await study.innerText()).trim() : ''
    return wrong
  })
  return [...jobs, ...schools]
}

export async function applyWorkday(page, job, context) {
  await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
  const manual = page.locator(id('applyManually'))
  await manual.or(page.locator(`${NEXT}, input[type="password"], ${WITH_EMAIL}`)).first().waitFor({ timeout: 20000 }).catch(() => {})
  if (await challenged(page)) return { status: 'blocked', note: 'The site asked for a human check.' }
  if (await manual.count()) await manual.first().click()
  else if (/no longer|doesn't exist|does not exist|not found/i.test(await page.locator('body').innerText())) return { status: 'closed' }
  const entered = await enter(page, job, context)
  if (!entered.ok) return { status: 'needs-signin', note: entered.note }

  let answers = []
  for (let turn = 0; turn < 20; turn++) {
    await page.waitForTimeout(context.settleMs ?? 2000)
    if (await challenged(page)) return { status: 'blocked', answers, note: 'The site asked for a human check.' }
    const step = await stepName(page)
    context.say(`  ${step || 'Next page'}`)
    // A page that is filled in again replaces its earlier answers.
    answers = answers.filter((row) => !step || row.step !== step)
    const before = answers.length
    const studies = {}
    const wrong = /experience/i.test(step) ? await experience(page, { ...context, studies }) : []
    if (/experience/i.test(step)) await clearFiles(page)
    const result = await fillForm(page, context)
    answers.push(...result.answers)
    // Jobs and schools were compared with the form above, so list them for the person to check.
    if (/experience/i.test(step)) {
      context.resume.work.forEach((job, index) => answers.push({ question: `Work experience ${index + 1}`, value: [job.title, job.company, job.location, job.dates].filter(Boolean).join(', '), from: 'resume' }))
      ;(context.profile.education ?? []).forEach((school, index) => answers.push({ question: `Education ${index + 1}`, value: [school.degree, studies[school.school], school.school, school.from && school.to && `${school.from} - ${school.to}`, school.gpa && `GPA ${school.gpa}`].filter(Boolean).join(', '), from: 'profile' }))
    }
    for (const row of answers.slice(before)) row.step = step
    let missing = [...wrong, ...result.missing]
    if (missing.length && (await context.human(`Please finish these in the browser window, but do not press Next or Submit:\n  - ${missing.join('\n  - ')}\nThen continue here.`))) {
      missing = (await page.evaluate(readPage)).filter((field) => field.required && !field.value).map((field) => field.question)
    }
    if (missing.length) return { status: 'needs-answer', answers, missing }

    const next = page.locator(NEXT).first()
    if (/^\s*submit\s*$/i.test(await next.innerText())) {
      // The last page repeats everything. Each choice must be there exactly as it was made.
      const shown = norm(await page.locator('body').innerText())
      // The state is chosen by name and shown as "CA".
      const short = (value) => (value === context.profile.state_name && context.profile.state ? new RegExp(`, ${context.profile.state.toLowerCase()} \\d{5}`).test(shown) : false)
      const lost = answers.filter((row) => row.choice && !shown.includes(norm(String(row.value))) && !short(row.value)).map((row) => `${row.question} (the last page does not show "${row.value}")`)
      if (lost.length) return { status: 'needs-answer', answers, missing: lost }
      const held = hold(context, answers)
      if (held) return { status: 'filled', answers, missing: [], note: held }
      return { answers, missing: [], ...(await submitOnce(page, next, context)) }
    }
    await next.click()
    let moved = false
    for (let wait = 0; wait < 24 && !moved; wait++) {
      await page.waitForTimeout(500)
      // The name is empty for a moment while a page loads. That is not a new page yet.
      const now = await stepName(page)
      moved = now !== step && (now !== '' || wait > 12)
    }
    if (!moved) {
      const errors = [...new Set(await page.locator(`${id('errorMessage')}:visible, [role="alert"]:visible`).allInnerTexts())].join('; ').slice(0, 300)
      if (!(await context.human(`Workday did not accept this page. ${errors}\nFix it in the browser window, but do not press Next, then continue here.`))) return { status: 'needs-answer', answers, missing: [errors || `Workday did not accept "${step}"`] }
    }
  }
  return { status: 'failed', answers, note: 'Workday kept returning to the same page.' }
}

