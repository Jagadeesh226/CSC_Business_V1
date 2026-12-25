import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MoreFilters } from './MoreFilters'
import { adminUser, employeeUser, jsonResponse, renderApp, stubFetch, stubViewport } from '../test/utils'
import { page } from '../test/fixtures'

afterEach(() => vi.unstubAllGlobals())

function Filters({ onClear, count = 2 }: { onClear?: () => void; count?: number }) {
  return (
    <form aria-label="Filter things">
      <label>
        Search
        <input type="search" />
      </label>
      <MoreFilters activeCount={count} onClear={onClear}>
        <label>
          Status
          <select>
            <option>Any</option>
          </select>
        </label>
      </MoreFilters>
    </form>
  )
}

describe('MoreFilters', () => {
  it('on wider screens shows the filters and Clear filters as before, with no Filters button', () => {
    stubViewport(false)
    render(<Filters onClear={() => {}} />)
    expect(screen.getByLabelText('Status')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull()
  })

  it('on phones folds the filters behind a button that counts those in use; the search stays', async () => {
    stubViewport(true)
    const onClear = vi.fn()
    render(<Filters onClear={onClear} />)
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeTruthy()
    const toggle = screen.getByRole('button', { name: 'Filters, 2 in use' })
    expect(toggle.textContent).toBe('Filters2')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const panel = document.getElementById(toggle.getAttribute('aria-controls') as string) as HTMLElement
    expect(panel.hidden).toBe(true)
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull() // hidden from everyone

    await userEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hidden).toBe(false)
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onClear).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('closes with Escape, and shows no count or Clear when nothing is filtered', async () => {
    stubViewport(true)
    render(<Filters count={0} />)
    const toggle = screen.getByRole('button', { name: 'Filters' })
    expect(toggle.querySelector('.filter-count')).toBeNull()
    await userEvent.click(toggle)
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }))
    await userEvent.keyboard('{Escape}')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)
  })
})

describe('MoreFilters with a problem in one of the filters', () => {
  it('stays open on a phone and shows the problem by the Filters button too', async () => {
    stubViewport(true)
    function WithError({ error }: { error?: string }) {
      return (
        <MoreFilters activeCount={2} error={error}>
          <label>
            Issued to
            <input type="date" />
          </label>
          {error && <span role="alert">{error}</span>}
        </MoreFilters>
      )
    }
    const { rerender } = render(<WithError />)
    const toggle = screen.getByRole('button', { name: 'Filters, 2 in use' })
    await userEvent.click(toggle)
    rerender(<WithError error="The start date is after the end date." />)
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    // Still open: the field with the problem stays on screen.
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByLabelText('Issued to')).toBeTruthy()
    expect(screen.getByTestId('filter-error').textContent).toBe('The start date is after the end date.')
    // Once fixed, Done folds it away again.
    rerender(<WithError />)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('filter-error')).toBeNull()
  })

  it('a wrong date range on Payments keeps the filters open on a phone', async () => {
    stubViewport(true)
    stubFetch({ 'GET /api/v1/auth/me': adminUser, 'GET /api/v1/users': page([adminUser]), 'GET /api/v1/receipts': () => jsonResponse(200, page([])) })
    renderApp('/receipts?date_from=2026-12-20&date_to=2026-12-01')
    const toggle = await screen.findByRole('button', { name: 'Filters, 2 in use' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('filter-error').textContent).toMatch(/"from" date must be on or before/)
    expect(screen.getByLabelText('Issued to')).toBeTruthy()
  })
})

describe('Jobs filters on a phone', () => {
  it('does not count filters an employee cannot use', async () => {
    stubViewport(true)
    stubFetch({
      'GET /api/v1/auth/me': employeeUser,
      'GET /api/v1/jobs': () => jsonResponse(200, page([])),
    })
    renderApp('/jobs?status=pending&assigned_to=1&unassigned=1')
    expect(await screen.findByRole('button', { name: 'Filters, 1 in use' })).toBeTruthy()
  })

  it('counts the filters in the address, and Clear removes them', async () => {
    stubViewport(true)
    stubFetch({
      'GET /api/v1/auth/me': adminUser,
      'GET /api/v1/users': page([adminUser]),
      'GET /api/v1/jobs': () => jsonResponse(200, page([])),
      'GET /api/v1/notifications': page([]),
    })
    const { router } = renderApp('/jobs?status=pending&payment=unpaid&sort=due')
    const toggle = await screen.findByRole('button', { name: 'Filters, 2 in use' })
    expect(screen.getByRole('searchbox', { name: 'Search jobs' })).toBeTruthy()
    await userEvent.click(toggle)
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(router.state.location.search).toBe('')
    expect(await screen.findByRole('button', { name: 'Filters' })).toBeTruthy()
  })
})
