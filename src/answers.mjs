import { abroad, onlyInUS } from './match.mjs'

export const norm = (text = '') => String(text).toLowerCase().replace(/[*✱]/g, ' ').replace(/[’‘]/g, "'").replace(/\(?\brequired\)?$/i, '').replace(/\s+/g, ' ').trim()

const COUNTRIES = /\b(canada|united kingdom|uk|england|germany|france|ireland|india|australia|singapore|japan|mexico|brazil|spain|poland|netherlands|israel|europe|european union|eu)\b/i
const DECLINE = /declin|prefer not|(do not|don't|not) (wish|want)|choose not|rather not/i
const yes = (value) => ({ yes: Boolean(value) })
const text = (value) => (value === undefined || value === null || value === '' ? null : { text: String(value) })
// A list gives several wordings of the same fact, best first.
const personal = (value) => (Array.isArray(value) ? { text: String(value[0]), any: value.map(String) } : !value || /^decline$/i.test(value) ? { decline: true } : /^(yes|no)$/i.test(value) ? yes(/^yes$/i.test(value)) : text(value))

/**
 * Work permission questions can cost someone a job or be a false statement,
 * so any wording that is not clearly one single question returns null (= ask).
 */
function workPermission(q, work = {}) {
  // "We may sponsor visas. Will you require sponsorship?" The sentence in front does not change the question.
  const [, last] = q.match(/^[^?]*[.!)] ((?:will|do|would) you (?:now|currently|in the future)\b[^.?!]*\bsponsor[^?]*\??)[ *]*$/) ?? []
  if (last) return workPermission(last, work)
  // Examples in brackets, "(e.g. H-1B, TN visa status)", do not change what is asked.
  q = q.replace(/ ?\((?:e\.? ?g\.?|i\.? ?e\.?|such as|for example|like|including)[^()]*\)/g, (part, at) => (/h-?1b|visa/.test(part) && !COUNTRIES.test(part) && /sponsor/.test(q.slice(0, at)) ? '' : part))
  // "Require sponsorship for employment visa status" asks about sponsorship, not which status you have.
  q = q.replace(/(sponsor\w*) for (an? )?(employ\w* |work |immigration )?visa status\b/, '$1 for a visa')
  const sponsor = /sponsor|h-?1b|visa/.test(q)
  const authorized = /(authori[sz]ed|eligible|right|permitted|legally able|authori[sz]ation) (to|for) (lawfully |legally )?(work|employment)|work authori[sz]ation/.test(q)
  if (!sponsor && !authorized) return undefined
  if (COUNTRIES.test(q) && !/^(united states|usa?)$/i.test(work.country ?? '')) return null
  if (COUNTRIES.test(q.replace(/united states|u\.?s\.?a?\b/g, ''))) return null
  if (work.authorized === undefined || work.needs_sponsorship === undefined) return null
  if (/what|which|describe|explain|status|type of|if (yes|so|no)|permanent|unrestricted|citizen|(that|this|which|your|the) country|country (you|in)|(company|employer) support/.test(q)) return null
  // Some permits are tied to one employer, so this needs its own answer.
  if (/any employer/.test(q) && typeof work.any_employer !== 'boolean') return null
  if (/without/.test(q) && sponsor) return yes(work.authorized && !work.needs_sponsorship)
  // "Do you now or will you in the future require sponsorship for work authorization" is one question.
  const single = /^(do|will|would) you\b.*\b(require|need)\b.*sponsor/.test(q) && !/\b(and|or) (are|do|have|can) you\b|\?.*\?/.test(q)
  if (sponsor && authorized && !single) return null
  if (sponsor) return /\bnot (need|require)/.test(q) ? null : /(require|need|request|sponsor)/.test(q) ? yes(work.needs_sponsorship) : null
  return /\bnot\b/.test(q) ? null : yes(/any employer/.test(q) ? work.authorized && work.any_employer : work.authorized)
}

/** The street only: the city, state and ZIP code have their own boxes. */
function street({ address, city, state, state_name: full, postal_code: zip }) {
  let line = String(address ?? '').trim()
  for (const part of [zip, state, full, city, state, full].filter(Boolean)) line = line.replace(new RegExp(`[,\\s]+${String(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.?$`, 'i'), '')
  return line || address
}

