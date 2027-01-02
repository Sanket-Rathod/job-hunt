import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { known, Memory, offices, pick, privacyNotice, relocation, workedHere } from '../src/answers.mjs'
import { draftWhy } from '../src/draft.mjs'
import { abroad, judge, onlyInUS, topSalary, yearsRequired } from '../src/match.mjs'
import { degreeOption } from '../src/workday.mjs'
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
    ['Will you now or in the future require sponsorship for employement visa status in the United States?', true],
    ['Will you require sponsorship for an employment visa status (e.g. H-1B)?', true],
    ['What is your employment visa status?', null],
    ['Will you now, or in the future, require sponsorship for employment visa status (e.g. H-1B, TN visa status)?', true],
    ['Will you require sponsorship (e.g. a visa for Canada)?', null],
    ['What is your visa status (e.g. H-1B)?', null],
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

test('jobs abroad are refused even when remote, and US places are not mistaken for countries', () => {
  for (const place of ['Cairo, Egypt; Egypt; Remote', 'Remote, Nigeria', 'Remote - Pakistan', 'Istanbul, Turkey; Remote', 'Baku; AZ; Azerbaijan', 'Bengaluru, IN', 'Berlin, DE', 'Toronto, CA', 'Waterloo, Ontario, CA', 'Tbilisi, Georgia']) assert.equal(abroad(place), true, place)
  for (const place of ['Remote', 'Remote, New Mexico', 'Atlanta, Georgia; Remote', 'New Jersey', 'Remote, Indiana', 'Dublin, CA', 'Paris, TX', 'Lebanon, NH', 'London, UK; New York', 'Cairo, Egypt; United States; Remote']) assert.equal(abroad(place), false, place)
})

test('anywhere in the US accepts every US place and nothing else', () => {
  const wide = { ...profile, search: { ...profile.search, locations: ['Anywhere in the US', 'Remote'] } }
  const reason = (location) => judge({ title: 'Software Engineer', company: 'X', location, description: 'Node.js' }, wide, resumeText).reason ?? ''
  for (const place of ['New York, NY', 'Raleigh, NC', 'McLean, Virginia', 'Seattle', 'Remote']) assert.doesNotMatch(reason(place), /location/, place)
  for (const place of ['Baku; AZ', 'Singapore', 'Kyiv', 'Pune, India; IN']) assert.match(reason(place), /location/, place)
})

test('relocation choices are answered only for someone who will move', () => {
  const question = 'This role is based in NYC with in-person collaboration expected. Which best describes your situation?'
  const options = ['I am local to NYC', 'I am open to relocating to NYC', 'I am not open to working onsite in NYC / relocation']
  const mover = { ...profile, willing_to_relocate: true }
  assert.equal(relocation(question, options, mover, { location: 'New York, NY' }), options[1])
  assert.equal(relocation(question, options, profile, {}), null)
  assert.equal(relocation(question, options, mover, { location: 'Austin, Texas' }), null)
  assert.equal(relocation(question.replace('NYC', 'London, UK'), options, mover, {}), null)
  assert.equal(relocation(question, ['Local', 'Open to relocating with assistance'], mover, {}), null)
  assert.equal(relocation('Which best describes your situation?', options, mover, {}), null)
})

test('having worked at a company is answered only when the resume is complete', () => {
  const full = { resume_lists_every_employer: true }
  const ask = (question, company = 'QRX Goods', who = full) => workedHere(question, { company }, ['Example Company', 'Sample Studio'], who)
  for (const question of ['Have you worked for QRX before?*', 'Have you ever been employed by QRX Goods?', 'Have you previously worked here?', 'Are you a current or former employee of QRX Goods?']) assert.deepEqual(ask(question), { yes: false }, question)
  assert.equal(ask('Have you worked for QRX before?', 'QRX Goods', {}), null)
  assert.equal(ask('Have you ever worked at Example Company?', 'Example Company Inc'), null)
  assert.equal(ask('Have you ever worked for a competitor of ours?'), null)
  assert.equal(ask('Have you worked with GraphQL?'), null)
})

test('the street box gets the street only', () => {
  const who = { ...profile, state: 'TX', postal_code: '78701' }
  for (const address of ['1 Main St, Apt 2, Austin, Texas', '1 Main St, Apt 2, Austin, TX 78701', '1 Main St, Apt 2']) assert.equal(known('Address Line 1*', { ...who, address }).text, '1 Main St, Apt 2')
})

