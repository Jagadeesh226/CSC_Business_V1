# CSC Business CRM — Architecture Decisions

**Document status:** Approved for Phase 1  
**API version:** `/api/v1`  
**OpenAPI version:** 3.1.0

## 1. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React + Vite + TypeScript |
| Backend | FastAPI |
| Database | PostgreSQL |
| ORM | SQLAlchemy |
| Database migrations | Alembic |
| Cache and task queue | Redis |
| Background processing | Dedicated Python worker |
| Browser automation | Playwright |
| API documentation | OpenAPI 3.1 |

## 2. API Design

- All business API endpoints use the `/api/v1` prefix.
- Resource IDs use integers.
- API request and response schemas are defined using Pydantic.
- OpenAPI is generated from the FastAPI application.
- PostgreSQL is the source of truth.
- API responses use consistent error structures.
- List endpoints support pagination where appropriate.

## 3. Authentication and User Management

- Authentication uses server-managed sessions.
- Sessions are maintained through HTTP-only cookies.
- Cookies use Secure and appropriate SameSite settings in production.
- CSRF protection is required for state-changing requests.
- Only administrators can create employee accounts.
- Administrators can update, deactivate and reactivate employee accounts.
- Administrators can initiate employee password resets.
- Deactivated users cannot authenticate.
- Passwords must be securely hashed.
- Authentication and administrative actions are audited.

## 4. User Roles

The roles are:
- Admin (stored as `admin`)
- Employee (stored as `employee`)

The Read-only / Auditor role was removed on 2026-11-19. Existing `staff` users migrate to `employee`.

Permissions are defined in `permissions.md`.

## 5. Customer Management

- Employees and administrators can create and search customers.
- Customer records can be updated according to role permissions.
- Sensitive personal information must be protected.
- Sensitive fields must be masked in responses where full values are not required.

## 6. Service Management

- Administrators manage available services.
- Employees can view available services.
- Service changes must not silently alter historical job records.
- A service can come in types (owner request, 2026-12-25). For example, a tenant verification is for an individual, a family, a group or a company. A new job for such a service needs one type, and its service is then called by it: "Police Form/Tenant Verification/Individual". The types share the service's fee and required documents.

## 7. Job Management

- Jobs belong to customers and reference services.
- A job can be assigned to multiple employees.
- Job assignments use a many-to-many relationship.
- Assignment and removal actions are audited.
- Job status changes are recorded in status history.
- Until job assignment exists, employees can view all jobs and create jobs, and only admins can edit jobs. After job assignment, employees are limited to their assigned jobs.

Initial job statuses:
- `pending`
- `in_progress`
- `waiting_for_documents`
- `submitted`
- `completed`
- `cancelled`

Allowed status changes:
- `pending` → `in_progress`
- `in_progress` → `waiting_for_documents` or `submitted`
- `waiting_for_documents` → `in_progress`
- `submitted` → `completed`
- Cancelling is a separate admin-only action that needs a reason. It is allowed from any status except `completed` and `cancelled`.
- `completed` and `cancelled` are final. Jobs in these statuses cannot be reopened.

Job fees:
- Employees can add fees only until the job has at least one payment with status `received`.
- Only admins can edit or delete fees.

## 8. Document Management

- Initial file storage uses the local filesystem.
- A storage abstraction must allow future migration to cloud object storage.
- Document binaries are not stored directly in PostgreSQL.
- PostgreSQL stores document metadata and storage references.
- Uploaded files undergo type, size and security validation.
- OCR starts automatically after upload.
- OCR runs asynchronously through the background worker.
- OCR results must include processing status and confidence information where supported.
- Low-confidence or failed OCR results must not silently overwrite verified data.
- Document access and downloads must be permission-controlled.

Document processing statuses:
- `uploaded`
- `processing`
- `completed`
- `failed`

## 9. Vehicle and RC Management

- Employees can upload vehicle RC documents.
- OCR automatically extracts available registration, engine and chassis details.
- Extracted information is used for authorized vehicle-information lookups.
- Vehicle lookup automation uses Playwright.
- VAHAN portal interactions must comply with applicable terms, authorization and access controls.
- CAPTCHA, OTP and other access controls must not be bypassed.
- Insurance and PUCC expiry details are stored with retrieval timestamps.
- Failed or incomplete lookups must be recorded.

## 10. Background Processing

- Redis Streams is used for asynchronous task queuing.
- A dedicated Python worker consumes queued tasks.
- FastAPI does not execute long-running OCR or browser automation synchronously.
- PostgreSQL stores task status and results.
- Tasks must support retries, timeouts and failure handling.
- Duplicate task execution must be handled safely through idempotency.
- Failed tasks must be recoverable and observable.

