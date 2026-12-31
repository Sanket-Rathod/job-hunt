import { existsSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { readZip } from './zip.mjs'

// Word brings its own fonts. They are used when present, so the PDF looks like the document.
const FONTS = '/Applications/Microsoft Word.app/Contents/Resources/DFonts'
const FACES = [['Calibri.ttf', 400, 'normal'], ['Calibrib.ttf', 700, 'normal'], ['Calibrii.ttf', 400, 'italic'], ['Calibriz.ttf', 700, 'italic']]
const SINGLE = 1.2207 // Calibri's normal line height
const twips = (value) => Number(value) / 20
const points = (emu) => Number(emu) / 12700

const attribute = (xml, tag, name) => xml.match(new RegExp(`<w:${tag}(?: [^>]*)? w:${name}="([^"]*)"`))?.[1]
const on = (xml, tag) => (new RegExp(`<w:${tag}(?:/>| )`).test(xml) ? !/^(0|false)$/.test(attribute(xml, tag, 'val') ?? '1') : undefined)
const defined = (row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
const part = (xml, tag) => xml.match(new RegExp(`<w:${tag}>[\\s\\S]*?</w:${tag}>`))?.[0] ?? ''

const look = (xml) => defined({ bold: on(xml, 'b'), italic: on(xml, 'i'), size: attribute(xml, 'sz', 'val') && Number(attribute(xml, 'sz', 'val')) / 2, color: attribute(xml, 'color', 'val')?.replace('auto', '000000') })
const place = (xml) => defined({
  before: attribute(xml, 'spacing', 'before'), after: attribute(xml, 'spacing', 'after'), line: attribute(xml, 'spacing', 'line'), rule: attribute(xml, 'spacing', 'lineRule'),
  left: attribute(xml, 'ind', 'left'), right: attribute(xml, 'ind', 'right'), first: attribute(xml, 'ind', 'firstLine'), hanging: attribute(xml, 'ind', 'hanging'), align: attribute(xml, 'jc', 'val'),
})

/** The parts of a Word file a resume uses: text looks, spacing, tabs, bullets and drawn lines. */
export function docxHtml(buffer, tight = 1) {
  const files = Object.fromEntries(readZip(buffer).map((file) => [file.name, file.data]))
  const xml = files['word/document.xml'].toString('utf8').replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '')
  const sheet = files['word/styles.xml']?.toString('utf8') ?? ''
  const styles = {}
  for (const [all, id] of sheet.matchAll(/<w:style [^>]*w:styleId="([^"]+)"[^>]*>[\s\S]*?<\/w:style>/g)) styles[id] ??= { place: place(part(all, 'pPr')), look: look(part(all.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, ''), 'rPr')) }
  // Word may keep the indent of bullets with the list instead of with each bullet.
  const numbering = files['word/numbering.xml']?.toString('utf8') ?? ''
  const lists = Object.fromEntries([...numbering.matchAll(/<w:abstractNum [^>]*w:abstractNumId="(\d+)"[^>]*>[\s\S]*?<\/w:abstractNum>/g)].map(([all, id]) => [id, all.match(/<w:lvl [^>]*w:ilvl="0"[\s\S]*?<\/w:lvl>/)?.[0] ?? '']))
  const listPlace = (row) => {
    const list = numbering.match(new RegExp(`<w:num [^>]*w:numId="${attribute(row, 'numId', 'val')}"[^>]*>[\\s\\S]*?</w:num>`))?.[0] ?? ''
    return place(part(lists[attribute(list, 'abstractNumId', 'val')] ?? '', 'pPr'))
  }
  const base = { size: 11, ...look(part(sheet, 'docDefaults')), ...styles.Normal?.look }
  const size = { width: twips(attribute(xml, 'pgSz', 'w') ?? 12240), height: twips(attribute(xml, 'pgSz', 'h') ?? 15840) }
  const margin = Object.fromEntries(['top', 'right', 'bottom', 'left'].map((side) => [side, twips(attribute(xml, 'pgMar', side) ?? 1440)]))

  const rows = [...xml.matchAll(/<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g)].map(([row]) => {
    const settings = part(row, 'pPr')
    const own = settings.replace(/<w:rPr>[\s\S]*?<\/w:rPr>/, '')
    const style = styles[attribute(own, 'pStyle', 'val')] ?? {}
    const at = { ...styles.Normal?.place, ...style.place, ...(own.includes('<w:numPr>') ? listPlace(own) : {}), ...place(own) }
    const normal = { ...base, ...style.look }
    const mark = { ...normal, ...look(part(settings, 'rPr')) }
    const bullet = own.includes('<w:numPr>')
    const line = row.match(/<wp:positionV[\s\S]*?<wp:posOffset>(-?\d+)[\s\S]*?<wp:extent cx="(\d+)" cy="(\d+)"/)
    const shift = row.match(/<wp:positionH[\s\S]*?<wp:posOffset>(-?\d+)/)
    const height = (font) => (at.rule === 'exact' ? twips(at.line) : (Number(at.line ?? 240) / 240) * SINGLE * font * tight)
    let biggest = 0
    const text = [...row.replace(settings, '').matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map(([run]) => {
      const font = { ...normal, ...look(part(run, 'rPr')) }
      const inside = [...run.matchAll(/<w:tab\/>|<w:br(?: [^>]*)?\/>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((piece) => (piece[0].startsWith('<w:tab') ? '<i class="tab"></i>' : piece[0].startsWith('<w:br') ? '<br>' : piece[1])).join('')
      if (inside) biggest = Math.max(biggest, font.size)
      return inside && `<span style="font-size:${font.size}pt;font-weight:${font.bold ? 700 : 400};font-style:${font.italic ? 'italic' : 'normal'};color:#${font.color ?? '000000'}">${inside}</span>`
    }).join('')
    const left = twips(at.left ?? 0)
    const indent = at.hanging ? -twips(at.hanging) : twips(at.first ?? 0)
    const stops = [...part(own, 'tabs').matchAll(/<w:tab [^>]*w:pos="(\d+)"[^>]*>/g)].map((stop) => `${/w:val="(right|end)"/.test(stop[0]) ? 'R' : ''}${twips(stop[1])}`)
    // Whole pixels, or Chrome rounds each line on its own and some come out thinner.
    const drawn = line && `<b class="line" style="left:${points(shift?.[1] ?? 0)}pt;top:${points(line[1])}pt;width:${points(line[2])}pt;height:${Math.round((points(line[3]) * 96) / 72)}px"></b>`
    // Word squeezes the spaces of justified lines a little to fit one more word.
    const squeeze = at.align === 'both' ? 6 : 0
    // A drawn line pushes the text of an empty row below it.
    const space = line ? points(line[1]) + points(line[3]) : 0
    return `<div class="row" data-stops="${stops.join(' ')}" style="padding:${(text || !line ? twips(at.before ?? 0) * tight : space)}pt ${Math.max(0, twips(at.right ?? 0) - squeeze)}pt ${twips(at.after ?? 0) * tight}pt ${left}pt;text-indent:${indent}pt;line-height:${height(biggest || mark.size)}pt;font-size:${biggest || mark.size}pt;text-align:${{ center: 'center', right: 'right', end: 'right' }[at.align] ?? 'left'};${squeeze ? 'word-spacing:-.1pt;' : ''}${text && line ? `min-height:${space}pt` : ''}">${drawn || ''}${bullet ? `<em style="width:${-indent}pt">●</em>` : ''}${text || '&#8203;'}</div>`
  }).join('\n')

  const faces = FACES.filter(([file]) => existsSync(`${FONTS}/${file}`)).map(([file, weight, style]) => `@font-face{font-family:Resume;font-weight:${weight};font-style:${style};src:url(data:font/ttf;base64,${readFileSync(`${FONTS}/${file}`).toString('base64')})}`).join('')
  return {
    size, margin,
    html: `<!doctype html><html lang="en"><meta charset="utf-8"><title>Resume</title><style>${faces}
@page{size:${size.width}pt ${size.height}pt;margin:0}*{box-sizing:border-box}body{margin:0;width:${size.width}pt;padding:${margin.top}pt ${margin.right}pt 0 ${margin.left}pt;font-family:Resume,Calibri,Carlito,Arial,sans-serif;font-kerning:none;font-variant-ligatures:none}
.row{position:relative;white-space:pre-wrap}.row span{line-height:0}.tab{display:inline-block;height:0;text-indent:0}.line{position:absolute;background:#000}em{display:inline-block;height:0;line-height:0;font-style:normal;text-indent:0}</style><main>${rows}</main></html>`,
  }
}

/** Tabs jump to the next stop, as in Word. Returns the height of the text in points. */
function settle(left) {
  const point = 96 / 72
  for (const row of document.querySelectorAll('.row')) {
    const stops = row.dataset.stops.split(' ').filter(Boolean).map((stop) => ({ at: Number(stop.replace('R', '')), right: stop.startsWith('R') }))
    for (const tab of row.querySelectorAll('.tab')) {
      const here = tab.getBoundingClientRect().left / point - left
      const stop = stops.find((one) => one.at > here + 0.1) ?? { at: (Math.floor(here / 36 + 0.01) + 1) * 36 }
      let after = 0
      if (stop.right) {
        // The text up to the next tab or line break ends at the stop.
        const range = document.createRange()
        range.setStartAfter(tab)
        const end = [...row.querySelectorAll('.tab, br')].find((one) => tab.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING)
        if (end) range.setEndBefore(end)
        else range.setEndAfter(row.lastChild)
        after = range.getBoundingClientRect().width / point
      }
      tab.style.width = `${Math.max(0, stop.at - here - after)}pt`
    }
  }
  return document.querySelector('main').getBoundingClientRect().height / point
}

/** Pages in a PDF made here. */
export const pageCount = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/gi) ?? []).length

/**
 * Turn a Word resume into a PDF of exactly one page. The space between lines shrinks a little when needed;
 * the text, fonts and their size never change. Returns null when it would get too tight to read well.
 */
export async function onePagePdf(buffer, { channel = 'chrome' } = {}) {
  const browser = await chromium.launch({ channel, headless: true })
  try {
    const page = await browser.newPage()
    for (let tight = 1; tight >= 0.859; tight -= 0.02) {
      const { html, size, margin } = docxHtml(buffer, tight)
      await page.setContent(html)
      await page.evaluate(() => document.fonts.ready)
      const height = await page.evaluate(settle, margin.left)
      if (height > size.height - margin.top - margin.bottom) continue
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
      if (pageCount(pdf) === 1) return { pdf, tight: Math.round(tight * 100) / 100 }
    }
    return null
  } finally {
    await browser.close()
  }
}
