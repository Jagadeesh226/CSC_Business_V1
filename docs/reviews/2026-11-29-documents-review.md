# Review: Phase 6.3 documents and OCR review

- **Branches:**
  - `feat/frontend-documents-review`: 728643d, fixes in bea9da0, 7956f9d and 0558cec.
  - `feat/backend-document-version-check`.
  - `owner/contract-document-version-check`, merged into the frontend branch.
- **Builders:** frontend agent (Sonnet 5.5); backend by Opus 5.5.
- **Reviewer:** independent review agent (Opus 5.5), read-only, with mutations and a real-browser probe.
- **Integration check:** Sonnet 5.5, in a real browser against both branches combined, with the real worker.
- **PDF preview:** confirmed by the orchestrator in a real browser.
- **Date:** 2026-11-29.

## Scope

- **Review queue** at `/documents`, plus the `?review=ID` redirect.
- **Review page** at `/documents/:id`:
  - Preview: image, or PDF from a fetched blob. Version selector and download link.
  - OCR fields: editable, with unsure and missing values marked.
  - Sensitive values: masked until Reveal, which the server audits. Revealed values live in page state only.
  - Verify: every field must be confirmed. Copying to the customer is optional, per field, and the source must be chosen explicitly.
  - Reject with a reason. Retry for failed OCR, and manual entry.
  - Plain verify and reject for documents without OCR.
  - RC vehicle-details section.
- **Document actions:** Download, Replace (new version, with a reason) and Archive (admin, with a reason). These are also on the Customer 360 Documents rows.
- **Backend:** an optional `document_version` on OCR review, verify (new optional body), reject and vehicle-intake resolve. A request for an out-of-date version gets **409**. A rejected RC is no longer a source of vehicle details.

## Findings

| ID | Severity | Finding | Outcome |
|---|---|---|---|
| H1 | **High** | Documents that skip OCR, still "uploaded", showed "Reading…" forever and could never be verified. | **Fixed.** Only `processing` or OCR pending counts as reading. Tests cover "uploaded". |
| H2 | **High** | A newer version uploaded during a review could be verified with the older version's values. | **Fixed on both sides.** The backend refuses out-of-date actions with 409; the frontend sends the version it shows, notices new versions and clears old values. Verified in the browser and the database. |
| M1 | Medium | "Also update the customer's details" defaulted to unrelated source fields, for example an address from a registration number. | **Fixed.** No source unless the key matches exactly or is a known alias; ticking without a source is refused. |
| M2 | Medium | Replace did not restart OCR polling. | **Fixed.** |
| M3 | Medium | A rejected RC still offered vehicle details. | **Fixed on both sides.** The backend now refuses it too. |
| M4 | Medium | File names are shown in lists and can contain identity numbers. | **Owner decision pending:** recommended to show a masked display name in lists. |
| M5 | Medium | A flaky test (2 failures in 15 runs). | **Fixed.** 0 failures in 10 runs. |
| L1–L7 | Low | Mislabelled reveal box; raw reason codes; focus after actions; live regions; the dialog warning not linked; Reject offered on flagged documents; vehicle-intake 404 noise. | **Fixed,** except L7: the request stays, and the 404 is handled silently, because the API does not mark RC types. Contract ask, low priority. |
| B1 | Medium | Found in the browser check: PDFs showed a blank panel in Chromium under the preview's `default-src 'none'; sandbox` CSP. | **Fixed in the frontend.** The PDF is fetched with the session and shown from a blob URL, which is revoked on change and on leaving the page. The backend's strict CSP is unchanged. Confirmed rendering in a real browser. |
| B2 | Low | A rejected RC still said "A person needs to check them". | **Fixed.** It now shows a neutral sentence with no reveal. |

## Mutation checks

- **Reviewer's mutations:** 16 of 24 caught at first. All 8 gaps now have tests: page inert behind dialogs, Hide dropping typed values, accept_changes, the saving state, the chosen source, the hour boundary, raw text without reveal, and the old-version preview.
- **Backend:** removing the version check from review, verify, reject or resolve is caught; so is allowing a rejected RC, and requiring the version (old clients still work).

## Integration check (real browser, both branches combined, real worker)

| # | Check | Result |
|---|---|---|
| 1 | Review queue: kinds correct, redirect works | PASS |
| 2 | Masking and Reveal: audit row written, re-masked after leaving, Verify blocked until revealed | PASS |
| 3 | Copy to customer: only the ticked name copied; request carries every field and `document_version` | PASS |
| 4 | H1: a photo without OCR verifies straight away | PASS |
| 5 | H2: new-version banner shown; stale API calls get 409; the database shows nothing verified | PASS |
| 6 | Failed OCR: reason shown, retry re-runs, manual verify works | PASS |
| 7 | Reject, Replace, Archive: reasons required; Archive is admin-only | PASS |
| 8 | RC: doubtful engine number resolved; a rejected RC is refused | PASS |
| 9 | PDF preview | FAIL, then fixed (B1) and confirmed |
| 10 | 360px width; console (only the expected 404s) | PASS |

## Checks run

- `bash scripts/check.sh backend` on the backend branch: **864 passed**.
- `bash scripts/check.sh frontend`: PASS. `npm test`: **215 passed**, stable across repeated runs.
- The contract diff is additions only: optional `document_version` on OcrReviewRequest, RejectRequest and IntakeResolve, and an optional VerifyRequest body.
