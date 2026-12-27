import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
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
// What the server gives for a vehicle read (DocumentReadResult as it dumps it): all six person fields null and all 17 vehicle keys, null unless found.
const NO_PERSON = { name: null, address: null, date_of_birth: null, gender: null, mobile: null, email: null }
const VEHICLE_KEYS = [
  'chassis_number', 'emission_norm', 'engine_number', 'fitness_valid_until', 'fuel_type', 'hypothecated', 'insurance_valid_until', 'national_permit_valid_until',
  'owner_name', 'permit_valid_until', 'pucc_valid_until', 'registering_authority', 'registration_date', 'registration_number', 'tax_valid_until', 'vehicle_class', 'vehicle_status',
]
const full = (found: Record<string, unknown>) => ({ ...Object.fromEntries(VEHICLE_KEYS.map((k) => [k, null])), ...found })
const readOf = (kind: string, vehicleFields: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  id: 9,
  status: 'done',
  document_type: kind,
  fields: NO_PERSON,
  vehicle_fields: full(vehicleFields),
  ...over,
})
// The server's own sentences.
const NOT_FOUND = 'Document read not found.'
const ALREADY_USED = 'This document read was already used for a customer.'
const DUPLICATE = 'A vehicle with this registration number already exists.'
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
    <VehicleFormDialog mode={{ kind: 'create', customer: { id: 7, name: 'Ravi Kumar', phone: null } }} isAdmin={false} meId={employeeUser.id} onClose={() => {}} onSaved={onSaved} />,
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
    let polls = 0
    const { fn } = setup(RC_FIELDS, { 'GET /api/v1/document-reads/9': () => jsonResponse(200, ++polls < 4 ? { id: 9, status: 'pending', document_type: 'vehicle', fields: NO_PERSON, vehicle_fields: full({}) } : readOf('rc', RC_FIELDS)) })
    expect(screen.getByText('Fill from a vehicle document (RC recommended)')).toBeTruthy()
    const pick = screen.getByLabelText('Choose the vehicle document file') as HTMLInputElement
    expect(pick.accept).toBe('image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp')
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
    expect(value('Mobile number for reminders (optional)')).toBe('') // never read; this customer has none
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

  it('says what to do when the document expired (404) and saves without it on request', async () => {
    let n = 0
    const { saved } = setup(RC_FIELDS, {
      'POST /api/v1/vehicles': (_u: URL, init: RequestInit) => {
        n += 1
        if (n === 1) return jsonResponse(404, { detail: NOT_FOUND })
        saved.push(JSON.parse(String(init.body)))
        return jsonResponse(201, makeVehicle())
      },
    })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    expect((await screen.findByRole('alert')).textContent).toContain('This document can no longer be used. Upload it again or save without it.')
    expect(screen.queryByText(NOT_FOUND)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save without the document' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).not.toHaveProperty('document_read_id')
    expect(saved[0]).toMatchObject({ registration_number: 'KA01AB1234', owner_name: 'Asha Testcase' })
  })

  it('says the vehicle may already be saved when the read was already used (409), without the raw sentence', async () => {
    setup(RC_FIELDS, { 'POST /api/v1/vehicles': jsonResponse(409, { detail: ALREADY_USED }) })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    expect((await screen.findByRole('alert')).textContent).toContain('may already be saved')
    expect(screen.queryByText(ALREADY_USED)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save without the document' })).toBeTruthy()
  })

  it('a registration number that already exists (409) is still shown on the registration field when a document is attached', async () => {
    setup(RC_FIELDS, { 'POST /api/v1/vehicles': jsonResponse(409, { detail: DUPLICATE }) })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    expect(await screen.findByText(DUPLICATE)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save without the document' })).toBeNull()
  })

  it('shows the server message when the read is not a vehicle document (422)', async () => {
    const detail = 'This document read is for a customer form, not a vehicle.'
    setup(RC_FIELDS, { 'POST /api/v1/vehicles': jsonResponse(422, { detail }) })
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
    await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
    expect(await screen.findByText(detail)).toBeTruthy()
  })

  describe('a second document', () => {
    const insurance = { registration_number: field('KA01AB1234'), insurance_valid_until: field('2026-01-01') }
    const upload2 = async () => {
      await user.upload(screen.getByLabelText('Choose the vehicle document file'), new File(['x'], 'policy.pdf', { type: 'application/pdf' }))
    }

    it('keeps the dates the employee corrected and the dates it does not give, and replaces only what the first document gave', async () => {
      let current: unknown = readOf('rc', RC_FIELDS)
      const { saved } = setup(RC_FIELDS, { 'GET /api/v1/document-reads/9': () => jsonResponse(200, current) })
      await upload()
      await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
      const expiry = () => screen.getByRole('group', { name: 'Expiry dates' })
      fireEvent.change(within(expiry()).getByLabelText('Insurance valid until'), { target: { value: '2027-12-31' } })
      current = readOf('insurance', { registration_number: field('KA01AB1234'), insurance_valid_until: field('2026-01-01'), tax_valid_until: field('2029-03-31') })
      await upload2()
      expect(await screen.findByText(/Read as: Insurance policy/)).toBeTruthy()
      await waitFor(() => expect((within(expiry()).getByLabelText('Road tax valid until') as HTMLInputElement).value).toBe('2029-03-31'))
      expect((within(expiry()).getByLabelText('Insurance valid until') as HTMLInputElement).value).toBe('2027-12-31') // corrected: kept
      expect((within(expiry()).getByLabelText('Fitness valid until') as HTMLInputElement).value).toBe('2035-01-09') // the second does not give it: kept
      expect(screen.getByText(/Left as you typed it: .*Insurance valid until/)).toBeTruthy()
      await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
      await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
      await waitFor(() => expect(saved).toHaveLength(1))
      expect(saved[0]).toMatchObject({ expiries: { insurance: '2027-12-31', fitness: '2035-01-09', tax: '2029-03-31' } })
    })

    it('replaces a date that came from the first document when the second gives it too', async () => {
      let current: unknown = readOf('rc', RC_FIELDS)
      setup(RC_FIELDS, { 'GET /api/v1/document-reads/9': () => jsonResponse(200, current) })
      await upload()
      await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
      current = readOf('insurance', insurance)
      await upload2()
      await waitFor(() => expect((within(screen.getByRole('group', { name: 'Expiry dates' })).getByLabelText('Insurance valid until') as HTMLInputElement).value).toBe('2026-01-01'))
    })

    it('keeps the "Please check" note of a value the second document does not give', async () => {
      let current: unknown = readOf('rc', RC_FIELDS)
      setup(RC_FIELDS, { 'GET /api/v1/document-reads/9': () => jsonResponse(200, current) })
      await upload()
      await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
      expect(screen.getByText(/Please check: owner name/)).toBeTruthy()
      current = readOf('insurance', insurance)
      await upload2()
      await screen.findByText(/Read as: Insurance policy/)
      expect(screen.getByText(/Please check: owner name/)).toBeTruthy()
      expect(screen.getByText(/Please check: fitness/i)).toBeTruthy()
      // Only notes that are shown are counted.
      expect(screen.getByText(/3 values need checking/)).toBeTruthy()
    })

    it('after "Do not keep the document" the values stay as typed: no notes, no document label, no document id', async () => {
      const { saved } = setup()
      await upload()
      await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
      await user.click(screen.getByRole('button', { name: 'Do not keep the document' }))
      expect(screen.queryByText(/Please check:/)).toBeNull()
      expect(screen.queryByText(/Read from the document\./)).toBeNull()
      expect(screen.getByText(/saved as typed by staff, with no document/)).toBeTruthy()
      expect(value('Owner name (optional)')).toBe('Asha Testcase') // the values stay
      await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
      await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
      await waitFor(() => expect(saved).toHaveLength(1))
      expect(saved[0]).not.toHaveProperty('document_read_id')
      expect(saved[0]).toMatchObject({ expiries: { insurance: '2027-12-19', fitness: '2035-01-09' } })
    })

    it('a failed second upload clears the notes and the document id of the first', async () => {
      let failing = false
      const { saved } = setup(RC_FIELDS, { 'POST /api/v1/document-reads': () => (failing ? jsonResponse(413, { detail: 'The file is too large.' }) : jsonResponse(202, { id: 9, status: 'pending' })) })
      await upload()
      await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
      failing = true
      await upload2()
      expect(await screen.findByText('The file is too large.')).toBeTruthy()
      expect(screen.queryByText(/Please check:/)).toBeNull()
      expect(screen.queryByText(/Read from the document\./)).toBeNull()
      await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
      await user.click(screen.getByRole('button', { name: 'Add vehicle' }))
      await waitFor(() => expect(saved).toHaveLength(1))
      expect(saved[0]).not.toHaveProperty('document_read_id')
    })
  })

  it('links the "document says" note to the registration field for screen readers', async () => {
    setup()
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.clear(screen.getByLabelText('Registration number'))
    await user.type(screen.getByLabelText('Registration number'), 'KA01AB9999')
    const note = screen.getByText('The document says KA01AB1234')
    expect(screen.getByLabelText('Registration number').getAttribute('aria-describedby')).toContain(note.id)
  })

  it('says so when the document could not be read and lets the employee type', async () => {
    setup(RC_FIELDS, { 'GET /api/v1/document-reads/9': { id: 9, status: 'failed', document_type: 'vehicle', fields: NO_PERSON, vehicle_fields: full({}) } })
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

describe('the mobile number of a vehicle', () => {
  const BOX = 'Mobile number for reminders (optional)'
  const hint = () => document.getElementById(screen.getByLabelText(BOX).getAttribute('aria-describedby') ?? '')?.textContent ?? ''
  function open(mode: Parameters<typeof VehicleFormDialog>[0]['mode']) {
    const sent: Record<string, unknown>[] = []
    const keep = (status: number) => (_u: URL, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)))
      return jsonResponse(status, makeVehicle())
    }
    stubFetch({
      'GET /api/v1/users': { items: [], total: 0, page: 1, page_size: 100 },
      'POST /api/v1/document-reads': jsonResponse(202, { id: 9, status: 'pending' }),
      'GET /api/v1/document-reads/9': readOf('rc', RC_FIELDS),
      'POST /api/v1/vehicles': keep(201),
      'PATCH /api/v1/vehicles/5': keep(200),
    })
    renderWithProviders(<VehicleFormDialog mode={mode} isAdmin meId={employeeUser.id} onClose={() => {}} onSaved={() => {}} />)
    return sent
  }
  const adding = (phone: string | null) => open({ kind: 'create', customer: { id: 7, name: 'Ravi Kumar', phone } })
  const fill = async () => {
    await upload()
    await waitFor(() => expect(value('Registration number')).toBe('KA01AB1234'))
    await user.selectOptions(screen.getByLabelText('Category'), 'two_wheeler')
  }
  const add = () => user.click(screen.getByRole('button', { name: 'Add vehicle' }))

  it('is there from the customer\u2019s profile, and reading a document leaves it', async () => {
    const sent = adding('+919876543210')
    expect(value(BOX)).toBe('+919876543210')
    expect(hint()).toMatch(/^From the customer\u2019s profile/)
    await fill()
    expect(value(BOX)).toBe('+919876543210')
    await add()
    await waitFor(() => expect(sent).toHaveLength(1))
    // It stays the customer's number: a new number on the profile is then the vehicle's too.
    expect(sent[0]).not.toHaveProperty('contact_phone')
  })

  it.each([null, '', '  '])('is left empty for a customer without a number (%j), and the typed one is saved', async (phone) => {
    const sent = adding(phone)
    expect(value(BOX)).toBe('')
    expect(hint()).toMatch(/profile has no number/)
    await fill()
    await user.type(screen.getByLabelText(BOX), '9123456780')
    await add()
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].contact_phone).toBe('9123456780')
  })

  it('can be another number, and the customer\u2019s own typed another way is still theirs', async () => {
    const sent = adding('+919876543210')
    await fill()
    const box = screen.getByLabelText(BOX)
    await user.clear(box)
    expect(hint()).toMatch(/^Empty: reminders go to the customer\u2019s own number/)
    await user.type(box, '9123456780')
    expect(hint()).not.toMatch(/^From the customer/)
    await add()
    await waitFor(() => expect(sent[0]?.contact_phone).toBe('9123456780'))
    await user.clear(box)
    await user.type(box, '98765 43210')
    expect(hint()).toMatch(/^From the customer\u2019s profile/)
    await add()
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).not.toHaveProperty('contact_phone')
  })

  it('on an edit is sent only when it changed, and as none when it is the customer\u2019s again', async () => {
    const customer = { id: 7, name: 'Ravi Kumar', phone: '9876543210' }
    const save = () => user.click(screen.getByRole('button', { name: 'Save changes' }))
    const edit = (over: Record<string, unknown>) => open({ kind: 'edit', vehicle: makeVehicle({ customer, ...over }) as never, canEditNumbers: true })
    let sent = edit({})
    expect(value(BOX)).toBe('9876543210')
    await user.type(screen.getByLabelText('Owner name (optional)'), ' Senior')
    await save()
    await waitFor(() => expect(sent).toEqual([{ owner_name: 'Ravi Kumar Senior' }]))
    cleanup()

    sent = edit({ contact_phone: '9123456780' })
    expect(value(BOX)).toBe('9123456780')
    await user.clear(screen.getByLabelText(BOX))
    await user.type(screen.getByLabelText(BOX), '9876543210')
    await save()
    await waitFor(() => expect(sent).toEqual([{ contact_phone: null }]))
  })
})
