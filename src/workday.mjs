import { challenged, submitOnce } from './apply.mjs'
import { fillForm, readPage } from './form.mjs'
import { parseDates } from './resume.mjs'

const id = (name) => `[data-automation-id="${name}"]`
const STEP = `${id('progressBarActiveStep')}, ${id('progressBar')} [aria-current="step"]`
const NEXT = `${id('pageFooterNextButton')}, ${id('bottom-navigation-next-button')}`

const stepName = async (page) => ((await page.locator(STEP).first().innerText({ timeout: 1500 }).catch(() => '')) || '').replace(/\s+/g, ' ').replace(/^current step \d+ of \d+\s*/i, '').trim()
const ready = async (page) => (await page.locator(NEXT).count()) > 0 && !(await page.locator('input[type="password"]:visible').count())

const PASSWORD = 'input[type="password"]:visible'
const WITH_EMAIL = id('SignInWithEmailButton')

/** Workday puts a clickable layer over its real button. */
async function press(page, button, label) {
  const layer = page.locator(`${id('click_filter')}[aria-label="${label}"]:visible`)
  await ((await layer.count()) ? layer.first() : page.locator(id(button)).first()).click({ timeout: 8000 })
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
  const type = async () => {
    await page.locator(`${id('email')}:visible`).first().fill(login.email)
    for (const box of await page.locator(PASSWORD).all()) await box.fill(login.password)
  }
  if (!state) {
    if ((await page.locator(PASSWORD).count()) < 2) await page.locator(id('createAccountLink')).first().click()
    await page.locator(id('verifyPassword')).waitFor({ timeout: 8000 })
    await type()
    const consent = page.locator(id('createAccountCheckbox'))
    if (await consent.count()) await consent.first().check({ force: true })
    say(`  Creating your ${job.company} account`)
    await press(page, 'createAccountSubmitButton', 'Create Account')
    const result = await outcome(page, context, true)
    if (['in', 'created', 'verify', 'exists'].includes(result)) login.remember(page.url(), (state = result === 'verify' ? 'verify' : 'created'))
    if (result === 'in') return { ok: true }
    if (['verify', 'refused', 'blocked'].includes(result)) return { note: stops[result] }
  }
  if ((await page.locator(PASSWORD).count()) > 1) await page.locator(id('signInLink')).first().click()
  await page.locator(id('verifyPassword')).waitFor({ state: 'hidden', timeout: 8000 })
  await type()
  say(`  Signing in to ${job.company}`)
  await press(page, 'signInSubmitButton', 'Sign In')
  const result = await outcome(page, context, false)
  if (result === 'in') login.remember(page.url(), 'created')
  else if (result !== 'blocked') login.remember(page.url(), result === 'verify' ? 'verify' : 'wrong')
  return result === 'in' ? { ok: true } : { note: stops[result] && result !== 'refused' ? stops[result] : stops.wrong }
}

