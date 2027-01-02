import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { build, companyKey, openSponsors, sponsorProblem, sponsorRules } from '../src/sponsors.mjs'

// Builds a tiny xlsx, so the test needs no download.
function xlsx(path, rows) {
  const letters = (index) => (index > 25 ? String.fromCharCode(64 + Math.floor(index / 26)) : '') + String.fromCharCode(65 + (index % 26))
  const strings = []
  const cell = (value, column, row) => (typeof value === 'number' ? `<c r="${letters(column)}${row}"><v>${value}</v></c>` : `<c r="${letters(column)}${row}" t="s"><v>${strings.push(value) - 1}</v></c>`)
  const sheet = `<worksheet><sheetData>${rows.map((row, index) => `<row r="${index + 1}">${row.map((value, column) => cell(value, column, index + 1)).join('')}</row>`).join('')}</sheetData></worksheet>`
  const shared = `<sst>${strings.map((value) => `<si><t>${value.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`
  const parts = []
  const directory = []
  let offset = 0
  for (const [name, text] of [['xl/sharedStrings.xml', shared], ['xl/worksheets/sheet1.xml', sheet]]) {
    const data = deflateRawSync(text)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    directory.push(entry, Buffer.from(name))
    parts.push(head, Buffer.from(name), data)
    offset += 30 + name.length + data.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)
  writeFileSync(path, Buffer.concat([...parts, list, end]))
}

const HEAD = ['CASE_STATUS', 'VISA_CLASS', 'JOB_TITLE', 'SOC_CODE', 'TOTAL_WORKER_POSITIONS', 'NEW_EMPLOYMENT', 'CHANGE_EMPLOYER', 'EMPLOYER_NAME', 'TRADE_NAME_DBA', 'SECONDARY_ENTITY', 'WORKSITE_CITY', 'WORKSITE_COUNTY', 'WORKSITE_STATE', 'WAGE_RATE_OF_PAY_FROM', 'WAGE_UNIT_OF_PAY', 'PREVAILING_WAGE', 'PW_UNIT_OF_PAY', 'PW_WAGE_LEVEL', 'PW_OES_YEAR', 'H_1B_DEPENDENT']
const row = (name, patch = {}) => HEAD.map((column) => ({ CASE_STATUS: 'Certified', VISA_CLASS: 'H-1B', JOB_TITLE: 'Senior Software Engineer', SOC_CODE: '15-1252.00', TOTAL_WORKER_POSITIONS: 1, NEW_EMPLOYMENT: 1, CHANGE_EMPLOYER: 0, EMPLOYER_NAME: name, TRADE_NAME_DBA: '', SECONDARY_ENTITY: 'No', WORKSITE_CITY: 'Southfield', WORKSITE_COUNTY: 'OAKLAND COUNTY', WORKSITE_STATE: 'MI', WAGE_RATE_OF_PAY_FROM: 150000, WAGE_UNIT_OF_PAY: 'Year', PREVAILING_WAGE: 90000, PW_UNIT_OF_PAY: 'Year', PW_WAGE_LEVEL: 'I', PW_OES_YEAR: '7/1/2026 - 6/30/2027', H_1B_DEPENDENT: 'No', ...patch })[column])

test('sponsors are matched, filtered and given a local wage level', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'job-hunt-'))
  xlsx(join(folder, 'q.xlsx'), [
    HEAD,
    ...Array.from({ length: 4 }, () => row('Smith & Quiet Lending, Inc.', { TRADE_NAME_DBA: 'QuietPay' })),
    row('Smith & Quiet Lending, Inc.', { PREVAILING_WAGE: 150000, PW_WAGE_LEVEL: 'IV' }),
    row('Smith & Quiet Lending, Inc.', { CASE_STATUS: 'Certified - Withdrawn' }),
    ...Array.from({ length: 4 }, () => row('Body Shop LLC', { SECONDARY_ENTITY: 'Yes', H_1B_DEPENDENT: 'Yes' })),
    ...Array.from({ length: 5 }, () => row('Giant Corp', { TOTAL_WORKER_POSITIONS: 900 })),
    row('Amazon.com Services LLC'),
    ...['Yes', 'No', 'No'].map((H_1B_DEPENDENT) => row('Once Ticked Inc', { H_1B_DEPENDENT })),
    ...[[101000, 'I'], [101000, 'I'], [126000, 'II'], [126000, 'II'], [128000, 'III'], [128000, 'III']].map(([pay, level]) => row('Modest Pay Inc', { JOB_TITLE: 'Software Engineer', WAGE_RATE_OF_PAY_FROM: pay, PW_WAGE_LEVEL: level, PREVAILING_WAGE: { I: 90000, II: 110000, III: 130000 }[level] })),
    row('Hourly Co', { WAGE_RATE_OF_PAY_FROM: 60, WAGE_UNIT_OF_PAY: 'Hour' }),
  ])
  await build([{ quarter: '2026Q4', path: join(folder, 'q.xlsx') }], join(folder, 's.db'))
  const sponsors = await openSponsors(join(folder, 's.db'))
  const rules = sponsorRules({})
  const quiet = sponsors.find('Smith and Quiet Lending')
  assert.equal(quiet.software, 5, 'withdrawn filings do not count')
  assert.equal(sponsors.find('QuietPay').company, quiet.company)
  assert.equal(sponsorProblem(quiet, rules), null)
  assert.match(sponsorProblem(sponsors.find('Body Shop'), rules), /staffing/)
  assert.match(sponsorProblem(sponsors.find('Giant'), { ...rules, max_filings: 4 }), /large sponsor \(5 /)
  assert.equal(sponsorProblem(sponsors.find('Giant'), rules), null, 'positions are not filings')
  assert.equal(sponsorProblem(sponsors.find('Once Ticked'), rules), null, 'one ticked filing is not a pattern')
  assert.equal(sponsors.find('Amazon').name, 'Amazon.com Services LLC')
  assert.match(sponsorProblem(sponsors.find('Nobody'), rules), /no H-1B/)
  assert.deepEqual(sponsors.levels('Southfield', 'MI').start, [90000, 110000, 130000, 150000])
  assert.equal(sponsors.withState('Southfield', 5), 'Southfield, MI')
  assert.equal(sponsors.withState('Southfield; Remote', 5), 'Southfield, MI; Remote')
  for (const place of ['Budapest', 'Southfield', 'Remote', 'Southfield, MI', 'India | Southfield', 'Canada/Southfield']) assert.equal(sponsors.withState(place, place === 'Southfield' ? 1e6 : 5), place)
  const level = (location, range) => sponsors.wage({ location }, range, { city: 'Southfield', state: 'MI' }, quiet)
  assert.equal(level('Southfield, Michigan', [120000, 150000]).level, 3)
  assert.equal(level('US-MI-Southfield', [80000, 90000]).level, 0)
  assert.equal(level('Remote', [150000, 160000]).level, 4)
  assert.equal(level('Southfield, MI', null), null, 'only posted pay gives a job its level')
  assert.equal(level('Nowhere, MI', [1, 2]), null)
  const ask = (location, range, company = quiet) => sponsors.salary({ location }, range, { city: 'Southfield', state: 'MI' }, company)
  assert.equal(ask('Southfield, MI', [120000, 140000]).amount, 134000, 'level 4 is no reason to ask for the top of the range')
  assert.equal(sponsors.salary({ location: 'Southfield, MI' }, [110000, 128000], {}, quiet, 3).amount, 128000, 'the wanted level counts, but never above the posted range')
  assert.equal(ask('Southfield, MI', [140000, 180000]).amount, 160000)
  assert.deepEqual(ask('Southfield, MI', null), { amount: 150000, basis: "this company's H-1B filings" })
  assert.match(ask('Southfield, MI', null, null).basis, /OAKLAND/)
  // Its own filings count, also without "senior" in the title, and not the higher pay of the area.
  const modest = sponsors.find('Modest Pay')
  const pay = (wanted) => sponsors.salary({ location: 'Southfield, MI' }, null, {}, modest, wanted)
  assert.deepEqual(pay(0), { amount: 119000, basis: "this company's H-1B filings" })
  assert.equal(pay(3).amount, 130000, 'level 3 is about the most it paid')
  assert.equal(pay(4).amount, 130000, 'level 4 is out of reach, so level 3')
  assert.deepEqual(sponsors.filed(modest, sponsors.levels('Southfield', 'MI')), { count: 6, low: 101000, middle: 126000, high: 128000, level: 2, best: 3 })
  assert.equal(sponsors.filed(undefined, null), null)
  assert.equal(sponsors.salary({ location: 'Southfield, MI' }, null, {}, undefined, 4).amount, 150000, 'the area counts every title')
  assert.equal(ask('Nowhere, ZZ', null, null), null)
  assert.equal(companyKey('The Foo Company, Inc.'), 'foo')
})
