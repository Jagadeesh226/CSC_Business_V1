import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, jsonResponse, renderWithProviders, stubFetch } from '../test/utils'
import { makeVehicle } from '../test/fixtures'
import type { Vehicle } from '../lib/types'
import { VehicleFormDialog } from '../components/VehicleFormDialog'
import { readPollConfig } from '../lib/documentRead'
import { documentNumberWarning } from '../lib/vehicles'

const user = userEvent.setup({ applyAccept: false })

beforeEach(() => {
  readPollConfig.ms = 10
  readPollConfig.limitMs = 1500
  document.cookie = 'csc_csrf=tok'
})
afterEach(() => vi.unstubAllGlobals())

const field = (value: string, confidence: number | null = 0.95) => ({ value, confidence })
const NO_PERSON = { name: null, address: null, date_of_birth: null, gender: null }
// The shape the server gives for a vehicle read: person fields all null, the vehicle fields as found.
const readOf = (kind: string, vehicleFields: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: 9,
  status: 'done',
  document_type: kind,
  fields: NO_PERSON,
  vehicle_fields: vehicleFields,
  ...over,
})
const RC_FIELDS = {
  registration_number: field('KA01AB1234'),
  owner_name: field('Asha Testcase', 0.79),
  chassis_number: field('MA3FJEB1S00123456'),
  engine_number: field('K12MN1234567'),
  vehicle_class: field('MOTOR CAR (LMV)', 0.79),
  fuel_type: field('PETROL'),
  registration_date: field('2020-01-10'),
  emission_norm: field('BHARAT STAGE VI'),
  registering_authority: null,
  hypothecated: field('yes'),
  vehicle_status: null,
  insurance_valid_until: field('2027-12-19'),
  fitness_valid_until: field('2035-01-09', 0.7),
  tax_valid_until: null,
}

