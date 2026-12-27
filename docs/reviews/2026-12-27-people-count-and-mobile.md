# Review: number of people, choices for a company, mobile number on a new vehicle (Round 23)

Branches: `owner/contract-people-count`, `feat/backend-people-count`, `feat/frontend-people-count`.

## What was asked

1. Adding a vehicle for a customer who is already saved: the mobile number comes from their profile. No number there: the
   box stays empty and the employee types one.
2. Tenant verification costs 150 for each person. Family and Group of Individuals ask how many people. Company or Business
   first asks what it is for (Commercial Use, Resident/Staff Accommodation, Rotating Staff/Guesthouse), then how many people.

## Checked

| Area | Result |
|---|---|
| The fee is worked out by the server (fee of the service x people), never taken from the screen | Pass |
| The number is required where the fee is for each person, refused elsewhere, and is 1 to 500 | Pass (server, and a rule in the database) |
| The choice is required for a type that has choices, must be one of them, and is refused elsewhere | Pass |
| A fee too large to store is refused before the job is made, so no job is left without its fee | Pass |
| The fee line and the printed receipt say "(3 people x 150)" | Pass |
| Later changes to the fee or the types leave older jobs alone; types saved before this round still work | Pass |
| The phone on a vehicle shows nothing new: every employee could already read it on the customer, and who may open a vehicle is unchanged | Pass (read in `vehicle_repository.visible_to` and `customer_service.get_customer`) |
| The number from the profile is never replaced by what a document says | Pass |
| The database change goes up and down with a job made before it | Pass |
| Contract: only additions, all optional for the caller | Pass |
| Phone, tablet and computer, light and dark | Pass (invented data) |

## Found and fixed during the review

- `CustomerDetailPage.tsx`: "Add vehicle" on a customer's own page did not pass the phone on, so the box stayed empty there.
  The phone is now a required value of the form, so a place that forgets it does not build.
- `pages.css`: the number box took the whole row and pushed its two buttons apart.
- `CatalogueDialogs.tsx`: the admin edited all types in one text box. Editing it could have dropped the fee for each person,
  or moved it to another type. Each type now has its own boxes.
- `performance_repository.py`: the same company with two different uses counted as a repeated job. It no longer does.

## Known limits

- An employee cannot change the number of people after the job is made. An admin corrects the fee on the job; the number
  shown on the job page stays as it was entered.
- A vehicle that uses the customer's own number stores none itself: when the profile gets a new number, reminders go there.
- A number typed for a customer without one is saved on the vehicle, not on the profile.
- Individual asks nothing and costs the fee of one person.
- The new settings of Tenant Verification reach a site only when the catalogue loader is run there.
