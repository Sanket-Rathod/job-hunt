import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { gunzipSync } from 'node:zlib'
import { at, ROOT } from './store.mjs'
import { readRows } from './xlsx.mjs'
import { abroad } from './match.mjs'

const PAGE = 'https://www.dol.gov/agencies/eta/foreign-labor/performance'
const AGENT = { headers: { 'user-agent': 'job-hunt/1.0' } }
const COLUMNS = ['CASE_STATUS', 'VISA_CLASS', 'JOB_TITLE', 'SOC_CODE', 'TOTAL_WORKER_POSITIONS', 'NEW_EMPLOYMENT', 'CHANGE_EMPLOYER', 'EMPLOYER_NAME', 'TRADE_NAME_DBA', 'SECONDARY_ENTITY', 'WORKSITE_CITY', 'WORKSITE_COUNTY', 'WORKSITE_STATE', 'WAGE_RATE_OF_PAY_FROM', 'WAGE_UNIT_OF_PAY', 'PREVAILING_WAGE', 'PW_UNIT_OF_PAY', 'PW_WAGE_LEVEL', 'PW_OES_YEAR', 'H_1B_DEPENDENT']
const PER_YEAR = { Year: 1, Month: 12, 'Bi-Weekly': 26, Week: 52, Hour: 2080 }
const LEVEL = { I: 1, II: 2, III: 3, IV: 4 }
const SOFTWARE = '15-1252'

const SUFFIX = /\b(incorporated|inc|llc|l l c|llp|lp|ltd|limited|corporation|corp|company|co|plc|pbc|na|n a|usa|us|holdings?|group)$/
export function companyKey(name = '') {
  let key = name.toLowerCase().replace(/\(.*?\)/g, ' ').replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '')
  for (let next; (next = key.replace(SUFFIX, '').trim()) !== key && next; ) key = next
  return key.replace(/ /g, '')
}

export const place = (city = '') => city.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()

async function sqlite() {
  // Node still prints an "experimental" warning for its built-in database.
  const warn = process.emitWarning
  process.emitWarning = (text, ...rest) => (/SQLite/.test(String(text)) ? undefined : warn.call(process, text, ...rest))
  try {
    return (await import('node:sqlite')).DatabaseSync
  } finally {
    process.emitWarning = warn
  }
}

/** The last four quarters published by the US Department of Labor. */
async function latestFiles() {
  const response = await fetch(PAGE, { ...AGENT, signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`The Department of Labor page answered ${response.status}.`)
  const links = [...(await response.text()).matchAll(/href="([^"]*LCA_Disclosure_Data_FY(\d{4})_Q(\d)[^"]*\.xlsx)"/gi)].map((match) => ({ url: new URL(match[1], PAGE).href, quarter: `${match[2]}Q${match[3]}` }))
  const files = [...new Map(links.map((file) => [file.quarter, file])).values()].sort((a, b) => b.quarter.localeCompare(a.quarter)).slice(0, 4)
  if (!files.length) throw new Error('No files were found on the Department of Labor page.')
  return files
}

async function download({ url, quarter }, say) {
  const path = at('data', 'lca', `${quarter}.xlsx`)
  if (existsSync(path)) return path
  mkdirSync(at('data', 'lca'), { recursive: true })
  say(`Downloading ${quarter} from dol.gov`)
  const response = await fetch(url, { ...AGENT, signal: AbortSignal.timeout(600000) })
  if (!response.ok) throw new Error(`${quarter}: dol.gov answered ${response.status}`)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(`${path}.part`))
  renameSync(`${path}.part`, path)
  return path
}

const yearly = (amount, unit) => {
  const pay = Math.round(Number(amount) * (PER_YEAR[unit] ?? NaN))
  return pay >= 15000 && pay <= 2000000 ? pay : null
}

