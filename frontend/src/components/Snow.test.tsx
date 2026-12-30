import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SNOW_KEY, isWinter, resetSnowForTests, snowIsOn } from '../lib/snow/choice'
import { adminUser, emptyDashboard, emptyQueue, renderApp, stubFetch, stubViewport } from '../test/utils'
import { Snow, SnowHold } from './Snow'

const december = new Date(2026, 11, 24)
const june = new Date(2026, 5, 10)
const routes = { 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/dashboard': emptyDashboard, 'GET /api/v1/work-queue': emptyQueue, 'GET /api/v1/customers/birthdays': { items: [] } }
const lessMotion = () => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }))

beforeEach(() => {
  localStorage.clear()
  resetSnowForTests()
})
afterEach(() => vi.unstubAllGlobals())

describe('when it snows', () => {
  it('is on in December, January and February until someone picks', () => {
    expect([10, 11, 0, 1, 2].map((m) => isWinter(new Date(2026, m, 15)))).toEqual([false, true, true, true, false])
    expect(snowIsOn(december)).toBe(true)
    expect(snowIsOn(june)).toBe(false)
  })

  it('stays off by itself for people who ask their device for less motion', () => {
    lessMotion()
    expect(snowIsOn(december)).toBe(false)
  })

  it('follows a saved choice in any month', () => {
    localStorage.setItem(SNOW_KEY, 'off')
    expect(snowIsOn(december)).toBe(false)
    localStorage.setItem(SNOW_KEY, 'on')
    expect(snowIsOn(june)).toBe(true)
  })
})

describe('the snow switch', () => {
  it('turns the snow off and on from the top bar and remembers it', async () => {
    localStorage.setItem(SNOW_KEY, 'on')
    stubFetch(routes)
    renderApp('/')
    const user = userEvent.setup()
    const button = await screen.findByRole('button', { name: 'Snow' })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    await user.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(localStorage.getItem(SNOW_KEY)).toBe('off')
    await user.click(button)
    expect(localStorage.getItem(SNOW_KEY)).toBe('on')
  })

  it('is in the account menu on phones', async () => {
    localStorage.setItem(SNOW_KEY, 'on')
    stubViewport(true)
    stubFetch(routes)
    renderApp('/')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Asha Admin/ }))
    expect(screen.queryByRole('button', { name: 'Snow' })).toBeNull()
    const group = within(screen.getByRole('group', { name: 'Snow' }))
    await user.click(group.getByRole('radio', { name: 'Off' }))
    expect(localStorage.getItem(SNOW_KEY)).toBe('off')
  })

  it('draws on canvases that are hidden from screen readers, and none when it is off', () => {
    localStorage.setItem(SNOW_KEY, 'on')
    const on = render(<Snow />)
    const canvases = [...on.container.querySelectorAll('canvas')]
    // The falling snow and the ball; the snow on each card is added by the engine to a hidden layer.
    expect(canvases).toHaveLength(2)
    expect(on.container.querySelector('.snow-land')?.getAttribute('aria-hidden')).toBe('true')
    expect(canvases.every((c) => c.closest('[aria-hidden="true"]'))).toBe(true)
    // The first one, for the falling snow, is the one that styles put behind the page.
    expect(canvases[0].className).toBe('snow-sky')
    on.unmount()
    localStorage.setItem(SNOW_KEY, 'off')
    expect(render(<Snow />).container.querySelector('canvas')).toBeNull()
  })

  it('keeps the snow on New Job in the tab row, which does not scroll with the page', async () => {
    stubFetch(routes)
    renderApp('/')
    const link = await screen.findByRole('link', { name: 'New Job' })
    const hold = link.parentElement?.querySelector(':scope > .snow-hold')
    expect(hold?.getAttribute('aria-hidden')).toBe('true')
    expect(hold?.closest('.nav')).not.toBeNull()
    expect(render(<SnowHold />).container.textContent).toBe('')
  })
})
