// Stands in for the app on the public demo page. Everything here is made up, and nothing is sent.
const job = (id, company, title, location, salary, extra = {}) => ({ id, company, title, location, salary, url: 'https://github.com/Sanket-Rathod/job-hunt', folder: false, ...extra })
const demo = {
  busy: null, lines: [], prompt: null, times: ['08:00', '12:30', '17:00'],
  waiting: [
    job('1', 'Northwind Lending', 'Senior Software Engineer', 'Austin, TX', '$165K - $195K', { wage: { level: 4, levelFour: 167149, county: 'TRAVIS, TX' }, sponsor: { filings: 14, fresh: 6 } }),
    job('2', 'Pebble Health', 'Backend Engineer, Payments', 'Remote, United States', '$150K - $180K', { sponsor: { filings: 9, fresh: 3 } }),
    job('3', 'Juniper Freight', 'Full Stack Engineer', 'Tampa, FL', '$140K - $160K', { signin: true, sponsor: { filings: 22, fresh: 8 } }),
  ],
  questions: [{ key: 'q1', question: 'Are you willing to work in the office three days a week?', options: ['Yes', 'No'], companies: ['Harbor Robotics', 'Tidewater Labs'] }],
  help: [job('4', 'Harbor Robotics', 'Senior Backend Engineer', 'Dallas, TX', '$170K - $200K', { status: 'needs-code' })],
  applied: [job('5', 'Lumen Grocers', 'Senior Software Engineer', 'Plano, TX', '$160K - $185K', { submittedAt: new Date(Date.now() - 864e5).toISOString() })],
}
let points = '## Example Company\n- Cut report time from **2 hours** to **5 minutes** with a new data pipeline'
const send = (work) => {
  demo.waiting = demo.waiting.filter((row) => row !== work)
  demo.applied.unshift({ ...work, signin: false, submittedAt: new Date().toISOString() })
}
const actions = {
  search: () => { demo.lines = ['Demo: the real app reads company job boards here.', '0 new matching jobs.'] },
  apply: ({ id }) => {
    const rows = id ? [...demo.waiting, ...demo.help].filter((row) => row.id === id) : demo.waiting.filter((row) => !row.signin)
    demo.help = demo.help.filter((row) => !rows.includes(row))
    rows.forEach(send)
    demo.lines = rows.map((row) => `Demo: ${row.company} moved to Applied. Nothing was sent.`)
  },
  skip: ({ id }) => { for (const list of ['waiting', 'help']) demo[list] = demo[list].filter((row) => row.id !== id) },
  answer: ({ key }) => { demo.questions = demo.questions.filter((row) => row.key !== key) },
  points: ({ text }) => { points = text },
  schedule: ({ times }) => { demo.times = times.split(/[\s,]+/).filter(Boolean) },
}
window.fetch = async (path, { body } = {}) => {
  const name = String(path).replace('/api/', '')
  if (name === 'state') return Response.json(structuredClone(demo))
  if (name === 'points' && !body) return Response.json({ text: points })
  if (name === 'details' && !body) return Response.json({ address: '1 Example Street', postal_code: '00000', email: 'alex@example.com', phone: '555 010 0000', heard_from: 'Careers page, Company website, LinkedIn' })
  actions[name]?.(JSON.parse(body))
  return Response.json({ ok: true })
}
