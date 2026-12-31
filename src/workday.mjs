import { challenged, submitOnce } from './apply.mjs'
import { fillForm, readPage } from './form.mjs'
import { parseDates } from './resume.mjs'

const id = (name) => `[data-automation-id="${name}"]`
const STEP = `${id('progressBarActiveStep')}, ${id('progressBar')} [aria-current="step"]`
const NEXT = `${id('pageFooterNextButton')}, ${id('bottom-navigation-next-button')}`

const stepName = async (page) => ((await page.locator(STEP).first().innerText({ timeout: 1500 }).catch(() => '')) || '').replace(/\s+/g, ' ').replace(/^current step \d+ of \d+\s*/i, '').trim()
const ready = async (page) => (await page.locator(NEXT).count()) > 0 && !(await page.locator('input[type="password"]:visible').count())

/** The person signs in. Passwords are never read, typed or saved by job-hunt. */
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
  await manual.or(page.locator(`${NEXT}, input[type="password"]`)).first().waitFor({ timeout: 20000 }).catch(() => {})
  if (await challenged(page)) return { status: 'blocked', note: 'The site asked for a human check.' }
  if (await manual.count()) await manual.first().click()
  else if (/no longer|doesn't exist|does not exist|not found/i.test(await page.locator('body').innerText())) return { status: 'closed' }
  if (!(await waitForSignIn(page, job, context))) return { status: 'needs-signin', note: 'Workday needs you to sign in. Run "npm start run" when you are at the computer.' }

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
    if (missing.length && (await context.human(`Please finish these in the browser window, but do not press Next or Submit:\n  - ${missing.join('\n  - ')}\nThen press Enter.`))) {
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
      if (!(await context.human(`Workday did not accept this page. ${errors}\nFix it in the browser window, but do not press Next, then press Enter.`))) return { status: 'needs-answer', answers, missing: [errors || `Workday did not accept "${step}"`] }
    }
  }
  return { status: 'failed', answers, note: 'Workday kept returning to the same page.' }
}