test('a degree is matched exactly, or left for the person', () => {
  const list = ['Select One', 'BA', 'MA', 'BS', 'MBA', 'MS', 'PhD']
  assert.equal(list[degreeOption(list, { degree: 'Master', as: ['Master of Science', 'MS'] })], 'MS')
  assert.equal(degreeOption(list, { degree: 'Master' }), -1)
  assert.equal(degreeOption(["Bachelor's Degree", "Master's Degree"], { degree: 'Master' }), 1)
  assert.equal(degreeOption(['Master of Arts', 'Master of Science'], { degree: 'Master' }), -1)
  assert.equal(degreeOption(['BS'], { degree: 'Master', as: ['MS'] }), -1)
})

test('a job counts as US only when no other country is listed', () => {
  for (const place of ['Dayton, OH', 'New York, NY; United States; Remote', 'Dublin, CA']) assert.equal(onlyInUS(place), true, place)
  for (const place of ['Remote', '', 'US OH Dayton Office; CA ON Toronto Office; United States of America', 'New York, NY; London, UK']) assert.equal(onlyInUS(place), false, place)
  assert.deepEqual(known('Do you now, or will you in the future, require employer assistance (such as visa sponsorship) to obtain or maintain work authorization?*', profile), { yes: true })
})

test('only a plain privacy notice is accepted for the person', () => {
  const yes = { accept_privacy_notices: true }
  const notice = 'I acknowledge the Privacy Notices and consent to the processing of my information.*'
  assert.deepEqual(privacyNotice(notice, yes), { yes: true })
  assert.equal(privacyNotice(notice, {}), null)
  for (const more of ['I agree to the privacy policy and to receive marketing emails', 'I agree to arbitration and the privacy policy', 'I consent to a background check', 'I agree to the privacy policy and to receive text messages', 'I certify that my answers are true']) assert.equal(privacyNotice(more, yes), null, more)
})

test('race and veteran answers use the wording the form offers', () => {
  const profile = { eeo: { race: ['South Asian', 'Asian'], veteran: ['I am not a veteran', 'I am not a protected veteran', 'No'] } }
  const race = known('Please indicate your Race / Ethnicity.', profile)
  assert.equal(pick(['White', 'Asian (Not Hispanic or Latino) (United States of America)', 'Caucasian'], race), 'Asian (Not Hispanic or Latino) (United States of America)')
  assert.equal(pick(['East Asian', 'South Asian'], race), 'South Asian')
  assert.equal(pick(['White', 'East Asian'], race), null)
  const veteran = known('Please select the veteran status which most accurately describes your status.', profile)
  assert.equal(pick(['I IDENTIFY AS A VETERAN, JUST NOT A PROTECTED', 'I AM NOT A VETERAN', 'DISABLED VETERAN'], veteran), 'I AM NOT A VETERAN')
  assert.equal(pick(['I am a protected veteran', 'I am not a protected veteran'], veteran), 'I am not a protected veteran')
  assert.equal(pick(['I identify as a veteran, just not a protected veteran', 'Disabled veteran'], veteran), null)
})

test('family questions are answered No only when they ask just that', () => {
  const profile = { family: { spouse: 'no', government: 'no' }, resume_lists_every_employer: true }
  const no = ['Do you have a spouse?', 'Are you married?', 'Is your spouse employed by our company?', 'Has any member of your family worked for the government?', 'Do you have any relatives who are government officials?', 'Are you or any family member a current or former government official?', 'Are you or a close associate a politically exposed person, or is a relative one?']
  for (const question of no) assert.deepEqual(known(question, profile), { yes: false }, question)
  const ask = ['Do you have any relatives who work at our company?', 'Are you or your spouse a customer of ours?', 'I confirm that no family member works in government', 'Are you not married?', 'Have you ever worked for the government?']
  for (const question of ask) assert.equal(known(question, profile), null, question)
  assert.equal(known('Do you have a spouse?', {}), null)
  assert.equal(known('Are you or any family member a government official?', { family: { government: 'no' } }), null)
  assert.equal(pick(['Married', 'Single', 'Divorced'], known('Marital status', profile)), 'Single')
})

test('Chrome shows a window only when a person has something to do in it', async () => {
  const { quiet } = await import('../src/cli.mjs')
  const usual = { interactive: true, reviewing: true, accounts: false, show: false }
  assert.equal(quiet(usual), true)
  assert.equal(quiet({ ...usual, interactive: false, reviewing: false }), true)
  assert.equal(quiet({ ...usual, accounts: true }), false)
  assert.equal(quiet({ ...usual, show: true }), false)
  assert.equal(quiet({ ...usual, reviewing: false }), false)
})

