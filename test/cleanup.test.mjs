import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const home = mkdtempSync(join(tmpdir(), 'job-hunt-cleanup-'))
process.env.JOB_HUNT_HOME = home
const { KEEP } = await import('../src/cleanup.mjs')
const { cleanup, jobFolder, recordFolder } = await import('../src/cli.mjs')

const put = (path, text = 'x') => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); return path }
const ago = (days) => new Date(Date.now() - days * 86400000).toISOString()
const job = (id, days, extra = {}) => ({ id, ats: 'x', company: id, title: 'Engineer', status: 'applied', submittedAt: ago(days), ...extra })

test('cleanup removes only what is old, and keeps history, answers, sign-ins and your own files', async () => {
  const all = [job('fresh', 10, { note: 'Declined Dec 1.' }), job('waiting', 60), job('declined', 31, { note: 'Declined Dec 1.' }), job('ancient', 181), job('mine', 200), job('undated', 0, { submittedAt: undefined }), job('unsure', 90, { status: 'unconfirmed' })]
  put(join(home, 'data', 'jobs.json'), JSON.stringify(Object.fromEntries(all.map((one) => [one.id, one]))))
  for (const one of all) {
    put(join(jobFolder(one, 'Applied'), 'A_Resume.pdf'))
    put(join(recordFolder(one), 'last-page.png'))
    put(join(recordFolder(one), 'application.json'))
  }
  put(join(jobFolder(all[4], 'Applied'), 'interview notes.txt'))
  for (const name of ['2025Q4', '2026Q1', '2026Q2', '2026Q3', '2026Q4']) put(join(home, 'data', 'lca', `${name}.xlsx`))
  const history = readFileSync(join(home, 'data', 'jobs.json'), 'utf8')
  const resumes = () => all.filter((one) => existsSync(join(jobFolder(one, 'Applied'), 'A_Resume.pdf'))).map((one) => one.id)

  assert.ok((await cleanup({ preview: true, say: () => {} })).length)
  assert.equal(resumes().length, all.length)

  await cleanup({ say: () => {} })
  assert.deepEqual(resumes(), ['fresh', 'waiting', 'mine', 'undated', 'unsure'])
  assert.deepEqual(all.filter((one) => existsSync(join(recordFolder(one), 'last-page.png'))).map((one) => one.id), ['fresh', 'undated', 'unsure'])
  assert.ok(all.every((one) => existsSync(join(recordFolder(one), 'application.json'))))
  assert.equal(readFileSync(join(home, 'data', 'jobs.json'), 'utf8'), history)
  assert.ok(!existsSync(join(home, 'data', 'lca', '2025Q4.xlsx')) && existsSync(join(home, 'data', 'lca', '2026Q1.xlsx')))
})

test('the browser cache goes only when it is large and Chrome is closed', async () => {
  const browser = join(home, 'private', 'browser')
  const cache = put(join(browser, 'Default', 'Code Cache', 'big'), 'x'.repeat(2000))
  const cookies = put(join(browser, 'Default', 'Cookies'))
  await cleanup({ say: () => {} })
  assert.ok(existsSync(cache))
  const limit = KEEP.cacheMb
  KEEP.cacheMb = 0.001
  symlinkSync('someone-123', join(browser, 'SingletonLock'))
  await cleanup({ say: () => {} })
  assert.ok(existsSync(cache))
  rmSync(join(browser, 'SingletonLock'))
  await cleanup({ say: () => {} })
  assert.ok(!existsSync(cache) && existsSync(cookies))
  KEEP.cacheMb = limit
})
