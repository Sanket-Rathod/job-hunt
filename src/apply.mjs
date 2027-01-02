import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
import { fillForm, readPage } from './form.mjs'
import { applyWorkday } from './workday.mjs'

export const CONFIRMED = /application (has been |was )?(successfully )?(submitted|received)|successfully submitted|thank(s| you) for (applying|your application|submitting)|(we('ve| have)?|has been) received your application/i
const CHALLENGE = /unusual traffic|verify (that )?you are (a )?human|are you a robot|automated (access|traffic)|access denied|request blocked|complete the captcha|press and hold/i
const CLOSED = /no longer (accepting|available|open|posted)|(job|position|posting) (was |is )?(not found|closed|has been filled)|page you are looking for (doesn't|does not) exist/i

export const openBrowser = (dir, { channel = 'chrome', headless = false } = {}) => chromium.launchPersistentContext(dir, { chromiumSandbox: true, channel, headless, viewport: headless ? { width: 1280, height: 1000 } : null })

export const bodyText = (page) => page.locator('body').innerText().catch(() => '')

/** True when the site shows a human check. We stop there; nothing tries to solve or avoid it. */
export async function challenged(page) {
  const widget = await page.evaluate(() =>
    [...document.querySelectorAll('iframe')].some((frame) => {
      if (!/bframe|hcaptcha|challenges\.cloudflare|arkose/i.test(frame.src)) return false
      const box = frame.getBoundingClientRect()
      if (box.width < 200 || box.height < 200 || box.bottom < 0 || box.right < 0 || box.top > innerHeight) return false
      for (let el = frame; el; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.1) return false
      }
      return true
    }),
  ).catch(() => false)
  return widget || CHALLENGE.test((await bodyText(page)).slice(0, 5000))
}

const CODE = 'input[autocomplete="one-time-code"], input[id*="security-input" i], input[id*="security_code" i], input[name*="security_code" i], input[id*="verification-code" i], input[aria-label*="security code" i], input[aria-label*="verification code" i]'

/**
 * Some sites email a code to check the applicant is real. The person reads it and types it here.
 * Until the code is entered the site has not accepted the application.
 */
async function enterCode(page, button, context) {
  const box = page.locator(CODE).filter({ visible: true }).first()
  if (!(await box.count())) return null
  const code = await context.code?.()
  if (!code) return false
  await box.click()
  await page.keyboard.type(code, { delay: 40 })
  await page.waitForTimeout(400)
  if (await button.isEnabled().catch(() => false)) await button.click()
  return true
}

/**
 * Some forms save each answer as it is typed, and ignore Submit while a save is on its way.
 * Returns a function that waits until nothing has been sent for a moment.
 */
function watchSaves(page) {
  const open = new Set()
  let last = 0
  const done = (request) => { if (open.delete(request)) last = Date.now() }
  page.on('request', (request) => { if (request.method() !== 'GET') { open.add(request); last = Date.now() } })
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  return async (quiet = 1000, most = 15000) => {
    const start = Date.now()
    while (Date.now() - start < most && (open.size || Date.now() - Math.max(start, last) < quiet)) await page.waitForTimeout(100)
  }
}

/** Click Submit once, then watch for proof. Never clicks twice. */
export async function submitOnce(page, button, context) {
  context.onSubmitting()
  await button.click()
  let toldAboutCheck = false
  let codeEntered = false
  for (let end = Date.now() + (context.confirmMs ?? 25000); Date.now() < end; ) {
    await page.waitForTimeout(500)
    if (CONFIRMED.test(await bodyText(page)) || /\/(confirmation|thanks|thank-you)\b/.test(page.url())) return { status: 'applied', submittedAt: new Date().toISOString() }
    if (!codeEntered) {
      const entered = await enterCode(page, button, context)
      if (entered === false) return { status: 'needs-code', note: 'The site emailed you a code. Apply again from the Job Hunt page to type it in.' }
      if (entered) {
        codeEntered = true
        end = Date.now() + (context.confirmMs ?? 25000)
        continue
      }
    }
    if (!toldAboutCheck && (await challenged(page))) {
      toldAboutCheck = true
      if (!(await context.human('The site wants to check you are human. Complete it in the browser window, submit if needed, then continue here.'))) return { status: 'unconfirmed', note: 'Stopped at a human check after Submit.' }
      end = Date.now() + 25000
    }
  }
  const errors = await page.locator('[role="alert"]:visible, [class*="error" i]:visible, [data-automation-id="errorMessage"]:visible').allInnerTexts().catch(() => [])
  return { status: 'unconfirmed', note: `Submit was clicked but no confirmation appeared. ${[...new Set(errors)].join(' ').replace(/\s+/g, ' ').slice(0, 300)}`.trim() }
}

/** Why a finished form must not be sent now, or null when it may be. */
export function hold(context, answers) {
  if (!context.submit) return 'Filled in but not sent (practice run).'
  if (context.approved && context.approved !== fingerprint(answers, context.resume)) return 'Something changed since you checked it, so it was not sent. Please check it again.'
  return null
}

/** The same answers and resume give the same text. */
export function fingerprint(answers, resume) {
  const rows = answers.map((row) => [row.question, row.from === 'tailored resume' ? '' : row.value]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  return createHash('sha256').update(JSON.stringify([rows, resume])).digest('hex')
}

async function applyForm(page, job, context) {
  const saved = watchSaves(page)
  await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.locator('input[type="file"], input[type="email"], textarea, input[type="password"]').first().waitFor({ state: 'attached', timeout: context.formMs ?? 15000 }).catch(() => {})
  // Some companies send Greenhouse visitors to their own site. Greenhouse still hosts the form itself.
  const [, board, token] = job.id.match(/^greenhouse:([^:]+):(\d+)$/) ?? []
  if (token && !new URL(page.url()).host.endsWith('greenhouse.io')) {
    await page.goto(`https://job-boards.greenhouse.io/embed/job_app?for=${board}&token=${token}`, { waitUntil: 'domcontentloaded', timeout: 45000 })
    await page.locator('input[type="file"]').first().waitFor({ state: 'attached', timeout: context.formMs ?? 15000 }).catch(() => {})
  }
  await page.waitForTimeout(context.settleMs ?? 1500)
  if (await challenged(page)) return { status: 'blocked', note: 'The site asked for a human check before the form.' }
  if (await page.locator('input[type="password"]:visible').count()) return { status: 'needs-signin', note: 'This site needs an account.' }
  const text = await bodyText(page)
  const button = page.getByRole('button', { name: /^\s*submit( your)?( application)?\s*$/i })
  if (!(await button.count())) return CLOSED.test(text) || /error=true/.test(page.url()) ? { status: 'closed' } : { status: 'failed', note: 'No application form was found on the page.' }
  if (CONFIRMED.test(text)) return { status: 'unconfirmed', note: 'The page already says an application was received. Check it yourself.' }

  let result = await fillForm(page, context)
  // A company page can hold other forms, such as a newsletter. A real application has both of these.
  const real = result.answers.some((row) => row.from === 'tailored resume') && result.answers.some((row) => row.value === context.profile.email)
  if (!real) return { status: 'failed', ...result, note: 'This does not look like the application form, so nothing was sent.' }
  if (result.missing.length && (await context.human(`Please finish these in the browser window, but do not submit:\n  - ${result.missing.join('\n  - ')}\nThen continue here.`))) {
    result = { ...result, missing: (await page.evaluate(readPage)).filter((field) => field.required && !field.value).map((field) => field.question) }
  }
  if (result.missing.length) return { status: 'needs-answer', ...result }
  if (await challenged(page)) return { status: 'blocked', ...result, note: 'The site asked for a human check.' }
  const held = hold(context, result.answers)
  if (held) return { status: 'filled', ...result, note: held }
  await saved()
  return { ...result, ...(await submitOnce(page, button.last(), context)) }
}

/** For sites with their own accounts: the person signs in, moves between pages and submits. We fill each page. */
async function assist(page, job, context) {
  await page.goto(job.applyUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
  context.say(`  Sign in and open the application form. Your tailored resume: ${context.resumePath}`)
  for (;;) {
    const choice = await context.menu('Sign in and open the form in the browser window.')
    if (choice === 'd') return { status: 'applied', submittedAt: new Date().toISOString(), note: 'You submitted this one.' }
    if (choice === 's' || choice === null) return { status: 'waiting', note: 'Not finished.' }
    // The form may have opened in a new tab or inside a frame.
    const active = page.context().pages().at(-1)
    if (!active) return { status: 'waiting', note: 'The browser window was closed before the form was filled in.' }
    for (const frame of active.frames()) {
      if (!(await frame.evaluate(readPage).catch(() => [])).length) continue
      if (await frame.locator('input[type="password"]').filter({ visible: true }).count()) continue
      const result = await fillForm(frame, context).catch((error) => ({ answers: [], missing: [error.message.split('\n')[0]] }))
      context.say(`  Filled ${result.answers.length} answers.${result.missing.length ? ` Please check: ${result.missing.join('; ')}` : ''}`)
    }
  }
}

/** Google wants your own account. Rippling and Recruitee check that you are human. You apply to these in your everyday browser. */
export const OWN_BROWSER = ['google', 'rippling', 'recruitee']
export const HANDS_ON = [...OWN_BROWSER, 'amazon', 'netflix', 'eightfold', 'other']

export async function applyTo(browser, job, context) {
  // Chrome opens with an empty tab. Use it instead of leaving it there.
  const page = browser.pages().find((tab) => tab.url() === 'about:blank') ?? (await browser.newPage())
  try {
    const result = await (job.ats === 'workday' ? applyWorkday : HANDS_ON.includes(job.ats) ? assist : applyForm)(page, job, context)
    return result
  } catch (error) {
    // Once Submit may have been clicked, an error must never lead to a second application.
    return { status: context.wasSubmitting() ? 'unconfirmed' : 'failed', note: /has been closed/.test(error.message) ? `The browser window closed before ${context.wasSubmitting() ? 'the site confirmed that it was sent. Look for a confirmation email before applying again' : 'the form was finished'}.` : error.message.split('\n')[0], detail: error.message.slice(0, 1500) }
  } finally {
    // Also after a problem, so the picture always shows where it stopped.
    if (context.picturePath) await page.screenshot({ path: context.picturePath, fullPage: true, timeout: 10000 }).catch(() => {})
    // Closing the only tab would close Chrome.
    if (browser.pages().length) await (browser.pages().length > 1 ? page.close() : page.goto('about:blank')).catch(() => {})
  }
}
