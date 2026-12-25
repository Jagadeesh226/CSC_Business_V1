import { describe, expect, it } from 'vitest'
import { makeJob } from '../test/fixtures'
import { cancelSuggestions, feeSuggestions, insert, jobNoteSuggestions, matching, paymentNoteSuggestions, remarkSuggestions, rest } from './suggestions'

const s = (code: string, name: string) => ({ code, name })

describe('phrases for a service', () => {
  it.each([
    ['VI_CLAIM', 'Vehicle Insurance Claim Help', /repair estimate/],
    ['VI_TRANSFER', 'Vehicle Insurance Transfer (vehicle sold)', /new owner/],
    ['GI_HEALTH', 'Health Insurance', /Nominee/],
    ['GI_SHOP_FIRE', 'Shop/Business (Fire) Insurance', /plans/],
    ['EPF_LIFE_CERT', 'Life Certificate/Jeevan Pramaan/SPARSH', /pensioner/],
    ['EPF_TRANSFER', 'Transfer of Company (PF)', /UAN/],
    ['FIN_AEPS', 'AEPS Withdrawal', /Account details/],
    ['FIN_MONEY_TRANSFER', 'Money Transfer', /Account details/],
    ['FIN_APY', 'Atal Pension Yojana (APY)', /Nominee/],
    ['AADHAAR_ADDRESS', 'Aadhaar Address Update', /linked with Aadhaar/],
    ['ELECTION_CHANGES', 'Voter ID Name/Photo/DOB/Address Changes', /voter ID/i],
    ['IT_NEW_PAN', 'New PAN', /e-PAN/],
    ['IT_FILING', 'Income Tax Filing', /Form 16/],
    ['IT_GST', 'GST Registration', /Business name/],
    ['PASSPORT_PHOTO', 'Passport size photo', /white background/],
    ['PASSPORT_RENEWAL', 'Passport Fresh/Renewal/Changes', /Old passport/],
    ['PASSPORT_VISA', 'Other Country Visa Assistance', /Travel dates/],
    ['VI_NEW', 'New Vehicle Insurance', /quotes/],
    ['GI_PMSBY', 'PMSBY', /passbook/],
    ['FIN_PMJJBY', 'PMJJBY', /passbook/],
    ['EPF_LABOUR', 'Labour and employment', /employee details/],
    ['IT_PF_ESIS', 'PF/ESIS Registration etc.', /employee details/],
    ['PASSPORT_NEW', 'New Passport Assistance', /First passport/],
    ['PASSPORT_PCC', 'Indian PCC (Passport)', /visa/],
    ['POLICE_PCC', 'Police Clearance Certificate (PCC)', /visa/],
    ['POLICE_OTHER', 'Police Complaints/Other Services', /complaint/],
    ['POLICE_TENANT', 'Police Form/Tenant Verification', /Tenant/],
    // A job is called by the type of its service as well.
    ['POLICE_TENANT', 'Police Form/Tenant Verification/Company or Business', /Tenant/],
    ['TRAVEL_TRAIN', 'Train Ticket', /Travel date/],
    ['BILLS_PAY', 'Water/Electricity/Other Bills', /Consumer number/],
    ['BILLS_NEW_CONNECTION', 'Electricity new connection', /House tax/],
    ['ONLINE_FORMS', 'Government jobs/admissions/online forms', /Last date/],
    ['GOA_SHOP_LICENCE', 'Shop & Licence', /Shop name/],
    ['RTO_SARTHI_1', 'DL', /test slot/],
    ['RTO_SARTHI_2', 'Transfer', /Original RC/],
    ['RTO_VAHAN_2', 'Tax', /Original RC/],
    ['RTO_VAHAN_6', 'Registration', /New vehicle/],
    ['RTO_VAHAN_4', 'GPS', /fitting/],
    ['RTO_VAHAN_5', 'PUC', /test/],
  ])('%s', (code, name, expected) => {
    expect(jobNoteSuggestions(s(code, name)).slice(0, 4).join(' ')).toMatch(expected)
  })

  it('falls back to the job title, then to general phrases', () => {
    expect(jobNoteSuggestions(s('X1', 'Other work'), 'PAN correction')[0]).toMatch(/Aadhaar/)
    expect(jobNoteSuggestions(null)).toContain('Call the customer when it is ready.')
  })

  it.each(['House Tax', 'Marriage Registration', 'Property Transfer'])('gives %s no vehicle phrases', (name) => {
    expect(jobNoteSuggestions(s('CUSTOM_1', name)).join(' ')).not.toMatch(/RC|RTO|Chassis/)
    expect(feeSuggestions(s('CUSTOM_1', name), 'department')).toEqual(['Government fee', 'Late fee'])
  })

  it('knows the fee type', () => {
    expect(feeSuggestions(s('RTO_VAHAN_1', 'Fitness'), 'department')[0]).toBe('RTO fee')
    expect(feeSuggestions(s('RTO_VAHAN_1', 'Fitness'), 'expense')[0]).toBe('RTO service charge')
    expect(feeSuggestions(null, 'expense')[0]).toBe('Service charge')
  })
})