Initial task types:
- `document_ocr`
- `vehicle_expiry_lookup`
- `vehicle_mobile_lookup`

## 11. Vehicle Expiry Reminders

- Insurance and PUCC expiry dates are monitored.
- Alerts are generated when expiry is within 30 days.
- Already-expired records are separately identified.
- Reminder records maintain their own status and history.
- Reminder statuses:
  - `pending`
  - `ready_to_send`
  - `done`
  - `dismissed`

## 12. WhatsApp Integration

- The system generates WhatsApp click-to-chat links.
- Messages are prefilled but not automatically sent.
- Employees manually review and send messages through WhatsApp.
- Reminder completion is recorded explicitly by the employee.
- The system must not claim a message was delivered merely because a link was opened.

## 13. Excel Exports

- Excel exports are generated from PostgreSQL records.
- Excel files are not the primary data source.
- Exports must respect user permissions.
- Spreadsheet formula injection must be prevented.
- Sensitive fields must be masked or excluded where appropriate.
- The vehicles export can be limited to one vehicle category, and the jobs export
  to one department (owner requests, 28 and 29 Dec 2026), by employees too, who
  still get only the jobs given to them. None chosen means all of them. The file
  name and its About sheet say which one, and the choice is audited.

## 14. Audit Logging

Audit entries reference the affected record by its integer ID (`audit_logs.entity_id`).

Important actions must be recorded, including:
- Authentication events.
- User creation and deactivation.
- Password reset initiation.
- Customer and job changes.
- Job assignments.
- Document uploads and access.
- OCR processing results.
- Vehicle lookups.
- Reminder completion.
- Data exports.

## 15. API Contract Ownership

- `docs/contracts/openapi.json` is generated from FastAPI.
- Only the project owner approves and commits contract changes.
- Frontend TypeScript types are generated from the committed OpenAPI specification.
- Breaking API changes require explicit approval.
- Backend and frontend implementations must follow the approved contract.

## 16. Targets, Leaderboard and Bonus

Added by owner request on 2026-12-25. The bonus is called additional incentive since 2026-12-27, and section 25 replaces how it is worked out and who sees it.

Targets:
- Every employee has a daily target (20 completed jobs) and a monthly target (500 completed jobs).
- An admin can change both, from this month or from next month on. Months that are over keep the targets they had.
- The calendar is the centre's (India time).

Which jobs count:
- Only completed jobs count. Pending and cancelled jobs never count.
- A completed job counts once, for one person: the employee who completed it. When an admin completes it, it counts for the employee on the job (the one assigned first), and for the admin only if there is none.
- A job that is opened again stops counting until it is completed again. It then goes back to the same person and the same day, so opening old jobs again never adds to today or to this month.
- A job opened again on the very day it was completed counts on the day it is really completed.
- If the job was given to someone else in between, it counts for whoever completes it.
- A job of a month whose additional incentive was paid never counts for another month or person.

Leaderboard:
- All employees see it, for today, this month and last month. The most completed jobs are first; equal numbers share a place; without a completed job there is no place.
- The first three places have a gold, a silver and a bronze star. Finishing a day in first place wins a gold star that stays.
- Admins are not on the leaderboard.
- Nothing about pay is on it.

Additional incentive (see section 25):
- Until November 2026 it was one fixed amount for reaching the monthly target. Months that were over by then keep it.
- It is part of the month's pay (section 20).
- Before paying, an admin sees how many counted jobs were repeated (the same customer, service (with its type) and vehicle in the month) and how many have no fees.
- Changes of the targets are audited.

## 17. Customers' Profile Pictures

Added by owner request on 2026-12-25.

Where the picture comes from:
- The app takes it from the customer's document by itself: the document the customer was created from, and later their identity cards and passport-size photos.
- A later document is used only when the name read on it is the customer's (or when no name is read from that kind of document). Vehicle documents are never used.
- The app only finds where a face is. It never compares faces and never works out who somebody is.
- When it is not clear who the person is (two people of the same size on one page), no picture is taken.
- Documents saved before this change are looked at once.

What staff can do:
- Admins and employees can choose another picture, take a photo, or remove the picture.
- What staff chose or removed is never changed by a document.
- When a document is rejected, archived or gets another file, the picture taken from it goes too.

Privacy:
- Everyone who can open the customer can see the picture, as with the name and address. Without signing in nobody can.
- The document itself keeps its own, stricter access rules.
- The picture is small (at most 320 pixels a side), without the photo's own data (place, camera), and is stored encrypted in the database, like the logos. Documents themselves stay in file storage (section 8).
- All of it happens on the CRM's own computer. No picture is sent anywhere.
- Setting and removing a picture is audited. Looking at one is not.

