import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { at, HOME, ROOT } from './store.mjs'

const LABEL = 'com.job-hunt.daily'
const FILE = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)
const xml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function plist(hour, minute, { node = process.execPath, args = ['daily'], label = LABEL, log = at('data', 'daily.log') } = {}) {
  const list = [node, join(ROOT, 'bin', 'job-hunt.mjs'), ...args].map((part) => `<string>${xml(part)}</string>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${list}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH ?? '')}</string><key>JOB_HUNT_HOME</key><string>${xml(HOME)}</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
<key>StandardOutPath</key><string>${xml(log)}</string><key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`
}

const launchctl = (...args) => execFileSync('launchctl', args, { stdio: 'pipe' })

export function schedule(when) {
  const time = when?.match(/^([01]?\d|2[0-3]):([0-5]\d)$/)
  if (process.platform !== 'darwin') {
    if (!time) throw new Error('Give a time, such as: npm start schedule 10:00')
    return console.log(`Add this line with "crontab -e":\n${Number(time[2])} ${Number(time[1])} * * * cd "${ROOT}" && "${process.execPath}" bin/job-hunt.mjs daily >> data/daily.log 2>&1`)
  }
  const domain = `gui/${process.getuid()}`
  if (when === 'off' || time) {
    try {
      launchctl('bootout', `${domain}/${LABEL}`)
    } catch {} // It was not running.
  }
  if (when === 'off') {
    rmSync(FILE, { force: true })
    return console.log('The daily run is off.')
  }
  if (!time) return console.log(existsSync(FILE) ? 'The daily run is on. Stop it with: npm start schedule off' : 'The daily run is off. Start it with: npm start schedule 10:00')
  mkdirSync(dirname(FILE), { recursive: true })
  mkdirSync(at('data'), { recursive: true })
  writeFileSync(FILE, plist(Number(time[1]), Number(time[2])))
  launchctl('bootstrap', domain, FILE)
  console.log(`Every day at ${when}, job-hunt will scan and apply. If the Mac is asleep, it runs after waking.\nResults: data/daily.log\nStop it with: npm start schedule off`)
}

export function notify(message) {
  console.log(message)
  if (process.platform !== 'darwin') return
  try {
    execFileSync('osascript', ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "job-hunt"', '-e', 'end run', message], { stdio: 'ignore' })
  } catch {} // A missing notification must not fail the run.
}