/** The required "I have read the privacy notice" tick. Anything that agrees to more than that is left to the person. */
export function privacyNotice(question, profile) {
  if (profile.accept_privacy_notices !== true) return null
  const q = norm(question)
  if (/text messag|\bsms\b|whatsapp|marketing|newsletter|promotion|arbitrat|waive|background|credit|drug|certify|future (opportunit|job|role)|talent (pool|community)|sell|third[- ]part/.test(q)) return null
  return /\b(acknowledge|agree|consent|accept|read|understand)/.test(q) && /privacy (notice|policy|statement)|processing of my (personal )?(information|data)/.test(q) ? { yes: true } : null
}

/**
 * "Have you worked for us before?" is No for every company that is not on the resume.
 * Used only when profile.yml says the resume lists every employer.
 */
export function workedHere(question, job, employers, profile) {
  if (profile.resume_lists_every_employer !== true) return null
  const q = norm(question)
  if (!/\b(have|had) you (ever |previously |before )*(worked|been employed)( \w+)? (for|at|by|here)\b|are you (a )?(current|former|previous)( or (current|former|previous))? employee|(previously|formerly) (worked|employed) (for|at|by)/.test(q)) return null
  const company = norm(job.company)
  const same = (name) => name.includes(company) || company.includes(name) || q.includes(name) || q.includes(name.split(' ')[0])
  if (!company || employers.map(norm).some(same)) return null
  const first = company.split(' ')[0]
  const about = q.includes(company) || (first.length > 2 && new RegExp(`\\b${first.replace(/[^a-z0-9]/g, '.')}\\b`).test(q)) || /\b(us|here|this company|our company)\b/.test(q)
  return about ? { yes: false } : null
}

const SPOUSE = /\b(spouse|husband|wife|domestic partner|life partner|married)\b/
const RELATIVES = /\b(famil(y|ies)|relatives?|household|spouse|parents?|siblings?|close associates?)\b/
const GOVERNMENT = /\b(government|public official|public office|politically exposed|state-owned|civil servant|elected official)\b/

