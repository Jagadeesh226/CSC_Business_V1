import { useEffect, useRef, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useBlocker } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ME_KEY } from '../auth/useAuth'

const AUTH_PATHS = ['/login', '/change-password']

/**
 * Warns before the person leaves the page while `dirty`: the browser's own
 * prompt for closing or reloading the tab, and an in-app dialog for links.
 * Sign-out and ended sessions are never blocked.
 */
export function UnsavedWarning({ dirty, message }: { dirty: boolean; message: string }) {
  const qc = useQueryClient()
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!dirty) return false
    if (AUTH_PATHS.includes(nextLocation.pathname)) return false
    if (!qc.getQueryData(ME_KEY)) return false
    return currentLocation.pathname !== nextLocation.pathname
  })
  const stayRef = useRef<HTMLButtonElement>(null)
  const leaveRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const blocked = blocker.state === 'blocked'
  useEffect(() => {
    if (!blocked) return
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
    // The page behind the dialog cannot be reached by keyboard, mouse or screen reader.
    const shell = document.querySelector<HTMLElement>('.shell')
    shell?.setAttribute('inert', '')
    stayRef.current?.focus()
    return () => {
      shell?.removeAttribute('inert')
      const opener = openerRef.current
      if (opener?.isConnected) opener.focus()
    }
  }, [blocked])

  // Nothing is pending any more: let the navigation through.
  useEffect(() => {
    if (!dirty && blocker.state === 'blocked') blocker.proceed()
  }, [dirty, blocker])

  if (!blocked) return null

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      blocker.reset()
    } else if (e.key === 'Tab') {
      // Keep Tab inside the dialog.
      const first = stayRef.current
      const last = leaveRef.current
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first?.focus()
      }
    }
  }

  return createPortal(
    // A click outside is the same as staying.
    <div
      className="dialog-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) blocker.reset()
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="leave-title"
        aria-describedby="leave-text"
        className="dialog card"
        onKeyDown={onKeyDown}
      >
        <h2 id="leave-title">Leave this page?</h2>
        <p id="leave-text">{message}</p>
        <div className="actions">
          <button type="button" className="btn btn-primary" ref={stayRef} onClick={() => blocker.reset()}>
            Stay on this page
          </button>
          <button type="button" className="btn" ref={leaveRef} onClick={() => blocker.proceed()}>
            Leave without saving
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
