import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, api } from '../lib/api'
import { CUSTOMER_FIELDS, isAnotherPersons, isBlank, isoDate, looksRight, sourceFor } from '../lib/customerDetails'
import type { Customer, CustomerField, OcrRead } from '../lib/types'

/**
 * On a verified document: details that were confirmed on it and that the customer
 * still does not have (checked before they were filled by themselves, or unticked
 * then). One press saves them. A detail the customer has is never touched.
 */
export function DetailsToSave({ ocr, customer, version }: { ocr: OcrRead; customer: Customer; version: number }) {
  const qc = useQueryClient()
  const confirmed = (field: CustomerField): string => {
    const key = sourceFor(field, ocr.fields)
    return ocr.fields.find((f) => f.key === key)?.reviewed_value?.trim() ?? ''
  }
  const missing = (c: Customer) =>
    CUSTOMER_FIELDS.map((f) => ({ ...f, value: confirmed(f.key) })).filter((f) => f.value && isBlank(c, f.key) && looksRight(f.key, f.value))

  const save = useMutation({
    mutationFn: async () => {
      const at = { params: { customer_id: customer.id } }
      // What is empty now, not when the page was opened.
      const now = missing(await api.get('/api/v1/customers/{customer_id}', at))
      if (now.length === 0) return
      const body = Object.fromEntries(now.map((f) => [f.key, f.key === 'date_of_birth' ? isoDate(f.value) : f.value]))
      await api.patch('/api/v1/customers/{customer_id}', { ...at, body })
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['customer', customer.id] }),
  })

  const items = missing(customer)
  if (ocr.document_version !== version || isAnotherPersons(customer, ocr.fields, (f) => f.reviewed_value ?? '')) return null
  if (items.length === 0) {
    return save.isSuccess ? (
      <p role="status" className="notice">
        Saved to {customer.name}.
      </p>
    ) : null
  }
  return (
    <section className="section notice notice-warning details-to-save" aria-labelledby="details-to-save">
      <h2 id="details-to-save">Not on the customer yet</h2>
      <dl className="facts">
        {items.map((f) => (
          <div key={f.key}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      {save.isError && (
        <p role="alert" className="field-error">
          {save.error instanceof ApiError ? save.error.message : 'Something went wrong. Please try again.'}
        </p>
      )}
      <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>
        {save.isPending ? 'Saving...' : 'Save to the customer'}
      </button>
    </section>
  )
}