test('a click goes before work in the background, which then carries on', async () => {
  const { spawn } = await import('node:child_process')
  const { mkdtempSync, readFileSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { takeTurn } = await import('../src/store.mjs')
  const folder = mkdtempSync(join(tmpdir(), 'job-hunt-'))
  const files = { path: join(folder, 'run.lock'), turn: join(folder, 'turn') }
  const store = new URL('../src/store.mjs', import.meta.url).href
  const long = spawn(process.execPath, ['--input-type=module', '-e', `import {lock,giveWay,sleep} from '${store}';const f=${JSON.stringify(files)};lock(f.path);console.log('started');while(!(await giveWay(()=>console.log('saved'),f)))await sleep(50);console.log('again')`])
  let said = ''
  long.stdout.on('data', (part) => (said += part))
  const ended = new Promise((done) => long.on('close', done))
  while (!said.includes('started')) await new Promise((done) => setTimeout(done, 20))
  const unlock = await takeTurn(() => {}, { ...files, waitMs: 10000 })
  assert.match(said, /saved/)
  assert.equal(readFileSync(files.path, 'utf8'), String(process.pid))
  assert.equal(existsSync(files.turn), false)
  await new Promise((done) => setTimeout(done, 800))
  assert.doesNotMatch(said, /again/)
  unlock()
  await ended
  assert.match(said, /again/)
})

test('a form with room for one school gets the latest finished degree', () => {
  const who = { education: [
    { school: 'New University', degree: 'Master', field: 'Business', to: 2999 },
    { school: 'State University, Example', names: ['Example University - SU'], degree: 'Master', field: 'Computer Science', to: 2020 },
    { school: 'Old College', degree: 'Bachelor', field: 'Physics', to: 2015 },
  ] }
  assert.equal(pick(['Example College', 'Example University - SU'], known('School*', who)), 'Example University - SU')
  assert.equal(pick(["Bachelor's Degree", "Master's Degree"], known('Degree*', who)), "Master's Degree")
  assert.equal(pick(['Business', 'Computer Science', 'Physics'], known('Discipline*', who)), 'Computer Science')
  assert.equal(known('School*', {}), null)
  assert.equal(pick(['Indeed', 'Company Website'], known('How did you initially hear about this job? *', { heard_from: ['Company website'] })), 'Company Website')
})

test('someone fine with any workplace is not asked about it', () => {
  const who = { any_workplace: true, willing_to_relocate: true }
  for (const question of ['Can you work a hybrid schedule consisting of 3 days per week in Alpharetta, GA ? *', 'Are you able to work onsite 5 days a week?', 'Are you comfortable working from our New York office?', 'Are you willing to commute to the office in Austin?', 'Are you open to working remotely?*']) {
    assert.deepEqual(known(question, who), { yes: true }, question)
    assert.equal(known(question, {}), null, question)
  }
  for (const question of ['Do you currently live in Seattle?', 'Are you able to work onsite without visa sponsorship?', 'Would you require relocation assistance?', 'Are you able to relocate at your own expense?', 'Do you prefer working remotely?', 'Are you able to work night shifts on-site?', 'Do you have experience working in a hybrid team?']) assert.equal(known(question, who)?.yes, undefined, question)
})

test('a sentence in front of the office question does not hide it', () => {
  const who = { any_workplace: true, willing_to_relocate: true }
  assert.deepEqual(known('Acme is an in-office company. Are you comfortable working from our office 5 days per week?', who), { yes: true })
  for (const question of ['We are an in-office company. Are you comfortable with a fast pace?', 'This job requires a clearance. Are you able to work from our office?', 'Our team is in London, UK. Are you able to work from the office?']) assert.equal(known(question, who), null, question)
})

test('someone who will work anywhere is not asked which office', () => {
  const who = { any_workplace: true, willing_to_relocate: true, city: 'Sunnyvale', state_name: 'California' }
  const question = 'Which office(s) are you applying to? Please select all that apply.'
  const places = ['New York City', 'San Francisco']
  assert.deepEqual(offices(question, places, true, who), places)
  assert.deepEqual(offices(question, [...places, 'London'], true, who), places, 'only places in the US')
  assert.deepEqual(offices('Which office would you like to work from?', places, false, who, { location: 'San Francisco, CA' }), ['San Francisco'])
  assert.deepEqual(offices('What is your preferred location?', places, false, who, {}), ['New York City'])
  assert.equal(offices(question, places, true, { ...who, willing_to_relocate: false }), null)
  assert.equal(offices(question, [...places, 'None of these'], true, who), null)
  assert.equal(offices('Which office do you currently work from?', places, false, who), null)
  assert.equal(offices('Which location is closest to where you live and prefer?', places, false, who), null)
})

test('paying for the move yourself is answered only when you said so', () => {
  const who = { any_workplace: true, willing_to_relocate: true, relocate_own_expense: true }
  assert.deepEqual(known('Are you able to relocate at your own expense?', who), { yes: true })
  assert.deepEqual(known('Are you willing to relocate without relocation assistance?', who), { yes: true })
  assert.deepEqual(known('Would you require relocation assistance?', who), { yes: false })
  assert.equal(known('Are you able to relocate at your own expense?', { willing_to_relocate: true }), null)
})

test('"any employer" is answered only from its own setting', () => {
  const who = (any_employer) => ({ work: { country: 'United States', authorized: true, needs_sponsorship: true, any_employer } })
  const question = 'Are you authorized to work lawfully in the United States for any employer?*'
  assert.equal(known(question, who()), null)
  assert.deepEqual(known(question, who(true)), { yes: true })
  assert.deepEqual(known(question, who(false)), { yes: false })
  assert.deepEqual(known('Are you authorized to work for any employer in the US without sponsorship?', who(true)), { yes: false })
})

test('a sentence in front of the sponsorship question does not hide it', () => {
  const work = { country: 'United States', authorized: true, needs_sponsorship: true }
  const question = 'Acme may agree to sponsor individuals to obtain work authorization (such as H-1B, TN or O-1 visa status). Will you now or in the future require sponsorship from Acme to maintain your work authorization in the U.S.?'
  assert.deepEqual(known(question, { work }), { yes: true })
  assert.deepEqual(known(question, { work: { ...work, needs_sponsorship: false } }), { yes: false })
  assert.equal(known('Are you a citizen? We may sponsor. Will you now need sponsorship?', { work }), null)
})

test('a company named like a skill does not count as that skill', () => {
  const job = { title: 'Software Engineer', location: 'Remote', description: 'Lambda builds things. You know Node.js.' }
  const asked = (company) => { const { matched, missing } = judge({ ...job, company }, profile, resumeText); return [...matched, ...missing] }
  assert.equal(asked('Lambda').includes('Lambda'), false)
  assert.equal(asked('Acme').includes('Lambda'), true)
})

test('friends or relatives at the company', () => {
  const question = 'Do you have any friends or relatives currently employed at Acme?*'
  assert.deepEqual(known(question, { family: { coworkers: 'no' } }), { yes: false })
  assert.equal(known(question, {}), null)
  assert.equal(known('Have you or a relative worked for Acme?', { family: { coworkers: 'no' } }), null)
})

test('years of a skill you lack rule a job out, unless another language is enough', async () => {
  const { yearsLacking } = await import('../src/match.mjs')
  assert.equal(yearsLacking('5 years of experience with software development using C++.', ['C++']), 'C++')
  assert.equal(yearsLacking('5 years of experience in one or more languages (Python, Go, C++, or Java).', ['C++']), null)
  assert.equal(yearsLacking('5 years of experience with Python.\nC++ is a plus.', ['C++']), null)
  assert.equal(yearsLacking('5 years using C++.'), null)
})

test('a longer request for your own link is answered too', () => {
  const profile = { name: 'Alex Example', linkedin: 'linkedin.com/in/alex', github: 'github.com/alex' }
  const answer = (question, more) => known(question, { ...profile, ...more })?.text ?? null
  assert.equal(answer('Add the link to your LinkedIn account.*'), 'https://www.linkedin.com/in/alex')
  assert.equal(answer('Please provide a link to your LinkedIn profile page'), 'https://www.linkedin.com/in/alex')
  assert.equal(answer('Add the link to your portfolio (GitHub, etc.) *'), 'https://github.com/alex')
  assert.equal(answer('Add the link to your portfolio (GitHub, etc.) *', { website: 'https://alex.example' }), 'https://alex.example')
  assert.equal(answer('Add the link to your portfolio (GitHub, etc.) *', { github: '' }), null)
  assert.equal(answer('Please share a link to your LinkedIn and your GitHub'), null)
  assert.equal(answer('Please share a link to a video of your best work on LinkedIn'), null)
  assert.equal(answer('Please add the link to your personal design portfolio'), null)
})