describe('phrases for the state of a job', () => {
  it('puts missing documents first and names the balance', () => {
    const list = remarkSuggestions(makeJob({ payment_summary: { fees_total: '500.00', paid: '100.00', balance: '400.00', state: 'partial' } as never }))
    expect(list[0]).toBe('Waiting for the customer to bring the remaining documents.')
    expect(list).toContain('Balance of ₹400.00 is still to be collected.')
  })
  it('says nothing about documents or money that are not outstanding', () => {
    const list = remarkSuggestions(makeJob({ document_progress: null })).join(' ')
    expect(list).not.toMatch(/remaining documents|Balance/)
  })
  it('offers reopening reasons on a completed job', () => {
    expect(remarkSuggestions(makeJob({ status: 'completed' }))[0]).toMatch(/^Reopened/)
  })
  it('offers a documents reason for cancelling only when some are missing', () => {
    expect(cancelSuggestions(makeJob())[0]).toMatch(/documents/)
    expect(cancelSuggestions(makeJob({ document_progress: null }))).not.toContain('Customer did not bring the documents.')
  })
  it('tells a part payment from a full one', () => {
    expect(paymentNoteSuggestions('cash', true)[0]).toMatch(/^Part payment/)
    expect(paymentNoteSuggestions('cash', null).join(' ')).not.toMatch(/Part|Full/)
    expect(paymentNoteSuggestions('upi', false)).toEqual(['Full payment received.', 'UPI payment seen on the phone.', 'Paid by a family member.'])
  })
})

describe('choosing a phrase', () => {
  const list = ['Old copy received.', 'Balance of ₹1,250.00 is due.', 'Called the customer.']
  it('narrows as the person types, sentence by sentence', () => {
    expect(matching(list, '')).toEqual(list)
    expect(matching(list, 'call')).toEqual(['Called the customer.'])
    expect(matching(list, 'Called the customer. ol')).toEqual(['Old copy received.'])
    expect(matching(list, 'something else')).toEqual([])
    expect(matching(list, 'OLD C')).toEqual(['Old copy received.'])
  })
  it('never offers a phrase that would change what was typed', () => {
    expect(matching(['Called the customer, no answer; will call again.'], 'Customer will call')).toEqual([])
  })
  it('does not take Rs. or Mr. for the end of a sentence', () => {
    expect(matching(list, 'Paid Rs. ')).toEqual([])
    expect(insert('Paid Rs. 500. ca', list[2])).toBe('Paid Rs. 500. Called the customer.')
  })
  it('leaves out phrases already in the box', () => {
    expect(matching(list, 'Balance of ₹1,250.00 is due.')).toEqual(['Old copy received.', 'Called the customer.'])
  })
  it('finishes the sentence being typed and keeps the rest', () => {
    expect(insert('', list[0])).toBe('Old copy received.')
    expect(insert('ca', list[2])).toBe('Called the customer.')
    expect(insert('Old copy received.', list[2])).toBe('Old copy received. Called the customer.')
    expect(insert('My own line\nca', list[2])).toBe('My own line\nCalled the customer.')
  })
  it('shows only the words still to come', () => {
    expect(rest('', list[2])).toBe('Called the customer.')
    expect(rest('ca', list[2])).toBe('lled the customer.')
    expect(rest('Old copy received.', list[2])).toBe(' Called the customer.')
    expect(rest('Old copy received.\n', list[2])).toBe('Called the customer.')
    expect(rest('la', 'Late fee', true)).toBe('te fee')
  })
  it('replaces the text in a one-line box', () => {
    expect(insert('rto', 'RTO fee', true)).toBe('RTO fee')
    expect(matching(['RTO fee', 'Late fee'], 'RTO fee', true)).toEqual([])
    expect(matching(['RTO fee', 'Late fee'], 'la', true)).toEqual(['Late fee'])
  })
})
