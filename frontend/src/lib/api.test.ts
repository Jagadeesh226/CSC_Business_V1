import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, asDuplicateConflict, getFile, postBlob, setApiHandlers } from './api'
import { jsonResponse } from '../test/utils'

function lastCall(fn: ReturnType<typeof vi.fn>) {
  const [url, init] = fn.mock.calls[fn.mock.calls.length - 1] as [string, RequestInit]
  return { url, init, headers: init.headers as Record<string, string> }
}

describe('api client', () => {
  beforeEach(() => {
    document.cookie = 'csc_csrf=token-123'
    setApiHandlers({})
  })
  afterEach(() => {
    document.cookie = 'csc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    vi.unstubAllGlobals()
  })

  it('sends credentials and no CSRF header on GET, with query params', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { items: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await api.get('/api/v1/customers', { query: { search: 'ravi', page_size: 5 } })
    const { url, init, headers } = lastCall(fetchMock)
    expect(url).toBe('/api/v1/customers?search=ravi&page_size=5')
    expect(init.credentials).toBe('include')
    expect(headers['X-CSRF-Token']).toBeUndefined()
  })

  it('sends the CSRF header from the csc_csrf cookie on non-GET requests', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {}))
    vi.stubGlobal('fetch', fetchMock)
    await api.post('/api/v1/auth/logout')
    const { init, headers } = lastCall(fetchMock)
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(headers['X-CSRF-Token']).toBe('token-123')
  })

  it('401 becomes a session-ended error and calls the handler', async () => {
    const onSessionEnded = vi.fn()
    setApiHandlers({ onSessionEnded })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { detail: 'Not authenticated' })))
    const err = await api.get('/api/v1/dashboard').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).message).toBe('Your session has ended. Please sign in again.')
    expect(onSessionEnded).toHaveBeenCalledOnce()
  })

  it('429 keeps the server message and reads Retry-After as seconds', async () => {
    const res = (headers: Record<string, string>) =>
      new Response(JSON.stringify({ detail: 'Too many failed sign-in attempts.' }), { status: 429, headers: { 'Content-Type': 'application/json', ...headers } })
    const post = () => api.post('/api/v1/auth/login', { body: { email: 'a@example.com', password: 'x' }, public: true }).catch((e: unknown) => e) as Promise<ApiError>
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res({ 'Retry-After': '299' })))
    const err = await post()
    expect(err.status).toBe(429)
    expect(err.message).toBe('Too many failed sign-in attempts.')
    expect(err.retryAfter).toBe(299)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res({})))
    expect((await post()).retryAfter).toBeUndefined()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res({ 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' })))
    expect((await post()).retryAfter).toBeUndefined()
  })

  it('a public 401 keeps the server message and does not end the session', async () => {
    const onSessionEnded = vi.fn()
    setApiHandlers({ onSessionEnded })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { detail: 'Invalid email or password.' })))
    const err = await api
      .post('/api/v1/auth/login', { body: { email: 'a@example.com', password: 'x' }, public: true })
      .catch((e: unknown) => e)
    expect((err as ApiError).message).toBe('Invalid email or password.')
    expect(onSessionEnded).not.toHaveBeenCalled()
  })

  it('403 "change your password first" triggers the password handler', async () => {
    const onPasswordChangeRequired = vi.fn()
    setApiHandlers({ onPasswordChangeRequired })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(403, { detail: 'You must change your password first.' })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.kind).toBe('password_change_required')
    expect(onPasswordChangeRequired).toHaveBeenCalledOnce()
  })

  it('other 403 shows a plain message, not the server text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(403, { detail: 'Admin access required.' })))
    const err = (await api.get('/api/v1/users').catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe("You don't have access to this.")
  })

  it.each([404, 409, 410])('%i uses the server detail text', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(status, { detail: 'Server says no.' })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.status).toBe(status)
    expect(err.message).toBe('Server says no.')
  })

  it('409 keeps the parsed body and narrows to the duplicate conflict', async () => {
    const body = {
      detail: 'This customer may already exist.',
      possible_duplicates: [{ id: 7, name: 'Ravi Kumar', phone_masked: 'XXXXXX3210', created_at: '2026-11-01T00:00:00Z' }],
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(409, body)))
    const err = (await api
      .post('/api/v1/customers', { body: { name: 'Ravi', allow_duplicate: false } })
      .catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe('This customer may already exist.')
    expect(err.body).toEqual(body)
    expect(asDuplicateConflict(err)?.possible_duplicates[0].id).toBe(7)
  })

  it('a 409 without matches, or another status, is not a duplicate conflict', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(409, { detail: 'Job is closed.' })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(asDuplicateConflict(err)).toBeNull()
    expect(asDuplicateConflict(new Error('x'))).toBeNull()
    expect(asDuplicateConflict(new ApiError('http', 500, 'x', {}, undefined, { possible_duplicates: [{}] }))).toBeNull()
  })

  it('422 maps validation items to field messages', async () => {
    const detail = [
      { loc: ['body', 'new_password'], msg: 'String should have at least 10 characters', type: 'x' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(422, { detail })))
    const err = (await api
      .post('/api/v1/auth/change-password', { body: { current_password: 'a', new_password: 'b' } })
      .catch((e: unknown) => e)) as ApiError
    expect(err.kind).toBe('validation')
    expect(err.fieldErrors).toEqual({ new_password: 'String should have at least 10 characters' })
    expect(err.message).toBe('String should have at least 10 characters')
  })

  it('422 with a string detail uses it as the message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(422, { detail: 'Bad input.' })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe('Bad input.')
  })

  it('network failure becomes a friendly error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.kind).toBe('network')
    expect(err.message).toBe("Can't reach the server. Check your connection.")
  })

  it('never shows an HTML error page', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Boom</html>', { status: 500 })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.message).not.toContain('<')
  })

  it('maps the CSRF 403 to a refresh-your-session message and ends the session', async () => {
    const onSessionEnded = vi.fn()
    setApiHandlers({ onSessionEnded })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(403, { detail: 'Missing or invalid CSRF token.' })))
    const err = (await api.post('/api/v1/auth/logout').catch((e: unknown) => e)) as ApiError
    expect(err.kind).toBe('session_ended')
    expect(err.message).toBe('Your session needs refreshing. Please sign in again.')
    expect(onSessionEnded).toHaveBeenCalledWith('Your session needs refreshing. Please sign in again.')
  })

  it.each([502, 503, 504])('%i with a non-JSON body is reported as unreachable', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Bad gateway</html>', { status })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.kind).toBe('network')
    expect(err.message).toBe("Can't reach the server. Check your connection.")
  })

  it("keeps the backend's own JSON 503 message", async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(503, { detail: 'Document storage is not configured.' })))
    const err = (await api.get('/api/v1/dashboard').catch((e: unknown) => e)) as ApiError
    expect(err.message).toBe('Document storage is not configured.')
  })

  it('fills path parameters and escapes them', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {}))
    vi.stubGlobal('fetch', fetchMock)
    await api.get('/api/v1/customers/{customer_id}', { params: { customer_id: 12 } })
    expect(lastCall(fetchMock).url).toBe('/api/v1/customers/12')
  })

  it('throws a clear error when a path parameter is missing', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    // @ts-expect-error the contract requires customer_id, so the types reject this call
    const result = api.get('/api/v1/customers/{customer_id}')
    await expect(result).rejects.toThrow('Missing path parameter "customer_id"')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rethrows an aborted request as is, not as a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')))
    const err = await api.get('/api/v1/dashboard').catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(ApiError)
    expect((err as DOMException).name).toBe('AbortError')
  })
})

