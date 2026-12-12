import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from './api'
import { validateUpload } from './files'
import type { components } from '../api/schema'

export type ReadFields = components['schemas']['ReadFields']
export type ReadFieldKey = 'name' | 'address' | 'date_of_birth' | 'gender'
export type CardType = components['schemas']['DocumentReadType']

/** How often the answer is asked for, and how long to wait for it before giving up. */
export const readPollConfig = { ms: 1500, limitMs: 60_000 }
/** Values read with less confidence than this need a person's check. */
export const CONFIDENCE_OK = 0.8

export const CARD_LABEL: Record<CardType, string> = { aadhaar: 'Aadhaar', pan: 'PAN' }

export const isLowConfidence = (confidence: number | null | undefined): boolean => confidence == null || confidence < CONFIDENCE_OK

export type ReadState =
  | { phase: 'idle' }
  | { phase: 'uploading' }
  | { phase: 'reading' }
  | { phase: 'done'; id: number; type: CardType }
  | { phase: 'failed' }
  | { phase: 'timeout' }
  | { phase: 'error'; message: string }

/**
 * Sends a card to be read and waits for the answer (asked again every 1.5 s, for
 * at most 60 s). Nothing keeps running after the component is gone.
 */
export function useDocumentRead(onDone: (read: { id: number; type: CardType; fields: ReadFields }) => void) {
  const [state, setState] = useState<ReadState>({ phase: 'idle' })
  const ticket = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const latest = useRef(onDone)
  useEffect(() => {
    latest.current = onDone
  })
  const stop = useCallback(() => {
    ticket.current += 1
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }, [])
  useEffect(() => stop, [stop])

  const start = useCallback(
    async (file: File, type: CardType) => {
      stop()
      const mine = ticket.current
      const problem = validateUpload(file)
      if (problem) {
        setState({ phase: 'error', message: problem })
        return
      }
      setState({ phase: 'uploading' })
      const form = new FormData()
      form.append('file', file)
      form.append('document_type', type)
      let id: number
      try {
        id = (await api.postForm('/api/v1/document-reads', { form })).id
      } catch (err) {
        if (ticket.current !== mine) return
        setState({ phase: 'error', message: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' })
        return
      }
      if (ticket.current !== mine) return
      setState({ phase: 'reading' })
      let waited = 0
      let failures = 0
      const poll = async () => {
        timer.current = undefined
        try {
          const read = await api.get('/api/v1/document-reads/{read_id}', { params: { read_id: id } })
          if (ticket.current !== mine) return
          if (read.status === 'done') {
            setState({ phase: 'done', id, type })
            latest.current({ id, type, fields: read.fields })
            return
          }
          if (read.status === 'failed') {
            setState({ phase: 'failed' })
            return
          }
        } catch (err) {
          if (ticket.current !== mine) return
          // A short network drop should not end the reading: try again a couple of times.
          if (++failures <= 2 && waited + readPollConfig.ms < readPollConfig.limitMs) {
            waited += readPollConfig.ms
            timer.current = setTimeout(() => void poll(), readPollConfig.ms)
            return
          }
          setState({ phase: 'error', message: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' })
          return
        }
        waited += readPollConfig.ms
        if (waited >= readPollConfig.limitMs) {
          setState({ phase: 'timeout' })
          return
        }
        timer.current = setTimeout(() => void poll(), readPollConfig.ms)
      }
      timer.current = setTimeout(() => void poll(), readPollConfig.ms)
    },
    [stop],
  )

  const reset = useCallback(() => {
    stop()
    setState({ phase: 'idle' })
  }, [stop])

  return { state, start, reset }
}
