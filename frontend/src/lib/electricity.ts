import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from './api'
import { formatDate, formatMoney } from './format'
import type { components } from '../api/schema'
import type { Tone } from '../components/StatusBadge'

export type ElectricityBill = components['schemas']['ElectricityBillRead']
export type ElectricityBillSummary = components['schemas']['ElectricityBillSummary']
export type BillDetail = components['schemas']['BillDetail']
export type BillState = components['schemas']['BillState']

/** The payment page behind "HDFC Bank" on goaelectricity.gov.in/pay-online. */
export const PAYMENT_SITE_URL = 'https://solutions.razorpay.com/zatanna/ged'

/** How often a search is asked about, and how long before the person is told it is slow. */
export const searchPollConfig = { ms: 1500, limitMs: 150_000 }

/** Only digits, as many as a contract account number has. */
export const accountText = (text: string): string => text.replace(/\D/g, '').slice(0, 11)
export const isAccount = (text: string): boolean => /^\d{11}$/.test(text)
/** The electricity department: 11 digits, starting with 600. Only such a number is searched for without a person's check. */
export const isUsualAccount = (text: string): boolean => /^600\d{8}$/.test(text)

/** "Due in 5 days", with how pressing it is. */
export function dueText(bill: Pick<ElectricityBillSummary, 'paid_at' | 'days_left'>): { text: string; tone: Tone } {
  const days = bill.days_left
  if (bill.paid_at) return { text: 'Paid', tone: 'success' }
  if (days === null) return { text: 'No due date', tone: 'neutral' }
  if (days < 0) return { text: days === -1 ? 'Overdue by 1 day' : `Overdue by ${-days} days`, tone: 'danger' }
  if (days === 0) return { text: 'Due today', tone: 'danger' }
  return { text: days === 1 ? 'Due tomorrow' : `Due in ${days} days`, tone: days <= 5 ? 'danger' : days <= 10 ? 'warning' : 'neutral' }
}

export const detailText = (d: BillDetail): string => (d.kind === 'amount' ? formatMoney(d.value) : d.kind === 'date' ? formatDate(d.value) : d.value)

export type SearchState =
  | { phase: 'idle' }
  | { phase: 'searching' }
  | { phase: 'found'; bill: ElectricityBill }
  | { phase: 'failed'; message: string }
  | { phase: 'slow' }

/** Searches the electricity site for a number (the server does it) and waits for the bill. Nothing keeps running after the component is gone. */
export function useBillSearch(onFound?: (bill: ElectricityBill) => void) {
  const qc = useQueryClient()
  const [state, setState] = useState<SearchState>({ phase: 'idle' })
  const ticket = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef(onFound)
  useEffect(() => {
    latest.current = onFound
  })
  const stop = useCallback(() => {
    ticket.current += 1
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }, [])
  useEffect(() => stop, [stop])

  const search = useCallback(
    async (contractAccount: string) => {
      stop()
      const mine = ticket.current
      setState({ phase: 'searching' })
      const problem = (err: unknown) => setState({ phase: 'failed', message: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' })
      let id: number
      try {
        id = (await api.post('/api/v1/electricity-bills/lookups', { body: { contract_account: contractAccount } })).id
      } catch (err) {
        if (ticket.current === mine) problem(err)
        return
      }
      let waited = 0
      let failures = 0
      const again = () => {
        waited += searchPollConfig.ms
        if (waited >= searchPollConfig.limitMs) setState({ phase: 'slow' })
        else timer.current = setTimeout(() => void poll(), searchPollConfig.ms)
      }
      const poll = async () => {
        timer.current = undefined
        try {
          const found = await api.get('/api/v1/electricity-bills/lookups/{lookup_id}', { params: { lookup_id: id } })
          if (ticket.current !== mine) return
          if (found.status === 'pending') return again()
          if (found.bill) {
            setState({ phase: 'found', bill: found.bill })
            void qc.invalidateQueries({ queryKey: ['electricity-bills'] })
            void qc.invalidateQueries({ queryKey: ['notifications'] })
            latest.current?.(found.bill)
          } else setState({ phase: 'failed', message: found.failure_reason ?? 'The bill was not found. Please try again.' })
        } catch (err) {
          if (ticket.current !== mine) return
          // A short network drop should not end the search.
          if (++failures <= 2) again()
          else problem(err)
        }
      }
      if (ticket.current === mine) timer.current = setTimeout(() => void poll(), searchPollConfig.ms)
    },
    [qc, stop],
  )
  const reset = useCallback(() => {
    stop()
    setState({ phase: 'idle' })
  }, [stop])
  return { state, search, reset }
}
