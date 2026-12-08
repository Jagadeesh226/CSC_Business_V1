import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { category, customerSummary, makeChecklist, makeJob, noFees, page, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

const docType = (id: number, name: string, over: Record<string, unknown> = {}) => ({
  id,
  code: name.toLowerCase().replace(/ /g, '_'),
  name,
  description: null,
  is_active: true,
  ocr_fields: [],
  sensitivity: 'normal',
  sort_order: id,
  ...over,
})
const docTypes = [docType(11, 'Aadhaar card'), docType(12, 'Photo'), docType(13, 'Old form', { is_active: false })]

interface Opts {
  me?: object
  postService?: (body: Record<string, unknown>, n: number, list: Record<string, unknown>[]) => Response | undefined
  postRequirement?: (body: Record<string, unknown>, n: number) => Response | undefined
  docTypesFail?: boolean
  existing?: { document_type: { id: number }; sort_order: number }[]
}

function setup(opts: Opts = {}) {
  const services: Record<string, unknown>[] = [service]
  const serviceBodies: Record<string, unknown>[] = []
  const reqBodies: Record<string, unknown>[] = []
  let reqListCalls = 0
  const routes = {
    'GET /api/v1/auth/me': opts.me ?? adminUser,
    'GET /api/v1/services': () => jsonResponse(200, services),
    'GET /api/v1/service-categories': [category],
    'GET /api/v1/document-types': (u: URL) =>
      opts.docTypesFail
        ? jsonResponse(500, { detail: 'Could not load.' })
        : jsonResponse(200, u.searchParams.get('active') === 'true' ? docTypes.filter((t) => t.is_active) : docTypes),
    'POST /api/v1/services': (_u: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      serviceBodies.push(body)
      const res = opts.postService?.(body, serviceBodies.length, services)
      if (res) return res
      // The real server refuses a code that is already taken.
      if (services.some((x) => x.code === body.code)) return jsonResponse(409, { detail: 'A service with this code already exists.' })
      const created = { ...service, id: 49 + services.length, name: body.name, code: body.code, requires_vehicle: body.requires_vehicle, fee_type: body.fee_type, default_service_fee: body.default_service_fee ?? null }
      services.push(created)
      return jsonResponse(201, created)
    },
    'POST /api/v1/services/50/document-requirements': (_u: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      reqBodies.push(body)
      return opts.postRequirement?.(body, reqBodies.length) ?? jsonResponse(201, { id: reqBodies.length })
    },
    'GET /api/v1/services/50/document-requirements': () => {
      reqListCalls += 1
      return jsonResponse(200, opts.existing ?? [])
    },
    'GET /api/v1/customers': page([customerSummary]),
    'GET /api/v1/vehicles': page([{ id: 5, registration_number: 'KA01AB1234', owner_name: null }]),
    'POST /api/v1/jobs': jsonResponse(201, makeJob({ title: 'Passport photo' })),
    'GET /api/v1/jobs/21': makeJob(),
    'GET /api/v1/jobs': page([]),
    'GET /api/v1/jobs/21/checklist': makeChecklist(),
    'GET /api/v1/customers/7/documents': [],
    'GET /api/v1/jobs/21/fees': noFees,
    'GET /api/v1/users': page([employeeUser, adminUser]),
    'POST /api/v1/auth/logout': jsonResponse(200, {}),
  }
  stubFetch(routes)
  return { serviceBodies, reqBodies, services, reqListCalls: () => reqListCalls }
}

describe('New job: choosing a service', () => {
  it('has no search box and still groups services by category', async () => {
    setup({ me: employeeUser })
    renderApp('/jobs/new')
    const select = await screen.findByLabelText('Service')
    expect(screen.queryByLabelText('Search services')).toBeNull()
    expect(within(select).getByRole('group', { name: 'Transport' })).toBeTruthy()
  })

  it('does not offer "Add a new service" to an employee', async () => {
    setup({ me: employeeUser })
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    await screen.findByLabelText('Customer mobile number')
    expect(screen.queryByRole('button', { name: 'Add a new service' })).toBeNull()
  })
})

describe('New job: services are added in the Service catalogue only', () => {
  it('no longer offers "Add a new service" to an admin, and links to the catalogue instead', async () => {
    setup()
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    await screen.findByLabelText('Customer mobile number')
    expect(screen.queryByRole('button', { name: 'Add a new service' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Add a new service' })).toBeNull()
    const link = screen.getByRole('link', { name: 'Add it in the Service catalogue.' })
    expect(link.getAttribute('href')).toBe('/services')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
    expect(screen.getByText(/Service not listed\?/)).toBeTruthy()
  })

  it('shows an employee no catalogue link', async () => {
    setup({ me: employeeUser })
    renderApp('/jobs/new')
    await screen.findByLabelText('Service')
    expect(screen.queryByRole('link', { name: 'Add it in the Service catalogue.' })).toBeNull()
  })
})
