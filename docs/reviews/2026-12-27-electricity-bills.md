# Review: electricity bills and three new Bills services (Round 24)

Branches: `owner/contract-electricity-bills`, `feat/backend-electricity-bills`, `feat/frontend-electricity-bills`.

## What was asked

1. Bills department: Electricity Change of Name, Electricity Category Change, Electricity Load Change.
2. Electricity bills: the employee uploads the photo of a bill, the contract account number is read from it and searched on the
   Goa electricity payment site, every detail is shown, saved and exported to Excel. Admin and employee get a notification
   10 days and 5 days before the due date.

## Checked

| Area | Result |
|---|---|
| Only SEARCH is ever pressed on the site; nothing is paid by the app | Pass (imitated page with a PAY NOW button in a real browser) |
| The browser reaches only razorpay.com addresses, and never a private one | Pass |
| Nothing of the site's answer (names, phone, e-mail) is written to a log | Pass (read) |
| A number that is not read clearly, or does not start with 600, waits for the person's check | Pass |
| The bill's photo is not kept, and makes no customer and no vehicle | Pass |
| Employees see only bills they searched; another one is "not found" and is written in the audit log | Pass |
| Only the person who added a bill, or an admin, can remove it | Pass |
| Notifications: all active admins and everyone who searched the bill, once at 10 days and once at 5; none when paid, removed or nothing to pay; at once when found late | Pass |
| The same bill searched again is brought up to date; the next month's bill is a new one | Pass |
| Limits: 3 searches waiting and 200 a day for each person; a double click is one search | Pass |
| Excel cells that start with = + - @ are made harmless | Pass |
| The database change goes up and down | Pass |
| Contract: only additions | Pass |
| Drawn, tilted bill photo through the real reader to the bill page, on a throwaway copy | Pass (3.6 seconds, pretend site) |
| The trial's worker reaches the real site | Pass, with 00000000000 only (nobody's number): "does not know this contract account number", 21 seconds |
| Phone, tablet and computer, light and dark | Pass (invented data) |

## Found and fixed during the review

- `electricity_service.py`: when the site gives neither a bill number nor a period, the next month's bill took the place of the
  old one and stayed "paid", so nobody would be reminded. The due date now tells them apart.
- `ElectricitySearch.tsx`: after an unclear reading the cursor did not go to the number box, because the box was still disabled.

## Changed after the owner's first look (27 Dec 2026)

- "Water/Electricity/Other Bills" is three services: Electricity Bill, Water Bill and Other Bill. The old one is renamed to
  Other Bill, so jobs made with it keep their service.
- Electricity Bill opens the upload and search page. Its place under More and the button on the department are gone. A job with
  this service can be started from the page, or from New Job as before. Water Bill and Other Bill start a job as before.
- Checked: browser test from the Bills department to the bill, the notification, the Excel file and the job; pictures on phone,
  tablet and computer. The server code did not change.

## Not verified

- No real bill has been searched. The site's own way of writing dates and amounts is therefore not confirmed; a date it writes in
  an unknown way is shown as text, and that bill would have no due date and no notification.
- No photo of a real bill has been read, only drawn ones.

## Known limits

- The page of the site can change. The search then fails with a message and the number can be searched on the site by hand.
- "Paid" is marked by a person. The app does not learn from the site that a bill was paid until the bill is searched again.
- The document lists of the three new services are a draft, and their fees are empty until the owner gives them.