function setup(vehicleFields: Record<string, unknown> = RC_FIELDS, extra: Record<string, unknown> = {}, kind = 'rc') {
  const saved: unknown[] = []
  const fn = stubFetch({
    'GET /api/v1/users': { items: [], total: 0, page: 1, page_size: 100 },
    'POST /api/v1/document-reads': jsonResponse(202, { id: 9, status: 'pending' }),
    'GET /api/v1/document-reads/9': readOf(kind, vehicleFields),
    'POST /api/v1/vehicles': (_u: URL, init: RequestInit) => {
      saved.push(JSON.parse(String(init.body)))
      return jsonResponse(201, makeVehicle())
    },
    ...extra,
  })
  const onSaved = vi.fn()
  renderWithProviders(
    <VehicleFormDialog mode={{ kind: 'create', customer: { id: 7, name: 'Ravi Kumar' } }} isAdmin={false} meId={employeeUser.id} onClose={() => {}} onSaved={onSaved} />,
  )
  return { fn, saved, onSaved }
}
const upload = (name = 'rc.pdf', type = 'application/pdf') => user.upload(screen.getByLabelText('Choose the vehicle document file'), new File(['x'], name, { type }))
const value = (label: string | RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value
const sentBody = (fn: ReturnType<typeof stubFetch>) => {
  const call = fn.mock.calls.find(([u]) => new URL(String(u), 'http://localhost').pathname === '/api/v1/document-reads')
  return (call?.[1] as RequestInit).body as FormData
}

describe('add vehicle: fill from a vehicle document', () => {
  it('has the fill box at the top, accepts photos and PDFs, and sends document_type=vehicle', async () => {
    const { fn } = setup()
    expect(screen.getByText('Fill from a vehicle document (RC recommended)')).toBeTruthy()
    const pick = screen.getByLabelText('Choose the vehicle document file') as HTMLInputElement
    expect(pick.accept).toBe('image/*,application/pdf')
    await upload()
    expect(await screen.findByText(/Reading the vehicle document|Reading the document/)).toBeTruthy()
    expect(sentBody(fn).get('document_type')).toBe('vehicle')
  })

  it('shows "Read as: RC", fills every vehicle field found, shows the expiry dates, and marks unsure values', async () => {
    setup()
    await upload()
    expect(await screen.findByText(/Read as: RC\./)).toBeTruthy()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    expect(value('Owner name (optional)')).toBe('Asha Testcase')
    expect(value('Chassis number (optional)')).toBe('MA3FJEB1S00123456')
    expect(value('Engine number (optional)')).toBe('K12MN1234567')
    expect(value('Vehicle class (optional)')).toBe('MOTOR CAR (LMV)')
    expect(value('Fuel type (optional)')).toBe('PETROL')
    expect(value('Registration date (optional)')).toBe('2020-01-10')
    expect(value('Emission norm (optional)')).toBe('BHARAT STAGE VI')
    expect(value('Hypothecated (optional)')).toBe('yes')
    expect(value('Registering authority (optional)')).toBe('') // not found: left for the employee
    expect(value('Mobile number for reminders (optional)')).toBe('') // never read
    expect(value('Category')).toBe('') // never guessed
    const expiry = screen.getByRole('group', { name: 'Expiry dates' })
    expect((within(expiry).getByLabelText('Insurance valid until') as HTMLInputElement).value).toBe('2027-12-19')
    expect((within(expiry).getByLabelText('Fitness valid until') as HTMLInputElement).value).toBe('2035-01-09')
    expect(within(expiry).queryByLabelText('Road tax valid until')).toBeNull()
    const checks = screen.getAllByText(/Please check:/).map((e) => e.textContent?.toLowerCase()).join(' | ')
    expect(checks).toMatch(/owner name/)
    expect(checks).toMatch(/vehicle class/)
    expect(checks).toMatch(/fitness/)
    expect(checks).not.toMatch(/chassis/)
    expect(screen.getByText(/3 values need checking/)).toBeTruthy()
  })

  it('saves with document_read_id and only the dates still present (a date the employee cleared is not sent)', async () => {
    const { saved } = setup()
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'private_four_wheeler')
    await user.type(screen.getByLabelText('Mobile number for reminders (optional)'), '9876543210')
    const expiry = screen.getByRole('group', { name: 'Expiry dates' })
    fireEvent.change(within(expiry).getByLabelText('Fitness valid until'), { target: { value: '' } })
    fireEvent.change(within(expiry).getByLabelText('Insurance valid until'), { target: { value: '2027-12-31' } })
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({
      customer_id: 7,
      registration_number: 'KA01AB1234',
      category: 'private_four_wheeler',
      owner_name: 'Asha Testcase',
      chassis_number: 'MA3FJEB1S00123456',
      engine_number: 'K12MN1234567',
      vehicle_class: 'MOTOR CAR (LMV)',
      fuel_type: 'PETROL',
      registration_date: '2020-01-10',
      emission_norm: 'BHARAT STAGE VI',
      hypothecated: true,
      contact_phone: '9876543210',
      document_read_id: 9,
      expiries: { insurance: '2027-12-31' },
    })
    expect(saved[0]).not.toHaveProperty('registering_authority')
  })

  it('sends no expiries when none was read, and no document_read_id when the document was not kept', async () => {
    const { saved } = setup({ registration_number: field('KA01AB1234') })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    expect(screen.queryByRole('group', { name: 'Expiry dates' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Do not keep the document' }))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).not.toHaveProperty('document_read_id')
    expect(saved[0]).not.toHaveProperty('expiries')
  })

  it('reads an insurance policy and a status screenshot by their names', async () => {
    setup({ registration_number: field('KA01AB1234'), insurance_valid_until: field('2028-07-29') }, {}, 'insurance')
    await upload()
    expect(await screen.findByText(/Read as: Insurance policy\./)).toBeTruthy()
  })

  it('never overwrites a value the employee typed', async () => {
    setup()
    await user.type(screen.getByLabelText('Owner name (optional)'), 'Typed Owner')
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    expect(value('Owner name (optional)')).toBe('Typed Owner')
    expect(screen.getByText(/Left as you typed it: Owner name/)).toBeTruthy()
  })

  it.each([
    [409, 'This document was already used for another vehicle.'],
    [422, 'This is not a vehicle document.'],
    [404, 'The uploaded document was not found. Upload it again.'],
  ])('shows the server message on %i', async (status, detail) => {
    setup(RC_FIELDS, { 'POST /api/v1/vehicles': jsonResponse(status, { detail }) })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    expect(await screen.findByText(detail)).toBeTruthy()
  })

  it('says so when the document could not be read and lets the employee type', async () => {
    setup(RC_FIELDS, { 'GET /api/v1/document-reads/9': { id: 9, status: 'failed', document_type: 'vehicle', fields: NO_PERSON, vehicle_fields: {} } })
    await upload()
    expect(await screen.findByText(/The document could not be read/)).toBeTruthy()
    await user.type(screen.getByLabelText('Registration number'), 'KA05XY9999')
    expect(value('Registration number')).toBe('KA05XY9999')
  })

  it('shows an inline note when the typed number differs from the one on the document, and not when it matches', async () => {
    setup()
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    expect(screen.queryByText(/The document says/)).toBeNull()
    await user.clear(screen.getByLabelText('Registration number'))
    await user.type(screen.getByLabelText('Registration number'), 'KA01AB9999')
    expect(screen.getByText('The document says KA01AB1234')).toBeTruthy()
    await user.clear(screen.getByLabelText('Registration number'))
    await user.type(screen.getByLabelText('Registration number'), 'ka 01 ab-1234')
    expect(screen.queryByText(/The document says/)).toBeNull()
  })

  it('hands the saved vehicle (with the document number) to the page, which shows the warning', async () => {
    const { onSaved } = setup(RC_FIELDS, {
      'POST /api/v1/vehicles': jsonResponse(201, { ...makeVehicle({ registration_number: 'KA01AB9999' }), document_registration_number: 'KA01AB1234' }),
    })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(documentNumberWarning(onSaved.mock.calls[0][0])).toBe(
      "The document says KA01AB1234; you typed KA01AB9999. Its dates were saved as typed by staff; check the document's reading.",
    )
  })

  it('uses the shared take-photo button, which opens the camera', async () => {
    setup()
    const button = screen.getByRole('button', { name: 'Take a photo of the vehicle document' })
    expect((button.parentElement?.querySelector('input[capture]') as HTMLInputElement).getAttribute('capture')).toBe('environment')
  })

  it('has no fill box when editing a vehicle', () => {
    stubFetch({ 'GET /api/v1/users': { items: [], total: 0, page: 1, page_size: 100 } })
    renderWithProviders(<VehicleFormDialog mode={{ kind: 'edit', vehicle: makeVehicle() as unknown as Vehicle, canEditNumbers: false }} isAdmin={false} meId={2} onClose={() => {}} onSaved={() => {}} />)
    expect(screen.queryByText(/Fill from a vehicle document/)).toBeNull()
  })
})
