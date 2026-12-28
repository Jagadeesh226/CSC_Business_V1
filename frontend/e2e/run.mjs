#!/usr/bin/env node
// Browser end-to-end test runner (Phase 6.7 step 7.3). Run: npm run e2e
// See e2e/README.md. Linux and macOS only.
//
// Starts a throwaway copy of the whole system (backend, worker, Vite) against
// the TEST database only, seeds it through the real API, runs Playwright, then
// stops everything and empties the test database again.
//
// Only touches: Postgres csc_crm_e2e on port 5433, Redis db 14, ports 8010
// and 5180, and a temporary folder. Secrets (admin password, document key)
// are made fresh per run and live only in this process's environment.
//
// Clean-up is one shared promise (`cleanup()`): the normal end, a failure, a
// signal or an uncaught error all wait for it, and the process exits only
// after it finished.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'win32') {
  console.error('[e2e] This runner supports Linux and macOS only.')
  process.exit(1)
}

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BACKEND = path.resolve(FRONTEND, '..', 'backend')

const TEST_DB_URL = 'postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_e2e'
const TEST_REDIS_URL = 'redis://localhost:6379/14'
const API_PORT = 8010
const WEB_PORT = 5180
const API = `http://127.0.0.1:${API_PORT}`
const WEB = `http://127.0.0.1:${WEB_PORT}`

const ADMIN_EMAIL = 'e2e.admin@example.com'
const EMPLOYEE_EMAIL = 'e2e.employee@example.com'
const secret = () => `Pw-${randomBytes(12).toString('hex')}`
const ADMIN_PASSWORD = secret()
const EMPLOYEE_TEMP_PASSWORD = secret()
const EMPLOYEE_PASSWORD = secret()

