import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { employeeUser, renderApp, stubFetch } from '../test/utils'
import { category, customerSummary, page, requirements, service } from '../test/fixtures'
import { debounceConfig } from '../lib/hooks'
import { cleanSearch } from '../lib/customerSearch'

const user = userEvent.setup()
const other = { ...customerSummary, id: 8, name: 'Ravi Kumar Naik', phone: '9876543299', phone_masked: '9876543299' }

beforeEach(() => {
  debounceConfig.ms = 5
})
afterEach(() => vi.unstubAllGlobals())

function open() {
  stubFetch({
    'GET /api/v1/auth/me': employeeUser,
    'GET /api/v1/services': [service],
    'GET /api/v1/service-categories': [category],
    'GET /api/v1/services/3/document-requirements': requirements,
    'GET /api/v1/customers': page([customerSummary, other]),
    'GET /api/v1/jobs': page([]),
  })
  renderApp('/jobs/new')
}

describe('cleanSearch', () => {
  it('keeps a mobile number to 10 digits', () => {
    expect(cleanSearch('98765 43210 99')).toBe('9876543210')
    expect(cleanSearch('98765-43,210')).toBe('9876543210')
    expect(cleanSearch('+91 98765 43210')).toBe('9876543210')
    expect(cleanSearch('9#8*7')).toBe('987')
  })
  it('keeps a name to letters, spaces and . \' -', () => {
    expect(cleanSearch('Ravi@ Kumar!!')).toBe('Ravi Kumar')
    expect(cleanSearch("D'Souza-Naik Jr.")).toBe("D'Souza-Naik Jr.")
    expect(cleanSearch('Ravi  2 Kumar')).toBe('Ravi Kumar')
  })
})

describe('customer search on New job', () => {
  it('limits the box to 10 digits while typing a mobile number', async () => {
    open()
    const box = await screen.findByLabelText('Customer name or phone number')
    await user.type(box, '98765@43210123')
    expect((box as HTMLInputElement).value).toBe('9876543210')
  })

  it('chooses a customer by clicking anywhere on the row; there is no separate button', async () => {
    open()
    await user.type(await screen.findByLabelText('Customer name or phone number'), 'Ravi')
    const rows = await screen.findAllByRole('button', { name: /^Choose customer:/ })
    expect(rows).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /Use existing customer/ })).toBeNull()
    expect(rows.some((r) => /\bID\b/.test(r.textContent ?? ''))).toBe(false)
    await user.click(screen.getByText('9876543299'))
    expect((await screen.findByText('Ravi Kumar Naik')).closest('.notice')?.textContent).toContain('9876543299')
    expect(screen.getByRole('button', { name: 'Change customer' })).toBeTruthy()
  })

  it('highlights the customer whose full mobile number was typed', async () => {
    open()
    await user.type(await screen.findByLabelText('Customer name or phone number'), '9876543210')
    await waitFor(() => {
      const found = screen.getAllByRole('button', { name: /^Choose customer:/ }).find((r) => r.textContent?.includes('9876543210'))
      expect(found?.classList.contains('is-exact')).toBe(true)
    })
    const rows = screen.getAllByRole('button', { name: /^Choose customer:/ })
    const exact = rows.find((r) => r.textContent?.includes('9876543210'))!
    const rest = rows.find((r) => r.textContent?.includes('9876543299'))!
    expect(exact.classList.contains('is-exact')).toBe(true)
    expect(exact.textContent).toContain('Already a customer')
    expect(rest.classList.contains('is-exact')).toBe(false)
  })

  it('highlights the customer whose full name was typed', async () => {
    open()
    await user.type(await screen.findByLabelText('Customer name or phone number'), 'ravi kumar')
    // The highlight follows the search once typing settles, so wait for it.
    await waitFor(() => {
      const rows = screen.getAllByRole('button', { name: /^Choose customer:/ })
      expect(rows[0].classList.contains('is-exact')).toBe(true)
      expect(rows[1].classList.contains('is-exact')).toBe(false)
    })
  })
})
