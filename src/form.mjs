import { onlyInUS } from './match.mjs'
import { asText, isEssay, isMotivation, known, norm, offices, pick, relocation, workedHere, privacyNotice } from './answers.mjs'

// Workday shows what is already chosen as an "option" too, and nests one option inside another.
const OPTION = '[role="option"]:not([data-automation-id="selectedItem"]):visible, [data-automation-id="promptOption"]:not([role="option"] *):visible'

/** Runs inside the page. Lists every question once, whatever the site calls it. */
export function readPage() {
  const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim()
  const shown = (el) => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  }
  const BLOCK = '[data-field-path], .application-question, [data-automation-id^="formField"], .select__container, fieldset, .field-wrapper'
  const NAMED = '[data-field-path], .application-question, [data-automation-id^="formField"], .select__container'
  const words = (el) => {
    if (!el) return ''
    const copy = el.cloneNode(true)
    copy.querySelectorAll('select, input, textarea, ul, option, svg, [aria-hidden="true"]:not(span), .application-field').forEach((part) => part.remove())
    return clean(copy.textContent)
  }
  const byIds = (ids) => clean((ids ?? '').split(/\s+/).map((id) => words(document.getElementById(id))).join(' '))
  const heading = (block) => block?.querySelector('.ashby-application-form-question-title, .application-label, legend, .upload-label, label')
  const titleOf = (el, block) =>
    (block?.matches(NAMED) && words(heading(block))) || words(el.labels?.[0]) || byIds(el.getAttribute('aria-labelledby')) || (el.tagName === 'BUTTON' && clean(el.getAttribute('aria-label')).replace(/ ?required$/i, '') === clean(el.innerText) && words(heading(block))) || clean(el.getAttribute('aria-label')) || words(heading(block)) || clean(el.placeholder || el.name || el.id)
  const needed = (el, block, title) =>
    el.required || el.getAttribute('aria-required') === 'true' || block?.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(title) || /[*✱]\s*$/.test(heading(block)?.textContent ?? '') || /required/i.test(heading(block)?.className ?? '')
  const fields = []
  let next = 0
  const add = (el, field) => {
    el.setAttribute('data-jh', String(next))
    const block = el.closest(BLOCK)
    const entry = el.closest('[data-jh-entry]')?.getAttribute('data-jh-entry')
    if (entry) Object.assign(field, { entry, key: `${entry}:${block?.getAttribute('data-automation-id') ?? ''}:${el.getAttribute('data-automation-id') || el.name || el.id}` })
    fields.push({ n: next++, key: block?.getAttribute('data-field-path') || el.id || el.name || field.question, ...field })
  }
  document.querySelectorAll('[data-jh]').forEach((el) => el.removeAttribute('data-jh'))

  const seen = new Set()
  for (const el of document.querySelectorAll('input, textarea, select, button[aria-haspopup="listbox"], [role="group"]')) {
    if (el.disabled || el.type === 'hidden' || el.type === 'password' || (el.tagName === 'INPUT' && /^(submit|button|image|reset)$/.test(el.type))) continue
    if (/captcha/i.test(`${el.name} ${el.id}`) || el.type === 'search' || el.closest('.iti__dropdown-content, header, nav, footer:not(form footer)')) continue
    const block = el.closest(BLOCK)

    if (el.getAttribute('role') === 'group') {
      const buttons = [...el.querySelectorAll('button')]
      if (buttons.length !== 2 || !buttons.every((button) => /^(yes|no)$/i.test(clean(button.innerText)))) continue
      const question = titleOf(el, block)
      const pressed = buttons.find((button) => button.getAttribute('aria-pressed') === 'true')
      add(el, { type: 'yesno', question, required: needed(el, block, question) || Boolean(block?.querySelector('[required]')), options: ['Yes', 'No'], value: clean(pressed?.innerText) })
      continue
    }
    if (el.type === 'radio' || el.type === 'checkbox') {
      const group = el.closest('[role="group"]')
      if (group && [...group.querySelectorAll('button')].some((button) => /^yes$/i.test(clean(button.innerText)))) continue
      const scope = block ?? el.closest('form') ?? document
      if (block && !shown(block)) continue
      const id = `${el.type}:${el.name || ''}`
      const mates = [...scope.querySelectorAll(`input[type="${el.type}"]`)].filter((mate) => (el.name && el.type === 'radio' ? mate.name === el.name : block ? true : mate === el))
      if (mates.some((mate) => seen.has(mate))) continue
      mates.forEach((mate) => seen.add(mate))
      const label = (mate) => words(mate.labels?.[0]) || clean(mate.closest('label')?.innerText) || clean(mate.getAttribute('aria-label')) || mate.value
      const options = mates.map(label)
      const own = heading(block) && !mates.some((mate) => mate.labels?.[0] === heading(block)) ? words(heading(block)) : ''
      const question = mates.length === 1 && el.type === 'checkbox' ? clean(`${own} ${options[0]}`) : own || options.join(' / ')
      const chosen = mates.filter((mate) => mate.checked).map(label)
      mates.forEach((mate, index) => mate.setAttribute('data-jh-option', `${next}:${index}`))
      add(block ?? el, { key: `${id}:${question}`, type: el.type === 'radio' ? 'radio' : mates.length === 1 ? 'checkbox' : 'checkboxes', question, options, required: mates.some((mate) => mate.required || mate.getAttribute('aria-required') === 'true') || needed(el, block, question), value: chosen.join(' | ') })
      continue
    }
    if (el.type === 'file') {
      const question = clean(`${el.id} ${el.name} ${words(heading(block))} ${byIds(el.getAttribute('aria-labelledby'))} ${byIds(el.closest('[role="group"]')?.getAttribute('aria-labelledby'))}`)
      const near = clean((el.closest('[role="group"]') ?? block ?? el.parentElement)?.innerText)
      add(el, { type: 'file', question, required: needed(el, block, question), value: el.files?.[0]?.name || near.match(/\S+\.(pdf|docx?)/i)?.[0] || '' })
      continue
    }
    if (!shown(el) || el.closest('[aria-hidden="true"]') || el.getAttribute('aria-hidden') === 'true') continue
    const question = titleOf(el, block)
    const base = { question, required: needed(el, block, question) }
    if (el.tagName === 'BUTTON') {
      if (!block) continue
      const value = clean(el.innerText)
      add(el, { ...base, type: 'menu', value: /^(select( one)?|choose)?(\.\.\.)?$/i.test(value) ? '' : value })
    } else if (el.tagName === 'SELECT') {
      const chosen = el.selectedOptions[0]
      add(el, { ...base, type: 'select', options: [...el.options].filter((option) => option.value && !option.disabled).map((option) => clean(option.text)), value: chosen?.value ? clean(chosen.text) : '' })
    } else if (el.closest('[data-automation-id="multiSelectContainer"]')) {
      add(el, { ...base, type: 'prompt', value: clean(block?.querySelector('[data-automation-id="selectedItem"]')?.innerText) })
    } else if (el.getAttribute('role') === 'combobox') {
      add(el, { ...base, type: 'combobox', value: clean(block?.querySelector('.select__single-value')?.innerText) || el.value })
    } else {
      // Workday's date boxes keep their value in a label, not in the box.
      const spoken = el.getAttribute('role') === 'spinbutton' ? el.getAttribute('aria-valuetext') ?? '' : ''
      add(el, { ...base, type: el.tagName === 'TEXTAREA' ? 'textarea' : 'text', inputType: el.type, value: el.value || (/\d/.test(spoken) ? spoken : '') })
    }
  }
  return fields
}

