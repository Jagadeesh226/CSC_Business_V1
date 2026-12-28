/// <reference lib="dom" />
import { expect, test, type Page } from '@playwright/test'

// What a counter employee does all day, in a real browser against a real
// backend and worker (started by e2e/run.mjs). Fake data only.

const env = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set. Run this with "npm run e2e".`)
  return value
}

const AADHAAR_NUMBER = '1234 5678 9012'
const suffix = String(Date.now() % 10000).padStart(4, '0')
const CUSTOMER_NAME = `E2E Customer ${suffix}`
const CUSTOMER_PHONE = `987654${suffix}` // 98765 4xxxx

/** A fake Aadhaar scan: the fake OCR provider reads the answer embedded in it. */
function fakeScan(): Buffer {
  const script = {
    fields: { name: [CUSTOMER_NAME, 0.97], aadhaar_number: [AADHAAR_NUMBER, 0.95], address: ['12 Test Street', 0.9] },
    raw_text: 'GOVERNMENT OF INDIA',
  }
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'binary'), Buffer.from(`FAKEOCR:${JSON.stringify(script)}`)])
}

const PHOTO_CUSTOMER = `Photo Customer ${suffix}`

/** A fake card with a drawn face on it (nobody's), which the real worker finds and cuts out. */
async function fakeCardWithFace(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 1000
    const c = canvas.getContext('2d') as CanvasRenderingContext2D
    c.fillStyle = '#fafaf6'
    c.fillRect(0, 0, 1600, 1000)
    c.save()
    c.translate(80, 250)
    c.beginPath()
    c.rect(0, 0, 300, 375)
    c.clip()
    const box = (colour: string, x0: number, y0: number, x1: number, y1: number) => {
      c.fillStyle = colour
      c.fillRect(x0, y0, x1 - x0, y1 - y0)
    }
    const oval = (colour: string, x0: number, y0: number, x1: number, y1: number, half = false) => {
      c.fillStyle = colour
      c.beginPath()
      c.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, half ? Math.PI : 0, 2 * Math.PI)
      c.fill()
    }
    const line = (colour: string, width: number, ...points: number[]) => {
      c.strokeStyle = colour
      c.lineWidth = width
      c.beginPath()
      for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1])
      c.stroke()
    }
    const [skin, shade, dark, hair] = ['#c49474', '#a87f64', '#624a3a', '#261c18']
    box('#dee6ee', 0, 0, 300, 375)
    oval('#465a82', 10, 290, 290, 520)
    box(shade, 118, 235, 182, 320)
    oval(hair, 66, 40, 234, 250)
    oval(shade, 58, 130, 84, 185)
    oval(shade, 216, 130, 242, 185)
    oval(skin, 74, 66, 226, 276)
    oval(hair, 70, 40, 230, 190, true)
    oval(skin, 84, 96, 216, 190)
    for (const x of [115, 185]) {
      line(hair, 7, x - 22, 140, x, 133, x + 22, 140)
      oval('#f0eeea', x - 18, 150, x + 18, 170)
      oval('#30201a', x - 9, 150, x + 9, 169)
      oval('#fafafa', x - 3, 154, x + 2, 159)
      c.strokeStyle = dark
      c.lineWidth = 3
      c.beginPath()
      c.ellipse(x, 159.5, 19, 12.5, 0, Math.PI, 2 * Math.PI)
      c.stroke()
    }
    line('#a0795f', 4, 146, 165, 140, 200)
    oval('#ac8266', 132, 194, 168, 214)
    oval(dark, 137, 203, 146, 211)
    oval(dark, 154, 203, 163, 211)
    oval('#964a46', 120, 226, 180, 246)
    line('#602828', 3, 122, 236, 178, 236)
    c.restore()
    c.fillStyle = '#141414'
    c.font = '36px sans-serif'
    for (let i = 0; i < 6; i++) c.fillText('FAKE CARD 1234 5678', 460, 310 + i * 60)
    return canvas.toDataURL('image/png')
  })
  const script = { document_type: 'AADHAAR', fields: { name: [PHOTO_CUSTOMER, 0.97] }, raw_text: 'GOVERNMENT OF INDIA' }
  return Buffer.concat([Buffer.from(url.split(',')[1], 'base64'), Buffer.from(`FAKEOCR:${JSON.stringify(script)}`)])
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/\/login/)
}

test('employee takes a job from customer to paid receipt, admin audits it, employee is kept out of admin pages', async ({ browser }) => {
  const employeeContext = await browser.newContext()
  const page = await employeeContext.newPage()
  let receiptNumber = ''
  // Every receipt print the employee's browser sends, from the very start: a print must
  // only ever happen on a click, never on load.
  const prints: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/v1\/receipts\/\d+\/print$/.test(r.url())) prints.push(r.url())
  })

  await test.step('employee signs in', async () => {
    await signIn(page, env('E2E_EMPLOYEE_EMAIL'), env('E2E_EMPLOYEE_PASSWORD'))
    await expect(page.getByRole('navigation').getByRole('link', { name: 'New Job' })).toBeVisible()
    await page.getByRole('navigation').getByRole('button', { name: 'More' }).click()
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Reminders' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0)
  })

  await test.step('create a customer', async () => {
    await page.goto('/customers')
    await page.getByRole('button', { name: 'New customer' }).click()
    const form = page.getByRole('form', { name: 'New customer' })
    await form.getByLabel('Mobile number').fill(CUSTOMER_PHONE)
    await form.getByLabel('Name').fill(CUSTOMER_NAME)
    await form.getByRole('button', { name: /^(Save|Create)/ }).click()
    await expect(page).toHaveURL(/\/customers\/\d+$/)
    await expect(page.getByRole('heading', { name: CUSTOMER_NAME })).toBeVisible()
  })

  await test.step('open a job for that customer', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'New Job' }).click()
    await page.getByRole('combobox', { name: 'Service' }).fill('E2E PAN')
    await page.getByRole('option', { name: 'E2E PAN Card' }).click()
    await page.getByLabel('Customer name or phone number').fill(CUSTOMER_PHONE)
    await page.getByRole('button', { name: /Choose customer/ }).click()
    await page.getByRole('button', { name: 'Create job' }).click()
    await expect(page.getByRole('heading', { name: /^Job .+ created$/ })).toBeVisible()
  })

  let jobPath = ''
  await test.step('upload the Aadhaar and wait for OCR', async () => {
    jobPath = (await page.getByRole('link', { name: 'Open job' }).getAttribute('href')) ?? ''
    expect(jobPath).toMatch(/^\/jobs\/\d+$/)
    await page.getByLabel('Upload Aadhaar card').setInputFiles({
      name: 'aadhaar.png',
      mimeType: 'image/png',
      buffer: fakeScan(),
    })
    // The picture waits in the pages tray (front, back...) until it is sent.
    await page.getByRole('button', { name: 'Upload', exact: true }).click()
    // The worker reads it in the background; the page polls until it is ready.
    await expect(page.getByRole('link', { name: /^Review/ })).toBeVisible({ timeout: 60_000 })
  })

  await test.step('review: the number is shown in full, then verify', async () => {
    await page.getByRole('link', { name: /^Review/ }).click()
    await expect(page.getByRole('heading', { name: 'Check what was read' })).toBeVisible()
    const number = page.getByLabel('Aadhaar number')
    await expect(number).toHaveValue(AADHAAR_NUMBER)
    await expect(page.getByRole('button', { name: /Reveal/ })).toHaveCount(0)
    // The customer has no address yet, so the one on the card is ticked by itself.
    await expect(page.getByLabel("Update customer's address")).toBeChecked()
    await expect(page.getByLabel("Update customer's name")).not.toBeChecked()
    await page.getByRole('button', { name: 'Verify document' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Document verified\. The customer's address was updated\.$/ })).toBeVisible()
  })

  await test.step('Back returns to the job just created, and the profile has the address', async () => {
    await page.getByRole('main').getByRole('button', { name: 'Back to the job' }).click()
    await expect(page.getByRole('heading', { name: /^Job .+ created$/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Add another page to / })).toBeVisible()
    await page.getByRole('link', { name: 'Open customer' }).click()
    await expect(page.getByText('12 Test Street')).toBeVisible()
    await page.getByRole('navigation').getByRole('button', { name: 'Back to the job' }).click()
    await expect(page.getByRole('heading', { name: /^Job .+ created$/ })).toBeVisible()
  })

  await test.step('record the cash payment for the balance', async () => {
    await page.goto(jobPath)
    const form = page.getByRole('form', { name: 'Record a payment' })
    await expect(form.getByText('Balance due:')).toContainText('107')
    await form.getByLabel('Amount received (INR)').fill('107.00')
    await form.getByLabel('Method').selectOption({ label: 'Cash' })
    await form.getByRole('button', { name: 'Record payment' }).click()
    const notice = page.getByRole('status').filter({ hasText: /Payment of .* recorded\. Receipt / })
    await expect(notice).toBeVisible()
    receiptNumber = ((await notice.textContent()) ?? '').match(/Receipt (\S+?)\.?$/)?.[1] ?? ''
    expect(receiptNumber).not.toBe('')
  })

  await test.step('print the receipt once and see the PDF', async () => {
    expect(prints, 'recording the payment must not print').toHaveLength(0)
    const response = page.waitForResponse((r) => /\/receipts\/\d+\/print$/.test(r.url()))
    await page.getByRole('button', { name: /^Print receipt/ }).click()
    expect((await response).status()).toBe(200)
    await expect(page.getByTitle(/^Receipt .* PDF$/)).toBeVisible()
    expect(prints).toHaveLength(1)
  })

  await test.step('the job shows as paid', async () => {
    await page.goto(jobPath)
    // The Aadhaar is verified on the checklist too.
    await expect(page.getByText('Verified', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('Payment status').locator('xpath=following-sibling::dd')).toHaveText('Paid')
    expect(prints, 'only the click printed').toHaveLength(1)
  })

  await test.step('the employee writes a remark and ends the service; the job shows Completed in green', async () => {
    await page.goto(jobPath)
    await page.getByRole('textbox', { name: /^Remark/ }).fill('Customer collected the card.')
    await page.getByRole('button', { name: 'End service' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Hurray! This job is completed.' })).toBeVisible()
    await expect(page.locator('.job-head .badge-success')).toHaveText('Completed')
    await expect(page.getByText('Customer collected the card.').first()).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Hurray! This job is completed.' })).toContainText('1 of 20 jobs today, 19 to go.')
  })

  await test.step('that job puts the employee on top of the leaderboard, with the gold star', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Leaderboard' }).click()
    await expect(page.getByRole('heading', { name: 'You are in the lead today.' })).toBeVisible()
    const first = page.locator('.podium > .step').first()
    await expect(first).toContainText('E2E Employee')
    await expect(first).toContainText('1st place, gold star')
    await expect(first).toContainText('1of 20 job')
  })

  await test.step('a service that comes in types asks for one, from its department and on New Job', async () => {
    await page.getByRole('navigation').getByRole('link', { name: 'Departments' }).click()
    await page.getByRole('searchbox', { name: 'Search departments or services' }).fill('family')
    await page.getByRole('list', { name: /^Matching services/ }).getByRole('link', { name: 'E2E Tenant Form' }).click()
    await expect(page.getByRole('heading', { name: 'Select the type' })).toBeVisible()
    await page.getByRole('link', { name: /^Individual/ }).click()
    const box = page.getByRole('combobox', { name: 'Service' })
    await expect(box).toHaveValue('E2E Tenant Form/Individual')
    await page.getByRole('radio', { name: /^Family/ }).check()
    await expect(box).toHaveValue('E2E Tenant Form/Family')
    // A family is charged for each person.
    await page.getByLabel('Number of people').fill('2')
    await expect(page.getByText('2 × ₹150.00 = ₹300.00')).toBeVisible()
    await page.getByLabel('Customer name or phone number').fill(CUSTOMER_PHONE)
    await page.getByRole('button', { name: /Choose customer/ }).click()
    await page.getByRole('button', { name: 'Create job' }).click()
    await page.getByRole('link', { name: 'Open job' }).click()
    await expect(page.getByText('E2E Tenant Form/Family').first()).toBeVisible()
    await expect(page.getByText('E2E Tenant Form/Family (2 people x 150)')).toBeVisible()
    await expect(page.getByText('Number of people').locator('xpath=following-sibling::dd')).toHaveText('2')
  })

  await test.step('a company also says what it is for, and the fee follows the number of people', async () => {
    await page.goto('/jobs/new')
    const box = page.getByRole('combobox', { name: 'Service' })
    await box.fill('guesthouse')
    await page.getByRole('option', { name: 'E2E Tenant Form' }).click()
    await page.getByRole('radio', { name: /^Company/ }).check()
    await page.getByRole('radio', { name: 'Guesthouse' }).check()
    await expect(page.getByRole('radio', { name: /^Company/ })).toBeChecked()
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'One person more' }).click()
    await expect(page.getByText('3 × ₹150.00 = ₹450.00')).toBeVisible()
    await page.getByLabel('Customer name or phone number').fill(CUSTOMER_PHONE)
    await page.getByRole('button', { name: /Choose customer/ }).click()
    await page.getByRole('button', { name: 'Create job' }).click()
    await page.getByRole('link', { name: 'Open job' }).click()
    await expect(page.getByText('E2E Tenant Form/Company/Guesthouse (3 people x 150)')).toBeVisible()
    await expect(page.getByText('₹450.00').first()).toBeVisible()
  })

  await test.step('a vehicle takes the mobile number from the customer, who already has one', async () => {
    await page.goto('/vehicles')
    await page.getByRole('button', { name: 'Add vehicle' }).click()
    await page.getByLabel('Customer name or phone number').fill(CUSTOMER_PHONE)
    await page.getByRole('button', { name: /Choose customer/ }).click()
    const form = page.getByRole('dialog', { name: /^Add vehicle for/ })
    const number = form.getByLabel('Mobile number for reminders (optional)')
    await expect(number).toHaveValue(new RegExp(`${CUSTOMER_PHONE.slice(-10)}$`))
    await form.getByLabel('Registration number').fill(`GA07E${suffix}`)
    await form.getByLabel('Category').selectOption('two_wheeler')
    await form.getByRole('button', { name: 'Add vehicle' }).click()
    await expect(page.getByText('Reminder mobile number').locator('xpath=following-sibling::dd')).toContainText(CUSTOMER_PHONE.slice(-10))
  })

  await test.step('a customer filled from a document gets the photo on it, on their page and in the list', async () => {
    await page.goto('/customers')
    // One person, drawn, for the customer typed in by hand.
    const typed = page.getByRole('row', { name: new RegExp(CUSTOMER_NAME) })
    await expect(typed.getByTestId('customer-photo')).toHaveAttribute('data-photo', 'no')
    await page.getByRole('button', { name: 'New customer' }).click()
    await page.getByLabel('Choose the document file').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: await fakeCardWithFace(page) })
    await page.getByRole('button', { name: 'Read the document' }).click()
    const form = page.getByRole('form', { name: 'New customer' })
    await expect(form.getByLabel('Name')).toHaveValue(PHOTO_CUSTOMER, { timeout: 60_000 })
    // What it is saved as can be searched.
    const saveAs = form.getByRole('combobox', { name: 'Save this document as' })
    await saveAs.click()
    await page.keyboard.type('aadhar')
    await form.getByRole('option', { name: /Aadhaar/ }).click()
    await expect(saveAs).toHaveValue(/Aadhaar/)
    await form.getByLabel('Mobile number').fill(`912345${suffix}`)
    await form.getByRole('button', { name: /^(Save|Create)/ }).click()
    await expect(page.getByRole('heading', { name: PHOTO_CUSTOMER })).toBeVisible()
    const loaded = (img: HTMLImageElement) => img.complete && img.naturalWidth > 100 && img.naturalWidth === img.naturalHeight
    const top = page.locator('.job-head img')
    await expect(top).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => top.evaluate(loaded)).toBe(true)
    await page.goto('/customers')
    const listed = page.getByRole('row', { name: new RegExp(PHOTO_CUSTOMER) }).locator('img')
    await expect.poll(() => listed.evaluate(loaded)).toBe(true)
  })

  await test.step('the picture can be taken away and another one chosen', async () => {
    await page.getByRole('link', { name: PHOTO_CUSTOMER, exact: true }).click()
    const top = page.locator('.job-head').getByTestId('customer-photo')
    await page.getByRole('button', { name: 'Change profile picture' }).click()
    await page.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(top).toHaveAttribute('data-photo', 'no')
    await page.getByRole('button', { name: 'Add profile picture' }).click()
    await page.getByLabel('Picture file').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: await fakeCardWithFace(page) })
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(top).toHaveAttribute('data-photo', 'yes')
  })

  await test.step('a photo of an electricity bill gives the bill, the notification and the Excel file', async () => {
    // The pretend electricity site: the last two digits are the days left.
    const account = `6001${suffix}108`
    const script = { fields: { contract_account: [account, 0.97] }, raw_text: `Contract Account No. ${account}` }
    const photo = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'binary'), Buffer.from(`FAKEOCR:${JSON.stringify(script)}`)])
    await page.goto('/departments')
    await page.getByRole('link', { name: /^Bills/ }).click()
    await expect(page.getByRole('link', { name: 'Water Bill' })).toHaveAttribute('href', /^\/jobs\/new\?service_id=\d+$/)
    await page.getByRole('link', { name: 'Electricity Bill' }).click()
    await page.getByLabel('Choose the photo of the bill').setInputFiles({ name: 'bill.png', mimeType: 'image/png', buffer: photo })
    await page.getByRole('button', { name: 'Read the bill' }).click()
    const name = `SAMPLE CONSUMER ${account.slice(-4)}`
    const bill = page.getByRole('article', { name: `Bill of ${name}` })
    await expect(bill).toContainText('Due in 8 days', { timeout: 60_000 })
    await expect(bill).toContainText('₹1,250.50')
    await expect(page.getByLabel('Contract account number', { exact: true })).toHaveValue(account)
    await expect(page.getByRole('row', { name: new RegExp(account) })).toContainText('Due in 8 days')

    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download Excel' }).click()
    expect((await download).suggestedFilename()).toMatch(/^electricity-bills.*\.xlsx$/)

    // 8 days left: the 10-day notification comes at once.
    await page.goto('/notifications')
    await page.getByRole('link', { name: /Open the bill/ }).first().click()
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
    await page.getByRole('button', { name: 'Mark as paid' }).click()
    await expect(page.getByRole('button', { name: 'Not paid yet' })).toBeVisible()
    await page.goto('/electricity-bills')
    await expect(page.getByText('No bills to pay.')).toBeVisible()
    await page.getByRole('link', { name: 'New Electricity Bill job' }).click()
    await expect(page.getByRole('combobox', { name: 'Service' })).toHaveValue('Electricity Bill')
  })

  await test.step('an employee is refused the users page and the employees page', async () => {
    for (const path of ['/users', '/employees']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: 'Admins only' })).toBeVisible()
    }
  })
  await employeeContext.close()

  const adminContext = await browser.newContext()
  const admin = await adminContext.newPage()
  await test.step('admin finds the receipt', async () => {
    await signIn(admin, env('E2E_ADMIN_EMAIL'), env('E2E_ADMIN_PASSWORD'))
    await admin.goto('/receipts')
    await expect(admin.getByRole('link', { name: receiptNumber })).toBeVisible()
  })

  await test.step('admin sees the payments each person issued', async () => {
    const issuedBy = admin.getByLabel('Issued by')
    await expect(admin.getByRole('row', { name: new RegExp(receiptNumber) }).getByRole('cell', { name: 'E2E Employee' })).toBeVisible()
    await issuedBy.selectOption({ label: 'E2E Admin' })
    await expect(admin.getByText('No receipts match these filters.')).toBeVisible()
    await issuedBy.selectOption({ label: 'E2E Employee' })
    await expect(admin.getByRole('link', { name: receiptNumber })).toBeVisible()
  })

  await test.step('opening a receipt never prints it', async () => {
    const adminPrints: string[] = []
    admin.on('request', (r) => {
      if (r.method() === 'POST' && /\/print$/.test(r.url())) adminPrints.push(r.url())
    })
    await admin.getByRole('link', { name: receiptNumber }).click()
    await expect(admin.getByRole('heading', { name: new RegExp(receiptNumber) }).first()).toBeVisible()
    await expect(admin.getByText('Times printed').locator('xpath=following-sibling::dd')).toHaveText('1')
    expect(adminPrints).toHaveLength(0)
  })

  await test.step('admin sees the audit-log entries', async () => {
    await admin.goto('/audit-log')
    const table = admin.getByRole('table')
    for (const action of ['customer_created', 'job_created', 'payment_recorded', 'receipt_printed']) {
      await expect(table.getByRole('cell', { name: action, exact: true }).first()).toBeVisible()
    }
  })

  await test.step('admin sees the employee at work, sets an amount for each job and the salary, and pays the month with a changed amount', async () => {
    await admin.getByRole('navigation').getByRole('link', { name: 'Employees' }).click()
    const row = admin.getByRole('table', { name: /^Employees in/ }).getByRole('row', { name: /E2E Employee/ })
    await expect(row).toContainText('1 of 20')
    await admin.getByRole('button', { name: 'Targets and additional incentive' }).click()
    const targets = admin.getByRole('dialog', { name: 'Targets and additional incentive' })
    await targets.getByLabel('Jobs a day').fill('1')
    await targets.getByLabel('Jobs a month').fill('1')
    await targets.getByLabel('Department').selectOption('Identity')
    await targets.getByLabel('Amount for each job (₹)').fill('5')
    await targets.getByRole('button', { name: 'Save' }).click()
    await expect(row).toContainText('₹5 so far')

    await row.getByRole('button', { name: 'Set salary of E2E Employee' }).click()
    const salary = admin.getByRole('dialog', { name: 'Salary of E2E Employee' })
    await salary.getByLabel('Monthly salary').fill('15000')
    await salary.getByRole('button', { name: 'Save salary' }).click()
    await expect(row).toContainText('₹15,005')

    await row.getByRole('button', { name: 'Pay E2E Employee' }).click()
    const pay = admin.getByRole('dialog', { name: /^E2E Employee, / })
    await expect(pay.getByLabel('Additional incentive', { exact: true })).toHaveValue('5')
    await expect(pay).toContainText('Identity, 1 job × ₹5')
    await pay.getByLabel('Additional incentive', { exact: true }).fill('500')
    await pay.getByLabel('Extra money').fill('250')
    await pay.getByLabel('Compliment').fill('Well done.')
    await pay.getByLabel('Improvement needed').fill('Enter the fee on every job.')
    await pay.getByRole('button', { name: 'Mark ₹15,750 as paid' }).click()
    await expect(admin.getByRole('status').filter({ hasText: 'saved as paid to E2E Employee.' })).toContainText('₹15,750')
    await expect(row).toContainText('Paid ₹15,750')
    // Anywhere on the row opens the month of that person, with what was paid.
    await row.getByRole('cell').first().click()
    await expect(admin.getByRole('region', { name: /^Pay for/ })).toContainText('Paid on')
  })
  await adminContext.close()

  const againContext = await browser.newContext()
  const again = await againContext.newPage()
  await test.step('the employee is told, and sees the pay with its words; the leaderboard shows no money', async () => {
    await signIn(again, env('E2E_EMPLOYEE_EMAIL'), env('E2E_EMPLOYEE_PASSWORD'))
    await again.goto('/notifications')
    await again.getByRole('link', { name: /Open my pay/ }).first().click()
    const pay = again.getByRole('region', { name: 'My pay' })
    await expect(pay).toContainText('Salary ₹15,000 + additional incentive ₹500 + extra ₹250.')
    await expect(pay).toContainText('Well done.')
    await expect(pay).toContainText('Enter the fee on every job.')
    await expect(again.getByRole('button', { name: /as paid|Undo|salary/ })).toHaveCount(0)
    await again.goto('/leaderboard?period=this_month')
    await expect(again.locator('.podium > .step').first()).toContainText('E2E Employee')
    await expect(again.getByRole('main')).not.toContainText('₹')
  })
  await againContext.close()
})
