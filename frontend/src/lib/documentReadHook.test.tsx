import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { jsonResponse, stubFetch } from '../test/utils'
import { useDocumentRead } from './documentRead'

afterEach(() => vi.unstubAllGlobals())

describe('useDocumentRead after the component is gone', () => {
  it('sends nothing when a photo that was still being prepared is handed over late', async () => {
    document.cookie = 'csc_csrf=tok'
    const fn = stubFetch({ 'POST /api/v1/document-reads': jsonResponse(202, { id: 9, status: 'pending' }) })
    const { result, unmount } = renderHook(() => useDocumentRead(() => {}))
    unmount()
    await result.current.start(new File(['x'], 'rc.png', { type: 'image/png' }), 'vehicle')
    expect(fn).not.toHaveBeenCalled()
  })
})