// Some sites, such as iCIMS, keep the form in a frame. Frames share the page's keyboard.
const keyboard = (target) => (target.keyboard ?? target.page().keyboard)
const at = (page, field) => page.locator(`[data-jh="${field.n}"]`)

async function readOptions(page, wait = 1200) {
  const options = page.locator(OPTION)
  await options.first().waitFor({ timeout: wait }).catch(() => {})
  const read = async () => (await options.allInnerTexts()).map((row) => row.replace(/\s+/g, ' ').trim())
  // Lists can fill in little by little. Use one only when it has stopped changing.
  let rows = await read()
  for (let turn = 0; rows.length && turn < 12; turn++) {
    await page.waitForTimeout(120)
    const now = await read()
    if (now.join('|') === rows.join('|')) break
    rows = now
  }
  return /^(no options|no results|loading)/i.test(rows[0] ?? '') ? [] : rows
}

/** An open list covers what is under it, and would take the next click. Never go on while one is there. */
async function listsClosed(page) {
  const open = page.locator(OPTION).first()
  const gone = (timeout) => open.waitFor({ state: 'hidden', timeout }).then(() => true, () => false)
  if (await gone(700)) return
  await keyboard(page).press('Escape')
  if (!(await gone(1500))) throw new Error('a list of choices did not close')
}

async function openOptions(page, field, query = '') {
  const box = at(page, field)
  await listsClosed(page)
  await box.click({ timeout: 8000 })
  let options = await readOptions(page, field.type === 'prompt' ? 2500 : 1200)
  // A very long list shows only its first part until something is typed.
  const partial = field.type === 'combobox' && options.length >= 100 && !options.some((option) => norm(option) === norm(query))
  if ((!options.length || partial) && query && field.type !== 'menu') {
    await box.fill('')
    await box.pressSequentially(query, { delay: 15 })
    if (field.type === 'prompt') await box.press('Enter')
    await page.waitForTimeout(700)
    options = await readOptions(page, 4000)
  }
  return options
}

