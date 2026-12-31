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

/** "Languages: Java, Python" with the skills this job names first. Nothing is added or removed. */
function skillsLine(row, resume, score) {
  const group = resume.skills.find((one) => same(row.text).startsWith(same(one.group)) && row.text.includes(':'))
  const texts = [...row.xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)]
  // Only the simple shape is touched: a label, then one piece of text with the whole list.
  const last = texts.at(-1)
  if (!group || !last || !texts.slice(0, -1).map((match) => match[1]).join('').trim().endsWith(':')) return null
  const items = decode(last[1]).trim().split(/,\s*(?![^()]*\))/)
  if (items.length < 2) return null
  // Items like "AWS (Lambda, S3)" also put the wanted services first.
  const inside = (item) => item.replace(/\(([^()]+)\)/, (_, list) => `(${order(list.split(/,\s*/)).join(', ')})`)
  const order = (list) => list.map((item, index) => ({ item, index, value: score(item) >= 3 ? 1 : 0 })).sort((a, b) => b.value - a.value || a.index - b.index).map((one) => one.item)
  const start = last.index
  return `${row.xml.slice(0, start)}<w:t xml:space="preserve"> ${encode(order(items).map(inside).join(', '))}</w:t>${row.xml.slice(start + last[0].length)}`
}

/**
 * Tailor a Word resume. Only the choice and order of bullet points and the order of skills change.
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
  let out = ''
  let copied = 0
  let company = null
  for (let index = 0; index < paragraphs.length; index++) {
    const row = paragraphs[index]
    if (!isBullet(row)) {
      const skills = resume.skills?.length ? skillsLine(row, resume, score) : null
      if (skills) {
        out += xml.slice(copied, row.start) + skills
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
  return { data: writeZip(files), resume: { ...resume, work } }
}
