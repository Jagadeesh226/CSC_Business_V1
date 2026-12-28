import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentDetail } from '../lib/types'
import { SLOW_AFTER_MS } from '../lib/useSlow'
import { DocumentPreview } from './DocumentPreview'
import { Loading } from './Status'

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const paper = (content_type: string) =>
  ({ id: 5, filename: 'card.jpg', current_version: 1, content_type, versions: [{ version: 1, content_type }] }) as unknown as DocumentDetail

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('while something loads', () => {
  it('says that the internet is slow only when it takes long', async () => {
    render(<Loading label="Loading customers..." />)
    await wait(SLOW_AFTER_MS - 1)
    expect(screen.queryByText(/Slow internet/)).toBeNull()
    await wait(1)
    expect(screen.getByRole('status').textContent).toContain('Slow internet. Still trying...')
  })

  it('leaves a message that is already shown alone', async () => {
    render(<Loading label="Reading the document. This updates by itself." visible />)
    await wait(SLOW_AFTER_MS * 2)
    expect(screen.queryByText(/Slow internet/)).toBeNull()
  })
})

describe('a document picture', () => {
  it('is never waited for without a word: a slow one can be asked for again', async () => {
    render(<DocumentPreview doc={paper('image/jpeg')} />)
    const first = screen.getByRole('img')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await wait(SLOW_AFTER_MS)
    expect(screen.getByText('Slow internet. The picture is still loading.')).toBeTruthy()
    expect(screen.getByRole('img')).toBe(first) // still arriving

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    const second = screen.getByRole('img')
    expect(second).not.toBe(first)
    expect(second.getAttribute('src')).toBe(first.getAttribute('src'))
    fireEvent.load(second)
    await wait(SLOW_AFTER_MS * 2)
    expect(screen.queryByText(/Slow internet/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('that failed can be asked for again', () => {
    render(<DocumentPreview doc={paper('image/jpeg')} />)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByRole('img')).toBeTruthy()
    expect(screen.queryByText(/could not be shown/)).toBeNull()
  })
})

describe('a PDF', () => {
  it('that failed can be asked for again', async () => {
    const answers = [new Response('no', { status: 500 }), new Response('%PDF-1.4')]
    vi.stubGlobal('fetch', vi.fn(async () => answers.shift()))
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:pdf', revokeObjectURL: () => {} }))
    render(<DocumentPreview doc={paper('application/pdf')} />)
    await wait(0)
    expect(screen.getByRole('alert').textContent).toContain('could not be loaded')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await wait(0)
    expect(document.querySelector('object')?.getAttribute('data')).toBe('blob:pdf')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
