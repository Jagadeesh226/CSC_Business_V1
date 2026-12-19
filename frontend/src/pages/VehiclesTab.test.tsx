import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch } from '../test/utils'
import { customer, makeExpiry, makeVehicle, page, service } from '../test/fixtures'
import { expiryLabel } from '../lib/vehicles'
import { pollConfig } from '../lib/documents'
import { UNREADABLE, fileOf, stubPictureDecoding, stubSlowDecoding, stubUndecodable } from '../test/pictures'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const vahanService = { ...service, id: 51, name: 'Vehicle transfer', category: { id: 5, name: 'Vahan', code: 'VH', tab: 'rto_vahan' as const }, logo_version: 3 }
const vahanService2 = { ...vahanService, id: 52, name: 'Hypothecation removal', logo_version: null }
const sarthiService = { ...service, id: 61, name: 'Licence renewal', category: { id: 6, name: 'Sarthi', code: 'SR', tab: 'rto_sarthi' as const }, logo_version: null }

function panelsSetup(me: object, perTab: Record<string, unknown[]>, categoriesPerTab: Record<string, unknown[]> = {}) {
  return stubFetch({
    'GET /api/v1/auth/me': me,
    'GET /api/v1/services': (url: URL) => jsonResponse(200, perTab[url.searchParams.get('tab') ?? ''] ?? []),
    'GET /api/v1/service-categories': (url: URL) => jsonResponse(200, categoriesPerTab[url.searchParams.get('tab') ?? ''] ?? []),
    'GET /api/v1/vehicles': page([makeVehicle()]),
  })
}

