import { afterEach, describe, expect, it, vi } from 'vitest'
import { newIdempotencyKey } from './ids'

afterEach(() => vi.unstubAllGlobals())

describe('newIdempotencyKey', () => {
  it('returns a v4 UUID, also when randomUUID is unavailable', () => {
    expect(newIdempotencyKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a.fill(7) })
    const key = newIdempotencyKey()
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})
