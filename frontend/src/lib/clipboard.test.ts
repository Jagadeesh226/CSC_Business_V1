import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyText } from './clipboard'

const withExec = (fn: () => boolean) => Object.defineProperty(document, 'execCommand', { value: fn, configurable: true })
const withClipboard = (writeText: (t: string) => Promise<void>) =>
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

afterEach(() => {
  Reflect.deleteProperty(document, 'execCommand')
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('copyText', () => {
  it('puts the text on the clipboard before the click is over', () => {
    const setData = vi.fn()
    withExec(() => {
      const e = new Event('copy', { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'clipboardData', { value: { setData } })
      document.dispatchEvent(e)
      return true
    })
    void copyText('GA01AB1234')
    expect(setData).toHaveBeenCalledWith('text/plain', 'GA01AB1234')
  })

  it('uses the clipboard API when the copy event does not run', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    withExec(() => false)
    withClipboard(writeText)
    expect(await copyText('GA01AB1234')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('GA01AB1234')
  })

  it('says when nothing could be copied', async () => {
    withClipboard(() => Promise.reject(new Error('refused')))
    expect(await copyText('GA01AB1234')).toBe(false)
  })
})
