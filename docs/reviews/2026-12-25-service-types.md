# Review: types of a service (Round 15)

- Backend: `feat/backend-service-types`
- Frontend: `feat/frontend-service-types`
- Contract and catalogue: `owner/contract-service-types`
- Base: `owner/round-14-targets-leaderboard`
- Reviewer: the agent that built it, 2026-12-25. There was no second reviewer.

## What was asked, and where it is

| Asked | Where |
|---|---|
| Under Police, clicking tenant verification shows all tenant types | Departments → Police → the service → "Select the type" |
| Choosing "Individual" makes the service "Police Form/Tenant Verification/Individual" | The job, its title, its service fee, the receipt and the jobs list |
| The same choice inside New Job | New Job, under the service box once the service is picked |
| A logo for each type, such as one man for Individual | Both places: one man, a family, a group, an office building |

## Decisions

- **One service with a list of types, not four services.** The fee, the required documents and the "most used" order stay in one place, and the service list does not get longer. An admin can change the types, or give them to another service, in the service form.
- **The type is required.** The server refuses a job for such a service without one, so no job can miss it.
- **Old jobs keep their names.** Changing or removing types later does not touch them.
- **"Repeated" jobs look at the type too.** A family and a company for one customer are two honest jobs.

## Findings

All were fixed in this round.

**R-1. New Job was wider than a phone screen.** The type cards pushed the page 50 pixels to the right. Now nothing sticks out at 390 pixels.

**R-2. The fee choices in the service form were squeezed to the right.** An older fault: a style meant for text boxes also stretched radio buttons. The rule now leaves them alone.

## Limits

- The picture of a type is chosen by words in its name (individual, family, group, company...). A type with another name shows its first letter; a picture cannot be uploaded for a type.
- The four types come from the catalogue file. A site gets them when the catalogue loader is run on it, or when an admin types them in.
- Searching the jobs list by service still lists all types together. The type is in the name of each job.
