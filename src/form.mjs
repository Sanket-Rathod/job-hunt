import { asText, isEssay, isMotivation, known, norm, pick, relocation } from './answers.mjs'

const OPTION = '[role="option"]:visible, [data-automation-id="promptOption"]:visible'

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
    (block?.matches(NAMED) && words(heading(block))) || words(el.labels?.[0]) || byIds(el.getAttribute('aria-labelledby')) || clean(el.getAttribute('aria-label')) || words(heading(block)) || clean(el.placeholder || el.name || el.id)
  const needed = (el, block, title) =>
    el.required || el.getAttribute('aria-required') === 'true' || block?.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(title) || /required/i.test(heading(block)?.className ?? '')
  const fields = []
  let next = 0
  const add = (el, field) => {
    el.setAttribute('data-jh', String(next))
    const block = el.closest(BLOCK)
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
      const question = clean(`${el.id} ${el.name} ${words(heading(block))} ${byIds(el.closest('[role="group"]')?.getAttribute('aria-labelledby'))}`)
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
    } else add(el, { ...base, type: el.tagName === 'TEXTAREA' ? 'textarea' : 'text', inputType: el.type, value: el.value })
  }
  return fields
}

// Some sites, such as iCIMS, keep the form in a frame. Frames share the page's keyboard.
const keyboard = (target) => (target.keyboard ?? target.page().keyboard)
const at = (page, field) => page.locator(`[data-jh="${field.n}"]`)

async function readOptions(page, wait = 1200) {
  const options = page.locator(OPTION)
  await options.first().waitFor({ timeout: wait }).catch(() => {})
  const rows = (await options.allInnerTexts()).map((row) => row.replace(/\s+/g, ' ').trim())
  return /^(no options|no results|loading)/i.test(rows[0] ?? '') ? [] : rows
}

async function openOptions(page, field, query = '') {
  const box = at(page, field)
  await box.click()
  let options = await readOptions(page, field.type === 'prompt' ? 2500 : 1200)
  if (!options.length && query && field.type !== 'menu') {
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
    const chosen = [value].flat()
    for (const [index, option] of field.options.entries()) {
      const want = chosen.includes(option)
      const input = page.locator(`[data-jh-option="${field.n}:${index}"]`)
      if ((field.type === 'radio' && !want) || (await input.isChecked()) === want) continue
      const label = page.locator('label', { has: input }).or(page.locator(`label[for="${(await input.getAttribute('id')) ?? '-'}"]`)).first()
      if (await input.isVisible()) await input.setChecked(want, { force: true })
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
  await page.locator(OPTION).nth(index).click()
  if (field.type === 'prompt') await keyboard(page).press('Escape')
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
  let answer = known(field.question, profile)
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
      const decision = await decide(page, field, context)
      if (decision === null) done.set(field.key, null)
      else if (decision === undefined) waiting.set(field.key, field.question)
      else {
        const value = field.type === 'checkbox' ? (decision.value === 'Yes' ? field.options : []) : decision.value
        try {
          await fill(page, field, value)
          done.set(field.key, { question: field.question, value: decision.value, from: decision.from })
        } catch (error) {
          waiting.set(field.key, `${field.question} (${error.message.split('\n')[0]})`)
        }
      }
    }
    await page.waitForTimeout(250)
  }
  // Read the page back, because what counts is what the form holds, not what we tried to type.
  const after = await page.evaluate(readPage)
  for (const field of after) if (field.required && !field.value && !waiting.has(field.key)) waiting.set(field.key, field.question)
  return { answers: [...done.values()].filter(Boolean), missing: [...waiting.values()], count: after.length }
}
