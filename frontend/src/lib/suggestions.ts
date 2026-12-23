import { formatMoney } from './format'
import type { FeeType, Job, PaymentMethod } from './types'

/**
 * Ready-made phrases for the notes, remarks and reason boxes. They are written here and picked
 * by the job's service and state: nothing the staff type, and no customer detail, is sent anywhere.
 */
export interface ServiceLike {
  code: string
  name: string
}

interface Kind {
  match: RegExp
  /** When the job is opened: what was asked for or received. */
  notes: string[]
  /** While the job is being worked on. */
  remarks: string[]
  /** When it ends. */
  done: string
  department?: string[]
  expense?: string[]
}

// The first match wins, so the narrower services come before the wider ones.
const KINDS: Kind[] = [
  {
    match: /\b(vi claim|insurance claim|claim help)\b/,
    notes: ['Accident claim: policy, RC and driving licence copies taken.', 'Customer will bring the repair estimate and photos.', 'FIR copy to be collected.'],
    remarks: ['Claim registered with the insurer; surveyor visit awaited.', 'Insurer asked for the repair bill.', 'Claim papers submitted to the insurer.'],
    done: 'Claim settled and the customer informed.',
    expense: ['Claim assistance charge'],
  },
  {
    match: /\b(vi transfer|insurance transfer)\b/,
    notes: ['Vehicle sold: the policy is to be moved to the new owner.', 'Sale papers and new RC copy to be collected.', 'Current policy copy received.'],
    remarks: ['Transfer request sent to the insurer; approval is pending.', 'Waiting for the new RC copy.', 'Vehicle inspection needed by the insurer.'],
    done: 'Policy transferred and the copy given to the customer.',
    expense: ['Policy transfer charge'],
  },
  {
    match: /\b(vi|vehicle insurance)\b/,
    notes: ['Compare quotes and call the customer before paying.', 'Customer wants comprehensive cover.', 'Customer wants third-party cover only.', 'Previous policy copy received.'],
    remarks: ['Quotes shared; waiting for the customer to choose.', 'Vehicle inspection needed before the policy is issued.', 'Payment made; waiting for the policy.'],
    done: 'Policy issued and the copy given to the customer.',
    expense: ['Insurance premium', 'Policy service charge'],
  },
  {
    match: /\b(pmsby|pmjjby)\b/,
    notes: ['Nominee details to be collected.', 'Bank passbook copy received.', 'Yearly premium is debited from the bank account.'],
    remarks: ['Application submitted; waiting for the bank.', 'Auto-debit form to be signed by the customer.'],
    done: 'Scheme registered and the slip given to the customer.',
    expense: ['Scheme enrolment charge'],
  },
  {
    match: /\b(gi|insurance)\b/,
    notes: ['Compare plans and call the customer before paying.', 'Nominee details to be collected.', 'Renewal of an existing policy.'],
    remarks: ['Plans shared; waiting for the customer to choose.', 'Proposal submitted; waiting for the policy.', 'Insurer asked for more details.'],
    done: 'Policy issued and the copy given to the customer.',
    expense: ['Insurance premium', 'Policy service charge'],
  },
  {
    match: /\b(life certificate|life cert|jeevan pramaan|sparsh)\b/,
    notes: ['Fingerprint needed: the pensioner must come in person.', 'PPO number and Aadhaar collected.'],
    remarks: ['Fingerprint did not match; will try again.', 'Certificate generated; waiting for the pension office.'],
    done: 'Life certificate submitted and the copy given.',
    expense: ['Life certificate charge'],
  },
  {
    match: /\b(pm sym|apy|atal pension|pension)\b/,
    notes: ['Nominee details to be collected.', 'Bank passbook copy received.'],
    remarks: ['Application submitted; waiting for the bank.', 'Auto-debit form to be signed by the customer.'],
    done: 'Pension scheme registered and the slip given to the customer.',
    expense: ['Scheme enrolment charge'],
  },
  {
    match: /\b(esis|labour)\b/,
    notes: ['Aadhaar and bank passbook copies received.', 'OTP comes to the mobile number linked with Aadhaar.', 'Business and employee details to be collected.'],
    remarks: ['Registration submitted; waiting for approval.', 'Office asked for one more document.'],
    done: 'Registration completed and the copy given to the customer.',
    department: ['Registration fee'],
    expense: ['Application charge'],
  },
  {
    match: /\b(epf|pf|uan)\b/,
    notes: ['OTP comes to the mobile number linked with Aadhaar.', 'UAN and password to be confirmed.', 'KYC to be checked before applying.'],
    remarks: ['Request submitted; waiting for employer approval.', 'KYC is not approved yet.', 'Claim submitted; PF office is processing it.'],
    done: 'Request approved and the customer informed.',
    expense: ['PF service charge'],
  },
  {
    match: /\b(aeps|money transfer|cash withdrawal)\b/,
    notes: ['Account details checked with the customer.', "Sender's Aadhaar seen."],
    remarks: ['Transaction pending at the bank; will check again.', 'Transaction failed; amount to be returned by the bank.'],
    done: 'Transaction successful and the slip given.',
    expense: ['Transaction charge', 'Transfer amount'],
  },
  {
    match: /\b(aadhaar|uidai)\b/,
    notes: ['Mobile number linked with Aadhaar is needed for the OTP.', 'Address proof to be collected.', 'Urgent: customer needs it soon.'],
    remarks: ['Update request submitted; waiting for UIDAI.', 'Request rejected by UIDAI; a clearer proof is needed.', 'Update is done; card print is pending.'],
    done: 'Aadhaar updated and the print given to the customer.',
    department: ['UIDAI fee'],
    expense: ['Aadhaar print', 'PVC card print', 'Lamination'],
  },
  {
    match: /\b(election|voter)\b/,
    notes: ['Photo and address proof received.', 'Old voter ID copy received.', 'Family member EPIC number to be collected.'],
    remarks: ['Form submitted; waiting for BLO verification.', 'BLO visit is pending.', 'Form rejected; it has to be submitted again.'],
    done: 'Voter ID approved and the customer informed.',
    expense: ['Form filling charge', 'Voter ID print'],
  },
  {
    match: /\b(gst|udyam|msme|fssai|food licence)\b/,
    notes: ['Business name and address to be confirmed.', 'Shop photo and premises proof to be collected.', 'OTP comes to the mobile number linked with Aadhaar.'],
    remarks: ['Application submitted; waiting for approval.', 'Officer raised a query; reply to be sent.', 'Waiting for the business address proof.'],
    done: 'Certificate issued and the copy given to the customer.',
    department: ['Registration fee', 'Licence fee'],
    expense: ['Application charge'],
  },
  {
    match: /\b(income tax|it filing|itr)\b/,
    notes: ['Form 16 and bank statement to be collected.', 'Customer wants the refund checked.', 'Investment proofs to be collected.'],
    remarks: ['Return prepared; waiting for the customer to confirm.', 'Return filed; e-verification is pending.', 'Waiting for Form 16.'],
    done: 'Return filed and verified; acknowledgement given.',
    department: ['Income tax payable', 'Late filing fee'],
    expense: ['ITR filing charge'],
  },
  {
    match: /\bpan\b/,
    notes: ['Name to be printed exactly as in Aadhaar.', 'Customer wants the physical card by post.', 'Customer needs only the e-PAN.', 'Photo and signature received.'],
    remarks: ['Application submitted; waiting for the PAN.', 'Name does not match Aadhaar; correction needed.', 'e-PAN received; physical card will come by post.'],
    done: 'PAN received and given to the customer.',
    department: ['PAN application fee'],
    expense: ['PAN service charge', 'PAN card print'],
  },
  {
    match: /\b(size photo|photo print)\b/,
    notes: ['8 copies, white background.', '16 copies, white background.', 'Soft copy also needed.'],
    remarks: ['Photo taken; print is pending.'],
    done: 'Photos printed and given to the customer.',
    expense: ['Photo print', 'Extra copies'],
  },
  {
    match: /\btenant\b/,
    notes: ["Tenant's and owner's Aadhaar received.", 'Rent agreement copy to be collected.', "Tenant's photo to be collected."],
    remarks: ['Form submitted; police verification is pending.', 'Customer has to visit the police station.', 'Police asked for one more document.'],
    done: 'Verification completed and the copy given to the customer.',
    expense: ['Form filling charge'],
  },
  {
    match: /\bpolice other\b/,
    notes: ['Written complaint copy received.', 'Customer will bring the ID proof.'],
    remarks: ['Complaint submitted online; waiting for the police station.', 'Customer has to visit the police station.', 'Police asked for one more document.'],
    done: 'Work completed and the acknowledgement given to the customer.',
    expense: ['Form filling charge'],
  },
  {
    match: /\b(police|pcc|clearance)\b/,
    notes: ['Needed for a job application.', 'Needed for a visa.', 'Address proof to be collected.'],
    remarks: ['Application submitted; police verification is pending.', 'Customer has to visit the police station.', 'Police asked for one more document.'],
    done: 'Certificate received and given to the customer.',
    department: ['Police verification fee'],
    expense: ['Form filling charge'],
  },
  {
    match: /\bcdc\b/,
    notes: ['STCW certificates to be collected.', 'Medical certificate to be collected.'],
    remarks: ['Application submitted; waiting for the shipping office.', 'Waiting for the medical certificate.'],
    done: 'CDC issued and the customer informed.',
    department: ['CDC application fee'],
    expense: ['Application charge'],
  },
  {
    match: /\bvisa assistance\b/,
    notes: ['Travel dates to be confirmed.', 'Bank statement for the last 6 months needed.', 'Tickets and hotel booking to be collected.'],
    remarks: ['Application submitted; waiting for the embassy.', 'Embassy appointment is booked.', 'Embassy asked for more documents.'],
    done: 'Visa received and the passport given back.',
    department: ['Visa fee'],
    expense: ['Visa service charge', 'Courier charge'],
  },
  {
    match: /\b(passport new|new passport)\b/,
    notes: ['First passport.', 'Customer wants the earliest appointment.', 'Tatkal application.', 'Birth certificate and address proof to be collected.'],
    remarks: ['Appointment booked; customer informed of the date.', 'Police verification is pending.', 'Passport office asked for one more document.'],
    done: 'Passport received and the customer informed.',
    department: ['Passport application fee', 'Tatkal fee'],
    expense: ['Passport service charge'],
  },
  {
    match: /\bpassport\b/,
    notes: ['Old passport copy received.', 'Customer wants the earliest appointment.', 'Tatkal application.', 'Address proof to be collected.'],
    remarks: ['Appointment booked; customer informed of the date.', 'Police verification is pending.', 'Passport office asked for one more document.'],
    done: 'Passport received and the customer informed.',
    department: ['Passport application fee', 'Tatkal fee'],
    expense: ['Passport service charge'],
  },
  {
    match: /\b(bank account|loan|mutual fund)\b/,
    notes: ['Bank statement for the last 6 months needed.', 'Income proof to be collected.', 'Nominee details to be collected.'],
    remarks: ['Papers submitted to the bank; waiting for approval.', 'Bank asked for one more document.', 'Customer has to sign at the bank.'],
    done: 'Approved by the bank and the customer informed.',
    expense: ['Processing charge'],
  },
  {
    match: /\b(ticket|trip|travel|car bus|booking)\b/,
    notes: ['Travel date and time to be confirmed.', 'ID proof of all travellers received.', 'Customer prefers a morning departure.', 'Window seat if available.'],
    remarks: ['Fares shared; waiting for the customer to confirm.', 'Ticket is on the waiting list; will check again.', 'Travel date changed by the customer.'],
    done: 'Ticket booked and sent to the customer.',
    expense: ['Ticket fare', 'Booking charge'],
  },
  {
    match: /\bnew connection\b/,
    notes: ['House tax receipt to be collected.', "Tenant: owner's NOC is needed."],
    remarks: ['Application submitted; site inspection is pending.', 'Electricity office asked for one more document.'],
    done: 'Connection approved and the customer informed.',
    department: ['Connection fee', 'Security deposit'],
    expense: ['Application charge'],
  },
  {
    match: /\b(bills?|electricity|water)\b/,
    notes: ['Consumer number checked with the customer.', 'Pay before the due date.'],
    remarks: ['Payment pending at the biller; will check again.', 'Bill is not yet generated.'],
    done: 'Bill paid and the receipt given.',
    department: ['Bill amount'],
    expense: ['Bill payment charge'],
  },
  {
    match: /\b(online forms|admissions?|government jobs|vacanc\w+)\b/,
    notes: ['Photo and signature received.', 'Marksheets to be collected.', 'Last date to apply to be checked.'],
    remarks: ['Form filled; waiting for the customer to check it.', 'Form submitted; exam fee is pending.', 'Admit card is not yet released.'],
    done: 'Form submitted and the print given to the customer.',
    department: ['Application fee', 'Exam fee'],
    expense: ['Form filling charge'],
  },
  {
    match: /\b(shop licence|shop license)\b/,
    notes: ['Shop name and address to be confirmed.', 'House tax receipt or rent agreement to be collected.', 'Renewal of an existing licence.'],
    remarks: ['Application submitted; waiting for approval.', 'Inspection of the shop is pending.', 'Office asked for one more document.'],
    done: 'Licence issued and given to the customer.',
    department: ['Licence fee'],
    expense: ['Application charge', 'Affidavit charge'],
  },
  {
    match: /\b(residence|residency|employment card|ddsy|goa)\b/,
    notes: ['Ration card copy to be collected.', 'Self-declaration to be signed.', 'Needed for school or college admission.', 'Needed for a job application.'],
    remarks: ['Application submitted on Goa Online; waiting for approval.', 'Talathi verification is pending.', 'Office asked for one more document.'],
    done: 'Certificate issued and given to the customer.',
    department: ['Certificate fee', 'Licence fee'],
    expense: ['Application charge', 'Stamp paper', 'Affidavit charge'],
  },
  {
    match: /\b(dl|ll|driving licence|driving license|learner\w*)\b/,
    notes: ['Customer wants the earliest test slot.', 'Medical certificate (Form 1A) needed: age 40 or above.', "Learner's licence copy received.", 'Two-wheeler and car both.'],
    remarks: ['Test slot booked; customer informed of the date.', 'Test not cleared; a new slot is to be booked.', 'Test cleared; waiting for the licence.'],
    done: 'Licence issued and the customer informed.',
    department: ['RTO licence fee', 'Test fee'],
    expense: ['Licence service charge', 'Medical certificate charge'],
  },
  {
    match: /\b(pucc?|pollution)\b/,
    notes: ['Vehicle to be brought for the test.', 'Old PUC copy received.'],
    remarks: ['Vehicle did not pass; to be tested again after service.', 'Waiting for the vehicle to be brought.'],
    done: 'PUC certificate issued and given to the customer.',
    expense: ['PUC test charge'],
  },
  {
    match: /\bgps\b/,
    notes: ['Vehicle to be brought for fitting.', 'Renewal of an existing device.'],
    remarks: ['Device fitted; activation is pending.', 'Waiting for the vehicle to be brought.'],
    done: 'GPS certificate issued and given to the customer.',
    expense: ['GPS device', 'GPS renewal charge', 'Fitting charge'],
  },
  {
    match: /\b(rto .*registration|vehicle registration)\b/,
    notes: ['New vehicle: invoice and Form 20 to be collected.', 'Insurance copy to be collected.', 'Chassis print needed.', 'Customer wants a choice number.'],
    remarks: ['Application submitted on the Parivahan site.', 'RTO inspection of the vehicle is pending.', 'Registration number is awaited.'],
    done: 'Vehicle registered and the papers given to the customer.',
    department: ['Registration fee', 'Road tax'],
    expense: ['RTO service charge', 'Number plate'],
  },
  {
    // Only clear vehicle words here: "tax" or "transfer" alone may be some other office's work.
    match: /\b(rto|rc|road tax|vehicle|fitness|permit)\b/,
    notes: ['Original RC received.', 'Insurance and PUC to be checked before applying.', 'Signed RTO forms to be collected.', 'Chassis print needed.'],
    remarks: ['Application submitted on the Parivahan site.', 'RTO appointment booked; customer informed of the date.', 'Papers submitted at the RTO; approval is pending.', 'RTO raised an objection; to be corrected.'],
    done: 'RTO work completed and the papers given to the customer.',
    department: ['RTO fee', 'Road tax', 'Late fee'],
    expense: ['RTO service charge', 'Smart card and postage'],
  },
]

