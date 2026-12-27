import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from './api'
import { validateUpload } from './files'
import { prepareUpload } from './photo'
import type { components } from '../api/schema'

export type ReadFields = components['schemas']['ReadFields']
export type ReadFieldKey = 'name' | 'address' | 'date_of_birth' | 'gender' | 'mobile' | 'email'
export type VehicleReadFields = components['schemas']['VehicleReadFields']
export type BillReadFields = components['schemas']['BillReadFields']
/** What can be asked for (upload) and what was recognised (result). */
export type CardType = components['schemas']['DocumentReadType']

/** How often the answer is asked for, and how long to wait for it before giving up. */
export const readPollConfig = { ms: 1500, limitMs: 60_000 }
/** Values read with less confidence than this need a person's check. */
export const CONFIDENCE_OK = 0.8

/** Names shown after "Read as:" for every kind a document can be recognised as. */
export const READ_KIND_LABEL: Record<CardType, string> = {
  auto: 'Document',
  aadhaar: 'Aadhaar card',
  pan: 'PAN card',
  driving_licence: 'Driving licence',
  other: 'Other document',
  vehicle: 'Vehicle document',
  rc: 'RC',
  insurance: 'Insurance policy',
  puc: 'PUC certificate',
  permit: 'Permit',
  fitness: 'Fitness certificate',
  tax_receipt: 'Tax receipt',
  vehicle_status_screenshot: 'Vehicle status screenshot',
  electricity_bill: 'Electricity bill',
}
export const readKindLabel = (type: string | null | undefined): string => READ_KIND_LABEL[type as CardType] ?? 'Other document'

const VEHICLE_PAPERS: readonly CardType[] = ['rc', 'insurance', 'puc', 'permit', 'fitness', 'tax_receipt']
/** Papers of a vehicle: the person named on them is its owner. */
export const isVehiclePaper = (type: CardType): boolean => VEHICLE_PAPERS.includes(type)

/** What a finished reading gives to the form. */
export interface ReadResult {
  id: number
  /** The kind the server recognised. */
  type: CardType
  /** The catalogue type it will be saved as. */
  typeId: number | null
  fields: ReadFields
  vehicleFields: VehicleReadFields | null
  /** Electricity bills only: the number to search for. */
  billFields: BillReadFields | null
}

export const isLowConfidence = (confidence: number | null | undefined): boolean => confidence == null || confidence < CONFIDENCE_OK

export type ReadState =
  | { phase: 'idle' }
  | { phase: 'uploading' }
  | { phase: 'reading' }
  | { phase: 'done'; id: number; type: CardType }
  | { phase: 'failed'; id: number; typeId: number | null }
  | { phase: 'timeout'; id: number }
  /** `id`: the document did reach the server, only its result could not be fetched. */
  | { phase: 'error'; message: string; id?: number }

/**
 * Sends a card to be read and waits for the answer (asked again every 1.5 s, for
 * at most 60 s). Nothing keeps running after the component is gone.
 */
export function useDocumentRead(onDone: (read: ReadResult) => number | void) {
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
  // False once the component is gone: a photo still being prepared must not start an upload then.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      stop()
    }
  }, [stop])

  const start = useCallback(
    async (chosen: File, type?: CardType): Promise<boolean> => {
      if (!alive.current) return false
      stop()
      const mine = ticket.current
      setState({ phase: 'uploading' })
      // Gallery and WhatsApp pictures: the right name for PNG and JPEG, other pictures turned into JPEG.
      const prepared = await prepareUpload(chosen)
      if (ticket.current !== mine || !alive.current) return false
      if (prepared.error !== undefined) {
        setState({ phase: 'error', message: prepared.error })
        return false
      }
      const file = prepared.file
      const problem = validateUpload(file)
      if (problem) {
        setState({ phase: 'error', message: problem })
        return false
      }
      const form = new FormData()
      form.append('file', file)
      if (type && type !== 'auto') form.append('document_type', type)
      let id: number
      try {
        id = (await api.postForm('/api/v1/document-reads', { form })).id
      } catch (err) {
        if (ticket.current !== mine) return false
        setState({ phase: 'error', message: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' })
        return false
      }
      if (ticket.current !== mine) return false
      setState({ phase: 'reading' })
      let waited = 0
      let failures = 0
      const poll = async () => {
        timer.current = undefined
        try {
          const read = await api.get('/api/v1/document-reads/{read_id}', { params: { read_id: id } })
          if (ticket.current !== mine) return
          if (read.status === 'done') {
            const kind = read.document_type ?? type ?? 'other'
            setState({ phase: 'done', id, type: kind })
            latest.current({ id, type: kind, typeId: read.document_type_id ?? null, fields: read.fields ?? {}, vehicleFields: read.vehicle_fields ?? null, billFields: read.bill_fields ?? null })
            return
          }
          if (read.status === 'failed') {
            setState({ phase: 'failed', id, typeId: read.document_type_id ?? null })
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
          setState({
            phase: 'error',
            message: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.',
            ...(err instanceof ApiError && err.status === 404 ? {} : { id }),
          })
          return
        }
        waited += readPollConfig.ms
        if (waited >= readPollConfig.limitMs) {
          setState({ phase: 'timeout', id })
          return
        }
        timer.current = setTimeout(() => void poll(), readPollConfig.ms)
      }
      timer.current = setTimeout(() => void poll(), readPollConfig.ms)
      // The document reached the server: whatever the reading says, the pictures are no longer needed.
      return true
    },
    [stop],
  )

  const reset = useCallback(() => {
    stop()
    setState({ phase: 'idle' })
  }, [stop])

  return { state, start, reset }
}
