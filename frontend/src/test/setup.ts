import { afterEach, beforeEach, vi } from 'vitest'
import { cleanup, configure } from '@testing-library/react'

// jsdom is slow when many test files run at once: wait longer before giving up.
configure({ asyncUtilTimeout: 2000 })

// A React error (for example invalid DOM nesting) must fail the test, not scroll past.
const consoleErrors: string[] = []
beforeEach(() => {
  consoleErrors.length = 0
  // jsdom has no local addresses for files.
  URL.createObjectURL ??= () => 'blob:test'
  URL.revokeObjectURL ??= () => {}
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map(String).join(' '))
  })
})

afterEach(() => {
  cleanup()
  vi.mocked(console.error).mockRestore()
  if (consoleErrors.length > 0) throw new Error(`console.error was called:\n${consoleErrors.join('\n')}`)
})