A customer without a picture is shown as one person in blue on light blue.

## 18. Payment Types

Changed by owner request on 2026-12-25.

- Staff record a payment as Cash, UPI or Card. The server refuses every other type.
- The Type filter on the Payments page offers the same three.
- Bank transfer, Cheque and Other were possible before. A payment saved with one of them keeps it, and still shows in lists, receipts and reports.
- A UPI payment needs its 12-digit transaction ID, and a card payment its 6-character approval code, as before.

## 19. The Printed Receipt

Changed by owner request on 2026-12-25.

- The top of a receipt holds only the shop's name, TS COMPUTERS. The centre's name, address and phone and the title "PAYMENT RECEIPT" are no longer printed.
- The date is printed without the time. The job number is not printed. Both stay in the CRM.
- Every copy looks the same: a second or later print no longer says DUPLICATE COPY. This replaces the older rule. How often a receipt was printed is still counted, shown on its page in the CRM, and kept in the audit log.
- The fees are in a table with the totals below it, and there is a line for a signature over "Received by".
- A cancelled receipt still says CANCELLED with the reason, right under the name.
- This is the look of the paper only, so an older receipt that is printed again also gets it. Its amounts and names stay as they were first given.

## 20. Salary and Monthly Pay

Added by owner request on 2026-12-25. It replaces giving the additional incentive by itself.

- An admin sets the monthly salary of each employee. It counts from the month chosen until another one is set, so months that are over keep theirs.
- What to pay for a month is the salary, plus the additional incentive (section 25), plus any extra money the admin adds.
- With the pay an admin can write a compliment and what to improve.
- An employee is paid once for a month. The app only records what the admin saw on the screen: if a salary or a finished job changed the amount in the meantime, it says so instead.
- A pay can be undone with a reason and recorded again. The record stays.
- It is a record. The app moves no money.
- A month that is over stays on the Employees page until everyone with a salary or an additional incentive in it is paid (the last three months). If someone was paid early and earned more after that than they were paid, the app says that some is missing.

Who sees what:
- Admins see everything.
- An employee sees what they were paid, with the compliment and what to improve, once it is recorded, and is told about it.
- Colleagues see nothing of it.

Setting a salary, paying and undoing are audited, without the words written to the employee.

The older routes `POST /performance/employees/{user_id}/bonus` and `POST /performance/bonuses/{bonus_id}/cancel` still work but are deprecated: they record and undo the whole month's pay, with the amount that is sent.

## 21. Another Page, and Empty Details Filled from a Document

Added by owner request on 2026-12-26.

- A page forgotten when a document was uploaded (the back of a card) can be added to that same document. The pages become one PDF, saved as the document's next version. The file as first uploaded stays as the version before it.
- Adding a page follows the rules of replacing the file: the same people may do it, and the document is read and checked again. A profile picture taken from the document stays, because its earlier pages are still there.
- When a person verifies a document, details the customer does not have yet (mobile number, email, address, date of birth) are ticked to be saved to the customer. They are shown on the screen and can be unticked.
- They are not ticked when the name on the document is another person's.
- A detail the customer already has is never replaced unless the person ticks it. If someone else filled an empty one in the meantime, theirs is kept.

## 22. Fee for Each Person, and Choices Inside a Type

Added by owner request on 2026-12-27.

- A type of a service can have its fee for each person. A new job of that type asks how many people, from 1 to 500, and starts with that many times the service's fee. The number is kept on the job, and the fee line on the job and the receipt says it: "(3 people x 150)".
- A type can have choices inside it. A new job of that type must name one, and its service is then called "<service>/<type>/<choice>".
- Tenant verification uses both. The fee is 150 for each person. Individual is always one person and does not ask. Family, Group of Individuals, and Company or Business ask how many. Company or Business also asks what it is for: Commercial Use, Resident/Staff Accommodation, or Rotating Staff/Guesthouse.
- An admin sets both on the service, for this or any other service.
- The number is fixed once the job is made. To correct it, an admin edits the fee, as with any other fee.
- Jobs made before this keep their fee and have no number of people.

## 23. The Mobile Number of a New Vehicle

Added by owner request on 2026-12-27.

- The form for a new vehicle starts with the mobile number from the customer's profile. It is empty when the profile has none.
- While the box holds the customer's own number, the vehicle keeps no number of its own. A number changed later on the profile is then used for this vehicle's reminders too.
- Another number typed in the box is kept on the vehicle, and only for its reminders.

