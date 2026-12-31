import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const HOME = process.env.JOB_HUNT_HOME ? resolve(process.env.JOB_HUNT_HOME) : ROOT
export const at = (...parts) => join(HOME, ...parts)

export function readJson(path, fallback) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback
}

// Write to a temporary file first, so a crash cannot leave a half-written history.
export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

export function readYaml(path) {
  if (!existsSync(path)) throw new Error(`Missing ${path}. Run "npm start init" first.`)
  return parse(readFileSync(path, 'utf8')) ?? {}
}

export class Jobs {
  constructor(path = at('data', 'jobs.json')) {
    this.path = path
    this.all = readJson(path, {})
  }
  list(...statuses) {
    return Object.values(this.all).filter((job) => !statuses.length || statuses.includes(job.status))
  }
  add(job) {
    if (this.all[job.id]) return false
    this.all[job.id] = { status: 'new', foundAt: new Date().toISOString(), ...job }
    return true
  }
  set(id, patch) {
    Object.assign(this.all[id], patch, { updatedAt: new Date().toISOString() })
    this.save()
    return this.all[id]
  }
  save() {
    writeJson(this.path, this.all)
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

// Only one job-hunt may work at a time. Two at once could apply twice.
export function lock(path = at('data', 'run.lock')) {
  mkdirSync(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const file = openSync(path, 'wx')
      writeFileSync(file, String(process.pid))
      closeSync(file)
      return () => rmSync(path, { force: true })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const pid = Number(readFileSync(path, 'utf8'))
      if (pid && alive(pid)) throw new Error(`job-hunt is already running (process ${pid}).`)
      rmSync(path, { force: true })
    }
  }
  throw new Error('Could not start: another job-hunt is starting.')
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
