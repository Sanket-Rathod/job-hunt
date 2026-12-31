import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { known, Memory, pick } from '../src/answers.mjs'
import { draftWhy } from '../src/draft.mjs'
import { judge, topSalary, yearsRequired } from '../src/match.mjs'
import { parseDates, parseResume, tailor } from '../src/resume.mjs'

const resumeText = readFileSync(new URL('../templates/resume.md', import.meta.url), 'utf8')
const profile = {
  name: 'Alex Example', email: 'a@b.co', phone: '5550100', country: 'United States', city: 'Austin', state_name: 'Texas', years_experience: 5,
  work: { country: 'United States', authorized: true, needs_sponsorship: true },
  eeo: { gender: 'Male' },
  search: { titles: ['Software Engineer'], exclude_titles: ['Intern'], locations: ['United States', 'Remote'], max_age_days: 14, min_salary: 100000, min_score: 50 },
}

test('work permission questions are answered only when clear', () => {
  const cases = [
    ['Are you legally authorized to work in the United States?*', true],
    ['Will you now or in the future require sponsorship for a visa to remain in your current location?*', true],
    ['Will you require Atom Computing to sponsor you to obtain a work visa now or in the future?', true],
    ['Are you authorized to work in the US without sponsorship?', false],
    ['Do you require visa sponsorship?', true],
    ['Do you now or will you in the future require sponsorship for work authorization to work in the USA?', true],
    ['Do you require sponsorship and are you authorized to work in the US?', null],
    ['Are you authorized to work in Canada?', null],
    ['Are you authorized to work in the US and will you require sponsorship?', null],
    ['Are you authorized to work for any employer in the US?', null],
    ['What is your work authorization status?', null],
    ['Are you a US citizen or authorized to work?', null],
    ['I do not require sponsorship', null],
  ]
  for (const [question, want] of cases) assert.deepEqual(known(question, profile), want === null ? null : { yes: want }, question)
  assert.equal(known('Are you authorized to work in the US?', { ...profile, work: {} }), null)
})

test('options with extra conditions are left to the person', () => {
  assert.equal(pick(['Yes', 'No'], { yes: true }), 'Yes')
  assert.equal(pick(['Yes, without sponsorship', 'No'], { yes: true }), null)
  assert.equal(pick(['Yes, now', 'Yes, later', 'No'], { yes: true }), null)
  assert.equal(pick(['Man', 'Woman', 'I prefer not to answer'], { decline: true }), 'I prefer not to answer')
  assert.equal(pick(['United States Minor Outlying Islands', 'United States +1'], { text: 'United States' }), 'United States +1')
  assert.equal(pick(['Female', 'Male'], { text: 'Male' }), 'Male')
})

test('unknown facts are never guessed', () => {
  for (const question of ['Do you have 5+ years of Python?', 'Have you worked at GitLab before?', 'Are you located in Seattle?', 'Do you have a security clearance?']) assert.equal(known(question, profile), null, question)
})

test('saved answers carry over between companies, except for past employers', () => {
  const memory = new Memory({}, () => {}, ['Example Company'])
  memory.set('Have you ever worked at GitLab?', { id: '1', company: 'GitLab' }, 'No', true)
  assert.equal(memory.get('Have you ever worked at Resend?', { id: '2', company: 'Resend' }), 'No')
  assert.equal(memory.get('Have you ever worked at Example Company?', { id: '3', company: 'Example Company' }), undefined)
  memory.set('Tell us a story', { id: '1', company: 'GitLab' }, 'Once', false)
  assert.equal(memory.get('Tell us a story', { id: '2', company: 'Resend' }), undefined)
})

