#!/usr/bin/env node
// Browser end-to-end test runner (Phase 6.7 step 7.3). Run: npm run e2e
//
// Starts a throwaway copy of the whole system (backend, worker, Vite) against
// the TEST database only, seeds it through the real API, runs Playwright, then
// stops everything and empties the test database again.
//
// Only touches: Postgres csc_crm_test on port 5433, Redis db 15, ports 8010
// and 5180, and a temporary folder. Secrets (admin password, document key)
// are made fresh per run and live only in this process's environment.

import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BACKEND = path.resolve(FRONTEND, '..', 'backend')

const TEST_DB_URL = 'postgresql+psycopg://csc_test:csc_test_only@localhost:5433/csc_crm_test'
const TEST_REDIS_URL = 'redis://localhost:6379/15'
const API_PORT = 8010
const WEB_PORT = 5180
const API = `http://127.0.0.1:${API_PORT}`
const WEB = `http://localhost:${WEB_PORT}`

const ADMIN_EMAIL = 'e2e.admin@example.com'
const EMPLOYEE_EMAIL = 'e2e.employee@example.com'
const secret = () => `Pw-${randomBytes(12).toString('hex')}`
const ADMIN_PASSWORD = secret()
const EMPLOYEE_TEMP_PASSWORD = secret()
const EMPLOYEE_PASSWORD = secret()

const children = []
let storageDir = null
let cleaned = false

const log = (msg) => console.log(`[e2e] ${msg}`)

function backendEnv(extra = {}) {
  return {
    ...process.env,
    DATABASE_URL: TEST_DB_URL,
    REDIS_URL: TEST_REDIS_URL,
    ...extra,
  }
}

/** Runs a command in backend/ and waits; output goes straight to the terminal. */
function runBackend(args, env, { capture = false } = {}) {
  const result = spawnSync('uv', ['run', ...args], {
    cwd: BACKEND,
    env,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : ['ignore', 'inherit', 'inherit'],
    encoding: 'utf8',
  })
  if (result.error) throw result.error
  return result
}

// Python run against the test database. The name is checked so it can never
// touch another database, whatever DATABASE_URL says.
const GUARD = `
import os
from sqlalchemy import create_engine, text
url = os.environ["DATABASE_URL"]
assert url.rsplit("/", 1)[-1] == "csc_crm_test", "refusing: not the test database"
engine = create_engine(url)
`
const COUNT_USERS = `${GUARD}
with engine.connect() as c:
    if c.execute(text("select to_regclass('public.users')")).scalar() is None:
        print(0)
    else:
        print(c.execute(text("select count(*) from users")).scalar())
`
const EMPTY_DB = `${GUARD}
with engine.begin() as c:
    names = [r[0] for r in c.execute(text(
        "select tablename from pg_tables where schemaname='public' and tablename <> 'alembic_version'"))]
    if names:
        c.execute(text("TRUNCATE " + ", ".join('"%s"' % n for n in names) + " RESTART IDENTITY CASCADE"))
print("emptied", len(names), "tables")
`

function emptyTestDatabase() {
  const r = runBackend(['python', '-c', EMPTY_DB], backendEnv())
  if (r.status !== 0) log('WARNING: could not empty the test database. Empty it by hand.')
}

async function freePort(port) {
  await new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', () => reject(new Error(`Port ${port} is already in use. Stop whatever uses it and retry.`)))
    probe.listen(port, '127.0.0.1', () => probe.close(resolve))
  })
}

function start(name, command, args, { cwd, env }) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], detached: true })
  child.on('error', (e) => log(`${name} failed to start: ${e.message}`))
  children.push({ name, child })
  return child
}