async function enter(page, job, context) {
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

async function setIf(root, selector, value) {
  const box = root.locator(selector).first()
  if (!value || !(await box.count()) || (await box.inputValue().catch(() => 'x'))) return
  await box.fill(String(value))
}

async function setDate(root, label, date) {
  if (!date) return
  const area = root.locator(`${id(`formField-${label}`)}`).first()
  if (!(await area.count())) return
  for (const [part, value] of [['Month', date.month && String(date.month).padStart(2, '0')], ['Year', date.year]]) {
    const box = area.locator(id(`dateSection${part}-input`)).first()
    if (value && (await box.count())) {
      await box.click()
      await box.pressSequentially(String(value))
    }
  }
}

/** Add an entry per job and school, unless Workday already filled them from the resume. */
async function addEntries(page, heading, prefix, items, write) {
  const section = page.locator('[role="group"]').filter({ has: page.getByRole('heading', { name: heading }) }).last()
  if (!items.length || !(await section.count())) return
  const panels = section.locator(`[data-fkit-id^="${prefix}-"][role="group"], [data-automation-id^="${prefix}-"]`)
  for (let index = 0; index < items.length; index++) {
    if ((await panels.count()) <= index) {
      const add = section.getByRole('button', { name: /^add( another)?$/i }).last()
      if (!(await add.count())) return
      await add.click()
      await panels.nth(index).waitFor({ timeout: 5000 })
    }
    await write(panels.nth(index), items[index])
  }
}

async function experience(page, { resume, profile }) {
  await addEntries(page, /^work experience$/i, 'workExperience', resume.work, async (panel, job) => {
    const dates = parseDates(job.dates)
    await setIf(panel, '[name="jobTitle"]', job.title)
    await setIf(panel, '[name="companyName"], [name="company"]', job.company)
    await setIf(panel, '[name="location"]', job.location)
    const current = panel.locator('[name="currentlyWorkHere"]')
    if (dates.current && (await current.count()) && !(await current.isChecked())) await current.check({ force: true })
    await setDate(panel, 'startDate', dates.start)
    if (!dates.current) await setDate(panel, 'endDate', dates.end)
    await setIf(panel, `${id('formField-roleDescription')} textarea, textarea`, job.bullets.map((line) => `- ${line}`).join('\n'))
  })
  await addEntries(page, /^education$/i, 'education', profile.education ?? [], async (panel, school) => {
    await setIf(panel, '[name="schoolName"]', school.school)
    await setIf(panel, '[name="gradeAverage"]', school.gpa)
    const degree = panel.locator('button[name="degree"]')
    if (school.degree && (await degree.count()) && /select one/i.test(await degree.innerText())) {
      await degree.click()
      const choice = page.getByRole('option').filter({ hasText: new RegExp(school.degree, 'i') })
      await choice.first().waitFor({ timeout: 2500 }).catch(() => {})
      // Several similar degrees: leave it for the person instead of guessing.
      if ((await choice.count()) === 1) await choice.click()
      else await page.keyboard.press('Escape')
    }
  })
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

  const answers = []
  for (let turn = 0; turn < 20; turn++) {
    await page.waitForTimeout(context.settleMs ?? 2000)
    if (await challenged(page)) return { status: 'blocked', answers, note: 'The site asked for a human check.' }
    const step = await stepName(page)
    context.say(`  ${step || 'Next page'}`)
    if (/experience/i.test(step)) await experience(page, context)
    const result = await fillForm(page, context)
    answers.push(...result.answers)
    let missing = result.missing
    if (missing.length && (await context.human(`Please finish these in the browser window, but do not press Next or Submit:\n  - ${missing.join('\n  - ')}\nThen continue here.`))) {
      missing = (await page.evaluate(readPage)).filter((field) => field.required && !field.value).map((field) => field.question)
    }
    if (missing.length) return { status: 'needs-answer', answers, missing }

    const next = page.locator(NEXT).first()
    if (/^\s*submit\s*$/i.test(await next.innerText())) {
      if (!context.submit) return { status: 'filled', answers, missing: [], note: 'Filled in but not sent (practice run).' }
      return { answers, missing: [], ...(await submitOnce(page, next, context)) }
    }
    await next.click()
    let moved = false
    for (let wait = 0; wait < 24 && !moved; wait++) {
      await page.waitForTimeout(500)
      moved = (await stepName(page)) !== step
    }
    if (!moved) {
      const errors = [...new Set(await page.locator(`${id('errorMessage')}:visible, [role="alert"]:visible`).allInnerTexts())].join('; ').slice(0, 300)
      if (!(await context.human(`Workday did not accept this page. ${errors}\nFix it in the browser window, but do not press Next, then continue here.`))) return { status: 'needs-answer', answers, missing: [errors || `Workday did not accept "${step}"`] }
    }
  }
  return { status: 'failed', answers, note: 'Workday kept returning to the same page.' }
}

