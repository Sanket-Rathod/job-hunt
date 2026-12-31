const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const hasTerm = (text, term) => new RegExp(`(?<![\\w+#])${escape(term)}(?![\\w+#])`, 'i').test(text)

// Short names such as "Go" and "C" are ordinary words, so they need a listing-style context.
const AMBIGUOUS = new Set(['go', 'c', 'r', 'rest', 'spring', 'express', 'swift'])
export const TECH = `JavaScript|TypeScript|Python|Java|Kotlin|Scala|Go|Golang|Rust|C++|C#|.NET|Ruby|Rails|PHP|Swift|Elixir|C|R|Node.js|React|Angular|Vue|Next.js|Redux|HTML|CSS|GraphQL|REST APIs|gRPC|Spring Boot|Django|Flask|FastAPI|NestJS|Express|PostgreSQL|MySQL|MongoDB|Redis|DynamoDB|Cassandra|Snowflake|SQL|NoSQL|Kafka|RabbitMQ|BullMQ|Spark|Airflow|AWS|GCP|Azure|Lambda|Docker|Kubernetes|Terraform|Jenkins|CI/CD|Microservices|Distributed Systems|LLM|MCP|PyTorch|TensorFlow|Machine Learning|Splunk|Datadog|New Relic|Linux|Git|iOS|Android`.split('|')
const ALIASES = { Golang: 'Go', PostgreSQL: 'Postgres', 'Node.js': 'NodeJS', 'Next.js': 'NextJS', 'REST APIs': 'RESTful', Kubernetes: 'K8s' }

export function techIn(text) {
  return TECH.filter((term) => {
    if (AMBIGUOUS.has(term.toLowerCase())) return new RegExp(`(?:[,/(]\\s*|\\bin |\\bwith |: )${escape(term)}(?=\\s*[,/).;\\n]|$)`, 'm').test(text)
    return hasTerm(text, term) || (ALIASES[term] && hasTerm(text, ALIASES[term]))
  }).map((term) => (term === 'Golang' ? 'Go' : term)).filter((term, index, all) => all.indexOf(term) === index)
}

