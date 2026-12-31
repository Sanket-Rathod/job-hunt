import { sleep } from './store.mjs'

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'", apos: "'" }
const decode = (text) =>
  text
    .replace(/&(#39|\w+);/g, (all, name) => ENTITIES[name] ?? all)
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))

export function toText(html = '') {
  let text = String(html)
  if (/&lt;\/?\w/.test(text)) text = decode(text)
  return decode(text.replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
}

/** The site wants fewer visits. The only right answer is to stop and come back later. */
export class SlowDown extends Error {}

/** Workday companies share servers, such as wd1 or wd5, and a limit reached at one counts for all of them. */
export const workdayServers = (url) => new URL(url).host.match(/\.(wd\d+\.myworkday(jobs|site)\.com)$/)?.[1] ?? null

/** The shortest time between two requests to the same site. */
export const pace = { workdayMs: 3000, siteMs: 2000, smallMs: 5000 }
const last = new Map()

/** Which site a request counts for, and how long to wait between two of them. */
function visitTo(url) {
  const { host, pathname } = new URL(url)
  if (workdayServers(url)) return ['workday', pace.workdayMs]
  if (pathname.startsWith('/api/pcsx/')) return [host, pace.smallMs]
  // Every Recruitee company has its own address on the same servers.
  if (host.endsWith('.recruitee.com')) return ['recruitee', pace.smallMs]
  return [host, ['apply.workable.com', 'api.rippling.com'].includes(host) ? pace.smallMs : pace.siteMs]
}

async function json(url, body) {
  const [site, wait] = visitTo(url)
  await sleep(Math.max(0, (last.get(site) ?? 0) + wait - Date.now()))
  last.set(site, Date.now())
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  // Eightfold says "Please try again later" in plain text.
  const busy = url.includes('/api/pcsx/') && !/json/.test(response.headers.get('content-type') ?? '')
  if (busy || response.status === 429 || response.headers.get('cf-mitigated') === 'challenge') throw new SlowDown(`${new URL(url).host} asked for fewer visits`)
  if (!response.ok) throw new Error(`${response.status} from ${new URL(url).host}`)
  return response.json()
}

const greenhouse = (board, row, company) => ({
  id: `greenhouse:${board}:${row.id}`,
  ats: 'greenhouse',
  company: row.company_name || company || board,
  title: row.title,
  location: row.location?.name ?? '',
  postedAt: row.first_published ?? row.updated_at ?? null,
  url: `https://job-boards.greenhouse.io/${board}/jobs/${row.id}`,
  applyUrl: `https://job-boards.greenhouse.io/${board}/jobs/${row.id}`,
  description: toText(row.content),
})

const ashby = (board, row, company) => ({
  id: `ashby:${board}:${row.id}`,
  ats: 'ashby',
  company: company || board,
  title: row.title,
  location: [
    row.location,
    ...(row.secondaryLocations ?? []).map((place) => place.location),
    row.address?.postalAddress?.addressCountry,
    row.isRemote && 'Remote',
  ].filter(Boolean).join('; '),
  postedAt: row.publishedAt ?? null,
  url: row.jobUrl,
  applyUrl: `${row.jobUrl}/application`,
  salary: row.compensation?.scrapeableCompensationSalarySummary ?? row.compensation?.compensationTierSummary ?? '',
  description: row.descriptionPlain || toText(row.descriptionHtml),
})

const lever = (board, row, company) => ({
  id: `lever:${board}:${row.id}`,
  ats: 'lever',
  company: company || board,
  title: row.text,
  location: [...(row.categories?.allLocations ?? [row.categories?.location]), row.country, row.workplaceType === 'remote' && 'Remote'].filter(Boolean).join('; '),
  postedAt: row.createdAt ? new Date(Number(row.createdAt)).toISOString() : null,
  url: row.hostedUrl,
  applyUrl: `${row.hostedUrl}/apply`,
  salary: row.salaryRange?.max ? `$${row.salaryRange.min} - $${row.salaryRange.max} ${row.salaryRange.interval ?? ''}` : '',
  description: [row.descriptionPlain, ...(row.lists ?? []).map((list) => `${list.text}\n${toText(list.content)}`), row.additionalPlain].filter(Boolean).join('\n'),
})

const workable = (board, row, company) => ({
  id: `workable:${board}:${row.shortcode}`,
  ats: 'workable',
  company: company || board,
  title: row.title,
  location: [
    ...(row.locations?.length ? row.locations.map((place) => [place.city, place.region, place.country]) : [[row.city, row.state, row.country]]).map((parts) => parts.filter(Boolean).join(', ')),
    row.telecommuting && 'Remote',
  ].filter(Boolean).join('; '),
  postedAt: row.published_on ?? row.created_at ?? null,
  url: row.url,
  applyUrl: row.application_url,
  description: toText(row.description),
})

const recruitee = (board, row, company) => ({
  id: `recruitee:${board}:${row.id}`,
  ats: 'recruitee',
  company: company || row.company_name || board,
  title: row.title,
  location: [...(row.locations?.length ? row.locations.map((place) => [place.city, place.state, place.country].filter(Boolean).join(', ')) : [row.location]), row.remote && 'Remote'].filter(Boolean).join('; '),
  postedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
  url: row.careers_url,
  applyUrl: row.careers_apply_url,
  salary: row.salary?.max ? `$${row.salary.min} - $${row.salary.max}` : '',
  description: toText([row.description, row.requirements].filter(Boolean).join('<br>')),
})

const US_STATES = /^(A[LKZR]|C[AOT]|D[CE]|FL|GA|HI|I[DLNA]|K[SY]|LA|M[EDAINSOT]|N[EVHJMYCD]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[TA]|W[AVIY])$/
const rippling = (board, row, company) => ({
  id: `rippling:${board}:${row.uuid}`,
  ats: 'rippling',
  company: company || board,
  title: row.name,
  // A state can stand alone here, as in "CA", which would be too unclear to judge later.
  location: (row.workLocations ?? []).map((place) => (US_STATES.test(place) ? `${place}, US` : place)).join('; '),
  postedAt: row.createdOn ?? null,
  url: row.url,
  applyUrl: `${row.url}/apply`,
  description: toText([row.description?.role, row.description?.company].filter(Boolean).join('<br>')),
})
// Rippling needs one more visit for each job, so a big backlog is spread over several searches.
const RIPPLING_JOBS = 8

const workdayParts = (site) => {
  const url = new URL(site)
  const parts = url.pathname.split('/').filter((part) => part && !/^[a-z]{2}-[A-Z]{2}$/.test(part))
  return { origin: url.origin, tenant: url.host.split('.')[0], site: parts[0], path: parts.slice(1).filter((part) => part !== 'apply').join('/') }
}

async function workdayDetail({ origin, tenant, site }, path, company) {
  const { jobPostingInfo: info, hiringOrganization: org } = await json(`${origin}/wday/cxs/${tenant}/${site}/${path}`)
  const url = `${origin}/${site}/${path}`
  return {
    id: `workday:${tenant}:${info.jobReqId}`,
    ats: 'workday',
    company: company || org?.name || tenant,
    title: info.title,
    location: [info.location, ...(info.additionalLocations ?? []), info.country?.descriptor].filter(Boolean).join('; '),
    postedAt: info.startDate ?? null,
    url,
    applyUrl: `${url}/apply`,
    description: toText(info.jobDescription),
  }
}

/** Read one company board. Requests run one after another, never in parallel. */
export async function readBoard(source, { titles = [], maxAge = Infinity, wanted = () => true, known = () => false } = {}) {
  const { type, board, company } = source
  if (type === 'greenhouse') return (await json(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs?content=true`)).jobs.map((row) => greenhouse(board, row, company))
  if (type === 'ashby') return (await json(`https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`)).jobs.filter((row) => row.isListed !== false).map((row) => ashby(board, row, company))
  if (type === 'lever') return (await json(`https://api.lever.co/v0/postings/${board}?mode=json`)).map((row) => lever(board, row, company))
  if (type === 'workable') return (await json(`https://apply.workable.com/api/v1/widget/accounts/${board}?details=true`)).jobs.map((row) => workable(board, row, company))
  if (type === 'recruitee') return (await json(`https://${board}.recruitee.com/api/offers/`)).offers.map((row) => recruitee(board, row, company))
  if (type === 'rippling') {
    const list = `https://api.rippling.com/platform/api/ats/v1/board/${board}/jobs`
    // A job is listed once for each of its places.
    const rows = new Map((await json(list)).map((row) => [row.uuid, row]))
    const fresh = [...rows.values()].filter((row) => wanted(row.name) && !known(`rippling:${board}:${row.uuid}`)).slice(0, RIPPLING_JOBS)
    const jobs = []
    for (const row of fresh) jobs.push(rippling(board, await json(`${list}/${row.uuid}`), company))
    return jobs
  }
  if (type === 'workday') {
    const place = workdayParts(source.url)
    const found = new Map()
    // One search for each company keeps the number of visits low. "Software Engineer" also finds "Senior Software Engineer".
    const covers = (title) => titles.filter((other) => other.toLowerCase().includes(title.toLowerCase())).length
    const searchText = [...titles].sort((a, b) => covers(b) - covers(a))[0] ?? ''
    const page = await json(`${place.origin}/wday/cxs/${place.tenant}/${place.site}/jobs`, { appliedFacets: {}, limit: 20, offset: 0, searchText })
    for (const row of page.jobPostings ?? []) if (row.externalPath) found.set(row.externalPath, row)
    const jobs = []
    for (const [path, row] of found) {
      if (Number(row.postedOn?.match(/(\d+)\+? days? ago/i)?.[1] ?? 0) > maxAge) continue
      if (!wanted(row.title) || known(`workday:${place.tenant}:${row.bulletFields?.[0]}`)) continue
      jobs.push(await workdayDetail(place, path.replace(/^\//, ''), company))
    }
    return jobs
  }
  if (type === 'amazon') {
    const jobs = []
    for (const query of ['Software Development Engineer', ...titles.slice(0, 1)]) {
      const page = await json(`https://www.amazon.jobs/en/search.json?base_query=${encodeURIComponent(query)}&country=USA&sort=recent&result_limit=100`)
      jobs.push(...page.jobs.map((row) => ({
        id: `amazon:${row.id_icims}`, ats: 'amazon', company: 'Amazon', big: true, title: row.title, location: row.normalized_location ?? row.location, postedAt: new Date(row.posted_date).toISOString(),
        url: `https://www.amazon.jobs${row.job_path}`, applyUrl: row.url_next_step, description: toText([row.description, row.basic_qualifications, row.preferred_qualifications].join('<br>')),
      })))
    }
    return jobs
  }
  // Career sites run by Eightfold, such as Microsoft's. Their robots.txt allows this list, but they want few visits.
  if (type === 'eightfold') {
    const ask = (path) => json(`https://${source.host}/api/pcsx/${path}&domain=${board}`)
    const newest = Date.now() - maxAge * 864e5
    const jobs = []
    for (let start = 0; start < 50; start += 10) {
      const rows = (await ask(`search?query=software%20engineer&location=United%20States&start=${start}&sort_by=timestamp`)).data.positions
      const fresh = rows.filter((row) => row.postedTs * 1000 >= newest)
      for (const row of fresh) {
        const id = `eightfold:${board}:${row.id}`
        if (!wanted(row.name) || known(id) || jobs.some((job) => job.id === id)) continue
        const detail = (await ask(`position_details?position_id=${row.id}`)).data
        const url = `https://${source.host}/careers/job/${row.id}`
        jobs.push({ id, ats: 'eightfold', company, title: row.name, location: (row.standardizedLocations?.length ? row.standardizedLocations : row.locations).join('; '), postedAt: new Date(row.postedTs * 1000).toISOString(), url, applyUrl: url, description: toText(detail.jobDescription) })
      }
      if (rows.length < 10 || fresh.length < rows.length) break
    }
    return jobs
  }
  if (type === 'netflix') {
    const host = 'https://explore.jobs.netflix.net'
    const rows = new Map()
    for (let start = 0; start < 60; start += 10) {
      const page = await json(`${host}/api/apply/v2/jobs?domain=netflix.com&query=software%20engineer&location=United%20States&start=${start}&num=10&sort_by=new`)
      for (const row of page.positions ?? []) rows.set(row.id, row)
    }
    const jobs = []
    for (const row of rows.values()) {
      if (!wanted(row.name) || known(`netflix:${row.id}`)) continue
      const detail = await json(`${host}/api/apply/v2/jobs/${row.id}?domain=netflix.com`)
      jobs.push({ id: `netflix:${row.id}`, ats: 'netflix', company: 'Netflix', big: true, title: row.name, location: (row.locations ?? [row.location]).join('; '), postedAt: new Date(row.t_create * 1000).toISOString(), url: row.canonicalPositionUrl, applyUrl: row.canonicalPositionUrl, description: toText(detail.job_description) })
    }
    return jobs
  }
  if (type === 'google') {
    // Google publishes this feed for reading its jobs.
    const response = await fetch('https://www.google.com/about/careers/applications/jobs/feed.xml', { signal: AbortSignal.timeout(60000) })
    if (!response.ok) throw new Error(`${response.status} from google.com`)
    const jobs = []
    for (const [, row] of (await response.text()).matchAll(/<job>([\s\S]*?)<\/job>/g)) {
      const tag = (name, from = row) => decode(from.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? '')
      const title = tag('title')
      if (!wanted(title)) continue
      const places = [...row.matchAll(/<location>([\s\S]*?)<\/location>/g)].map((match) => [tag('city', match[1]), tag('state', match[1]), tag('country', match[1])].filter(Boolean).join(', ') || toText(match[1]))
      jobs.push({ id: `google:${tag('jobid')}`, ats: 'google', company: 'Google', big: true, title, location: places.join('; '), postedAt: tag('published') || null, url: `https://www.google.com/about/careers/applications/jobs/results/${tag('jobid')}`, applyUrl: `https://www.google.com/about/careers/applications/jobs/results/${tag('jobid')}`, description: toText(tag('description')) })
    }
    return jobs
  }
  throw new Error(`Unknown source type "${type}"`)
}

/** Any other site: use the job details that pages publish for search engines. */
async function readAnyPage(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'job-hunt/1.0' }, signal: AbortSignal.timeout(20000) }).catch(() => null)
  const page = response?.ok ? await response.text() : ''
  let posting
  for (const [, text] of page.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(text)
      posting ??= [data, data['@graph']].flat(2).find((item) => item?.['@type'] === 'JobPosting')
    } catch {}
  }
  const places = [posting?.jobLocation].flat().filter(Boolean).map((item) => [item.address?.addressLocality, item.address?.addressRegion, item.address?.addressCountry?.name ?? item.address?.addressCountry].filter(Boolean).join(', '))
  return {
    id: `other:${url.host}${url.pathname}`,
    ats: 'other',
    company: posting?.hiringOrganization?.name || url.host.replace(/^(www|careers|jobs)[.-]/, '').split('.')[0],
    title: posting?.title || toText(page.match(/<title>([^<]+)/i)?.[1]) || 'Job',
    location: places.join('; '),
    postedAt: posting?.datePosted ?? null,
    url: url.href,
    applyUrl: url.href,
    description: toText(posting?.description),
  }
}

/** Read one posting from its web address. */
export async function readUrl(address) {
  const url = new URL(address)
  const parts = url.pathname.split('/').filter(Boolean)
  if (/(^|\.)greenhouse\.io$/.test(url.host)) {
    const id = parts[parts.indexOf('jobs') + 1]
    return greenhouse(parts[0], await json(`https://boards-api.greenhouse.io/v1/boards/${parts[0]}/jobs/${id}`))
  }
  if (url.host === 'jobs.ashbyhq.com' || url.host === 'jobs.lever.co') {
    const type = url.host.includes('ashby') ? 'ashby' : 'lever'
    const board = decodeURIComponent(parts[0])
    const job = (await readBoard({ type, board })).find((row) => row.id.endsWith(parts[1]))
    if (!job) throw new Error('That job is no longer listed.')
    return job
  }
  if (url.host.endsWith('.myworkdayjobs.com')) {
    const place = workdayParts(address)
    return workdayDetail(place, place.path)
  }
  return readAnyPage(url)
}
