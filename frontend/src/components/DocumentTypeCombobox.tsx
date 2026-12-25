import { useCallback, useId } from 'react'
import type { DocumentType } from '../lib/types'
import { findDocumentTypes } from '../lib/documentTypeSearch'
import { Combobox } from './Combobox'

const WORDS = {
  one: 'document',
  many: 'documents',
  help: 'Type the name of the document, or open the list to see all.',
  open: 'Show all documents',
  close: 'Close the document list',
  list: 'Documents',
  placeholder: 'Search or choose the document',
  phonePlaceholder: 'Search documents',
}
const LOADING = { ...WORDS, placeholder: 'Loading...', phonePlaceholder: 'Loading...' }

/** Says what a document is: type to search, or open the list to see every kind. */
export function DocumentTypeCombobox({
  label,
  hint,
  types,
  loading,
  value,
  onChange,
}: {
  label: string
  hint: string
  types: DocumentType[]
  loading: boolean
  value: DocumentType | null
  onChange: (type: DocumentType) => void
}) {
  const hintId = useId()
  const find = useCallback((term: string) => [{ id: 0, name: null, items: findDocumentTypes(types, term) }], [types])
  return (
    <div className="combo-field">
      <Combobox label={label} words={loading ? LOADING : WORDS} find={find} value={value} onChange={onChange} disabled={loading} describedBy={hintId} />
      <span id={hintId} className="hint">
        {hint}
      </span>
    </div>
  )
}
