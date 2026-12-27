import { useEffect, useLayoutEffect, useState } from 'react'

const NOT_TYPED = new Set(['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'range', 'color', 'image'])

/** True for elements that bring up the on-screen keyboard (or a picker in its place). */
export function isTextEntry(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  return el instanceof HTMLInputElement && !NOT_TYPED.has(el.type)
}

/** The on-screen keyboard takes this much of the screen or more when it is up. */
const KEYBOARD_SHARE = 0.25

/**
 * True while the person is typing on a phone: a text field has focus, or the
 * visible area has shrunk under the on-screen keyboard. Also marks <html> with
 * the class "typing", so CSS can move fixed and sticky bars out of the way.
 */
export function useTyping(): boolean {
  const [focused, setFocused] = useState(() => isTextEntry(document.activeElement))
  const [keyboard, setKeyboard] = useState(false)

  useEffect(() => {
    const onFocus = () => setFocused(isTextEntry(document.activeElement))
    // Focus leaving a field moves to the next element (or body) before focusout ends.
    const onBlur = () => window.setTimeout(onFocus, 0)
    document.addEventListener('focusin', onFocus)
    document.addEventListener('focusout', onBlur)
    const vv = window.visualViewport
    const onResize = () => {
      if (vv) setKeyboard(window.innerHeight - vv.height > window.innerHeight * KEYBOARD_SHARE)
    }
    vv?.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('focusout', onBlur)
      vv?.removeEventListener('resize', onResize)
    }
  }, [])

  const typing = focused || keyboard
  // In the same step as the bar itself, so the page never moves a moment before or after it.
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('typing', typing)
    return () => document.documentElement.classList.remove('typing')
  }, [typing])
  return typing
}
