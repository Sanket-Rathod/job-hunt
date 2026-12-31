import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { at, HOME, readYaml, ROOT } from './store.mjs'

const LABEL = 'com.job-hunt.daily'
const SLOW = 'com.job-hunt.workday'
const fileOf = (label) => join(homedir(), 'Library', 'LaunchAgents', `${label}.plist`)
const FILE = fileOf(LABEL)
const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function plist(times, { node = process.execPath, args = ['daily'], label = LABEL, log = at('data', 'daily.log'), every = 0 } = {}) {
  const list = [node, join(ROOT, 'bin', 'job-hunt.mjs'), ...args].map((part) => `<string>${xml(part)}</string>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${list}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH ?? '')}</string><key>JOB_HUNT_HOME</key><string>${xml(HOME)}</string></dict>
${every ? `<key>StartInterval</key><integer>${every}</integer>` : `<key>StartCalendarInterval</key><array>${times.map(([hour, minute]) => `<dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>`).join('')}</array>`}
<key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`
}

const launchctl = (...args) => execFileSync('launchctl', args, { stdio: 'pipe' })

export const readTimes = (list) => list.flatMap((item) => String(item).split(/[\s,]+/)).filter(Boolean).map((item) => {
  const match = item.match(/^([01]?\d|2[0-3]):([0-5]\d)$/)
  if (!match) throw new Error(`"${item}" is not a time. Use a 24-hour time such as 8:00 or 17:30.`)
  return [Number(match[1]), Number(match[2])]
})

/** The times that are set now, such as ["08:00", "17:00"]. */
export function currentTimes() {
  if (process.platform !== 'darwin' || !existsSync(FILE)) return []
  return [...readFileSync(FILE, 'utf8').matchAll(/<key>Hour<\/key><integer>(\d+)<\/integer><key>Minute<\/key><integer>(\d+)/g)].map((match) => `${match[1].padStart(2, '0')}:${match[2].padStart(2, '0')}`)
}

export function schedule(list, say = console.log) {
  const off = list[0] === 'off'
  const times = off ? [] : readTimes(list)
  if (process.platform !== 'darwin') {
    if (!times.length) return say('Give the times, such as: npm start schedule 8:00 17:00')
    return say(`Add these lines with "crontab -e":\n${times.map(([hour, minute]) => `${minute} ${hour} * * * cd "${ROOT}" && "${process.execPath}" bin/job-hunt.mjs daily >> data/daily.log 2>&1`).join('\n')}`)
  }
  if (!off && !times.length) return say(currentTimes().length ? `Runs every day at ${currentTimes().join(', ')}.` : 'Automatic runs are off.')
  remove(LABEL)
  remove(SLOW)
  if (off) return say('Automatic runs are off.')
  install(LABEL, plist(times))
  const minutes = Number(readYaml(at('private', 'profile.yml')).limits?.workday_minutes) || 0
  if (minutes > 0) install(SLOW, plist([], { args: ['workday'], label: SLOW, log: at('data', 'workday.log'), every: Math.max(60, Math.round(minutes * 60)) }))
  say(`Runs every day at ${currentTimes().join(', ')}. If the Mac is asleep, it runs after waking.${minutes > 0 ? ` Reads one Workday company every ${minutes} minutes.` : ''}`)
}

const domain = () => `gui/${process.getuid()}`

function remove(label) {
  try {
    launchctl('bootout', `${domain()}/${label}`)
  } catch {} // It was not running.
  rmSync(fileOf(label), { force: true })
}

function install(label, text) {
  mkdirSync(dirname(fileOf(label)), { recursive: true })
  mkdirSync(at('data'), { recursive: true })
  writeFileSync(fileOf(label), text)
  for (let attempt = 0; ; attempt++) {
    try {
      launchctl('bootstrap', domain(), fileOf(label))
      return
    } catch (error) {
      // macOS can need a moment to finish removing the old one.
      if (attempt === 5) throw error
      execFileSync('sleep', ['0.5'])
    }
  }
}

/** A clickable icon, so nobody has to use the terminal. */
export function installApp() {
  if (process.platform !== 'darwin') return console.log('The icon is for Macs. Elsewhere, run "npm start" to open the page.')
  const target = join(homedir(), 'Desktop', 'Job Hunt.app')
  const quote = (text) => `'${text.replace(/'/g, `'\\''`)}'`
  const command = `cd ${quote(ROOT)} && PATH=${quote(process.env.PATH ?? '')} JOB_HUNT_HOME=${quote(HOME)} ${quote(process.execPath)} bin/job-hunt.mjs page >> ${quote(at('data', 'app.log'))} 2>&1 &`
  mkdirSync(at('data'), { recursive: true })
  execFileSync('osacompile', ['-o', target, '-e', `do shell script ${JSON.stringify(command)}`])
  console.log(`Created "${target}". Double-click it to open Job Hunt.`)
}

export function notify(message) {
  console.log(message)
  if (process.platform !== 'darwin') return
  try {
    execFileSync('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "job-hunt"', '-e', 'end run', message], { stdio: 'ignore' })
  } catch {} // A missing notification must not fail the run.
}
