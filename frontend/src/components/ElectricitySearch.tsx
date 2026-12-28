import { useRef, useState, type FormEvent } from 'react'
import { isLowConfidence, useDocumentRead } from '../lib/documentRead'
import { accountText, isAccount, isUsualAccount, useBillSearch, type ElectricityBill } from '../lib/electricity'
import { ElectricityBillCard } from './ElectricityBillCard'
import { Field } from './Field'
import { PagePicker } from './PagePicker'

/**
 * A photo of the bill gives the contract account number; the number gives the bill.
 * A number that was read clearly is searched for at once, any other waits for the person's check.
 */
export function ElectricitySearch() {
  const [account, setAccount] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  // The bill as it is after "Mark as paid"; the search itself keeps what it found.
  const [shown, setShown] = useState<ElectricityBill | null>(null)
  const [fromPhoto, setFromPhoto] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { state, search, reset } = useBillSearch(setShown)

  const begin = (number: string) => {
    setError('')
    setNote('')
    setShown(null)
    void search(number)
  }
  const read = useDocumentRead((result) => {
    const found = result.billFields?.contract_account
    const number = accountText(found?.value ?? '')
    setAccount(number)
    setFromPhoto(true)
    if (isUsualAccount(number) && !isLowConfidence(found?.confidence)) return begin(number)
    setNote(number ? 'Check this number with the bill, then press Get the bill.' : 'The number could not be read. Type it from the bill, or try another photo.')
    input.current?.focus()
  })
  const reading = read.state.phase === 'uploading' || read.state.phase === 'reading'
  const searching = state.phase === 'searching'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (reading || searching) return
    if (!isAccount(account)) {
      setError('Enter the 11 digits of the contract account number.')
      input.current?.focus()
      return
    }
    begin(account)
  }

  return (
    <section className="section card" aria-labelledby="get-bill-heading">
      <h2 id="get-bill-heading">Get a bill</h2>
      <PagePicker
        trigger="Upload the bill"
        inputLabel="Choose the photo of the bill"
        cameraLabel="Take a photo of the bill"
        submitLabel="Read the bill"
        hint={false}
        disabled={reading || searching}
        onSubmit={(file) => {
          reset()
          setShown(null)
          setNote('')
          setError('')
          return read.start(file, 'electricity_bill')
        }}
      />
      <form className="filters" onSubmit={submit} noValidate aria-label="Get a bill">
        <Field label="Contract account number" error={error || undefined}>
          {(p) => (
            <input
              {...p}
              ref={input}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="11 digits"
              value={account}
              readOnly={reading}
              onChange={(e) => {
                setAccount(accountText(e.target.value))
                setFromPhoto(false)
                setError('')
              }}
            />
          )}
        </Field>
        <div className="field">
          <button type="submit" className="btn btn-primary" disabled={reading || searching}>
            {searching ? 'Searching...' : 'Get the bill'}
          </button>
        </div>
      </form>
      <div role="status" aria-live="polite">
        {read.state.phase === 'uploading' && (
          <p>
            <progress aria-label="Sending the photo" /> Sending the photo...
          </p>
        )}
        {read.state.phase === 'reading' && (
          <p>
            <progress aria-label="Reading the number" /> Reading the number...
          </p>
        )}
        {searching && (
          <p>
            <progress aria-label="Searching the electricity site" /> Searching the electricity site...
          </p>
        )}
        {note && <p className="notice notice-warning">{note}</p>}
        {state.phase === 'slow' && <p className="notice notice-warning">The electricity site is slow. The bill will appear in the list below once it is found.</p>}
        {shown && fromPhoto && <p className="hint">Check that the name is the one on the bill.</p>}
      </div>
      {read.state.phase === 'failed' && <PhotoProblem text="The photo could not be read. Type the number, or try another photo." />}
      {read.state.phase === 'timeout' && <PhotoProblem text="Reading is taking too long. Type the number from the bill." />}
      {read.state.phase === 'error' && <PhotoProblem text={read.state.message} />}
      {state.phase === 'failed' && <PhotoProblem text={state.message} />}
      {shown && (
        <ElectricityBillCard
          bill={shown}
          heading="h3"
          onChanged={setShown}
          onRemoved={() => {
            setShown(null)
            setAccount('')
            reset()
          }}
        />
      )}
    </section>
  )
}

const PhotoProblem = ({ text }: { text: string }) => (
  <div role="alert" className="notice notice-error">
    {text}
  </div>
)