/** Questions about relatives in government, and about a spouse. Anything worded another way is asked. */
function family(q, profile) {
  const { spouse, government, coworkers } = profile.family ?? {}
  const no = (value) => value === false || /^no$/i.test(value ?? '')
  if (!/^(are|is|do|does|did|have|has|was|were)\b/.test(q) || /\b(not|none|neither|nor|certify|confirm|acknowledge|agree)\b|n't/.test(q)) return null
  // Friends or relatives at the company. Your own past there is another question.
  if (/\b(friends?|relatives?|family members?)\b/.test(q) && /\b(employed|works?|working|employees?)\b/.test(q) && !GOVERNMENT.test(q) && !/\byou or\b|refer|worked/.test(q) && no(coworkers)) return { yes: false }
  if (GOVERNMENT.test(q) && RELATIVES.test(q)) {
    // "You or a relative" is also about you, so it needs a resume that lists every employer.
    return no(government) && (!/\byou\b(?! have\b)/.test(q.replace(/^do you have/, '')) || profile.resume_lists_every_employer === true) ? { yes: false } : null
  }
  if (SPOUSE.test(q) && !/\b(you|yourself|relatives?|famil(y|ies)|parents?|siblings?)\b[^?]*\b(or|and)\b[^?]*\b(spouse|husband|wife|partner)|\b(spouse|husband|wife|partner)\b[^?]*\b(or|and)\b[^?]*\b(relatives?|famil(y|ies)|parents?|siblings?|child(ren)?)\b/.test(q)) return no(spouse) ? { yes: false } : null
  return null
}

const MOVING = /expense|own cost|assist|reimburs|relocation (support|package)/

/** "Can you work from our office three days a week?" Not where you live now, nor questions with money, visas or other conditions in them. */
export function workplace(q) {
  // "Acme is an in-office company. Are you comfortable with that?" The sentence in front must be free of conditions too.
  const [, lead, last] = q.match(/^([^?]*[.!] )((?:can|could|would|will|are|do) you\b[^?]*\??)[ *]*$/) ?? []
  return asksWorkplace(q) || Boolean(last && !COUNTRIES.test(q) && !CONDITIONS.test(lead) && asksWorkplace(last))
}

const CONDITIONS = /currently (live|reside|located|based)|do you (live|reside)|assist|expense|own cost|reimburs|sponsor|visa|authori[sz]|citizen|clearance|travel|weekend|night|shift|on-?call|overtime|\bwithout\b|\bonly\b|\bprefer|require|years|experience|salary|contract/
const asksWorkplace = (q) =>
  /^(this (role|position|job)[^?]*[.,] )?(can|could|would|will|are|do) you\b/.test(q) &&
  /\b(able|willing|open|comfortable|okay|ok|happy|agree|can you|could you|will you|would you)\b/.test(q) &&
  /hybrid|on-?site|in[- ](the )?(office|person)|(from|at|to|in) (the|our|an?)\b[^?]*\boffice|days (a|per|each) week|work(ing)? remote|relocat|commut/.test(q) &&
  !CONDITIONS.test(q)

/** For a form with room for one school: the latest degree that is finished. */
export function latestSchool(profile, year = new Date().getFullYear()) {
  const finished = (profile.education ?? []).filter((school) => !school.to || school.to <= year)
  return finished.sort((a, b) => (b.to ?? 0) - (a.to ?? 0))[0] ?? null
}

const linkedinOf = ({ linkedin }) => text(linkedin && (/^http/.test(linkedin) ? linkedin : `https://www.${linkedin.replace(/^www\./, '')}`))
const webAddress = (value) => text(value && (/^http/.test(value) ? value : `https://${value}`))

/** "Add the link to your LinkedIn account", in any length. One link only, and only yours. */
function linkAsked(q, profile) {
  if (!/^(please )?(add|provide|share|enter|paste|include|insert|give( us)?)\b.*\b(link|url|address)\b.*\byour\b/.test(q) && !/^(what is )?your .*\b(link|url)\b/.test(q)) return null
  if (/\b(video|recording|sample|article|code you|project you|reference|resume|cover)/.test(q)) return null
  const linkedin = /linkedin/.test(q)
  const work = /portfolio|github|personal (web)?site|website/.test(q)
  if (linkedin === work) return null
  if (linkedin) return linkedinOf(profile)
  return /portfolio|site/.test(q) ? webAddress(profile.website || (/github/.test(q) ? profile.github : '')) : webAddress(profile.github)
}

/** Answer from the profile, or return null when a person should decide. */
export function known(question, profile) {
  const q = norm(question)
  const words = q.split(' ').length
  const permission = workPermission(q, profile.work)
  if (permission !== undefined) return permission
  const relatives = family(q, profile)
  if (relatives) return relatives
  if (/^(what is your )?marital status\??$/.test(q) && /^no$/i.test(profile.family?.spouse ?? '')) return { text: 'Single', any: ['Single', 'Single, never married', 'Not married', 'Unmarried'] }
  const [first, ...rest] = (profile.name ?? '').split(' ')
  const eeo = profile.eeo ?? {}
  if (words <= 6) {
    if (/first name|given name/.test(q)) return text(/prefer/.test(q) ? profile.preferred_name || first : first)
    if (/last name|surname|family name/.test(q)) return text(rest.join(' '))
    if (/^((full|legal|your|preferred|candidate) )*name$/.test(q)) return text(profile.name)
    if (/e-?mail/.test(q)) return text(profile.email)
    if (/(phone|mobile)( number)?$|^phone/.test(q) && !/type|extension|code|device/.test(q)) return text(profile.phone)
    if (/phone (device )?type/.test(q)) return text('Mobile')
    if (/linkedin/.test(q)) return linkedinOf(profile)
    if (/github/.test(q)) return text(profile.github)
    if (/portfolio|personal (site|website)|^website/.test(q)) return text(profile.website)
    if (/^(current |most recent )?(company|employer)( name)?$/.test(q)) return text(profile.current_company)
    if (/^(current |most recent )?(job )?title$/.test(q)) return text(profile.current_title)
    if (/^(country|country phone code|country\/territory phone code)$/.test(q)) return text(profile.country)
    if (/^(state|state\/province|province|region)$/.test(q)) return text(profile.state_name || profile.state)
    if (/^city$/.test(q)) return text(profile.city)
    const school = latestSchool(profile)
    const either = (...names) => (names.flat().filter(Boolean).length ? { text: names.flat().filter(Boolean)[0], any: names.flat().filter(Boolean) } : null)
    if (school && /^(school|university|college)( name)?$|^school or university$/.test(q)) return either(school.names, school.school)
    if (school && /^degree$/.test(q)) return either(school.degree && `${school.degree}'s Degree`, school.degree, school.as)
    if (school && /^(discipline|major|field of study)$/.test(q)) return either(school.field, school.field_as)
    if (/postal|zip/.test(q)) return text(profile.postal_code)
    if (/^(street )?address( line 1)?$/.test(q)) return text(street(profile))
    if (/^(current )?location( \(city\))?$|^where are you (currently )?(located|based)\??$/.test(q)) return text([profile.city, profile.state_name || profile.state].filter(Boolean).join(', '))
  }
  const link = linkAsked(q, profile)
  if (link) return link
  if (/^what (is your (current )?country( of residence)?|country (are|do) you .*(based|located|live|reside).*)\??$/.test(q)) return text(profile.country)
  if (/^(in )?(what|which) city( and state)? (are|do) you (currently )?(located|based|live|reside)( in)?\??( \(mandatory\))?$/.test(q)) return text([profile.city, profile.state_name || profile.state].filter(Boolean).join(', '))
  if (/^(who|what) is your current(\/most recent| or most recent)? (company|employer)\??$/.test(q)) return text(profile.current_company)
  if (/^what is your current(\/most recent| or most recent)? (job )?title\??$/.test(q)) return text(profile.current_title)
  if (/(salary|compensation|pay)\b.*(expect|desired|requirement)|(expected|desired) (annual |base )*(salary|compensation|pay)/.test(q)) return !/total|\bote\b/.test(q) || !profile.salary_expectation ? text(profile.salary_expectation) : text(`Base salary of $${Number(profile.salary_expectation).toLocaleString('en-US')}; open to discussing total compensation`)
  if (/(willing|open|able) to relocat/.test(q) && words <= 12 && !MOVING.test(q)) return profile.willing_to_relocate === undefined ? null : yes(profile.willing_to_relocate)
  if (profile.any_workplace === true && workplace(q)) return yes(true)
  // Only someone who said they would pay for the move themselves is answered for.
  if (profile.relocate_own_expense === true && /relocat/.test(q) && MOVING.test(q) && !/sponsor|visa|authori[sz]/.test(q)) {
    if (/\b(require|need)\b/.test(q)) return yes(false)
    if (/\b(willing|open|able|comfortable|okay)\b/.test(q) && /own (expense|cost)|without/.test(q)) return yes(true)
  }
  if (/text messag|\bsms\b/.test(q)) return yes(profile.text_messages)
  if (/how did you (first |initially |originally )?(hear|find|learn)/.test(q)) {
    const places = [profile.heard_from ?? []].flat().filter(Boolean)
    return places.length ? { text: String(places[0]), any: places.map(String) } : null
  }
  if (/notice period/.test(q)) return text(profile.notice_period)
  if (/sexual orientation/.test(q)) return personal(eeo.sexual_orientation)
  if (/transgender/.test(q)) return personal(eeo.transgender)
  if (/\bgender\b/.test(q) && words <= 8) return personal(eeo.gender)
  if (/hispanic|latino/.test(q) && words <= 8) return personal(eeo.hispanic)
  if (/\b(race|ethnicity)\b/.test(q) && words <= 10) return personal(eeo.race)
  if (/veteran/.test(q) && words <= 14) return personal(eeo.veteran)
  if (/disability/.test(q) && words <= 14) return personal(eeo.disability)
  return null
}

const PLACES = [/linkedin/, /career|jobs? (page|site)/, /^((the|our|your|their|company|corporate|employer)('s)? )*(web ?site|web ?page|site)\b|company (web ?site|site)/]

/** "Are you local, open to relocating, or neither?" Returns the option for someone who will move, or null to ask. */
export function relocation(question, options, profile, job = {}) {
  if (profile.willing_to_relocate !== true) return null
  const all = norm([question, ...options].join(' '))
  if (!/relocat|local to|located in|based in|on-?site|in[- ]person|hybrid/.test(norm(question)) || COUNTRIES.test(all)) return null
  // Someone who may already live near the job has to choose for themselves.
  const near = [profile.city, profile.state_name].filter(Boolean).map(norm)
  const place = norm(job.location)
  if (near.some((name) => all.includes(name) || place.includes(name)) || (profile.state && new RegExp(`\\b${profile.state}\\b`).test([job.location, question, ...options].join(' '))) || /bay area|san francisco|\bsf\b/.test(all)) return null
  const open = options.filter((option) => /\b(open|willing|able|happy|plan(ning)?|ready) to (relocat|mov)/i.test(option) && !/\bnot\b|n't|\bno\b|unless|only|assist|expense|cost|package|within|weeks|months|immediately/i.test(option))
  return open.length === 1 ? open[0] : null
}

/**
 * "Which offices are you applying to?" For someone who will work in any office and move for it:
 * every US place when several can be ticked, otherwise the job's own place, then home, then the first one.
 * Returns a list, or null to ask.
 */
export function offices(question, options = [], multiple, profile, job = {}) {
  if (profile.willing_to_relocate !== true || profile.any_workplace !== true) return null
  const q = norm(question)
  if (!/\b(which|what|select|choose|specify|indicate)\b.*\b(offices?|office\(s\)|locations?|location\(s\)|cit(y|ies))/.test(q) || !/\b(apply|applying|prefer|preferred|preference|interested|consider|open to|willing|able to work|like to work|want to work|work (from|in|at|out of))\b/.test(q)) return null
  if (/current|\b(live|reside|based|closest|nearest|sponsor|visa|authori[sz]ed|not|except)\b|expense|assist/.test(q)) return null
  const places = options.filter((option) => !abroad(option))
  const fits = (option) => (onlyInUS(option) || /^remote( \((us|usa|united states)\))?$/i.test(option.trim())) && !/\b(not|no|none|only|unless|except|other)\b|n't/i.test(option)
  if (!places.length || !places.every(fits)) return null
  if (multiple) return places
  const near = (names) => places.find((option) => names.filter(Boolean).some((name) => norm(option).includes(norm(name))))
  const own = places.filter((option) => norm(job.location).includes(norm(option).split(',')[0]))
  return [(own.length === 1 && own[0]) || near([profile.city]) || near([profile.state_name]) || places[0]]
}

/** Choose the option that says the same thing. Unclear or qualified options return null. */
export function pick(options, answer) {
  if (!answer) return null
  const rows = options.map((option) => ({ option, n: norm(option) }))
  const only = (matches) => (matches.length === 1 ? matches[0].option : null)
  if (answer.decline) return only(rows.filter((row) => DECLINE.test(row.n)))
  if ('yes' in answer) {
    const word = answer.yes ? 'yes' : 'no'
    return only(rows.filter((row) => row.n === word)) ?? (rows.filter((row) => new RegExp(`^${word}\\b`).test(row.n)).length === 1 ? only(rows.filter((row) => new RegExp(`^${word}\\b`).test(row.n) && row.n.split(' ').length <= 5 && !/without|but|except|unless|sponsor/.test(row.n))) : null)
  }
  if (answer.any) {
    // Places in order of preference: the first one the form offers is used.
    for (const place of answer.any) {
      const found = pick(options, { text: place }) ?? rows.filter((row) => (PLACES.find((rule) => rule.test(norm(place))) ?? /^$/).test(row.n) && !/recruit|referr|employee|\bad\b|advert|event|message/.test(row.n)).sort((a, b) => a.n.length - b.n.length)[0]?.option
      if (found) return found
    }
    return null
  }
  const want = norm(answer.text)
  return (
    rows.find((row) => row.n === want)?.option ??
    rows.filter((row) => row.n.startsWith(want) && !/[a-z0-9]/.test(row.n[want.length] ?? "a")).sort((a, b) => a.n.length - b.n.length)[0]?.option ??
    null
  )
}

export function asText(answer, profile, question = '') {
  if (!answer || answer.decline) return null
  if ('yes' in answer) {
    const note = /sponsor|authori[sz]/i.test(question) && profile.work?.note ? `. ${profile.work.note}` : ''
    return `${answer.yes ? 'Yes' : 'No'}${note}`
  }
  return answer.text
}

/** Saved answers are shared between companies by replacing the company's name. */
export function memoryKey(question, job) {
  const company = norm(job.company)
  const q = norm(question)
  return company.length > 2 ? q.split(company).join('{company}') : q
}

export class Memory {
  constructor(data, save, employers = []) {
    Object.assign(this, { data: { shared: {}, jobs: {}, ...data }, save, employers: employers.map(norm) })
  }
  get(question, job) {
    const key = memoryKey(question, job)
    const own = this.data.jobs[job.id]?.[key]
    if (own !== undefined) return own
    // "Have you worked at {company}?" must not reuse a No at a place on the resume.
    if (key.includes('{company}') && this.employers.some((name) => name.includes(norm(job.company)) || norm(job.company).includes(name))) return undefined
    return this.data.shared[key]
  }
  set(question, job, value, shared) {
    const key = memoryKey(question, job)
    if (shared) this.data.shared[key] = value
    else (this.data.jobs[job.id] ??= {})[key] = value
    this.save(this.data)
  }
}

export const isEssay = (field) => field.type === 'textarea'
export const isMotivation = (question, job) => {
  const q = norm(question)
  return /why (do|are|would) you (want|interested|like|excited)|why (us|this (role|company|job|position))|what (excites|interests|attracts) you|why are you applying/.test(q) || q.startsWith(`why ${norm(job.company)}`)
}