describe('Vehicles tab: RTO panels', () => {
  it('shows RTO Vahan and RTO Sarthi with their active services, most used first, each starting a new job', async () => {
    const fn = panelsSetup(employeeUser, { rto_vahan: [vahanService, vahanService2], rto_sarthi: [sarthiService] })
    renderApp('/vehicles')
    const vahan = await screen.findByRole('region', { name: 'RTO Vahan' })
    const sarthi = screen.getByRole('region', { name: 'RTO Sarthi' })
    await within(vahan).findByRole('link', { name: /Vehicle transfer/ })
    expect(within(vahan).getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual(['/jobs/new?service_id=51', '/jobs/new?service_id=52'])
    expect(within(sarthi).getByRole('link', { name: /Licence renewal/ }).getAttribute('href')).toBe('/jobs/new?service_id=61')
    expect(within(vahan).getByRole('link', { name: /Vehicle transfer/ }).querySelector('img')).not.toBeNull()
    expect(within(vahan).getByRole('link', { name: /Hypothecation removal/ }).querySelector('img')).toBeNull() // initials instead
    const queries = fn.mock.calls.map((c) => new URL(String(c[0]), 'http://localhost')).filter((u) => u.pathname === '/api/v1/services')
    expect(queries.map((u) => u.searchParams.get('tab')).sort()).toEqual(['rto_sarthi', 'rto_vahan', 'vehicle_insurance'])
    for (const u of queries) {
      expect(u.searchParams.get('active')).toBe('true')
      expect(u.searchParams.get('sort')).toBe('popular')
    }
    expect(screen.queryByText(/KYC/)).toBeNull()
  })

  it('shows the default subtitles, or the category description, and each service description under its name', async () => {
    const described = { ...vahanService, description: 'Certificate', name: 'Fitness' }
    panelsSetup(
      employeeUser,
      { rto_vahan: [described, vahanService2], rto_sarthi: [sarthiService] },
      { rto_sarthi: [{ id: 6, name: 'Sarthi', code: 'SR', tab: 'rto_sarthi', description: 'Licences for Goa', is_active: true, sort_order: 1, logo_version: null, recent_job_count: 0 }] },
    )
    renderApp('/vehicles')
    const vahan = await screen.findByRole('region', { name: 'RTO Vahan' })
    const sarthi = screen.getByRole('region', { name: 'RTO Sarthi' })
    expect(within(vahan).getByText('Vehicle registration & transport services')).toBeTruthy()
    expect(await within(sarthi).findByText('Licences for Goa')).toBeTruthy()
    expect(within(sarthi).queryByText('Driving licence & learning services')).toBeNull()
    const fitness = await within(vahan).findByRole('link', { name: /Fitness/ })
    expect(within(fitness).getByText('Certificate')).toBeTruthy()
    // No description: just the name, no empty subtitle.
    expect(within(vahan).getByRole('link', { name: /Hypothecation removal/ }).querySelector('.dept-meta')).toBeNull()
  })

  it('shows the category logo in the panel header when there is one, else the built-in icon; service logos sit on a white square', async () => {
    const cat = (id: number, tab: string, logo: number | null, sort: number) => ({ id, name: `Cat ${id}`, code: `C${id}`, tab, description: null, is_active: true, sort_order: sort, logo_version: logo, recent_job_count: 0 })
    panelsSetup(
      employeeUser,
      { rto_vahan: [vahanService, vahanService2], rto_sarthi: [sarthiService] },
      // Two Vahan categories: the logo comes from the first one in the admin's order that has a logo.
      { rto_vahan: [cat(8, 'rto_vahan', 2, 2), cat(9, 'rto_vahan', 7, 1)], rto_sarthi: [cat(6, 'rto_sarthi', null, 1)] },
    )
    renderApp('/vehicles')
    const vahan = await screen.findByRole('region', { name: 'RTO Vahan' })
    const sarthi = screen.getByRole('region', { name: 'RTO Sarthi' })
    await waitFor(() => expect(vahan.querySelector('.rto-panel-head img')?.getAttribute('src')).toBe('/api/v1/service-categories/9/logo?v=7'))
    expect(sarthi.querySelector('.rto-panel-head img')).toBeNull()
    expect(sarthi.querySelector('.rto-panel-head [data-icon="licence"]')).not.toBeNull()
    const withLogo = (await within(vahan).findByRole('link', { name: /Vehicle transfer/ })).querySelector('.logo') as HTMLElement
    expect(withLogo.className).toContain('logo-has-img')
    const initials = within(vahan).getByRole('link', { name: /Hypothecation removal/ }).querySelector('.logo') as HTMLElement
    expect(initials.className).not.toContain('logo-has-img')
  })

  it('shows a third panel, Vehicle Insurance, with the services of vehicle_insurance categories, after the two RTO panels', async () => {
    const insuranceService = { ...service, id: 71, name: 'Policy renewal', category: { id: 7, name: 'Motor insurance', code: 'MI', tab: 'vehicle_insurance' as const }, logo_version: null }
    panelsSetup(employeeUser, { rto_vahan: [vahanService], rto_sarthi: [sarthiService], vehicle_insurance: [insuranceService] })
    renderApp('/vehicles')
    const insurance = await screen.findByRole('region', { name: 'Vehicle Insurance' })
    expect(within(insurance).getByText('New policies, renewals & claims')).toBeTruthy()
    expect(insurance.className).toContain('rto-panel-vehicle_insurance')
    expect(insurance.querySelector('.rto-panel-head [data-icon="insurance"]')).not.toBeNull()
    expect((await within(insurance).findByRole('link', { name: /Policy renewal/ })).getAttribute('href')).toBe('/jobs/new?service_id=71')
    const order = Array.from(document.querySelectorAll('.rto-panels > section h2')).map((h) => h.textContent)
    expect(order).toEqual(['RTO Vahan', 'RTO Sarthi', 'Vehicle Insurance'])
  })

  it('tells an admin where to add services to an empty Vehicle Insurance panel', async () => {
    panelsSetup(adminUser, { rto_vahan: [vahanService], rto_sarthi: [sarthiService], vehicle_insurance: [] })
    renderApp('/vehicles')
    const insurance = await screen.findByRole('region', { name: 'Vehicle Insurance' })
    expect(await within(insurance).findByText(/Add services to the Vehicle Insurance tab in Service catalogue/)).toBeTruthy()
  })

  it('falls back to the Sarthi default subtitle when the category has no description', async () => {
    panelsSetup(employeeUser, { rto_vahan: [], rto_sarthi: [sarthiService] })
    renderApp('/vehicles')
    const sarthi = await screen.findByRole('region', { name: 'RTO Sarthi' })
    expect(within(sarthi).getByText('Driving licence & learning services')).toBeTruthy()
  })

  it('keeps the vehicle list below the panels', async () => {
    panelsSetup(employeeUser, { rto_vahan: [vahanService], rto_sarthi: [] })
    renderApp('/vehicles')
    expect(await screen.findByRole('link', { name: 'KA01AB1234' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Expiries' })).toBeTruthy()
  })

  it('tells an admin where to add services to an empty panel, and an employee only that it is empty', async () => {
    panelsSetup(adminUser, { rto_vahan: [], rto_sarthi: [sarthiService] })
    const { unmount } = renderApp('/vehicles')
    expect(await screen.findByText(/Add services to the RTO Vahan tab in Service catalogue/)).toBeTruthy()
    unmount()
    panelsSetup(employeeUser, { rto_vahan: [], rto_sarthi: [sarthiService] })
    renderApp('/vehicles')
    const vahan = await screen.findByRole('region', { name: 'RTO Vahan' })
    expect(await within(vahan).findByText('No services here yet.')).toBeTruthy()
    expect(screen.queryByText(/Service catalogue/)).toBeNull()
  })

  it('shows an error with a retry when a panel cannot load', async () => {
    let n = 0
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/services': () => (++n <= 2 ? jsonResponse(500, { detail: 'Boom' }) : jsonResponse(200, [vahanService])),
      'GET /api/v1/vehicles': page([]),
    })
    renderApp('/vehicles')
    const vahan = await screen.findByRole('region', { name: 'RTO Vahan' })
    await user.click(await within(vahan).findByRole('button', { name: 'Try again' }))
    expect(await within(vahan).findByRole('link', { name: /Vehicle transfer/ })).toBeTruthy()
  })
})

const screenshotType = { id: 21, code: 'vstatus', name: 'Vehicle status screenshot', description: null, is_active: true, sensitivity: 'normal', needs_verification: false, sort_order: 5, ocr_fields: [], vehicle_role: 'vehicle_status_screenshot' }
// What the backend gives: the document needs no check, so it stays "uploaded" after reading.
const uploaded = {
  id: 90,
  customer_id: 7,
  needs_verification: false,
  document_type: { id: 21, code: 'vstatus', name: 'Vehicle status screenshot', sensitivity: 'normal' },
  filename: 'status.png',
  content_type: 'image/png',
  size_bytes: 1000,
  page_count: 1,
  current_version: 1,
  status: 'uploaded',
  rejection_reason: null,
  uploaded_by: { id: 2, name: 'Ravi Employee' },
  created_at: '2026-11-28T05:00:00Z',
  verified_by: null,
  verified_at: null,
  archived_at: null,
  archive_reason: null,
  reusable: false,
  reuse_block_reason: null,
  job_ids: [],
  versions: [],
}
const ocrDone = { document_id: 90, document_version: 1, document_status: 'uploaded', ocr_status: 'completed', provider: 'fake', failure_reason: null, fields: [], raw_text: null, reviewed_by: null, reviewed_at: null }
// A doubtful field (check_fields) is never also a pending change; proposed values are clean (ISO dates, yes/no).
const reading = {
  document_id: 90,
  document_version: 1,
  kind: 'vehicle_status_screenshot',
  status: 'needs_check',
  message: null,
  vehicle: { id: 5, registration_number: 'KA01AB1234', customer_id: 7 },
  check_fields: [{ key: 'tax_valid_until', reason: 'low_confidence', read_value: '31-03-2027' }],
  pending_changes: [
    { key: 'insurance_valid_until', current: '2026-12-20', proposed: '2027-12-19' },
    { key: 'national_permit_valid_until', current: null, proposed: '2027-01-05' },
    { key: 'fuel_type', current: 'Petrol', proposed: 'Diesel' },
    { key: 'hypothecated', current: null, proposed: 'yes' },
  ],
  values_masked: false,
  created_at: '2026-11-28T05:00:00Z',
  resolved_by: null,
  resolved_at: null,
}
const unsureNumber = {
  ...reading,
  vehicle: null,
  check_fields: [{ key: 'registration_number', reason: 'low_confidence', read_value: 'KA01AB123' }],
  pending_changes: [
    { key: 'insurance_valid_until', current: null, proposed: '2027-12-19' },
    { key: 'fuel_type', current: null, proposed: 'Diesel' },
  ],
}

function vehicleSetup(intake: object, extra: Record<string, unknown> = {}) {
  const resolved: unknown[] = []
  const settled = { ...(intake as object), status: 'resolved', pending_changes: [], check_fields: [] }
  const fn = stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/vehicles/5': makeVehicle(),
    'GET /api/v1/reminders': page([]),
    'GET /api/v1/document-types': [{ ...screenshotType, id: 20, name: 'Aadhaar', vehicle_role: null }, screenshotType],
    'POST /api/v1/customers/7/documents': jsonResponse(201, uploaded),
    'GET /api/v1/documents/90': uploaded,
    'GET /api/v1/documents/90/ocr': ocrDone,
    'GET /api/v1/documents/90/vehicle-intake': () => jsonResponse(200, resolved.length > 0 ? settled : intake),
    'POST /api/v1/documents/90/vehicle-intake/resolve': (_u: URL, init: RequestInit) => {
      resolved.push(JSON.parse(String(init.body)))
      return jsonResponse(200, settled)
    },
    ...extra,
  })
  return { fn, resolved }
}
const png = () => new File(['x'], 'status.png', { type: 'image/png' })
async function uploadShot(file: File = png()) {
  await user.selectOptions(await screen.findByLabelText('Document kind'), 'vehicle_status_screenshot')
  const button = await screen.findByRole('button', { name: 'Upload vehicle document' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  await user.upload(screen.getByLabelText(/Vehicle document file/), file)
}
const reviewForm = () => screen.findByRole('form', { name: 'Values read from the screenshot' })
const resolveError = (status: number, detail: string) => ({
  'POST /api/v1/documents/90/vehicle-intake/resolve': jsonResponse(status, { detail }),
})

describe('vehicle status screenshot', () => {
  it('uploads with the screenshot document type and shows what was read, grouped, with current and read values', async () => {
    const { fn } = vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    const post = fn.mock.calls.find(([u, i]) => String(u).endsWith('/customers/7/documents') && (i as RequestInit).method === 'POST')
    const sent = (post?.[1] as RequestInit).body as FormData
    expect(sent.get('document_type_id')).toBe('21')
    expect((sent.get('file') as File).name).toBe('status.png')
    expect(within(form).getByText('Expiry dates')).toBeTruthy()
    expect(within(form).getByText('Details')).toBeTruthy()
    const row = within(form).getByRole('checkbox', { name: 'Save Insurance' }).closest('tr') as HTMLElement
    expect(row.textContent).toContain('20-12-2026')
    expect(row.textContent).toContain('19-12-2027')
    expect(within(form).getByRole('checkbox', { name: 'Save National permit' })).toBeTruthy()
    // "yes" is shown as Yes
    expect((within(form).getByRole('checkbox', { name: 'Save Hypothecated' }).closest('tr') as HTMLElement).textContent).toContain('Yes')
    for (const box of within(form).getAllByRole('checkbox')) expect((box as HTMLInputElement).checked).toBe(true)
    expect(within(form).queryByText(/Owner/)).toBeNull()
    expect(within(form).getByRole('link', { name: 'KA01AB1234' }).getAttribute('href')).toBe('/vehicles/5')
  })

  it('still offers saving when the document is "uploaded" (it never needs a check)', async () => {
    vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    expect(within(form).getByRole('button', { name: 'Save selected' })).toBeTruthy()
  })

  it('shows a doubtful value as an editable, ticked input marked "Please check"', async () => {
    vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    const tax = within(form).getByRole('checkbox', { name: 'Save Road tax' }).closest('tr') as HTMLElement
    expect(within(tax).getByText('Please check')).toBeTruthy()
    expect((within(tax).getByLabelText('Road tax as read') as HTMLInputElement).type).toBe('date')
    const insurance = within(form).getByRole('checkbox', { name: 'Save Insurance' }).closest('tr') as HTMLElement
    expect(within(insurance).queryByText('Please check')).toBeNull()
  })

  it('saves exactly the ticked fields: accepted changes and confirmed doubtful values', async () => {
    const { resolved } = vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    await user.click(within(form).getByRole('checkbox', { name: 'Save Fuel type' }))
    fireEvent.change(within(form).getByLabelText('Road tax as read'), { target: { value: '2027-04-01' } })
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0]).toEqual({
      values: { tax_valid_until: '2027-04-01' },
      accept_changes: false,
      accept_fields: ['insurance_valid_until', 'national_permit_valid_until', 'hypothecated', 'tax_valid_until'],
      document_version: 1,
    })
    expect(await screen.findByText('These details were checked and saved.')).toBeTruthy()
  })

  it('does not send a doubtful value that is unticked', async () => {
    const { resolved } = vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    await user.click(within(form).getByRole('checkbox', { name: 'Save Road tax' }))
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0]).toMatchObject({ values: {} })
    expect((resolved[0] as { accept_fields: string[] }).accept_fields).not.toContain('tax_valid_until')
  })

  it('has a Save button when only doubtful fields were read', async () => {
    const { resolved } = vehicleSetup({ ...reading, pending_changes: [] })
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0]).toMatchObject({ values: { tax_valid_until: '31-03-2027' }, accept_fields: ['tax_valid_until'] })
  })

  it('offers a Yes/No choice for a doubtful hypothecated value', async () => {
    const { resolved } = vehicleSetup({ ...reading, pending_changes: [], check_fields: [{ key: 'hypothecated', reason: 'invalid', read_value: null }] })
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    const choice = within(form).getByLabelText('Hypothecated as read') as HTMLSelectElement
    expect(choice.tagName).toBe('SELECT')
    expect((within(form).getByRole('button', { name: 'Save selected' }) as HTMLButtonElement).disabled).toBe(true) // nothing to send yet
    await user.selectOptions(choice, 'no')
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0]).toMatchObject({ values: { hypothecated: 'no' }, accept_fields: ['hypothecated'] })
  })

  it('needs the vehicle number typed when it was read unsure, and sends it in values', async () => {
    const { resolved } = vehicleSetup(unsureNumber)
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    const number = within(form).getByLabelText('Vehicle number on the screenshot') as HTMLInputElement
    expect(number.value).toBe('KA01AB123')
    await user.clear(number)
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    expect(await within(form).findByText('Type the vehicle number shown on the screenshot.')).toBeTruthy()
    expect(resolved).toHaveLength(0)
    await user.type(number, 'KA01AB1234')
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0]).toEqual({
      values: { registration_number: 'KA01AB1234' },
      accept_changes: false,
      accept_fields: ['insurance_valid_until', 'fuel_type'],
      document_version: 1,
    })
  })

  it('shows the server reason when the vehicle was renumbered (422)', async () => {
    vehicleSetup(reading, resolveError(422, 'The vehicle number on this screenshot (KA01AB1234) is not the number of this customer\'s vehicle for this work.'))
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    expect((await within(form).findByRole('alert')).textContent).toContain('is not the number of this customer')
  })

  it('shows the server message on a 409 and the 403 reason', async () => {
    vehicleSetup(reading, resolveError(409, 'A newer version of this document exists.'))
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    expect(await screen.findByText(/newer version/)).toBeTruthy()
  })

  it('shows the 403 reason of the server', async () => {
    vehicleSetup(reading, resolveError(403, 'You cannot change this vehicle.'))
    renderApp('/vehicles/5')
    await uploadShot()
    const form = await reviewForm()
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    expect((await within(form).findByRole('alert')).textContent).toContain('You cannot change this vehicle.')
  })

  it('does not allow saving a screenshot that is for another vehicle, and links to that vehicle', async () => {
    vehicleSetup({ ...reading, vehicle: { id: 6, registration_number: 'KA02ZZ0001', customer_id: 7 } })
    renderApp('/vehicles/5')
    await uploadShot()
    const alert = await screen.findByText(/This screenshot is for/)
    const box = alert.closest('[role="alert"]') as HTMLElement
    expect(within(box).getByRole('link', { name: 'KA02ZZ0001' }).getAttribute('href')).toBe('/vehicles/6')
    expect(screen.queryByRole('button', { name: 'Save selected' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /^Save / })).toBeNull()
  })

  it('shows the server message prominently on a mismatch and offers no save', async () => {
    vehicleSetup({
      ...reading,
      status: 'mismatch',
      vehicle: null,
      message: 'The vehicle number on this screenshot (GA01AB1234) is not the number of this customer\'s vehicle for this work. Nothing was applied; upload the screenshot of the right vehicle.',
      check_fields: [],
      pending_changes: [],
    })
    renderApp('/vehicles/5')
    await uploadShot()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('GA01AB1234')
    expect(screen.queryByRole('button', { name: 'Save selected' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: /^Save / })).toBeNull()
  })

  it('says "Still reading" with a retry when reading takes too long', async () => {
    const old = { ...pollConfig }
    pollConfig.ms = 10
    pollConfig.maxMs = 60
    try {
      vehicleSetup(reading, { 'GET /api/v1/documents/90/ocr': { ...ocrDone, ocr_status: 'pending' } })
      renderApp('/vehicles/5')
      await uploadShot()
      expect(await screen.findByText('Reading the screenshot...')).toBeTruthy()
      expect(await screen.findByText('Still reading. Try again in a minute.')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()
    } finally {
      Object.assign(pollConfig, old)
    }
  })

  it('also shows the reading on the document page of a screenshot that needs no check', async () => {
    vehicleSetup(reading, { 'GET /api/v1/customers/7': customer })
    renderApp('/documents/90')
    const form = await reviewForm()
    expect(within(form).getByRole('button', { name: 'Save selected' })).toBeTruthy()
  })

  it('takes any picture for a screenshot: a WebP is turned into JPEG, a PNG named .jpg is renamed', async () => {
    const stub = stubPictureDecoding()
    try {
      const { fn } = vehicleSetup(reading)
      renderApp('/vehicles/5')
      await uploadShot(fileOf('webp', 'Screenshot_20261219.webp', 'image/webp'))
      const sentFiles = () =>
        fn.mock.calls
          .filter(([u, i]) => String(u).endsWith('/documents') && (i as RequestInit).method === 'POST')
          .map(([, i]) => ((i as RequestInit).body as FormData).get('file') as File)
      await waitFor(() => expect(sentFiles()).toHaveLength(1))
      expect([sentFiles()[0].name, sentFiles()[0].type]).toEqual(['Screenshot_20261219.jpg', 'image/jpeg'])
      expect((screen.getByLabelText(/Vehicle document file/) as HTMLInputElement).accept).toBe('image/*,.png,.jpg,.jpeg,.webp')
    } finally {
      stub.restore()
    }
  })

  it('still refuses a PDF for a screenshot, even one with a picture name', async () => {
    const { fn } = vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot(fileOf('pdf', 'status.png', 'image/png'))
    expect((await screen.findByRole('alert')).textContent).toContain('PNG or JPEG')
    expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/documents') && (i as RequestInit).method === 'POST')).toBe(false)
  })

  it('locks the document kind and the upload button while a picture is being got ready', async () => {
    const slow = stubSlowDecoding()
    try {
      const { fn } = vehicleSetup(reading)
      renderApp('/vehicles/5')
      await user.selectOptions(await screen.findByLabelText('Document kind'), 'vehicle_status_screenshot')
      const button = (await screen.findByRole('button', { name: 'Upload vehicle document' })) as HTMLButtonElement
      await waitFor(() => expect(button.disabled).toBe(false))
      fireEvent.change(screen.getByLabelText(/Vehicle document file/), { target: { files: [fileOf('webp', 'shot.webp', 'image/webp')] } })
      expect(await screen.findByText('Getting shot.webp ready...')).toBeTruthy()
      expect((screen.getByLabelText('Document kind') as HTMLSelectElement).disabled).toBe(true)
      expect(button.disabled).toBe(true)
      fireEvent.change(screen.getByLabelText(/Vehicle document file/), { target: { files: [fileOf('webp', 'again.webp', 'image/webp')] } })
      await act(async () => slow.finish())
      const posts = () => fn.mock.calls.filter(([u, i]) => String(u).endsWith('/documents') && (i as RequestInit).method === 'POST')
      await waitFor(() => expect(posts()).toHaveLength(1))
      expect((((posts()[0][1] as RequestInit).body as FormData).get('file') as File).name).toBe('shot.jpg')
      await act(async () => slow.finish())
      expect(posts()).toHaveLength(1)
    } finally {
      slow.restore()
    }
  })

  it('says a screenshot picture cannot be read, and sends nothing', async () => {
    stubUndecodable()
    const { fn } = vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot(fileOf('heic', 'IMG_5.HEIC', 'image/heic'))
    expect((await screen.findByRole('alert')).textContent).toBe(UNREADABLE)
    expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/documents') && (i as RequestInit).method === 'POST')).toBe(false)
  })

  it('refuses a PDF without uploading it', async () => {
    const { fn } = vehicleSetup(reading)
    renderApp('/vehicles/5')
    await uploadShot(new File(['x'], 'status.pdf', { type: 'application/pdf' }))
    expect((await screen.findByRole('alert')).textContent).toContain('PNG or JPEG')
    expect(fn.mock.calls.some(([u, i]) => String(u).endsWith('/documents') && (i as RequestInit).method === 'POST')).toBe(false)
  })

  it('tells an admin to set up the document type when there is none, and disables the button', async () => {
    vehicleSetup(reading, { 'GET /api/v1/document-types': [], 'GET /api/v1/auth/me': adminUser })
    renderApp('/vehicles/5')
    await user.selectOptions(await screen.findByLabelText('Document kind'), 'vehicle_status_screenshot')
    expect(await screen.findByText(/Vehicle status screenshot documents are not set up yet\. Set the vehicle role on a document type in Service catalogue/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Upload vehicle document' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

const insuranceType = { ...screenshotType, id: 31, code: 'INSURANCE_POLICY', name: 'Insurance policy', vehicle_role: 'insurance' }
const rcType = { ...screenshotType, id: 32, code: 'RC', name: 'Registration certificate', vehicle_role: 'registration_certificate' }

describe('vehicle page warning after adding from a document', () => {
  it('shows the warning handed over by the add-vehicle form', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles/5': makeVehicle(),
      'GET /api/v1/reminders': page([]),
      'GET /api/v1/document-types': [],
      'GET /api/v1/review-queue': page([]),
      'GET /api/v1/vehicles': page([makeVehicle()]),
    })
    const warning = "The document says KA01AB1235; you typed KA01AB1234. Its dates were saved as typed by staff; check the document's reading."
    const { router } = renderApp('/vehicles')
    await screen.findByText('KA01AB1234')
    await router.navigate('/vehicles/5', { state: { warning } })
    expect(await screen.findByText(warning)).toBeTruthy()
    // Shown once: the history entry no longer carries it, so a reload or Back does not bring it back.
    await waitFor(() => expect(router.state.location.state).toBeNull())
    expect(screen.getByText(warning)).toBeTruthy()
  })
})

describe('upload a vehicle document', () => {
  const insuranceReading = { ...reading, kind: 'insurance', check_fields: [], pending_changes: [{ key: 'insurance_valid_until', current: null, proposed: '2027-12-19' }] }
  const uploadedPolicy = { ...uploaded, document_type: { id: 31, code: 'INSURANCE_POLICY', name: 'Insurance policy', sensitivity: 'normal' }, filename: 'policy.pdf', content_type: 'application/pdf' }
  const documentsPosts = (fn: ReturnType<typeof stubFetch>) =>
    fn.mock.calls.filter(([u, i]) => String(u).endsWith('/customers/7/documents') && (i as RequestInit).method === 'POST')

  it('offers the document kinds with RC first and chosen', async () => {
    vehicleSetup(reading, { 'GET /api/v1/document-types': [rcType, screenshotType, insuranceType] })
    renderApp('/vehicles/5')
    const kind = (await screen.findByLabelText('Document kind')) as HTMLSelectElement
    expect(kind.value).toBe('registration_certificate')
    expect(within(kind).getAllByRole('option').map((o) => o.textContent)).toEqual(['RC', 'Vehicle status screenshot', 'Insurance', 'PUC', 'Permit', 'Fitness', 'Tax receipt'])
  })

  it('uploads an insurance PDF with the insurance document type and shows the review panel for it', async () => {
    const { fn, resolved } = vehicleSetup(insuranceReading, {
      'GET /api/v1/document-types': [rcType, screenshotType, insuranceType],
      'POST /api/v1/customers/7/documents': jsonResponse(201, uploadedPolicy),
      'GET /api/v1/documents/90': uploadedPolicy,
    })
    renderApp('/vehicles/5')
    await user.selectOptions(await screen.findByLabelText('Document kind'), 'insurance')
    const button = screen.getByRole('button', { name: 'Upload vehicle document' })
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
    await user.upload(screen.getByLabelText(/Vehicle document file/), new File(['x'], 'policy.pdf', { type: 'application/pdf' }))
    const form = await screen.findByRole('form', { name: 'Values read from the document' })
    const sent = (documentsPosts(fn)[0][1] as RequestInit).body as FormData
    expect(sent.get('document_type_id')).toBe('31')
    expect((sent.get('file') as File).name).toBe('policy.pdf')
    expect(screen.getByRole('heading', { name: 'Read from the document (Insurance policy)' })).toBeTruthy()
    expect(within(form).getByText('Read from document')).toBeTruthy()
    await user.click(within(form).getByRole('button', { name: 'Save selected' }))
    await waitFor(() => expect(resolved).toHaveLength(1))
    expect(resolved[0]).toMatchObject({ accept_fields: ['insurance_valid_until'] })
  })

  it('says the insurance document type is missing, and tells an admin how to add it', async () => {
    vehicleSetup(reading, { 'GET /api/v1/document-types': [rcType], 'GET /api/v1/auth/me': adminUser })
    renderApp('/vehicles/5')
    await user.selectOptions(await screen.findByLabelText('Document kind'), 'insurance')
    expect(await screen.findByText(/Insurance documents are not set up yet\. Set the vehicle role on a document type in Service catalogue/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Upload vehicle document' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('uploads an RC (the default) with the RC type, and refuses a file that is neither a picture nor a PDF', async () => {
    const { fn } = vehicleSetup(reading, { 'GET /api/v1/document-types': [rcType, screenshotType] })
    renderApp('/vehicles/5')
    const button = await screen.findByRole('button', { name: 'Upload vehicle document' })
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
    await user.upload(screen.getByLabelText(/Vehicle document file/), new File(['x'], 'a.txt', { type: 'text/plain' }))
    expect((await screen.findByRole('alert')).textContent).toContain('is not allowed')
    expect(documentsPosts(fn)).toHaveLength(0)
    await user.upload(screen.getByLabelText(/Vehicle document file/), new File(['x'], 'rc.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(documentsPosts(fn)).toHaveLength(1))
    expect(((documentsPosts(fn)[0][1] as RequestInit).body as FormData).get('document_type_id')).toBe('32')
  })
})

describe('vehicle page details', () => {
  it('shows the new details, no challans and no lookup controls', async () => {
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles/5': makeVehicle({
        vehicle_class: 'Motor cycle',
        fuel_type: 'Petrol',
        registration_date: '2020-01-15',
        registering_authority: 'RTO Panaji',
        emission_norm: 'BS6',
        hypothecated: false,
        vehicle_status: 'Active',
        expiries: [makeExpiry({ expiry_type: 'national_permit', valid_until: '2027-01-05', days_left: 40 })],
      }),
      'GET /api/v1/reminders': page([]),
      'GET /api/v1/document-types': [],
    })
    renderApp('/vehicles/5')
    await screen.findByRole('heading', { name: 'KA01AB1234' })
    for (const text of ['Motor cycle', 'Petrol', '15-01-2020', 'RTO Panaji', 'BS6', 'Active']) expect(screen.getByText(text)).toBeTruthy()
    expect(screen.getByText('Hypothecated').nextElementSibling?.textContent).toBe('No')
    expect(screen.getByRole('rowheader', { name: 'National permit' })).toBeTruthy()
    expect(screen.queryByText(/Challan/i)).toBeNull()
    expect(screen.queryByText(/CAPTCHA/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /lookup/i })).toBeNull()
  })

  it('edits the new details in the vehicle form and sends only what changed', async () => {
    const fn = stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/vehicles/5': makeVehicle({ fuel_type: 'Petrol' }),
      'GET /api/v1/reminders': page([]),
      'GET /api/v1/document-types': [],
      'PATCH /api/v1/vehicles/5': makeVehicle({ fuel_type: 'Diesel' }),
    })
    renderApp('/vehicles/5')
    await user.click(await screen.findByRole('button', { name: 'Edit vehicle' }))
    const dialog = await screen.findByRole('dialog')
    const fuel = within(dialog).getByLabelText('Fuel type (optional)')
    await user.clear(fuel)
    await user.type(fuel, 'Diesel')
    await user.selectOptions(within(dialog).getByLabelText('Hypothecated (optional)'), 'yes')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(fn.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === 'PATCH')).toBe(true))
    const patch = fn.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === 'PATCH')
    expect(JSON.parse(String((patch?.[1] as RequestInit).body))).toEqual({ fuel_type: 'Diesel', hypothecated: true })
  })
})

describe('national permit', () => {
  it('has its own label, listed with the other validity types', () => {
    expect(expiryLabel('national_permit')).toBe('National permit')
  })
})