const GENERAL: Omit<Kind, 'match'> = { notes: [], remarks: ['Application submitted; waiting for approval.'], done: 'Work completed and handed over to the customer.' }

function kindOf(service: ServiceLike | null | undefined, title = ''): Omit<Kind, 'match'> {
  const text = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `
  const find = (s: string) => KINDS.find((k) => k.match.test(text(s)))
  // The service decides; the job title only helps when the service says nothing.
  return (service && find(`${service.code} ${service.name}`)) || find(title) || GENERAL
}

const unique = (list: string[]) => [...new Set(list)]

export function jobNoteSuggestions(service: ServiceLike | null | undefined, title = ''): string[] {
  return unique([...kindOf(service, title).notes, 'Customer will bring the remaining documents later.', 'Urgent: customer needs it soon.', 'Call the customer when it is ready.', 'Send updates on WhatsApp.'])
}

type RemarkJob = Pick<Job, 'status' | 'title' | 'service' | 'document_progress' | 'payment_summary'>

/** What fits the job right now comes first: missing papers, then the service, then money and calls. */
export function remarkSuggestions(job: RemarkJob): string[] {
  const kind = kindOf(job.service, job.title)
  const docs = job.document_progress
  const balance = Number(job.payment_summary?.balance ?? 0)
  const out: string[] = []
  if (job.status === 'completed') out.push('Reopened: a correction is needed.', 'Reopened: the customer asked for a change.')
  else {
    if (docs && docs.rejected > 0) out.push('A document was not clear; asked the customer for a new copy.')
    if (docs && docs.missing > 0) out.push('Waiting for the customer to bring the remaining documents.')
  }
  out.push(...kind.remarks.slice(0, 2))
  if (job.status !== 'completed') out.push(kind.done)
  if (balance > 0) out.push(`Balance of ${formatMoney(balance)} is still to be collected.`)
  out.push(...kind.remarks.slice(2), 'Called the customer, no answer; will call again.', 'Customer informed on WhatsApp.', 'Website is not working; will try again.')
  return unique(out)
}

export function cancelSuggestions(job: RemarkJob): string[] {
  const docs = job.document_progress
  return unique([
    ...(docs && docs.missing > 0 ? ['Customer did not bring the documents.'] : []),
    'Customer does not want this service any more.',
    'Created by mistake.',
    'Duplicate job.',
    'Wrong service chosen; a new job will be created.',
    'Customer is not answering calls.',
  ])
}

export function feeSuggestions(service: ServiceLike | null | undefined, type: FeeType, title = ''): string[] {
  const kind = kindOf(service, title)
  return type === 'department'
    ? unique([...(kind.department ?? []), 'Government fee', 'Late fee'])
    : unique([...(kind.expense ?? []), 'Service charge', 'Printing and photocopy', 'Courier charge'])
}

/** `isPart` is null until a proper amount is entered. */
export function paymentNoteSuggestions(method: PaymentMethod, isPart: boolean | null): string[] {
  const how: Partial<Record<PaymentMethod, string>> = {
    cash: 'Cash received at the counter.',
    upi: 'UPI payment seen on the phone.',
    cheque: 'Cheque to be deposited.',
    bank_transfer: 'Bank transfer checked in the account.',
  }
  return unique([
    ...(isPart === null ? [] : [isPart ? 'Part payment; the balance will be paid later.' : 'Full payment received.']),
    ...(how[method] ? [how[method]] : []),
    ...(isPart ? ['Advance paid by the customer.', 'Balance will be paid when the work is ready.'] : []),
    'Paid by a family member.',
  ])
}

export const VOID_REASONS = ['Wrong amount entered.', 'Wrong payment method chosen.', 'Entered twice by mistake.', 'Recorded on the wrong job.', 'Payment did not go through.', 'Amount returned to the customer.']
export const REPLACE_REASONS = ['The earlier copy was not clear.', 'Wrong file uploaded.', 'The document was updated.', 'A page or the back side was missing.', 'The earlier document has expired.']
export const ARCHIVE_REASONS = ['Uploaded by mistake.', 'Duplicate copy.', "Belongs to another customer.", 'The document has expired.', 'No longer needed.']
export const REJECT_REASONS = ['The picture is not clear.', 'Wrong document uploaded.', 'The back side is missing.', 'The document has expired.', 'The name does not match.', 'Part of the document is cut off.']
export const DISMISS_REASONS = ['Already renewed.', 'Vehicle sold.', 'Customer is renewing it elsewhere.', 'Customer does not want reminders.', 'Vehicle is not in use.']
export const CUSTOMER_NOTES = ['Regular customer.', 'Prefers WhatsApp messages.', 'Call only in the evening.', 'A family member handles the work.', 'Prefers to pay by UPI.']
export const REQUIREMENT_NOTES = ['Original and one photocopy.', 'Self-attested copy.', 'Both front and back sides.', 'If available.', 'Not older than 3 months.']

export function reminderDoneSuggestions(label: string): string[] {
  return ['Message sent on WhatsApp.', 'Called; the customer will come to renew it.', `${label} renewal job will be created.`, 'Customer has already renewed it.', 'Called; the customer asked to be reminded again.']
}

// ---------- choosing and inserting ----------

/** Where the sentence being typed starts: after the last full stop, question mark or line break. */
function sentenceStart(value: string): number {
  let start = 0
  for (const m of value.matchAll(/[.!?](?=\s|$)\s*|\n+/g)) {
    // "Rs. 500" and "Mr. Naik" are not the end of a sentence.
    if (m[0][0] === '.' && /\b(rs|mr|mrs|ms|dr|no|shri|smt)$/i.test(value.slice(0, m.index))) continue
    start = m.index + m[0].length
  }
  return start
}

const plain = (s: string) => ` ${s.toLowerCase().split(/[^\p{L}\p{M}\p{N}₹]+/u).filter(Boolean).join(' ')}`

/**
 * The phrases that fit what is typed so far; the ones already in the box are left out.
 * A phrase fits only when it contains the typed words together and in order, so choosing it
 * never drops or changes something the person wrote.
 */
export function matching(options: string[], value: string, whole = false): string[] {
  const have = value.trim().toLowerCase()
  if (whole) {
    const others = options.filter((o) => o.toLowerCase() !== have)
    // A phrase was already chosen: keep the others in reach, to change it.
    return others.length < options.length ? others : others.filter((o) => plain(o).includes(plain(value).trimEnd()))
  }
  const typed = plain(value.slice(sentenceStart(value))).trimEnd()
  return options.filter((o) => !have.includes(o.toLowerCase()) && plain(o).includes(typed))
}

/** The box after a phrase is chosen: it finishes the sentence being typed, and keeps the rest. */
export function insert(value: string, phrase: string, whole = false): string {
  if (whole) return phrase
  const before = value.slice(0, sentenceStart(value))
  return before === '' || /\s$/.test(before) ? before + phrase : `${before} ${phrase}`
}