const NO_SPONSOR = [
  /(unable|not able|cannot|can't|won't|will not|do(es)? not|don't|not currently|not) (to )?(be able to )?(offer|provide|sponsor|support|consider)[^.\n]{0,60}(sponsor|visa|h-?1b)/i,
  /(sponsorship|visa sponsorship)[^.\n]{0,40}(is |are )?(not|un)\s?(available|offered|provided|supported)/i,
  /(authori[sz]ed|eligible|right) to work[^.\n]{0,80}without[^.\n]{0,40}sponsor/i,
  /no (visa )?sponsorship/i,
  /(must be|be) an? (u\.?s\.?|united states) citizen/i,
  /(u\.?s\.?|united states) citizenship (is )?required/i,
  /(active|current|obtain|maintain|eligib\w+ for)[^.\n]{0,40}(security clearance|ts\/sci)/i,
]

export function yearsRequired(text) {
  const years = [...text.matchAll(/(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*\d{1,2}\+?\s*)?(?:years|yrs)[^.\n]{0,60}?(?:experience|building|developing|engineering|software)/gi)].map((match) => Number(match[1]))
  return years.length ? Math.max(...years.filter((year) => year <= 20), 0) : 0
}

const LANGUAGES = ['JavaScript', 'TypeScript', 'Python', 'Java', 'Kotlin', 'Scala', 'Go', 'Golang', 'Rust', 'C++', 'C#', 'Ruby', 'PHP', 'Swift', 'Node.js']

/** "5 years using C++" rules a job out for someone without them. "Python, Go or C++" does not, because another language is enough. */
export function yearsLacking(text, skills = []) {
  for (const line of text.split(/\n|(?<=[.;]) /)) {
    if (!/\b([2-9]|1\d)\s*(\+|plus)?\s*(years|yrs)\b/i.test(line)) continue
    const lacking = skills.find((skill) => hasTerm(line, skill))
    if (lacking && (!LANGUAGES.includes(lacking) || !LANGUAGES.some((other) => !skills.includes(other) && hasTerm(line, other)))) return lacking
  }
  return null
}

export function topSalary(text = '') {
  const amounts = [...text.matchAll(/\$\s?(\d{2,3}(?:,\d{3})|\d{5,6}|\d{2,3}(?:\.\d+)?\s?[kK])/g)]
    .map((match) => (/[kK]/.test(match[1]) ? parseFloat(match[1]) * 1000 : Number(match[1].replace(/,/g, ''))))
    .filter((amount) => amount >= 30000 && amount <= 900000)
  return amounts.length ? Math.max(...amounts) : 0
}

/** The first pay range in the text, such as "$150K - $190,000". */
export function payRange(text = '') {
  const number = (value) => (/k/i.test(value) ? parseFloat(value) * 1000 : Number(value.replace(/,/g, '')))
  for (const match of text.matchAll(/\$?\s?(\d{2,3}(?:,\d{3})|\d{5,6}|\d{2,3}(?:\.\d+)?\s?[kK])(?:\.\d{2})?\s*(?:USD)?\s*(?:-|–|—|to|and)\s*(?:USD)?\s*\$?\s?(\d{2,3}(?:,\d{3})|\d{5,6}|\d{2,3}(?:\.\d+)?\s?[kK])/g)) {
    const range = [number(match[1]), number(match[2])]
    if (range[0] >= 40000 && range[1] >= range[0] && range[1] <= 900000 && range[1] < range[0] * 3) return range
  }
  return null
}

const ABROAD = /\b(canada|toronto|vancouver|montreal|ontario|united kingdom|uk|london|ireland|dublin|germany|berlin|munich|france|paris|spain|madrid|barcelona|portugal|lisbon|netherlands|amsterdam|poland|warsaw|krakow|romania|sweden|stockholm|denmark|copenhagen|norway|finland|switzerland|zurich|italy|greece|athens|israel|tel aviv|india|bangalore|bengaluru|hyderabad|pune|mumbai|gurgaon|chennai|singapore|japan|tokyo|korea|seoul|china|shanghai|taiwan|philippines|manila|vietnam|australia|sydney|melbourne|new zealand|mexico|brazil|s[aã]o paulo|argentina|colombia|chile|costa rica|emea|apac|europe|latam|africa|dubai|uae)\b/i
const IN_US = /\b(United States|USA|U\.S\.|US)\b|,\s*(A[LKZR]|C[AOT]|DE|FL|GA|HI|I[DLNA]|K[SY]|LA|M[EDAINSOT]|N[EVHJMYCD]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[TA]|W[AVIY])\b/
const STATE_NAMES = /(?<!\bwest )\b(Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|San Francisco|Bay Area|Los Angeles|San Diego|Seattle|Chicago|Boston|Austin|Dallas|Houston|Denver|Atlanta|Miami|Philadelphia|Phoenix|NYC)\b/i
// "Bengaluru, IN" is India, "Berlin, DE" is Germany and "Toronto, CA" is Canada, not US states.
const COUNTRY_CODE = /\b(bangalore|bengaluru|hyderabad|pune|mumbai|gurgaon|gurugram|noida|delhi|chennai|kolkata), IN\b|\b(berlin|munich|hamburg|frankfurt|cologne), DE\b|\b(toronto|vancouver|montreal|ottawa|calgary|ontario|quebec|alberta|british columbia), CA\b|\btbilisi\b/i
// Every country by name, except the ones that share a name with a US place.
const regions = new Intl.DisplayNames(['en'], { type: 'region' })
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
const COUNTRY_NAMES = LETTERS.flatMap((a) => LETTERS.map((b) => a + b))
  .filter((code) => !['US', 'UM', 'PR', 'GU', 'VI', 'AS', 'MP', 'GE', 'JE', 'ZZ'].includes(code) && regions.of(code) !== code)
  .map((code) => escape(regions.of(code)))
const COUNTRY = new RegExp(`(?<!\\p{L})(${[...COUNTRY_NAMES, 'Turkey', 'Czech Republic'].join('|')})(?!\\p{L})`, 'iu')
const usPlace = (location) => !COUNTRY_CODE.test(location) && (IN_US.test(location) || STATE_NAMES.test(location))
export const abroad = (location = '') => COUNTRY_CODE.test(location) || ((ABROAD.test(location) || COUNTRY.test(location)) && !usPlace(location))
/** A US place with no other country next to it. "Remote" alone is not clear enough. */
export const onlyInUS = (location = '') => usPlace(location) && location.split(/[;|/]/).every((part) => !abroad(part) && !/\b(ON|BC|QC|AB)\b/.test(part)) && !/\b(toronto|vancouver|montreal|canada)\b/i.test(location)
const ANYWHERE = /^anywhere in the (us|usa|united states)$/i
const placeWanted = (location, places) => places.some((place) => (ANYWHERE.test(place) ? usPlace(location) : hasTerm(location, place)))

export const titleWanted = (title, search) =>
  (search.titles ?? []).some((term) => hasTerm(title, term)) && !(search.exclude_titles ?? []).some((term) => hasTerm(title, term))

// Some sites give only a day. Count from the end of that day, so today's jobs are not lost.
const postedBy = (when) => new Date(when).getTime() + (/^\d{4}-\d\d-\d\d(T0[0-8]:00:00(\.000)?Z)?$/.test(when) ? 864e5 : 0)

/** The skills a posting names. A company called Lambda is not asking for AWS Lambda each time it says its name. */
export const skillsAsked = (job) => techIn(`${job.title}\n${job.description ?? ''}`).filter((term) => term.toLowerCase() !== String(job.company ?? '').toLowerCase())

/** Decide whether a job fits. Fixed rules only, so the same job always gets the same score. */
export function judge(job, profile, resumeText, now = Date.now()) {
  const search = profile.search ?? {}
  const text = `${job.title}\n${job.description ?? ''}`
  const no = (reason) => ({ fit: false, score: 0, reason })
  if (!titleWanted(job.title, search)) return no('job title is not one you want')
  if (job.location && search.locations?.length && !placeWanted(job.location, search.locations)) return no(`location: ${job.location}`)
  if (/^(united states|usa?)$/i.test(profile.country ?? '') && abroad(job.location)) return no(`location: ${job.location}`)
  if (search.max_age_days && job.postedAt && now - postedBy(job.postedAt) > search.max_age_days * 864e5) return no(`older than ${search.max_age_days} days`)
  if (profile.work?.needs_sponsorship && NO_SPONSOR.some((rule) => rule.test(text))) return no('posting rules out visa sponsorship')
  const years = yearsRequired(text)
  if (profile.years_experience && years > profile.years_experience + 1) return no(`asks for ${years}+ years`)
  const lacking = yearsLacking(text, search.no_years_in)
  if (lacking) return no(`asks for years of ${lacking}`)
  const pay = topSalary(job.salary || job.description)
  if (search.min_salary && pay && pay < search.min_salary) return no(`pays up to $${pay.toLocaleString('en-US')}`)
  const asked = skillsAsked(job)
  const mine = new Set(techIn(resumeText))
  const matched = asked.filter((term) => mine.has(term))
  const missing = asked.filter((term) => !mine.has(term))
  // Two imaginary half-matches stop a posting that names one tool from scoring 100.
  const score = Math.round(100 * ((matched.length + 1) / (asked.length + 2)))
  const fit = score >= (search.min_score ?? 65)
  return { fit, score, matched, missing, reason: fit ? 'fits' : `skill match ${score}% is under ${search.min_score ?? 65}%` }
}