/** Put one answer in. `value` is a string, or a list for "choose all that apply". */
export async function fill(page, field, value) {
  const box = at(page, field)
  if (field.type === 'text' || field.type === 'textarea') return box.fill(String(value))
  if (field.type === 'file') return box.setInputFiles(value)
  if (field.type === 'select') return box.selectOption({ label: value })
  if (field.type === 'yesno') return box.getByRole('button', { name: value, exact: true }).click()
  if (['radio', 'checkbox', 'checkboxes'].includes(field.type)) {
    await listsClosed(page)
    const chosen = [value].flat()
    for (const [index, option] of field.options.entries()) {
      const want = chosen.includes(option)
      const input = page.locator(`[data-jh-option="${field.n}:${index}"]`)
      if ((field.type === 'radio' && !want) || (await input.isChecked()) === want) continue
      const label = page.locator('label', { has: input }).or(page.locator(`label[for="${(await input.getAttribute('id')) ?? '-'}"]`)).first()
      if (await input.isVisible()) await input.setChecked(want, { force: true }).catch(() => label.click({ timeout: 3000 }))
      else await label.click()
    }
    return
  }
  const options = await openOptions(page, field, value)
  const index = options.findIndex((option) => norm(option) === norm(value))
  if (index < 0) {
    await keyboard(page).press('Escape')
    throw new Error(`"${value}" is not offered for "${field.question}"`)
  }
  const option = page.locator(OPTION).nth(index)
  // The list may have moved since it was read, so look again right before the click.
  if (norm((await option.innerText()).replace(/\s+/g, ' ')) !== norm(value)) {
    await keyboard(page).press('Escape')
    throw new Error('the list changed while choosing')
  }
  await option.click()
  if (field.type === 'prompt') return finishPrompt(page, field, options, value)
  if (field.type !== 'menu') return
  for (let wait = 0; wait < 12; wait++) {
    if (norm((await box.innerText()).replace(/\s+/g, ' ')) === norm(value)) return listsClosed(page)
    await page.waitForTimeout(150)
  }
  throw new Error(`shows "${(await box.innerText()).trim()}" instead of "${value}"`)
}

/** True when the form shows a different choice from the one that was made. */
export function differs(field, chosen) {
  if (!['menu', 'select', 'radio', 'yesno', 'combobox'].includes(field.type) || typeof chosen !== 'string' || !field.value) return false
  const [shown, want] = [norm(field.value), norm(chosen)]
  // Some boxes show a short form, such as "+1" for "United States +1".
  return field.type === 'combobox' ? !shown.includes(want) && !want.includes(shown) : shown !== want
}

/** In Workday a choice can be a group that opens a second list. Go on until something is really chosen. */
async function finishPrompt(page, field, before, value) {
  const chosen = page.locator('[data-automation-id^="formField"]', { has: at(page, field) }).locator('[data-automation-id="selectedItem"]')
  for (let level = 0; level < 3; level++) {
    let options = []
    for (let wait = 0; wait < 10; wait++) {
      await page.waitForTimeout(250)
      if (await chosen.count()) break
      options = await readOptions(page, 200)
      if (options.length && options.join() !== before.join()) break
    }
    if ((await chosen.count()) || !options.length || options.join() === before.join()) break
    const next = options.length === 1 ? 0 : options.findIndex((option) => norm(option) === norm(value))
    if (next < 0) {
      await keyboard(page).press('Escape')
      throw new Error(`choose one: ${options.slice(0, 8).join(', ')}`)
    }
    before = options
    await page.locator(OPTION).nth(next).click()
  }
  await keyboard(page).press('Escape')
  // An open list would swallow the next click.
  if (await page.locator(OPTION).count()) await page.locator('h1:visible, h2:visible, h3:visible').first().click({ timeout: 2000 }).catch(() => {})
}

const toChoice = (raw, options, multiple) => {
  if (multiple) {
    const picked = [raw].flat().map((one) => pick(options, { text: one }))
    return picked.length && picked.every(Boolean) ? picked : null
  }
  return pick(options, /^(yes|no)$/i.test(raw) ? { yes: /^yes$/i.test(raw) } : { text: raw })
}

