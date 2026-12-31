import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { at, readJson, writeJson } from './store.mjs'

const SERVICE = 'Job Hunt'
const FILE = () => at('data', 'login.json')
const ACCOUNTS = () => at('data', 'accounts.json')

/** The password lives in the Mac's Keychain. It is sent through stdin, so it never shows in the list of running programs. */
export const keychain = {
  save(email, password) {
    if (process.platform !== 'darwin') throw new Error('Saving a password needs a Mac.')
    const quoted = `"${email.replace(/["\\]/g, '\\$&')}"`
    execFileSync('/usr/bin/security', ['-i'], { input: `add-generic-password -U -s "${SERVICE}" -a ${quoted} -X ${Buffer.from(password).toString('hex')}\n`, stdio: ['pipe', 'ignore', 'pipe'] })
    if (keychain.read(email) !== password) throw new Error('The Keychain did not save the password.')
  },
  read: (email) => execFileSync('/usr/bin/security', ['find-generic-password', '-s', SERVICE, '-a', email, '-w'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\n$/, ''),
  remove: (email) => execFileSync('/usr/bin/security', ['delete-generic-password', '-s', SERVICE, '-a', email], { stdio: 'ignore' }),
}

export const hasLogin = () => existsSync(FILE())

export function saveLogin(email, password) {
  if (typeof password !== 'string' || !/^[\x21-\x7e]{10,64}$/.test(password) || ![/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].every((rule) => rule.test(password))) throw new Error('Use 10 or more characters without spaces, with a capital letter, a small letter, a number and a symbol.')
  keychain.save(email, password)
  writeJson(FILE(), { email })
  // A new password deserves a new try where the old one was refused.
  writeJson(ACCOUNTS(), Object.fromEntries(Object.entries(readJson(ACCOUNTS(), {})).filter(([, state]) => state !== 'wrong')))
}

export function forgetLogin() {
  const { email } = readJson(FILE(), {})
  if (email) try { keychain.remove(email) } catch { /* already gone */ }
  rmSync(FILE(), { force: true })
}

/** Only Workday's own sites, over a secure connection. */
export function isWorkday(address) {
  const { protocol, hostname } = new URL(address)
  return protocol === 'https:' && /\.(myworkdayjobs|myworkdaysite)\.com$/.test(hostname)
}

/** Every company on Workday keeps its own accounts. */
export function accountKey(address) {
  const { hostname, pathname } = new URL(address)
  return /myworkdaysite\.com$/.test(hostname) ? `${hostname}/${pathname.match(/recruiting\/([^/]+)/)?.[1] ?? ''}` : hostname
}

export function openLogin() {
  const { email } = readJson(FILE(), {})
  if (!email) return null
  let password
  try { password = keychain.read(email) } catch { return null }
  if (!password) return null
  return {
    email, password, trusted: isWorkday,
    state: (address) => readJson(ACCOUNTS(), {})[accountKey(address)],
    remember: (address, state) => writeJson(ACCOUNTS(), { ...readJson(ACCOUNTS(), {}), [accountKey(address)]: state }),
  }
}