test('jobs are filtered by title, place, age, pay, years and sponsorship', () => {
  const job = { title: 'Software Engineer', company: 'X', location: 'Remote', postedAt: new Date().toISOString(), description: 'Node.js, React, Redis. $120,000 - $150,000. 3+ years of experience.' }
  const reason = (patch) => judge({ ...job, ...patch }, profile, resumeText).reason
  assert.equal(reason({}), 'fits')
  assert.match(reason({ title: 'Software Engineer Intern' }), /title/)
  assert.match(reason({ location: 'Athens, Greece' }), /location/)
  assert.match(reason({ postedAt: '2020-01-01' }), /older/)
  assert.match(reason({ description: 'Pay $60,000 - $80,000' }), /pays/)
  assert.match(reason({ description: '10+ years of experience' }), /years/)
  for (const line of ['We are unable to sponsor visas.', 'You must be authorized to work in the US without sponsorship.', 'No visa sponsorship.', 'Must be a U.S. citizen.', 'Visa sponsorship is not available.']) assert.match(reason({ description: line }), /sponsorship/, line)
  assert.equal(reason({ description: 'We sponsor visas. Node.js, React.' }), 'fits')
  assert.equal(topSalary('from $150K to $190K'), 190000)
  assert.equal(yearsRequired('3-5 years of experience and 7+ years building software'), 7)
})

test('a tailored resume contains only lines from the original', () => {
  const resume = parseResume(resumeText)
  assert.equal(resume.work.length, 2)
  assert.equal(resume.work[0].title, 'Software Engineer')
  const result = tailor(resume, { title: 'Engineer', description: 'Redis cache performance, page load' })
  assert.match(result.work[0].bullets[0], /Redis/)
  for (const bullet of result.work.flatMap((entry) => entry.bullets)) assert.ok(resumeText.includes(bullet))
  assert.deepEqual(parseDates('Jan 2022 - Present'), { start: { month: 1, year: 2022 }, end: null, current: true })
})

test('drafts with invented numbers are thrown away', async () => {
  const words = Array(60).fill('word').join(' ')
  const job = { company: 'X', title: 'Y', description: 'Team of 12' }
  assert.equal(await draftWhy({ question: 'Why?', job, resumeText, ask: async () => `${words} raised sales 87%` }), null)
  assert.ok(await draftWhy({ question: 'Why?', job, resumeText, ask: async () => `${words} team of 12` }))
})

test('odd work permission wording is always asked', () => {
  for (const question of ['Are you legally authorized to work in that country without company support?', 'Do you require sponsorship to work in the country you currently reside in?']) assert.equal(known(question, profile), null, question)
})

test('jobs abroad are not mistaken for US remote jobs', async () => {
  const { abroad, payRange } = await import('../src/match.mjs')
  for (const place of ['Remote; Canada', 'London, United Kingdom', 'Vancouver, BC; Remote', 'Paris']) assert.ok(abroad(place), place)
  for (const place of ['Remote', 'Remote, Canada; Remote, United States', 'New York, NY; London', 'Austin, TX']) assert.ok(!abroad(place), place)
  assert.deepEqual(payRange('Base: $150K - $190K'), [150000, 190000])
  assert.deepEqual(payRange('between $137,500 and $185,000.00'), [137500, 185000])
  assert.equal(payRange('401k and 10-20 people'), null)
})

test('simple facts are recognised in other wording', () => {
  const more = { ...profile, current_company: 'Acme', current_title: 'Engineer' }
  assert.equal(known('In which city and state do you currently reside?*', more).text, 'Austin, Texas')
  assert.equal(known('What city are you currently located in? (MANDATORY)', more).text, 'Austin, Texas')
  assert.equal(known('Who is your current/most recent employer?*', more).text, 'Acme')
  assert.equal(known('What is your current/most recent job title?*', more).text, 'Engineer')
})

test('"How did you hear about us" uses the first place the form offers', () => {
  const answer = known('How did you hear about Acme?*', { ...profile, heard_from: ['Careers page', 'Company website', 'LinkedIn'] })
  assert.equal(answer.text, 'Careers page')
  assert.equal(pick(['LinkedIn', 'Acme Careers Site', 'Company Website'], answer), 'Acme Careers Site')
  assert.equal(pick(['LinkedIn', 'Employee referral', 'Our website'], answer), 'Our website')
  assert.equal(pick(['LinkedIn Recruiter', 'LinkedIn', 'Career fair event'], answer), 'LinkedIn')
  assert.equal(pick(['Friend', 'Event'], answer), null)
  assert.equal(known('How did you hear about us?', profile), null)
})