/** Find the answer to one question: saved answers, then the profile, then a draft, then the person. */
export async function decide(page, field, context) {
  const { profile, memory, job, ask, draft } = context
  const saved = memory.get(field.question, job)
  // "The country where this position is based" is clear when the job is only in the US.
  const asked = onlyInUS(job.location) ? field.question.replace(/\bthe country (where|in which) (this|the) (position|role|job) is (based|located)/i, 'the United States') : field.question
  let answer = known(asked, profile) ?? workedHere(field.question, job, memory.employers ?? [], profile) ?? (field.type === 'checkbox' && field.required ? privacyNotice(field.question, profile) : null)
  const chooses = ['combobox', 'menu', 'prompt'].includes(field.type)
  let options = field.options
  if (chooses) {
    if (saved === undefined && !answer && !field.required) return null
    options = await openOptions(page, field, typeof saved === 'string' ? saved : asText(answer, profile) ?? '')
    await keyboard(page).press('Escape')
  }
  if (field.type === 'checkbox') options = ['Yes', 'No']
  const multiple = field.type === 'checkboxes'
  if (options?.length || chooses) {
    if (saved !== undefined) {
      const choice = toChoice(saved, options, multiple)
      if (choice) return { value: choice, from: 'saved answer' }
    }
    // A tick-all-that-apply list needs a person unless it is a single known fact.
    const choice = (answer && pick(options, answer)) || (!multiple && field.type !== 'checkbox' && relocation(field.question, options ?? [], profile, job))
    if (choice) return { value: multiple ? [choice] : choice, from: 'profile' }
    const places = field.type !== 'checkbox' && offices(field.question, options ?? [], multiple, profile, job)
    if (places) return { value: multiple ? places : places[0], from: 'profile' }
  } else {
    if (saved !== undefined) return { value: [saved].flat().join(', '), from: 'saved answer' }
    const plain = asText(answer, profile, field.question)
    if (plain && (field.inputType !== 'number' || /^\d+$/.test(plain))) return { value: plain, from: 'profile' }
    if (isMotivation(field.question, job) && field.required && draft) {
      const words = await draft(field.question, job).catch(() => null)
      if (words) return { value: words, from: 'draft' }
    }
  }
  if (!field.required) return null
  const reply = await ask({ question: field.question, options, multiple, essay: isEssay(field) || isMotivation(field.question, job), job })
  return reply === null || reply === undefined ? undefined : { value: reply, from: 'you' }
}

/** Fill everything visible. Returns what was entered and what still needs a person. */
export async function fillForm(page, context) {
  const done = new Map()
  const waiting = new Map()
  for (let pass = 0; pass < 5; pass++) {
    // Answers can reveal more questions, and uploads can fill some in, so read again after each pass.
    const fields = (await page.evaluate(readPage)).filter((field) => !done.has(field.key) && !waiting.has(field.key))
    if (!fields.length) break
    fields.sort((a, b) => (b.type === 'file') - (a.type === 'file'))
    for (const field of fields) {
      // One job or school from the resume. "Company" here means that past employer, so the profile must never answer it.
      if (field.entry) {
        if (field.required && !field.value) waiting.set(field.key, `${field.entry}: ${field.question}`)
        else done.set(field.key, null)
        continue
      }
      if (field.type === 'file') {
        const isResume = /resume|\bcv\b|résumé|file-upload/i.test(field.question) && !/cover/i.test(field.question)
        if (isResume && context.resumePath) {
          if (!field.value) {
            await fill(page, field, context.resumePath)
            await page.waitForTimeout(context.uploadWait ?? 2500)
          }
          done.set(field.key, { question: 'Resume', value: context.resumePath, from: 'tailored resume' })
        } else if (field.required && !field.value) waiting.set(field.key, field.question)
        else done.set(field.key, null)
        continue
      }
      let decision
      try {
        decision = await decide(page, field, context)
      } catch (error) {
        // One stubborn menu must not end the whole application.
        await keyboard(page).press('Escape')
        if (field.required && !field.value) waiting.set(field.key, `${field.question} (${error.message.split('\n')[0]})`)
        else done.set(field.key, null)
        continue
      }
      if (decision === null) done.set(field.key, null)
      else if (decision === undefined) waiting.set(field.key, field.question)
      else {
        const value = field.type === 'checkbox' ? (decision.value === 'Yes' ? field.options : []) : decision.value
        try {
          await fill(page, field, value)
          done.set(field.key, { question: field.question, value: decision.value, from: decision.from, ...(field.type === 'menu' && { choice: true }) })
        } catch (error) {
          // An optional question can stay empty.
          if (field.required || / instead of /.test(error.message)) waiting.set(field.key, `${field.question} (${error.message.split('\n')[0]})`)
          else done.set(field.key, null)
        }
      }
    }
    await page.waitForTimeout(250)
  }
  // Read the page back, because what counts is what the form holds, not what we tried to type.
  const after = await page.evaluate(readPage)
  for (const field of after) {
    if (field.required && !field.value && !waiting.has(field.key)) waiting.set(field.key, field.question)
    // A wrong choice is worse than none, so this also covers optional questions.
    const answer = done.get(field.key)
    if (answer && differs(field, answer.value)) waiting.set(field.key, `${field.question} (shows "${field.value}" instead of "${answer.value}")`)
  }
  return { answers: [...done.values()].filter(Boolean), missing: [...waiting.values()], count: after.length }
}
