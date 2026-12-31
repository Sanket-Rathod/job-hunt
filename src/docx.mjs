import { hasTerm } from './match.mjs'
import { coverage, relevance } from './resume.mjs'
import { readZip, writeZip } from './zip.mjs'

const decode = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const encode = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const textOf = (xml) => decode([...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((match) => match[1] ?? ' ').join('')).replace(/\s+/g, ' ').trim()
const same = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Extra points, written under a heading with the company name. */
export function parsePoints(markdown = '') {
  const points = []
  let company = ''
  for (const line of markdown.split('\n').map((row) => row.trim())) {
    if (/^#+ /.test(line)) company = line.replace(/^#+ /, '')
    else if (/^[-*•] ?\S/.test(line) && company) points.push({ company, text: line.replace(/^[-*•] ?/, '') })
  }
  return points
}

// A new point copies the look of a neighbouring one. **Double stars** make words bold.
function paragraph(model, text) {
  const settings = model.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? ''
  const runs = [...model.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map((match) => match[0].match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] ?? '')
  const isBold = (look) => /<w:b(?:\/>| w:val="(?:1|true)")/.test(look)
  const plain = runs.find((look) => !isBold(look)) ?? runs[0] ?? ''
  const bold = runs.find(isBold) ?? (plain ? plain.replace('<w:rPr>', '<w:rPr><w:b/>') : '<w:rPr><w:b/></w:rPr>')
  const pieces = text.split(/(\*\*[^*]+\*\*)/).filter(Boolean)
  return `<w:p>${settings}${pieces.map((piece) => {
    const strong = /^\*\*/.test(piece)
    return `<w:r>${strong ? bold : plain}<w:t xml:space="preserve">${encode(strong ? piece.slice(2, -2) : piece)}</w:t></w:r>`
  }).join('')}</w:p>`
}

const LINE = 118 // Letters that always fit on one line of the page.
const wordsIn = (text) => text.split(/,\s*(?![^()]*\))/).map((item) => item.trim()).filter(Boolean)

/** More skills you have, under a "Skills" heading: "- AI [LLM, GenAI]: OpenAI API, MCP". The words in brackets are how jobs may call the group. */
export function parseSkills(points) {
  return points.filter((point) => same(point.company) === 'skills').flatMap(({ text }) => {
    const match = text.replace(/\*\*/g, '').match(/^([^:[]+?)\s*(?:\[([^\]]*)\])?\s*:\s*(.+)$/)
    return match ? [{ group: match[1], also: wordsIn(match[2] ?? ''), items: wordsIn(match[3]) }] : []
  })
}

/**
 * Choose the skill lines for a job. The number of lines stays the same and each stays one line long.
 * A group the job asks for replaces the group it needs least, and only skills you listed are used.
 */
export function chooseSkills(rows, bank, job, score) {
  const text = `${job.title}\n${job.description ?? ''}`
  const wanted = (item) => score(item) >= 3 || hasTerm(text, item.replace(/\s*\(.*$/, ''))
  const extra = (name) => bank.find((group) => same(group.group) === same(name))
  const groups = rows.map((row, order) => ({ ...row, order, more: extra(row.group)?.items ?? [] }))
  const count = (group) => [...group.items, ...(group.more ?? [])].filter(wanted).length + (hasTerm(text, group.group.replace(/s?\/.*$/, '')) ? 1 : 0)
  // At most one group is swapped in: one named in the job's title, or one the description clearly asks for.
  const swap = bank.filter((one) => !groups.some((row) => same(row.group) === same(one.group))).map((group) => {
    const called = group.also.filter((word) => hasTerm(text, word))
    const title = called.some((word) => hasTerm(job.title, word))
    return { group, title, value: called.length + group.items.filter((item) => hasTerm(text, item)).length + (title ? 10 : 0) }
  }).sort((a, b) => b.value - a.value)[0]
  const least = groups.filter((row) => !/language/i.test(row.group)).sort((a, b) => count(a) - count(b) || /front/i.test(b.group) - /front/i.test(a.group) || b.order - a.order)[0]
  if (swap && least && (swap.title || swap.value >= 3 + count(least))) groups[groups.indexOf(least)] = { ...swap.group, order: least.order, more: [], added: true }
  const used = new Set()
  // A skill is listed once. Added groups choose first, because the job asked for them.
  for (const group of [...groups].sort((a, b) => Boolean(b.added) - Boolean(a.added))) {
    const own = group.items.filter((item) => !used.has(same(item)))
    const more = group.more.filter((item) => !used.has(same(item)) && !own.some((one) => same(one) === same(item)) && wanted(item))
    const room = Math.max(LINE, group.added ? 0 : `${group.group}: ${group.items.join(', ')}`.length)
    const first = [...own.filter(wanted), ...more]
    const list = []
    for (const item of [...first, ...own.filter((one) => !first.includes(one))]) {
      // New skills are wider or narrower than old ones, so a changed line keeps to the safe length.
      const limit = more.length ? LINE : room
      if (`${group.group}: ${[...list, item].join(', ')}`.length <= limit) list.push(item)
    }
    group.chosen = list
    list.forEach((item) => used.add(same(item)))
  }
  return groups.map((group) => ({ group: group.group, items: group.chosen }))
}

/** Items like "AWS (Lambda, S3)" also put the wanted services first. */
const inside = (item, score) => item.replace(/\(([^()]+)\)/, (_, list) => {
  const parts = list.split(/,\s*/)
  return `(${[...parts.filter((part) => score(part) >= 3), ...parts.filter((part) => score(part) < 3)].join(', ')})`
})

// A label that ends with ":", then the list. Word may cut both into several pieces.
function skillsRow(row, resume) {
  const group = resume.skills?.find((one) => same(row.text).startsWith(same(one.group)) && row.text.includes(':'))
  const texts = [...row.xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)]
  const label = texts.findIndex((match) => match[1].includes(':'))
  if (!group || label < 0 || label === texts.length - 1 || !texts[label][1].trim().endsWith(':')) return null
  const items = wordsIn(decode(texts.slice(label + 1).map((match) => match[1]).join('')))
  return items.length < 2 ? null : { group: group.group, items, texts, label }
}

function writeSkills(xml, { texts, label }, group, items) {
  let out = ''
  let copied = 0
  texts.forEach((match, index) => {
    const value = index === 0 ? `${group}:` : index === label + 1 ? ` ${items.join(', ')}` : ''
    out += `${xml.slice(copied, match.index)}<w:t xml:space="preserve">${encode(value)}</w:t>`
    copied = match.index + match[0].length
  })
  return out + xml.slice(copied)
}

/**
 * Tailor a Word resume. Only the choice and order of bullet points and skills change.
 * Each job keeps its number of bullets and about the same length, so the layout stays put.
 */
export function tailorDocx(buffer, resume, job, points = [], fill = 1.03) {
  const files = readZip(buffer)
  const file = files.find((entry) => entry.name === 'word/document.xml')
  if (!file) throw new Error('The resume has no text. Save it again in Word as .docx.')
  const xml = file.data.toString('utf8')
  const paragraphs = [...xml.matchAll(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g)].map((match) => ({ start: match.index, end: match.index + match[0].length, xml: match[0], text: textOf(match[0]) }))
  const isBullet = (row) => row.xml.includes('<w:numPr>') && row.text
  const score = relevance(job)
  const cover = coverage(job)
  const work = resume.work.map((entry) => ({ ...entry }))
  const skillRows = new Map(paragraphs.filter((row) => !isBullet(row)).map((row) => [row, skillsRow(row, resume)]).filter(([, found]) => found))
  const skills = chooseSkills([...skillRows.values()].map(({ group, items }) => ({ group, items })), parseSkills(points), job, score).map((row) => ({ ...row, items: row.items.map((item) => inside(item, score)) }))
  let out = ''
  let copied = 0
  let company = null
  for (let index = 0; index < paragraphs.length; index++) {
    const row = paragraphs[index]
    if (!isBullet(row)) {
      if (skillRows.has(row)) {
        const { group, items } = skills[[...skillRows.keys()].indexOf(row)]
        out += xml.slice(copied, row.start) + writeSkills(row.xml, skillRows.get(row), group, items)
        copied = row.end
      }
      company = work.find((entry) => same(row.text).startsWith(same(entry.company))) ?? (/<w:pStyle w:val="Heading1"/.test(row.xml) && /^[A-Z &]+$/.test(row.text) ? null : company)
      continue
    }
    let last = index
    while (last + 1 < paragraphs.length && isBullet(paragraphs[last + 1])) last++
    const group = paragraphs.slice(index, last + 1)
    index = last
    if (!company) continue
    const extra = points.filter((point) => same(point.company).startsWith(same(company.company)) || same(company.company).startsWith(same(point.company)))
    const known = new Set(group.map((bullet) => same(bullet.text)))
    // With many extra points, your own first point stays on top: it tells the reader what the job was.
    const choices = [
      ...group.map((bullet, order) => ({ text: bullet.text, xml: bullet.xml, order })),
      ...extra.filter((point) => !known.has(same(point.text.replace(/\*\*/g, '')))).map((point, order) => ({ text: point.text.replace(/\*\*/g, ''), xml: paragraph(group[0].xml, point.text), order: 100 + order })),
    ]
    let room = group.reduce((sum, bullet) => sum + bullet.text.length, 0) * fill
    const chosen = []
    const take = (choice) => {
      chosen.push(choice)
      choices.splice(choices.indexOf(choice), 1)
      cover.use(choice.text)
      room -= choice.text.length
    }
    if (extra.length) take(choices[0])
    while (chosen.length < group.length) {
      // Keep enough room for the points still to come, so none are lost.
      const left = group.length - chosen.length - 1
      const shortest = (choice) => choices.filter((other) => other !== choice).map((other) => other.text.length).sort((a, b) => a - b).slice(0, left).reduce((sum, size) => sum + size, 0)
      const fits = choices.filter((choice) => choice.text.length + shortest(choice) <= room)
      if (!fits.length) break
      take(fits.map((choice) => ({ choice, value: cover.score(choice.text) })).sort((a, b) => b.value - a.value || a.choice.order - b.choice.order)[0].choice)
    }
    company.bullets = chosen.map((choice) => choice.text)
    out += xml.slice(copied, group[0].start) + chosen.map((choice) => choice.xml).join('')
    copied = group.at(-1).end
  }
  file.data = Buffer.from(out + xml.slice(copied))
  return { data: writeZip(files), resume: { ...resume, work, ...(skills.length ? { skills } : {}) } }
}
