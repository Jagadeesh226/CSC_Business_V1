import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useReveal } from './hooks'

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
})

function tab(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

describe('useReveal', () => {
  it('removes its visibilitychange listener when the component goes away', () => {
    const added: unknown[] = []
    const removed: unknown[] = []
    const add = document.addEventListener.bind(document)
    const remove = document.removeEventListener.bind(document)
    const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((type: string, l: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
      if (type === 'visibilitychange') added.push(l)
      add(type, l, o)
    })
    const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((type: string, l: EventListenerOrEventListenerObject, o?: boolean | EventListenerOptions) => {
      if (type === 'visibilitychange') removed.push(l)
      remove(type, l, o)
    })
    const { unmount } = renderHook(() => useReveal(async () => 'secret'))
    expect(added).toHaveLength(1)
    expect(removed).toHaveLength(0)
    unmount()
    addSpy.mockRestore()
    removeSpy.mockRestore()
    expect(removed).toEqual(added)
  })

  it('calls onAutoHide only when something was revealed or is being revealed', async () => {
    const onAutoHide = vi.fn()
    const { result } = renderHook(() => useReveal(async () => 'secret', onAutoHide))
    tab('hidden')
    tab('visible')
    expect(onAutoHide).not.toHaveBeenCalled() // nothing revealed: nothing to drop
    await act(async () => {
      await result.current.reveal()
    })
    expect(result.current.data).toBe('secret')
    tab('hidden')
    expect(onAutoHide).toHaveBeenCalledTimes(1)
    expect(result.current.data).toBeNull()
    tab('visible')
    tab('hidden')
    expect(onAutoHide).toHaveBeenCalledTimes(1) // already dropped
  })

  it('does not call onAutoHide after an explicit hide', async () => {
    const onAutoHide = vi.fn()
    const { result } = renderHook(() => useReveal(async () => 'secret', onAutoHide))
    await act(async () => {
      await result.current.reveal()
    })
    act(() => result.current.hide())
    tab('hidden')
    expect(onAutoHide).not.toHaveBeenCalled()
  })
})
