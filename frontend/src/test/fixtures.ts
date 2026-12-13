import type { Job } from '../lib/types'

export const page = <T,>(items: T[], extra: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  page: 1,
  page_size: 20,
  total_pages: 1,
  ...extra,
})

export const customer = {
  id: 7,
  name: 'Ravi Kumar',
  phone: '9876543210',
  email: 'ravi@example.com',
  address: '12 Test Street',
  notes: null,
  date_of_birth: null,
  gender: null,
  visit_count: 0,
  last_visit_at: null,
  created_at: '2026-11-01T00:00:00Z',
}
export const customerSummary = {
  id: 7,
  name: 'Ravi Kumar',
  phone: '9876543210',
  phone_masked: '9876543210',
  visit_count: 0,
  last_visit_at: null,
  created_at: '2026-11-01T00:00:00Z',
}

export const service = {
  id: 3,
  category: { id: 1, name: 'Transport', code: 'TRN', tab: 'departments' as const },
  name: 'RC renewal',
  code: 'RC',
  description: null,
  fee_type: 'fixed' as const,
  default_service_fee: '250.00',
  requires_vehicle: false,
  is_active: true,
  sort_order: 1,
  logo_version: null,
  recent_job_count: 0,
}
export const category = {
  id: 1,
  name: 'Transport',
  code: 'TRN',
  description: null,
  is_active: true,
  sort_order: 1,
  tab: 'departments' as const,
  logo_version: null,
  recent_job_count: 0,
}
export const requirements = [
  {
    id: 1,
    document_type: { id: 11, code: 'aadhaar', name: 'Aadhaar card', sensitivity: 'sensitive' },
    is_required: true,
    allow_multiple: false,
    is_active: true,
    description: null,
    sort_order: 1,
    created_at: '2026-11-01T00:00:00Z',
  },
]

export function makeJob(over: Partial<Job> = {}): Job {
  return {
    id: 21,
    job_number: 'J-0021',
    title: 'RC renewal',
    description: null,
    status: 'pending',
    due_date: '2026-12-05',
    created_by: 2,
    created_at: '2026-11-28T05:00:00Z',
    customer: { id: 7, name: 'Ravi Kumar', phone: '9876543210' },
    service: { id: 3, name: 'RC renewal', code: 'RC' },
    assignees: [{ id: 2, name: 'Ravi Employee' }],
    allowed_next_statuses: ['completed'],
    latest_remark: null,
    follow_up_at: null,
    follow_up_due: false,
    document_progress: { required_total: 1, verified: 0, to_review: 0, processing: 0, rejected: 0, missing: 1, complete: false },
    payment_summary: { fees_total: '0.00', paid: '0.00', balance: '0.00', state: 'no_fees' },
    vehicle: null,
    ...over,
  }
}

export function makeChecklist(status?: string) {
  return {
    items: [
      {
        id: 31,
        document_type_id: 11,
        document_type_code: 'aadhaar',
        document_type_name: 'Aadhaar card',
        sensitivity: 'sensitive',
        is_required: true,
        needs_verification: true,
        allow_multiple: false,
        state: status ? 'pending' : 'missing',
        documents: status ? [{ id: 90, filename: 'aadhaar.pdf', status, current_version: 1 }] : [],
      },
    ],
    required_total: 1,
    required_verified: status === 'verified' ? 1 : 0,
    complete: status === 'verified',
  }
}

export const noFees = { items: [], totals: { expense: '0.00', department: '0.00', total: '0.00' } }

export function makeExpiry(over: Record<string, unknown> = {}) {
  return {
    expiry_type: 'insurance',
    valid_until: '2026-12-20',
    days_left: 21,
    source: 'manual',
    source_document_id: null,
    recorded_by: { id: 2, name: 'Ravi Employee' },
    recorded_at: '2026-11-20T05:00:00Z',
    ...over,
  }
}

/** A vehicle as the server returns it: chassis and engine in full (nothing is masked). */
export function makeVehicle(over: Record<string, unknown> = {}) {
  return {
    id: 5,
    customer: { id: 7, name: 'Ravi Kumar' },
    registration_number: 'KA01AB1234',
    category: 'two_wheeler',
    owner_name: 'Ravi Kumar',
    chassis_number: 'MA3EXAMPLE654321',
    engine_number: 'ENG998877',
    identifiers_masked: false,
    assigned_to: { id: 2, name: 'Ravi Employee' },
    contact_phone: null,
    contact_phone_source: null,
    challan_status: 'unknown',
    challan_checked_at: null,
    is_active: true,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    expiries: [makeExpiry()],
    ...over,
  }
}

export function makeReminder(over: Record<string, unknown> = {}) {
  return {
    id: 81,
    vehicle: { id: 5, registration_number: 'KA01AB1234', customer_id: 7, customer_name: 'Ravi Kumar', assigned_to: { id: 2, name: 'Ravi Employee' } },
    expiry_type: 'insurance',
    valid_until: '2026-12-20',
    days_left: 21,
    status: 'ready_to_send',
    whatsapp_link: 'https://wa.me/919876543210?text=Hello',
    created_at: '2026-11-20T05:00:00Z',
    closed_at: null,
    closed_by: null,
    close_reason: null,
    ...over,
  }
}

export function makeLookup(over: Record<string, unknown> = {}) {
  return {
    id: 91,
    vehicle_id: 5,
    status: 'queued',
    provider: 'fake',
    requested_by: { id: 2, name: 'Ravi Employee' },
    created_at: '2026-11-29T05:00:00Z',
    finished_at: null,
    failure_reason: null,
    result: null,
    captcha_expires_at: null,
    ...over,
  }
}

export function makeNotification(over: Record<string, unknown> = {}) {
  return {
    id: 301,
    kind: 'job_assigned',
    reminder_id: null,
    job_id: 12,
    document_id: null,
    vehicle_lookup_id: null,
    report_export_id: null,
    task_type: null,
    occurrences: 1,
    title: 'New job for you: JOB-0012',
    body: 'Licence renewal for Ravi Kumar.',
    created_at: '2026-11-29T05:00:00Z',
    read_at: null,
    ...over,
  }
}

export function notificationList(items: unknown[], unread: number, extra: Record<string, unknown> = {}) {
  return { items, unread, total: items.length, page: 1, page_size: 20, total_pages: items.length ? 1 : 0, ...extra }
}

export function makeExport(over: Record<string, unknown> = {}) {
  return {
    id: 41,
    kind: 'vehicles',
    status: 'completed',
    filters: { due_within_days: 30, include_inactive: false, customer_id: null, include_whatsapp: false },
    row_count: 120,
    filename: 'vehicles-2026-11-29.xlsx',
    file_size: 20480,
    failure_reason: null,
    download_count: 0,
    created_at: '2026-11-29T05:00:00Z',
    finished_at: '2026-11-29T05:01:00Z',
    expires_at: '2099-01-01T05:01:00Z',
    last_downloaded_at: null,
    ...over,
  }
}
