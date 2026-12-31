import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium } from 'playwright-core'
import { hasTerm, techIn } from './match.mjs'

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }

export function parseDates(line = '') {
  const [from, to] = line.split(/\s+(?:-|–|—|to)\s+/i)
  const read = (part = '') => {
    const match = part.match(/(?:([a-z]{3})[a-z]*\.?\s+)?(\d{4})/i)
    return match ? { month: MONTHS[match[1]?.toLowerCase()] ?? null, year: Number(match[2]) } : null
  }
  return { start: read(from), end: read(to), current: /present|current|now/i.test(to ?? '') }
}

/** Read resume.md. templates/resume.md shows the layout. */
export function parseResume(markdown) {
  const resume = { name: '', summary: '', work: [], education: [], skills: [], other: [] }
  let section = ''
  let entry = null
  for (const raw of markdown.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (/^# /.test(line)) resume.name = line.slice(2).replace(/^(cv|resume)\s*-+\s*/i, '')
    else if (/^## /.test(line)) {
      section = line.slice(3).trim()
      entry = null
      if (!/summary|experience|employment|education|skills/i.test(section)) resume.other.push({ title: section, lines: [] })
    } else if (/summary/i.test(section)) resume.summary += `${resume.summary ? ' ' : ''}${line}`
    else if (/experience|employment/i.test(section)) {
      if (/^### /.test(line)) {
        const [company, location = ''] = line.slice(4).split(/\s+(?:--|—|\|)\s+/)
        resume.work.push((entry = { company, location, title: '', dates: '', bullets: [] }))
      } else if (!entry) continue
      else if (/^\*\*/.test(line)) entry.title = line.replace(/\*\*/g, '').trim()
      else if (/^[-*] /.test(line)) entry.bullets.push(line.slice(2))
      else if (!entry.dates) entry.dates = line
    } else if (/education/i.test(section)) resume.education.push(line.replace(/^[-*] /, ''))
    else if (/skills/i.test(section)) {
      const match = line.match(/^[-*]?\s*\*\*(.+?):?\*\*:?\s*(.+)$/)
      if (match) resume.skills.push({ group: match[1], items: match[2].split(/,\s*(?![^()]*\))/) })
    } else resume.other.at(-1)?.lines.push(line.replace(/^[-*] /, ''))
  }
  return resume
}

/** Returns a function that says how well a line of the resume suits the job. */
export function relevance(job) {
  const wanted = techIn(`${job.title}\n${job.description ?? ''}`)
  const long = (text) => text.toLowerCase().match(/[a-z]{5,}/g) ?? []
  const words = new Set(long(`${job.title} ${job.description ?? ''}`))
  return (text) => wanted.filter((term) => hasTerm(text, term)).length * 3 + new Set(long(text).filter((word) => words.has(word))).size * 0.4
}

/**
 * Scores lines one after another. A skill counts fully the first time and little after that,
 * so the chosen lines cover as many of the job's needs as possible instead of repeating one.
 */
export function coverage(job) {
  const wanted = techIn(`${job.title}\n${job.description ?? ''}`)
  const long = (text) => [...new Set(text.toLowerCase().match(/[a-z]{5,}/g) ?? [])]
  const words = new Set(long(`${job.title} ${job.description ?? ''}`))
  const seen = new Map()
  const found = (text) => [...wanted.filter((term) => hasTerm(text, term)).map((term) => [`skill:${term}`, 3]), ...long(text).filter((word) => words.has(word)).map((word) => [word, 0.4])]
  return {
    score: (text) => found(text).reduce((sum, [key, worth]) => sum + worth / 4 ** (seen.get(key) ?? 0), 0),
    use: (text) => found(text).forEach(([key]) => seen.set(key, (seen.get(key) ?? 0) + 1)),
  }
}

/**
 * Tailor by choosing and ordering, never by rewriting.
 * Every sentence in the result is copied from resume.md, so nothing can be invented.
 */
export function tailor(resume, job, { maxBullets = 7 } = {}) {
  const value = relevance(job)
  const ranked = (items) => items.map((item, index) => ({ item, index, score: value(item) })).sort((a, b) => b.score - a.score || a.index - b.index).map((row) => row.item)
  return {
    ...resume,
    work: resume.work.map((entry) => ({ ...entry, bullets: ranked(entry.bullets).slice(0, maxBullets) })),
    skills: resume.skills.map((group) => ({ ...group, items: ranked(group.items) })),
  }
}

const html = (text = '') => String(text).replace(/\*\*/g, '').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])

export function resumeHtml(resume, profile) {
  const contact = [[profile.city, profile.state].filter(Boolean).join(', '), profile.phone, profile.email, profile.linkedin, profile.github, profile.website].filter(Boolean)
  const list = (items) => `<ul>${items.map((item) => `<li>${html(item)}</li>`).join('')}</ul>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${html(profile.name)}</title><style>
@page{size:letter;margin:.55in .6in}body{font:10.2pt/1.36 Calibri,Arial,sans-serif;color:#111;margin:0}
h1{font-size:20pt;margin:0}h2{font-size:11pt;text-transform:uppercase;letter-spacing:.05em;border-bottom:1px solid #777;margin:11pt 0 4pt;break-after:avoid}
p{margin:2pt 0}ul{margin:3pt 0 0;padding-left:15pt}li{margin:1.5pt 0;break-inside:avoid}.role{margin-top:7pt;break-after:avoid;display:flex;justify-content:space-between;gap:12pt}
</style><h1>${html(profile.name)}</h1><p>${contact.map(html).join(' | ')}</p>
${resume.summary ? `<h2>Professional Summary</h2><p>${html(resume.summary)}</p>` : ''}
<h2>Work Experience</h2>${resume.work.map((entry) => `<div class="role"><span><b>${html(entry.title)}</b>, ${html([entry.company, entry.location].filter(Boolean).join(', '))}</span><span>${html(entry.dates)}</span></div>${list(entry.bullets)}`).join('')}
${resume.education.length ? `<h2>Education</h2>${list(resume.education)}` : ''}
${resume.skills.length ? `<h2>Skills</h2>${resume.skills.map((group) => `<p><b>${html(group.group)}:</b> ${html(group.items.join(', '))}</p>`).join('')}` : ''}
${resume.other.map((part) => `<h2>${html(part.title)}</h2>${list(part.lines)}`).join('')}</html>`
}

export async function writePdf(resume, profile, path) {
  mkdirSync(dirname(path), { recursive: true })
  const browser = await chromium.launch({ channel: profile.browser ?? 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    await page.setContent(resumeHtml(resume, profile))
    writeFileSync(path, await page.pdf({ preferCSSPageSize: true, printBackground: true }))
  } finally {
    await browser.close()
  }
  return path
}
