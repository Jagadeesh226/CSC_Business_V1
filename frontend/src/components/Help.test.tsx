import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Help } from './Help'

const css = readFileSync(join(process.cwd(), 'src', 'styles', 'base.css'), 'utf8')

function setup() {
  render(
    <div>
      <button type="button">Elsewhere</button>
      <Help label="About reminders">
        <p>Reminders are vehicle dates.</p>
      </Help>
    </div>,
  )
  const details = document.querySelector('details.help') as HTMLDetailsElement
  const summary = details.querySelector('summary') as HTMLElement
  return { details, summary }
}

describe('Help', () => {
  it('is a "?" with a name, and its text stays in the page while closed', () => {
    const { details, summary } = setup()
    expect(summary.textContent).toBe('About reminders')
    expect(summary.getAttribute('title')).toBe('About reminders')
    expect(details.open).toBe(false)
    expect(screen.getByText('Reminders are vehicle dates.')).toBeTruthy()
  })

  it('opens on click, closes on Escape and gives focus back to the "?"', async () => {
    const { details, summary } = setup()
    await userEvent.click(summary)
    expect(details.open).toBe(true)
    await userEvent.keyboard('{Escape}')
    expect(details.open).toBe(false)
    expect(document.activeElement).toBe(summary)
  })

  it('closes on a click outside, but not on a click inside the note', async () => {
    const { details, summary } = setup()
    await userEvent.click(summary)
    await userEvent.click(screen.getByText('Reminders are vehicle dates.'))
    expect(details.open).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Elsewhere' }))
    expect(details.open).toBe(false)
  })

  it('nudges the note left when it would pass the right edge of the window', () => {
    const { details } = setup()
    const body = details.querySelector('.help-body') as HTMLElement
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 400 })
    body.getBoundingClientRect = () => ({ left: 200, right: 520, top: 0, bottom: 100, width: 320, height: 100, x: 200, y: 0, toJSON() {} })
    details.open = true
    fireEvent(details, new Event('toggle'))
    // 520 - (400 - 16) = 136 too far right: moved 136px left (still 64px from the left edge).
    expect(body.style.getPropertyValue('--help-shift')).toBe('-136px')
    Reflect.deleteProperty(document.documentElement, 'clientWidth')
  })

  it('keeps the note inside the window by its CSS rules', () => {
    const rule = (selector: string) => css.match(new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[2] ?? ''
    const body = rule('.help-body')
    expect(body).toContain('left: 0;')
    expect(body).toContain('max-width: min(22rem, calc(100vw - 2rem));')
    expect(body).toContain('transform: translateX(var(--help-shift, 0px));')
    expect(body).toMatch(/z-index: 3;/) // under the sticky tab row (z-index 4)
    // No rule pins it to the right of the "?" (that pushed it off the left edge).
    expect(css).not.toMatch(/\.help-body[^{]*\{[^}]*\bright: 0/)
    // Phones: a sheet fixed inside the screen, above the bottom bar.
    const phone = css.match(/@media screen and \(max-width: 767\.98px\) \{\s*\.help-body \{([^}]*)\}/)?.[1] ?? ''
    expect(phone).toContain('position: fixed;')
    expect(phone).toContain('left: var(--space-4); right: var(--space-4);')
    expect(phone).toContain('max-width: none;')
  })
})