export async function build(files, path, say = () => {}) {
  const DatabaseSync = await sqlite()
  const temporary = `${path}.new`
  rmSync(temporary, { force: true })
  const db = new DatabaseSync(temporary)
  db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
    CREATE TABLE filings(quarter TEXT, company TEXT, name TEXT, dba TEXT, title TEXT, soc TEXT, workers INT, new_workers INT, moved_workers INT,
      city TEXT, county TEXT, state TEXT, pay INT, prevailing INT, level INT, year TEXT, dependent INT, client_site INT);`)
  const insert = db.prepare(`INSERT INTO filings VALUES(${Array(18).fill('?').join(',')})`)
  for (const file of files) {
    let kept = 0
    db.exec('BEGIN')
    for await (const row of readRows(file.path, COLUMNS)) {
      // Withdrawn and denied filings are left out. No names of people are read or stored.
      if (row.VISA_CLASS !== 'H-1B' || row.CASE_STATUS !== 'Certified' || !row.EMPLOYER_NAME) continue
      insert.run(file.quarter, companyKey(row.EMPLOYER_NAME), row.EMPLOYER_NAME, companyKey(row.TRADE_NAME_DBA), row.JOB_TITLE ?? '', (row.SOC_CODE ?? '').slice(0, 7), Number(row.TOTAL_WORKER_POSITIONS) || 1, Number(row.NEW_EMPLOYMENT) || 0, Number(row.CHANGE_EMPLOYER) || 0,
        place(row.WORKSITE_CITY), (row.WORKSITE_COUNTY ?? '').toUpperCase().replace(/ (COUNTY|PARISH|BOROUGH)$/, ''), row.WORKSITE_STATE ?? '', yearly(row.WAGE_RATE_OF_PAY_FROM, row.WAGE_UNIT_OF_PAY), yearly(row.PREVAILING_WAGE, row.PW_UNIT_OF_PAY), LEVEL[row.PW_WAGE_LEVEL] ?? null, row.PW_OES_YEAR ?? '', row.H_1B_DEPENDENT === 'Yes' ? 1 : 0, row.SECONDARY_ENTITY === 'Yes' ? 1 : 0)
      kept++
    }
    db.exec('COMMIT')
    say(`${file.quarter}: ${kept.toLocaleString('en-US')} certified H-1B filings`)
  }
  db.exec(`
    CREATE TABLE wages AS SELECT county, state, level, pay, seen FROM (
      SELECT county, state, level, prevailing pay, count(*) seen, row_number() OVER (PARTITION BY county, state, level ORDER BY year DESC, count(*) DESC) rank
      FROM filings WHERE soc='${SOFTWARE}' AND level IS NOT NULL AND year LIKE '7/1/%' GROUP BY county, state, level, year, prevailing) WHERE rank=1;
    CREATE INDEX wages_place ON wages(state, county);
    CREATE TABLE places AS SELECT city, state, county FROM (
      SELECT city, state, county, row_number() OVER (PARTITION BY city, state ORDER BY count(*) DESC) rank FROM filings WHERE city<>'' GROUP BY city, state, county) WHERE rank=1;
    CREATE INDEX places_city ON places(city, state);
    CREATE TABLE companies AS SELECT company, max(name) name, sum(workers) workers, sum(CASE WHEN soc LIKE '15-%' THEN workers ELSE 0 END) software,
      sum(CASE WHEN soc LIKE '15-%' THEN new_workers ELSE 0 END) new_software, sum(CASE WHEN soc LIKE '15-%' THEN moved_workers ELSE 0 END) moved_software,
      sum(CASE WHEN soc LIKE '15-%' THEN 1 ELSE 0 END) filings, avg(dependent)>=0.5 dependent, avg(client_site) client_share FROM filings GROUP BY company;
    CREATE UNIQUE INDEX companies_key ON companies(company);
    CREATE TABLE aliases AS SELECT dba alias, company FROM (SELECT dba, company, row_number() OVER (PARTITION BY dba ORDER BY count(*) DESC) rank FROM filings WHERE length(dba)>3 AND dba<>company GROUP BY dba, company) WHERE rank=1;
    CREATE INDEX aliases_key ON aliases(alias);
    CREATE INDEX filings_company ON filings(company, soc);`)
  db.close()
  renameSync(temporary, path)
}

export async function updateSponsors(say) {
  let files
  try {
    files = await latestFiles()
    // One download at a time, to be polite to the government site.
    for (const file of files) file.path = await download(file, say)
  } catch (error) {
    // Files saved by hand in data/lca, such as 2026Q4.xlsx, work without the website.
    const folder = at('data', 'lca')
    files = (existsSync(folder) ? readdirSync(folder) : []).filter((name) => /^\d{4}Q\d\.xlsx$/.test(name)).sort().reverse().slice(0, 4).map((name) => ({ quarter: name.slice(0, 6), path: join(folder, name) }))
    if (!files.length) throw error
    say(`Could not reach dol.gov (${error.message}) Using the ${files.length} files already on this computer.`)
  }
  await build(files, at('data', 'sponsors.db'), say)
}

export async function openSponsors(path = at('data', 'sponsors.db')) {
  if (!existsSync(path)) return null
  const DatabaseSync = await sqlite()
  return new Sponsors(new DatabaseSync(path, { readOnly: true }))
}

function spotsIn(location = '') {
  const spots = []
  const push = (city, state) => {
    const code = STATES[state.trim().toLowerCase()] ?? state.trim()
    if (STATE_CODES.has(code)) spots.push([city.replace(/^.*\b(Hybrid|Office|HQ|in)\b[\s:-]*/, '').trim(), code])
  }
  for (const part of location.split(/;|\||·|\/| or /)) {
    let match = part.match(/^\s*(?:US|USA|United States)\s*[-,]\s*([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\s*[-,]\s*([A-Z][A-Za-z.' ]+)/)
    if (match) { push(match[2], match[1]); continue }
    match = part.match(/([A-Z][A-Za-z.' ]+?)\s*,\s*([A-Z]{2}\b|[A-Z][a-z]+(?: [A-Z][a-z]+)?)/)
    if (match) { push(match[1], match[2]); continue }
    match = part.match(/^\s*([A-Z][a-z]+(?: [A-Z][a-z]+)?|[A-Z]{2})\s*-\s*([A-Z][A-Za-z.' ]+)/)
    if (match) push(match[2], match[1])
  }
  return spots
}

const REMOTE = /remote|anywhere|work from home|distributed/i

// US cities that share their name with a better known place abroad. These need a state next to them.
const TWINS = new Set('athens,barcelona,berlin,birmingham,cairo,cambridge,cordoba,delhi,dublin,florence,geneva,hamburg,hyderabad,kingston,lima,lisbon,london,madrid,manchester,melbourne,milan,moscow,naples,oxford,paris,rome,st petersburg,toledo,valencia,vancouver,vienna,warsaw,waterloo,windsor,york'.split(','))

// Companies that file only under names nobody uses.
const FILES_AS = { amazon: 'amazoncomservices' }

export class Sponsors {
  constructor(db) {
    this.db = db
    this.byKey = db.prepare('SELECT * FROM companies WHERE company=?')
    this.byAlias = db.prepare('SELECT c.* FROM aliases a JOIN companies c USING(company) WHERE a.alias=?')
    this.byPlace = db.prepare('SELECT county FROM places WHERE city=? AND state=?')
    this.byCity = db.prepare('SELECT state, count(*) filings FROM filings WHERE city=? GROUP BY state ORDER BY filings DESC')
    this.towns = new Map()
    this.byCounty = db.prepare('SELECT level, pay FROM wages WHERE state=? AND county=? ORDER BY level')
    this.own = db.prepare(`SELECT state, pay, level FROM filings WHERE company=? AND soc='${SOFTWARE}' AND pay IS NOT NULL ORDER BY pay`)
    this.market = db.prepare(`SELECT pay FROM filings WHERE state=? AND county=? AND soc='${SOFTWARE}' AND pay IS NOT NULL ORDER BY pay`)
  }

  find(name) {
    const known = companyKey(name)
    const key = FILES_AS[known] ?? known
    return key.length < 3 ? undefined : (this.byKey.get(key) ?? this.byAlias.get(key))
  }

  /** "Bellevue" becomes "Bellevue, WA", because employers filed for jobs there. Places the filings do not know stay as they are. */
  withState(location, least = 10) {
    const parts = String(location ?? '').split(/\s*[;|/]\s*/)
    // Next to a place abroad, "Ottawa" is not the one in Kansas.
    if (parts.some(abroad)) return location
    const named = parts.map((part) => {
      const city = place(part)
      if (!city || /[,()]/.test(part) || TWINS.has(city)) return part
      if (!this.towns.has(city)) this.towns.set(city, this.byCity.all(city))
      const rows = this.towns.get(city)
      const all = rows.reduce((sum, row) => sum + row.filings, 0)
      if (all < least) return part
      return `${part}, ${rows[0].filings / all >= 0.8 ? rows[0].state : 'United States'}`
    })
    return named.some((part, index) => part !== parts[index]) ? named.join('; ') : location
  }

  /** The pay where each level starts for software developers in one city. */
  levels(city, state) {
    const county = this.byPlace.get(place(city), state)?.county
    if (!county) return null
    const known = Object.fromEntries(this.byCounty.all(state, county).map((row) => [row.level, row.pay]))
    const have = Object.keys(known).map(Number)
    if (have.length < 2) return null
    // The four levels are evenly spaced by law, so two known levels give the rest.
    const [low, high] = [Math.min(...have), Math.max(...have)]
    const step = (known[high] - known[low]) / (high - low)
    if (!(step > 0)) return null
    const start = [1, 2, 3, 4].map((level) => known[level] ?? Math.round(known[low] + (level - low) * step))
    return start.every((pay, index) => !index || pay > start[index - 1]) ? { county, state, start } : null
  }

  /** Wage levels in the cheapest listed place, which gives the best level for the same pay. */
  area(job, profile) {
    const spots = spotsIn(job.location)
    const home = [profile.city, profile.state]
    // For remote work the wage area is where the person lives and works.
    const options = (spots.length ? spots : REMOTE.test(job.location ?? '') ? [home] : []).map(([city, state]) => this.levels(city, state)).filter(Boolean)
    return options.sort((a, b) => a.start[3] - b.start[3])[0] ?? null
  }

  /** What this company itself reported paying software developers: in this state if it did. Job titles do not matter, only the pay. */
  filed(company, area) {
    const all = company ? this.own.all(company.company) : []
    const near = all.filter((row) => row.state === area?.state)
    const rows = near.length ? near : all
    if (!rows.length) return null
    const middle = (list) => list[Math.floor(list.length / 2)]
    // A filing states a level, but pay well above it counts for the level it reaches.
    const levels = rows.map((row) => Math.max(row.level ?? 0, area ? area.start.filter((start) => row.pay >= start).length : 0)).sort((a, b) => a - b)
    return { count: rows.length, low: rows[0].pay, middle: middle(rows).pay, high: rows.at(-1).pay, level: middle(levels), best: levels.at(-1) }
  }

  /**
   * A base salary to ask for. With a posted range: its middle, or up to 70% of the way for level 4. Only the wage level you want can bring it nearer the top.
   * Without one: 65% of the way from the lowest to the highest pay in this company's own filings, or the best wage level up to the one you want that it can reach.
   * Only a company without filings gets the usual software pay of the area, raised in the same way.
   */
  salary(job, range, profile, company, wanted = 0) {
    const area = this.area(job, profile)
    const round = (amount) => Math.ceil(amount / 1000) * 1000
    const along = (low, high, share) => low + (high - low) * share
    if (range) return { amount: Math.min(range[1], round(Math.max(along(...range, 0.5), Math.min(area?.start[3] ?? 0, along(...range, 0.7)), Math.min(area?.start[wanted - 1] ?? 0, range[1])))), basis: 'posted range' }
    const own = this.filed(company, area)
    const aim = area?.start[wanted - 1] ?? 0
    if (own) {
      const reach = (area?.start ?? []).slice(0, wanted).filter((start) => start <= own.high * 1.05).at(-1) ?? 0
      return { amount: round(Math.max(along(own.low, own.high, 0.65), reach)), basis: "this company's H-1B filings" }
    }
    const rows = area ? this.market.all(area.state, area.county) : []
    return rows.length >= 3 ? { amount: round(Math.max(rows[Math.floor(rows.length / 2)].pay, aim)), basis: `H-1B filings in ${area.county}, ${area.state}` } : null
  }

  /** The wage level of a posted pay range: its middle, in the cheapest listed place. */
  wage(job, range, profile) {
    const area = range && this.area(job, profile)
    if (!area) return null
    const pay = Math.round((range[0] + range[1]) / 2)
    return { level: area.start.filter((start) => pay >= start).length, pay, basis: 'posted pay', county: `${area.county}, ${area.state}`, levelFour: area.start[3] }
  }
}

const STATES = Object.fromEntries('Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,Florida FL,Georgia GA,Hawaii HI,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY,District of Columbia DC'.split(',').map((row) => [row.slice(0, -3).toLowerCase(), row.slice(-2)]))
const STATE_CODES = new Set(Object.values(STATES))

/** Why a company does not suit this search, or null if it does. */
export function sponsorProblem(company, rules) {
  if (!company) return 'no H-1B filings in the last year'
  // One filing can ask for many positions, so count the filings.
  const { filings = company.software } = company
  if (filings < rules.min_filings) return `only ${filings} software H-1B filings in the last year`
  if (rules.max_filings && filings > rules.max_filings) return `large sponsor (${filings} software H-1B filings), so more competition`
  if (rules.skip_staffing && (company.dependent || company.client_share > 0.3)) return 'staffing or consulting pattern in its filings'
  return null
}

export const sponsorRules = (profile) => ({ required: false, min_filings: 3, max_filings: 300, skip_staffing: true, min_wage_level: 0, boards_per_scan: 150, avoid: [], ...profile.sponsors })

/** Job boards of suitable sponsors, best first. */
export function sponsorBoards(sponsors, profile) {
  const rules = sponsorRules(profile)
  const avoid = new Set(rules.avoid.map(companyKey))
  const rows = gunzipSync(readFileSync(join(ROOT, 'registry', 'boards.tsv.gz'))).toString('utf8').split('\n')
  const boards = []
  for (const row of rows) {
    const [type, board, name] = row.split('\t')
    const key = companyKey(name)
    if (key.length < 4 || avoid.has(key)) continue
    const company = sponsors.find(name)
    if (sponsorProblem(company, rules)) continue
    boards.push({ type, [type === 'workday' ? 'url' : 'board']: board, company: name, hires: company.new_software + company.moved_software })
  }
  return boards.sort((a, b) => b.hires - a.hires || a.company.localeCompare(b.company))
}