describe('api headers and postBlob', () => {
  beforeEach(() => {
    document.cookie = 'csc_csrf=token-123'
    setApiHandlers({})
  })
  afterEach(() => {
    document.cookie = 'csc_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    vi.unstubAllGlobals()
  })

  it('sends extra headers such as Idempotency-Key with the CSRF header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {}))
    vi.stubGlobal('fetch', fetchMock)
    await api.post('/api/v1/auth/logout', { headers: { 'Idempotency-Key': 'abc-12345' } })
    const { headers } = lastCall(fetchMock)
    expect(headers['Idempotency-Key']).toBe('abc-12345')
    expect(headers['X-CSRF-Token']).toBe('token-123')
  })

  it('postBlob posts with CSRF and returns the file', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('%PDF', { status: 200, headers: { 'Content-Type': 'application/pdf' } }))
    vi.stubGlobal('fetch', fetchMock)
    const blob = await postBlob('/api/v1/receipts/{receipt_id}/print', { params: { receipt_id: 5 } })
    const { url, init, headers } = lastCall(fetchMock)
    expect(url).toBe('/api/v1/receipts/5/print')
    expect(init.method).toBe('POST')
    expect(headers['X-CSRF-Token']).toBe('token-123')
    expect(blob.size).toBe(4)
  })

  it('postBlob maps errors like the other helpers', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(404, { detail: 'Receipt not found.' })))
    await expect(postBlob('/api/v1/receipts/{receipt_id}/print', { params: { receipt_id: 5 } })).rejects.toMatchObject({ status: 404, message: 'Receipt not found.' })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('x')))
    await expect(postBlob('/api/v1/receipts/{receipt_id}/print', { params: { receipt_id: 5 } })).rejects.toMatchObject({ kind: 'network' })
  })

  it('put sends the body as JSON with CSRF', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {}))
    vi.stubGlobal('fetch', fetchMock)
    await api.put('/api/v1/vehicles/{vehicle_id}/expiries/{expiry_type}', {
      params: { vehicle_id: 5, expiry_type: 'pucc' },
      body: { valid_until: '2027-01-15' },
    })
    const { url, init, headers } = lastCall(fetchMock)
    expect(url).toBe('/api/v1/vehicles/5/expiries/pucc')
    expect(init.method).toBe('PUT')
    expect(headers['X-CSRF-Token']).toBe('token-123')
    expect(headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual({ valid_until: '2027-01-15' })
  })

  it('getFile returns the file and the plain file name the server suggests', async () => {
    const reply = (disposition?: string) =>
      vi.fn().mockResolvedValue(new Response('PK', { status: 200, headers: disposition ? { 'Content-Disposition': disposition } : {} }))
    vi.stubGlobal('fetch', reply('attachment; filename="vehicles-2026.xlsx"'))
    expect((await getFile('/api/v1/reports/vehicles.xlsx')).filename).toBe('vehicles-2026.xlsx')
    vi.stubGlobal('fetch', reply('attachment; filename="../../etc/passwd"'))
    expect((await getFile('/api/v1/reports/vehicles.xlsx')).filename).toBe('passwd')
    vi.stubGlobal('fetch', reply())
    const none = await getFile('/api/v1/reports/vehicles.xlsx')
    expect(none.filename).toBeNull()
    expect(none.blob.size).toBe(2)
  })
})