async function stopAll() {
  for (const { child } of children) {
    try {
      process.kill(-child.pid, 'SIGTERM') // the whole group: uv/npm and what they started
    } catch {
      /* already gone */
    }
  }
  await new Promise((r) => setTimeout(r, 1500))
  for (const { child } of children) {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  children.length = 0
}

async function cleanup() {
  if (cleaned) return
  cleaned = true
  await stopAll()
  if (dbWasChecked) emptyTestDatabase()
  if (storageDir) rmSync(storageDir, { recursive: true, force: true })
}

async function waitFor(url, what, ms = 90_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${what} did not become ready within ${ms / 1000}s.`)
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
}

let dbWasChecked = false

async function main() {
  await freePort(API_PORT)
  await freePort(WEB_PORT)

  log('checking the test database is unused...')
  const count = runBackend(['python', '-c', COUNT_USERS], backendEnv(), { capture: true })
  if (count.status !== 0) throw new Error('Could not reach the test database (is `docker compose up` running on port 5433?).')
  if (count.stdout.trim() !== '0') {
    throw new Error(
      `The test database already has ${count.stdout.trim()} user(s), so someone may be using it. ` +
        'Not touching it. Wait for them to finish, or empty it yourself if it is leftover.',
    )
  }
  dbWasChecked = true

  log('migrating the test database...')
  if (runBackend(['alembic', 'upgrade', 'head'], backendEnv()).status !== 0) throw new Error('alembic upgrade failed.')

  const keyRun = runBackend(['python', '-m', 'app.cli', 'generate-storage-key'], backendEnv(), { capture: true })
  if (keyRun.status !== 0) throw new Error('Could not generate a storage key.')
  const storageKey = keyRun.stdout.trim().split(/\s+/).pop()
  storageDir = mkdtempSync(path.join(tmpdir(), 'csc-e2e-'))

  const appEnv = backendEnv({
    DOCUMENT_ENCRYPTION_KEY: storageKey,
    DOCUMENT_STORAGE_DIR: storageDir,
    COOKIE_SECURE: 'false',
    OCR_PROVIDER: 'fake',
    VEHICLE_LOOKUP_PROVIDER: 'fake',
    APP_ENV: 'test',
    LOG_LEVEL: 'WARNING',
    WORKER_POLL_SECONDS: '1',
  })

  log('creating the first admin...')
  const create = runBackend(
    ['python', '-m', 'app.cli', 'create-admin', '--name', 'E2E Admin', '--email', ADMIN_EMAIL, '--password-env', 'E2E_ADMIN_PASSWORD'],
    { ...appEnv, E2E_ADMIN_PASSWORD: ADMIN_PASSWORD },
  )
  if (create.status !== 0) throw new Error('create-admin failed.')

  log('starting backend, worker and web server...')
  start('backend', 'uv', ['run', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(API_PORT)], { cwd: BACKEND, env: appEnv })
  start('worker', 'uv', ['run', 'python', '-m', 'app.workers.worker'], { cwd: BACKEND, env: appEnv })
  start('vite', path.join(FRONTEND, 'node_modules', '.bin', 'vite'), ['--config', 'e2e/vite.e2e.config.ts', '--port', String(WEB_PORT), '--strictPort', '--host', 'localhost'], {
    cwd: FRONTEND,
    env: process.env,
  })
  await waitFor(`${API}/health/live`, 'The backend')
  await waitFor(WEB, 'The web server')
  await waitFor(`${WEB}/health/live`.replace('/health/live', '/api/v1/health'), 'The web proxy to the backend')

  log('seeding...')
  await seed()

  log('running Playwright...')
  const pw = spawnSync(path.join(FRONTEND, 'node_modules', '.bin', 'playwright'), ['test', ...process.argv.slice(2)], {
    cwd: FRONTEND,
    stdio: 'inherit',
    env: {
      ...process.env,
      E2E_BASE_URL: WEB,
      E2E_ADMIN_EMAIL: ADMIN_EMAIL,
      E2E_ADMIN_PASSWORD: ADMIN_PASSWORD,
      E2E_EMPLOYEE_EMAIL: EMPLOYEE_EMAIL,
      E2E_EMPLOYEE_PASSWORD: EMPLOYEE_PASSWORD,
    },
  })
  return pw.status ?? 1
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void cleanup().finally(() => process.exit(130))
  })
}

let code = 1
try {
  code = await main()
} catch (e) {
  console.error(`[e2e] ${e.message}`)
}
await cleanup()
log(code === 0 ? 'passed' : 'FAILED')
process.exit(code)