const log = (msg) => console.log(`[e2e] ${msg}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- processes ----
/** Everything started and still to be stopped: { name, child, exited, tail }. */
const procs = new Set()
let interrupted = false
let dbWasChecked = false
let storageDir = null
let earlyExitReject = () => {}
const earlyExit = new Promise((_, reject) => (earlyExitReject = reject))
earlyExit.catch(() => {}) // only looked at while waiting for start-up

/** Starts a process in its own process group, so a terminal Ctrl-C reaches only us. */
function launch(name, command, args, { cwd, env, pipe = false, capture = false, track = true }) {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', pipe || capture ? 'pipe' : 'inherit', pipe ? 'pipe' : 'inherit'] })
  const proc = { name, child, tail: [], stdout: '', exited: false, code: null }
  proc.done = new Promise((resolve) => {
    child.on('error', (e) => {
      log(`${name} failed to start: ${e.message}`)
      proc.exited = true
      proc.code = 127
      resolve()
    })
    child.on('exit', (code, signal) => {
      proc.exited = true
      proc.code = code ?? (signal ? 128 : 1)
      resolve()
    })
  })
  if (pipe) {
    for (const [stream, out] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      stream.on('data', (chunk) => {
        const text = chunk.toString()
        out.write(text)
        proc.tail.push(...text.split('\n').filter(Boolean))
        proc.tail = proc.tail.slice(-15)
      })
    }
  }
  if (track) procs.add(proc)
  return proc
}

/** Runs a command to the end. Resolves with its exit code and (when asked) its output. */
async function exec(name, command, args, { cwd, env, capture = false, track = true }) {
  const proc = launch(name, command, args, { cwd, env, track, capture })
  if (capture) proc.child.stdout.on('data', (c) => (proc.stdout += c))
  await proc.done
  procs.delete(proc)
  return proc
}

function signalGroup(proc, signal) {
  if (proc.exited) return
  try {
    process.kill(-proc.child.pid, signal)
  } catch {
    /* already gone */
  }
}

async function stopTracked() {
  for (const p of procs) signalGroup(p, 'SIGTERM')
  const all = Promise.all([...procs].map((p) => p.done))
  const outcome = await Promise.race([all.then(() => 'done'), sleep(8000).then(() => 'timeout')])
  if (outcome === 'timeout') {
    for (const p of procs) signalGroup(p, 'SIGKILL')
    await Promise.race([all, sleep(2000)])
  }
  procs.clear()
}

// ---- environment ----
const PASS_THROUGH = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'TERM', 'COLORTERM', 'FORCE_COLOR', 'NO_COLOR']
/** A small, explicit environment: nothing from the developer's shell leaks into the run. */
function cleanEnv(extra = {}) {
  const env = {}
  for (const key of PASS_THROUGH) if (process.env[key] !== undefined) env[key] = process.env[key]
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('UV_') && key !== 'UV_ENV_FILE') env[key] = process.env[key]
  }
  return { ...env, ...extra }
}

const dbEnv = () => cleanEnv({ DATABASE_URL: TEST_DB_URL, REDIS_URL: TEST_REDIS_URL })
const uvArgs = (...rest) => ['run', '--no-env-file', ...rest]

// Python run against the browser test's own database (not the backend tests'
// csc_crm_test). The name is checked so it can never touch another database,
// whatever DATABASE_URL says.
const GUARD = `
import os
from sqlalchemy import create_engine, text
url = os.environ["DATABASE_URL"]
assert url.rsplit("/", 1)[-1] == "csc_crm_e2e", "refusing: not the browser test database csc_crm_e2e"
engine = create_engine(url)
`
const COUNT_USERS = `${GUARD}
from sqlalchemy.exc import OperationalError
try:
    with engine.connect() as c:
        if c.execute(text("select to_regclass('public.users')")).scalar() is None:
            print(0)
        else:
            print(c.execute(text("select count(*) from users")).scalar())
except OperationalError as e:
    if "does not exist" in str(e):
        print("MISSING_DATABASE")
    else:
        raise
`
const CREATE_DB_COMMAND =
  'docker compose exec -T postgres sh -c \'psql -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE csc_crm_e2e OWNER csc_test;"\''
const EMPTY_DB = `${GUARD}
with engine.begin() as c:
    names = [r[0] for r in c.execute(text(
        "select tablename from pg_tables where schemaname='public' and tablename <> 'alembic_version'"))]
    if names:
        c.execute(text("TRUNCATE " + ", ".join('"%s"' % n for n in names) + " RESTART IDENTITY CASCADE"))
print("emptied", len(names), "tables")
`
// Redis database 14 only, and only the application's own keys.
const EMPTY_REDIS = `
import os
import redis
url = os.environ["REDIS_URL"]
assert url.endswith("/14"), "refusing: not Redis database 14"
r = redis.Redis.from_url(url)
keys = list(r.scan_iter("csc:*"))
if keys:
    r.delete(*keys)
print("deleted", len(keys), "redis keys")
`

const python = (code) => exec('python', 'uv', uvArgs('python', '-c', code), { cwd: BACKEND, env: dbEnv(), track: false })

// ---- clean-up: one promise, awaited by every path ----
let cleaning = null
const cleanup = () => (cleaning ??= doCleanup())

async function doCleanup() {
  let ok = true
  await stopTracked()
  if (dbWasChecked) {
    const db = await python(EMPTY_DB)
    if (db.code !== 0) {
      ok = false
      console.error('[e2e] !!! COULD NOT EMPTY THE TEST DATABASE. Empty it by hand before the next run.')
    }
    const redis = await exec('redis', 'uv', uvArgs('python', '-c', EMPTY_REDIS), { cwd: BACKEND, env: dbEnv(), track: false })
    if (redis.code !== 0) {
      ok = false
      console.error('[e2e] !!! COULD NOT CLEAN REDIS DATABASE 14 (csc:* keys).')
    }
  }
  if (storageDir) {
    try {
      rmSync(storageDir, { recursive: true, force: true })
    } catch (e) {
      ok = false
      console.error(`[e2e] !!! could not remove ${storageDir}: ${e.message}`)
    }
  }
  return ok
}

async function finish(code) {
  const ok = await cleanup()
  let exitCode = interrupted ? 130 : code
  if (!ok && exitCode === 0) exitCode = 1
  log(exitCode === 0 ? 'passed' : 'FAILED')
  process.exit(exitCode)
}

function onSignal(name) {
  if (interrupted) {
    log(`${name} again: still cleaning up, please wait.`)
    return
  }
  interrupted = true
  log(`${name} received: stopping and cleaning up...`)
  void finish(130)
}
process.on('SIGINT', () => onSignal('SIGINT'))
process.on('SIGTERM', () => onSignal('SIGTERM'))
process.on('SIGHUP', () => onSignal('SIGHUP'))
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (e) => {
    console.error(`[e2e] ${event}:`, e)
    void finish(1)
  })
}

// ---- helpers ----
async function portFree(port, host) {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', (e) => (e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT' ? resolve() : reject(new Error(`Port ${port} is already in use (${host}). Stop whatever uses it and retry.`))))
    probe.listen(port, host, () => probe.close(() => resolve()))
  })
}

async function waitFor(url, what, ms = 90_000) {
  const end = Date.now() + ms
  const poll = async () => {
    while (Date.now() < end) {
      if (interrupted) throw new Error('Interrupted.')
      try {
        if ((await fetch(url)).ok) return
      } catch {
        /* not up yet */
      }
      await sleep(300)
    }
    throw new Error(`${what} did not become ready within ${ms / 1000}s.`)
  }
  // A server that exits while we wait fails the run at once.
  await Promise.race([poll(), earlyExit])
}

function watchStartup(proc) {
  void proc.done.then(() => {
    if (procs.has(proc) && !interrupted && !cleaning) {
      earlyExitReject(new Error(`${proc.name} stopped during start-up (exit code ${proc.code}). Last output:\n  ${proc.tail.join('\n  ')}`))
    }
  })
}

// ---- seeding through the API ----
class Session {
  cookies = new Map()
  csrf = ''

  async request(method, url, body) {
    const headers = { 'Content-Type': 'application/json' }
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    if (this.csrf) headers['X-CSRF-Token'] = this.csrf
    const res = await fetch(`${API}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const i = pair.indexOf('=')
      this.cookies.set(pair.slice(0, i), pair.slice(i + 1))
    }
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${text.slice(0, 300)}`)
    return text ? JSON.parse(text) : null
  }

  async login(email, password) {
    const data = await this.request('POST', '/api/v1/auth/login', { email, password })
    this.csrf = data.csrf_token
    return data
  }
}

async function seed() {
  const admin = new Session()
  await admin.login(ADMIN_EMAIL, ADMIN_PASSWORD)
  await admin.request('POST', '/api/v1/users', {
    name: 'E2E Employee',
    email: EMPLOYEE_EMAIL,
    role: 'employee',
    temporary_password: EMPLOYEE_TEMP_PASSWORD,
  })
  // The employee changes the temporary password, so the UI sign-in lands on the app.
  const employee = new Session()
  await employee.login(EMPLOYEE_EMAIL, EMPLOYEE_TEMP_PASSWORD)
  await employee.request('POST', '/api/v1/auth/change-password', {
    current_password: EMPLOYEE_TEMP_PASSWORD,
    new_password: EMPLOYEE_PASSWORD,
  })

  const category = await admin.request('POST', '/api/v1/service-categories', { name: 'Identity', code: 'IDENTITY' })
  const aadhaar = await admin.request('POST', '/api/v1/document-types', {
    code: 'AADHAAR',
    name: 'Aadhaar card',
    sensitivity: 'sensitive',
    ocr_fields: [
      { key: 'name', label: 'Name' },
      { key: 'aadhaar_number', label: 'Aadhaar number', sensitive: true },
      { key: 'address', label: 'Address' },
    ],
  })
  const service = await admin.request('POST', '/api/v1/services', {
    category_id: category.id,
    name: 'E2E PAN Card',
    code: 'E2EPAN',
    fee_type: 'fixed',
    default_service_fee: '107.00',
  })
  await admin.request('POST', `/api/v1/services/${service.id}/document-requirements`, {
    document_type_id: aadhaar.id,
  })
  const bills = await admin.request('POST', '/api/v1/service-categories', { name: 'Bills', code: 'BILLS' })
  for (const [name, code] of [['Electricity Bill', 'BILLS_ELECTRICITY'], ['Water Bill', 'BILLS_WATER']]) {
    await admin.request('POST', '/api/v1/services', { category_id: bills.id, name, code, fee_type: 'variable' })
  }
  await admin.request('POST', '/api/v1/services', {
    category_id: category.id,
    name: 'E2E Tenant Form',
    code: 'E2ETENANT',
    fee_type: 'fixed',
    default_service_fee: '150.00',
    types: [
      { name: 'Individual', note: 'One person' },
      { name: 'Family', note: 'One family', per_person: true },
      { name: 'Company', note: 'Commercial spaces', per_person: true, options: ['Commercial Use', 'Guesthouse'] },
    ],
  })
}

const checkNotInterrupted = () => {
  if (interrupted) throw new Error('Interrupted.')
}

async function main() {
  for (const port of [API_PORT, WEB_PORT]) {
    for (const host of ['127.0.0.1', '::1', 'localhost']) await portFree(port, host)
  }

  const require = createRequire(path.join(FRONTEND, 'package.json'))
  const chromium = require('@playwright/test').chromium
  if (!existsSync(chromium.executablePath())) {
    throw new Error('Chromium for Playwright is not installed. Run: npx playwright install chromium (on Linux: npx playwright install --with-deps chromium)')
  }

  log('checking the test database is unused...')
  const count = await exec('count-users', 'uv', uvArgs('python', '-c', COUNT_USERS), { cwd: BACKEND, env: dbEnv(), capture: true })
  checkNotInterrupted()
  if (count.code !== 0) throw new Error('Could not reach the test database (is `docker compose up` running on port 5433?).')
  if (count.stdout.trim() === 'MISSING_DATABASE') {
    throw new Error(`The database csc_crm_e2e does not exist. Create it once, from the project root:\n  ${CREATE_DB_COMMAND}`)
  }
  if (count.stdout.trim() !== '0') {
    throw new Error(
      `The test database already has ${count.stdout.trim()} user(s), so someone may be using it. ` +
        'Not touching it. Wait for them to finish, or empty it yourself if it is leftover.',
    )
  }
  dbWasChecked = true // from here on, clean-up empties the database

  log('migrating the test database...')
  const migrate = await exec('alembic', 'uv', uvArgs('alembic', 'upgrade', 'head'), { cwd: BACKEND, env: dbEnv() })
  checkNotInterrupted()
  if (migrate.code !== 0) throw new Error('alembic upgrade failed.')

  const keyRun = await exec('storage-key', 'uv', uvArgs('python', '-m', 'app.cli', 'generate-storage-key'), { cwd: BACKEND, env: dbEnv(), capture: true })
  checkNotInterrupted()
  if (keyRun.code !== 0) throw new Error('Could not generate a storage key.')
  const storageKey = keyRun.stdout.trim().split(/\s+/).pop()
  storageDir = mkdtempSync(path.join(tmpdir(), 'csc-e2e-'))

  // Every setting the run needs, explicitly (the shell and uv's .env are not used).
  const appEnv = cleanEnv({
    DATABASE_URL: TEST_DB_URL,
    REDIS_URL: TEST_REDIS_URL,
    DOCUMENT_ENCRYPTION_KEY: storageKey,
    DOCUMENT_STORAGE_DIR: storageDir,
    COOKIE_SECURE: 'false',
    OCR_PROVIDER: 'fake',
    APP_ENV: 'test',
    LOG_LEVEL: 'WARNING',
    WORKER_POLL_SECONDS: '1',
  })

  log('creating the first admin...')
  const create = await exec(
    'create-admin',
    'uv',
    uvArgs('python', '-m', 'app.cli', 'create-admin', '--name', 'E2E Admin', '--email', ADMIN_EMAIL, '--password-env', 'E2E_ADMIN_PASSWORD'),
    { cwd: BACKEND, env: { ...appEnv, E2E_ADMIN_PASSWORD: ADMIN_PASSWORD } },
  )
  checkNotInterrupted()
  if (create.code !== 0) throw new Error('create-admin failed.')

  log('starting backend, worker and web server...')
  for (const [name, command, args, cwd, env] of [
    ['backend', 'uv', uvArgs('uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(API_PORT)), BACKEND, appEnv],
    ['worker', 'uv', uvArgs('python', '-m', 'app.workers.worker'), BACKEND, appEnv],
    [
      'vite',
      path.join(FRONTEND, 'node_modules', '.bin', 'vite'),
      ['--config', 'e2e/vite.e2e.config.ts', '--port', String(WEB_PORT), '--strictPort', '--host', '127.0.0.1'],
      FRONTEND,
      cleanEnv(),
    ],
  ]) {
    watchStartup(launch(name, command, args, { cwd, env, pipe: true }))
  }
  await waitFor(`${API}/health/live`, 'The backend')
  await waitFor(WEB, 'The web server')
  await waitFor(`${WEB}/api/v1/health`, 'The web proxy to the backend')

  log('seeding...')
  await seed()
  checkNotInterrupted()

  log('running Playwright...')
  const pw = launch('playwright', path.join(FRONTEND, 'node_modules', '.bin', 'playwright'), ['test', ...process.argv.slice(2)], {
    cwd: FRONTEND,
    env: {
      ...cleanEnv(),
      E2E_BASE_URL: WEB,
      E2E_ADMIN_EMAIL: ADMIN_EMAIL,
      E2E_ADMIN_PASSWORD: ADMIN_PASSWORD,
      E2E_EMPLOYEE_EMAIL: EMPLOYEE_EMAIL,
      E2E_EMPLOYEE_PASSWORD: EMPLOYEE_PASSWORD,
    },
  })
  await pw.done
  procs.delete(pw)
  return pw.code ?? 1
}

let code = 1
try {
  code = await main()
} catch (e) {
  if (!interrupted) console.error(`[e2e] ${e.message}`)
}
await finish(code)