## 24. Electricity Bills

Added by owner request on 2026-12-27.

- The Bills department has three more services: Electricity Change of Name, Electricity Category Change and Electricity Load Change. Their fees vary until the owner gives them.
- "Water/Electricity/Other Bills" is three services: Electricity Bill, Water Bill and Other Bill. The old service becomes Other Bill, so jobs made with it keep a service. Clicking Electricity Bill (code `BILLS_ELECTRICITY`) opens the page described here; clicking any other service starts a job.
- An employee takes or uploads a photo of an electricity bill. The app reads only the contract account number from it (11 digits, starting with 600). A number that is not clearly read is checked by the person before it is used. The photo is not kept.
- The background worker types the number on the payment site behind "HDFC Bank" on goaelectricity.gov.in/pay-online and presses Search, once for each search a person asks for. It presses nothing else: the app never pays a bill.
- Everything the site shows is saved and listed, one row for each account and bill number. Searching the same bill again brings its row up to date.
- The list can be downloaded as an Excel file with every detail. Each download is audited.
- Every active admin, and everybody who searched for the bill, gets a notification 10 days and again 5 days before the due date. A bill found later than that is notified at once. Nobody is notified of a bill that is marked as paid, removed, has nothing to pay, or has no due date.
- "Paid" is marked by a person. It can be undone.
- An admin sees every bill. An employee sees the bills they searched for themselves.
- A bill found with a wrong number can be removed from the list by the person who added it, or by an admin.
- `ELECTRICITY_PROVIDER` is `goa` (the real site) in production without being set, and `fake` (invented bills) in development and tests.

## 25. Additional Incentive

Added by owner request on 2026-12-27. It replaces the fixed bonus of section 16.

The word:
- "Bonus" is called "Additional incentive" everywhere people see it. The names in the API and the database stay as they were (`bonus`), so nothing that uses them breaks.

What a job earns:
- An admin sets an amount for each finished job, one for each department (Police, Health and so on), next to the targets. A department without an amount earns nothing. The app never invents one.
- Like the targets, the amounts count from this month or from next month on. Months that are over keep theirs.
- A day's finished jobs earn their amounts when the daily target was reached on that day. The days that were reached count even when the month falls short of its target.
- When the monthly target is reached, every finished job of the month earns its amount, also those of days below the daily target.
- Which jobs count, and for whom, is as in section 16. The department is the one the service is in now.

Paying it:
- The pay of a month starts with the amount worked out, and shows how: the jobs and the amount for each department.
- The admin can change the amount before paying, up or down, also when nothing was earned. Both amounts are kept, and are in the audit log.
- While the admin has not changed it, the app still refuses to record a pay if a finished job changed the amount in the meantime.

Who sees what:
- The leaderboard shows nothing about it.
- During the month an employee is not shown an amount, or the amounts for each job. They see what they got when it is paid.
- An admin sees the amount so far, because they pay by it.
- `bonus_paid` and `latest_bonuses` of the leaderboard stay in the API and are always null.

## 26. Profit and Other Costs

Added by owner request on 2026-12-28.

The profit of a period, for admins only:
- Gross profit is the money collected, less the department fees.
- Profit is the gross profit, less salaries, additional incentives and other costs. Below zero it is a loss.
- Everything counts by day, so any period can be chosen and its days add up to it. Days still to come are left out.

Department fees:
- The money received on a job covers its department fee first. A part payment is therefore the department's until its fee is covered, and never more than the fee is taken off.
- An "Expense" fee counts as the centre's own money. What the centre pays to others out of it is added as another cost.

Salaries:
- Nobody has to enter them. The month's salary (section 20) divided by the days of the month counts for every day the employee works here: from the day the account was made, or from an earlier month the salary was set for, until they are made inactive.
- Once a month is paid, what was paid counts instead: the salary, the additional incentive and the extra money, over the days of that month.
- An incentive that is not paid yet is not counted, because the admin may still change it.
- An employee without a salary is named on the page, because the profit is then too high.

Other costs (electricity, internet, rent and so on):
- An admin adds them, once on a day or for every month. A monthly cost counts a little each day, from its first month until its last month, if it has one.
- Correcting a cost corrects it in every month it counts. For a new price, the old cost gets a last month and the new price is added.
- A cost can be removed. It then stops counting, also in the past. The record stays.
- Adding, correcting and removing are audited.

The collections report stays as it was: it is never called profit.

## 27. Fixes After the Audit of 29 December 2026

The owner had the whole application checked on the trial site and asked for every problem found to be fixed. These rules are new or changed:

