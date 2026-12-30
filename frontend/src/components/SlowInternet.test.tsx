import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentDetail } from '../lib/types'
import { patience } from '../lib/api'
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

/** Answers for the preview, one for each time it is asked for. `never`: a connection that froze. */
const never = () => new Promise<Response>(() => {})
const answer = (body: string, type: string) => async () => new Response(body, { headers: { 'Content-Type': type } })
const picture = answer('RIFF', 'image/webp')
function asked(...answers: (() => Promise<Response>)[]) {
  const signals: AbortSignal[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((_: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal)
      return (answers.shift() ?? never)()
    }),
  )
  return signals
}
/** The start of a picture arrives, and then nothing more. */
const halfway = async () =>
  new Response(new ReadableStream({ start: (body) => body.enqueue(new Uint8Array(9)) }), { headers: { 'Content-Type': 'image/webp' } })

describe.each(['image/jpeg', 'application/pdf'])('a document on screen (%s)', (type) => {
  it.each([
    ['before the first byte', never],
    ['half way', halfway],
  ])('that froze %s is asked for again by itself, and the frozen one is given up', async (_, frozen) => {
    const signals = asked(frozen, picture)
    render(<DocumentPreview doc={paper(type)} />)
    await wait(patience.previewMs - 1)
    expect(signals.map((s) => s.aborted)).toEqual([false])
    await wait(1)
    expect(signals.map((s) => s.aborted)).toEqual([true, false])
    expect(screen.getByRole('img', { name: /Preview of card.jpg/ })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is never waited for without a word, and at the end says that it did not come', async () => {
    const signals = asked()
    render(<DocumentPreview doc={paper(type)} />)
    await wait(0)
    expect(screen.getByText('Loading the preview...')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await wait(SLOW_AFTER_MS)
    expect(screen.getByText('Slow internet. The document is still loading.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
    await wait(patience.previewMs * patience.tries)
    expect(signals).toHaveLength(patience.tries)
    expect(signals.every((s) => s.aborted)).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('could not be loaded')
  })

  it('can be asked for again by hand', async () => {
    const signals = asked(never, never, picture)
    render(<DocumentPreview doc={paper(type)} />)
    await wait(SLOW_AFTER_MS)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await wait(0)
    expect(signals.map((s) => s.aborted)).toEqual([true, true, false])
    expect(screen.getByRole('img')).toBeTruthy()
    await wait(SLOW_AFTER_MS * 2)
    expect(screen.queryByText(/Slow internet/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('stops when it is left, so that the next one is not slowed down', async () => {
    const signals = asked()
    const { unmount, rerender } = render(<DocumentPreview doc={paper(type)} />)
    await wait(0)
    rerender(<DocumentPreview doc={paper(type)} />)
    await wait(0)
    expect(signals.map((s) => s.aborted)).toEqual([false])
    unmount()
    expect(signals.map((s) => s.aborted)).toEqual([true])
  })

  it('that arrived can be made larger', async () => {
    asked(picture)
    render(<DocumentPreview doc={paper(type)} />)
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull()
    await wait(0)
    expect(document.querySelector('object')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(document.querySelector('.preview-frame.is-large')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(document.querySelector('.is-large')).toBeNull()
  })
})

describe('a picture the browser cannot draw', () => {
  it('says so and can be asked for again', async () => {
    asked(picture, picture)
    render(<DocumentPreview doc={paper('image/jpeg')} />)
    await wait(0)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await wait(0)
    expect(screen.getByRole('img')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('a PDF', () => {
  it('that the server could not draw is shown by the browser, and one that failed can be asked for again', async () => {
    asked(async () => new Response('no', { status: 500 }), answer('%PDF-1.4', 'application/pdf'))
    render(<DocumentPreview doc={paper('application/pdf')} />)
    await wait(0)
    expect(screen.getByRole('alert').textContent).toContain('could not be loaded')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await wait(0)
    expect(document.querySelector('object')?.getAttribute('data')).toMatch(/^blob:/)
    expect(screen.queryByRole('alert')).toBeNull()
    // The PDF reader of the browser has its own zoom.
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull()
  })
})