Money of a cancelled job:
- The person who cancels a paid job is told how much was received, and to give it back.
- Such a job stays in the admins' list of money to give back (`GET /jobs?payment=overpaid`, `jobs_overpaid`) until the payment is voided. The list of balances due and the list of paid jobs never contain cancelled jobs, as before.
- There is still no refund record: voiding the payment is how an admin says that the money was returned.

A UPI transaction ID that is already on another payment:
- It is refused once, with the receipt and the job it is on (`409`, `reference_used`). A person who may not open that job is told only that it is used.
- The person can record it all the same (`allow_used_reference`), because one transfer can pay for two jobs. The ID of a voided payment can be used again.
- Card codes are not compared: they are short and can repeat.

Who is told when nobody is responsible:
- Reminders of vehicle dates and of jobs go to every active admin when nobody is responsible, or when that person is no longer active. Before, nobody was told.
- An overdue job that never got a remark notifies the person working on it once for each due date. Before, only a follow-up time did.

Dates and pictures:
- A due date must be from 2000 to 2099. A registration date must be from 1950 to today, and a validity date from 1950 to 2099. A year typed with two digits used to be saved as the year 26.
- A picture that stops half way (a broken copy) is refused as a document.

Sizes and rushes:
- Every request has a limit, also before signing in: 10 MB for a file, 2 MB for a logo, 1 MB for everything else.
- At most 12 requests are worked on at the same time in one process, fewer than it has database connections. The others wait their turn, normally for some thousandths of a second. After 30 seconds the answer is `503` with `Retry-After`.

Also: the Jobs list can be limited to a department (`category_id`), and the Background work page shows all four daily tasks.

## 28. Reading Papers Better (29 December 2026)

The owner asked for a check of what the app reads from papers, and for every problem found to be fixed. These rules are new or changed:

Dates:
- An expiry date is taken from beside or under its own label, or from the end of the printed period, also when the period runs over two lines or stands in columns. A start, issue or test date is never taken for it.
- An expiry date that only the order on the page points to, or that is not after the paper's own issue, start or test date, is marked for checking.
- A paper that prints no expiry date leaves the box empty. Its start, issue or birth date is not offered instead.
- A driving licence gives the validity for private vehicles (NT) when a transport validity (TR) is printed too.
- A policy and a PUC certificate have one box for their one date. A document type that asked for both keeps the one named after its paper.

Other fields:
- The older Goa RC card and book: "E. NO." and "CH. NO." are the engine and chassis number.
- An address proof on a job gives the same name and address as the new-customer form reads from that paper. They always wait for a person.
- A number on a PAN card that is not in the form of a PAN is shown and marked, as an Aadhaar number that fails its check is. Before, the box was empty.

Reading again:
- When the reader gets better, papers that still wait for their check are read again by themselves, one at a time, while nothing else waits to be read.
- Never read again: what a person confirmed or rejected, archived papers, and papers used only by cancelled jobs.
- Reading again never creates or changes a vehicle. What is offered for a vehicle, and has not been accepted, shows the new values. If the paper cannot be read again, the old reading stays.

## 29. Documents on a Weak Internet Line (30 December 2026)

The preview of documents did not appear on the live site. These rules are new or changed:

- The preview of a PDF is one light picture of its pages, made when it is asked for and never stored. The download is always the original file.
- A PDF is shown as it is when it is small already, locked with a password, broken, longer than 8 pages, or when the picture would not be lighter.
- A PDF is opened for the preview in a process of its own, without settings or secrets, with limits for memory and time.
- Leaving a document stops its download.
- The live server sends with BBR (`infra/server/setup.sh`). It is as fast as before on good connections and did not cure the bad ones.
- The real cause was found after the update: some connections between the shop and the server lose about a third of their data for as long as they live, on the part of the way that belongs to the internet provider. The site therefore offers HTTP/1.1 only, so that a browser uses several connections and leaves a bad one when it gives up on a request.
- A preview, photo or PDF, that sends nothing for 5 seconds is asked for again by itself, three times in all. Then the page says that it did not come and offers "Try again".

## 30. Ways Back (30 December 2026)

- The app's frame has no Back button on any screen. The browser and the phone have their own.
- The link at the top of a document returns to the page the document was opened from, as it was, and says which one that is. A document opened directly goes to Documents.
- A page offers each action once. A message after an action has no button for something the page already offers.

## 31. Snow Holds On (30 December 2026)

- Snow that lies on a button, a card, a table or a picture moves with it. It is fastened to the page beside its block, or to the block that stays put while the page scrolls. Scrolling never moves or redraws it.
- A new block that stays put while the page scrolls, and can have snow on it, needs a `SnowHold` inside.
