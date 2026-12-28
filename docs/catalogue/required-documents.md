# Required documents per service

**Draft for the owner to check with the client.** These are the usual documents a Goa CSC asks for, from general knowledge of Indian government and insurer requirements, kept short and conservative. Change anything that the client does differently.

Source of truth: `scripts/catalogue/srs_catalogue.json` (`documents` on each service, `rto_services`, `document_types`). `scripts/catalogue/load_catalogue.py` adds missing requirements and updates required/optional; it never removes a requirement.

## RTO Sarthi

| Service | Required | Optional |
|---|---|---|
| DL | Learner's licence; Aadhaar; Passport-size photo; Signature (on white paper) | Medical certificate (e.g. Form 1A) — Form 1A: age 40 or above, or transport vehicle |
| Transfer | RC; Vehicle insurance policy; PUC certificate; Aadhaar (Buyer and seller; more than one); Signed RTO forms (Form 20/26/28/29/30 etc.) — Form 29 and 30, signed by both | PAN card |
| RC Renewal | RC; Vehicle insurance policy; PUC certificate; Aadhaar | Signed RTO forms (Form 20/26/28/29/30 etc.) — Form 25 |
| NOC | RC; Vehicle insurance policy; PUC certificate; Aadhaar; Signed RTO forms (Form 20/26/28/29/30 etc.) — Form 28 | — |
| LL | Aadhaar; Passport-size photo; Signature (on white paper) | Birth / age proof (birth or school leaving certificate) — If Aadhaar has no full date of birth; Medical certificate (e.g. Form 1A) — Form 1A: age 40 or above |
| Dup RC | Signed RTO forms (Form 20/26/28/29/30 etc.) — Form 26; Vehicle insurance policy; PUC certificate; Aadhaar | Affidavit / self-declaration (Police report or affidavit of loss) |

## RTO Vahan

| Service | Required | Optional |
|---|---|---|
| Fitness | RC; Vehicle insurance policy; PUC certificate | Aadhaar |
| Tax | RC | Vehicle insurance policy |
| Permit | RC; Vehicle insurance policy; PUC certificate; Aadhaar | Driving licence |
| GPS | RC | Aadhaar |
| PUC | RC | PUC certificate (Previous PUC) |
| Registration | Vehicle sale invoice / Form 21 (new vehicle); Vehicle insurance policy; Aadhaar; Signed RTO forms (Form 20/26/28/29/30 etc.) — Form 20, 21, 22 | PAN card; Passport-size photo |

## Goa Online

| Service | Required | Optional |
|---|---|---|
| Residence Certificate | Aadhaar; Address proof (Old proof of residence in Goa (15/25 years); more than one); Affidavit / self-declaration; Passport-size photo | Ration card; Birth / age proof (birth or school leaving certificate) |
| Employment Card | Aadhaar; Residence certificate (Goa); Education certificates / marksheets (more than one); Passport-size photo | Birth / age proof (birth or school leaving certificate) |
| Shop & Licence | Aadhaar; PAN card; Business / premises proof (trade licence, premises NOC); Passport-size photo | Rent / lease agreement (If the premises are rented) |
| DDSY Card Apply/Renewal | Aadhaar (All family members; more than one); Ration card; Passport-size photo | Residence certificate (Goa); Voter ID card (EPIC) |
| Other Licence/Certificate | Aadhaar | Passport-size photo; Other document (As the certificate needs; more than one) |

## Police

| Service | Required | Optional |
|---|---|---|
| Police Form/Tenant Verification | Aadhaar (Tenant and house owner; more than one); Rent / lease agreement; Passport-size photo | — |
| Police Clearance Certificate (PCC) | Aadhaar; Passport-size photo | Address proof; Passport (current or old) |
| Police Complaints/Other Services | Aadhaar | Other document (Complaint details or earlier FIR; more than one) |

## EPF

| Service | Required | Optional |
|---|---|---|
| UAN Activation/Nomination | Aadhaar; UAN / PF account details | Bank passbook / statement / cancelled cheque; PAN card; Passport-size photo (For nomination: nominee photo) |
| PF Withdrawal Solutions | UAN / PF account details; Aadhaar; Bank passbook / statement / cancelled cheque | PAN card (Needed if service is under 5 years) |
| Transfer of Company (PF) | UAN / PF account details; Aadhaar | Bank passbook / statement / cancelled cheque |
| Life Certificate/Jeevan Pramaan/SPARSH | Aadhaar; Pension payment order (PPO) | Bank passbook / statement / cancelled cheque |
| Labour and employment | Aadhaar | Bank passbook / statement / cancelled cheque; Passport-size photo |

## Aadhaar

| Service | Required | Optional |
|---|---|---|
| Aadhaar Service | Aadhaar | Other document (Supporting proof for the change) |
| Aadhaar Address Update | Aadhaar; Address proof | — |
| Aadhaar Mobile Update | Aadhaar | — |
| Aadhaar PVC/Lamination | Aadhaar | — |
| Aadhaar Lost Card/Other | — | Aadhaar (Copy or number, if available) |

## Election

| Service | Required | Optional |
|---|---|---|
| New Voter ID | Passport-size photo; Birth / age proof (birth or school leaving certificate); Address proof | Aadhaar |
| Voter ID Correction | Voter ID card (EPIC) | Aadhaar; Birth / age proof (birth or school leaving certificate); Address proof; Passport-size photo |
| Voter ID Shifting/Deleting | Voter ID card (EPIC); Address proof (New address) | Aadhaar |
| Voter ID Name/Photo/DOB/Address Changes | Voter ID card (EPIC); Aadhaar | Passport-size photo; Birth / age proof (birth or school leaving certificate); Address proof |

## Income Tax

| Service | Required | Optional |
|---|---|---|
| New PAN | Aadhaar; Passport-size photo; Signature (on white paper) | Birth / age proof (birth or school leaving certificate) |
| PAN Change | PAN card; Aadhaar; Passport-size photo; Signature (on white paper) | Proof of change (marriage certificate, gazette) |
| Income Tax Filing | PAN card; Aadhaar; Bank passbook / statement / cancelled cheque; Income proof (salary slip, Form 16, ITR) — more than one | Other document (Investment / deduction proofs; more than one) |
| GST Registration | PAN card; Aadhaar; Passport-size photo; Business / premises proof (trade licence, premises NOC); Bank passbook / statement / cancelled cheque | Rent / lease agreement (If the premises are rented) |
| PF/ESIS Registration etc. | PAN card (Business PAN); Aadhaar; Business / premises proof (trade licence, premises NOC); Bank passbook / statement / cancelled cheque | — |
| FSSAI food licence | Aadhaar; Passport-size photo; Business / premises proof (trade licence, premises NOC) | PAN card |
| Udyam (MSME) registration | Aadhaar; PAN card | Bank passbook / statement / cancelled cheque; Business / premises proof (trade licence, premises NOC) |

## Passport/Visa

| Service | Required | Optional |
|---|---|---|
| New Passport Assistance | Aadhaar | Birth / age proof (birth or school leaving certificate); Address proof; PAN card |
| Passport Fresh/Renewal/Changes | Aadhaar | Passport (current or old) — For renewal or changes; Address proof; Proof of change (marriage certificate, gazette) — For a change of name or details |
| Indian PCC (Passport) | Passport (current or old); Aadhaar | Address proof (If the address differs from the passport) |
| Indian CDC | Passport (current or old); Aadhaar; Passport-size photo; Education certificates / marksheets (Pre-sea course / STCW certificates; more than one); Medical certificate (e.g. Form 1A) | — |
| Other Country Visa Assistance | Passport (current or old); Passport-size photo | Bank passbook / statement / cancelled cheque (Bank statement, if the visa asks); Other document (Tickets, invitation, hotel booking; more than one) |
| Passport size photo | — | — |

## Financial

| Service | Required | Optional |
|---|---|---|
| Money Transfer | Aadhaar (Sender) | — |
| AEPS Withdrawal | Aadhaar | — |
| Bank Account Opening | Aadhaar; PAN card; Passport-size photo | Address proof |
| Loan Assistance | Aadhaar; PAN card; Bank passbook / statement / cancelled cheque (Last 6 months statement); Income proof (salary slip, Form 16, ITR) | Passport-size photo; Property proof (house tax receipt, sale deed) |
| Mutual Fund Assistance | PAN card; Aadhaar; Bank passbook / statement / cancelled cheque | Passport-size photo |
| PMJJBY | Aadhaar; Bank passbook / statement / cancelled cheque | — |
| PM-SYM pension | Aadhaar; Bank passbook / statement / cancelled cheque | — |
| Atal Pension Yojana (APY) | Aadhaar; Bank passbook / statement / cancelled cheque | — |

## General Insurance

| Service | Required | Optional |
|---|---|---|
| Health Insurance | Aadhaar (Each person covered; more than one) | PAN card; Passport-size photo; Previous insurance policy (non-vehicle) — For renewal or porting |
| Personal Accident Insurance | Aadhaar | PAN card; Previous insurance policy (non-vehicle) — For renewal |
| Travel Insurance | Aadhaar card | Passport (international trips) |
| Home Insurance | Aadhaar; Property proof (house tax receipt, sale deed) | Previous insurance policy (non-vehicle) — For renewal |
| Shop/Business (Fire) Insurance | PAN card; Aadhaar; Business / premises proof (trade licence, premises NOC) | Previous insurance policy (non-vehicle) — For renewal |
| Marine/Goods Insurance | PAN card; Business / premises proof (trade licence, premises NOC) | Other document (Invoice / consignment details; more than one); Previous insurance policy (non-vehicle) — For renewal |
| PMSBY | Aadhaar; Bank passbook / statement / cancelled cheque | — |
| Other General Insurance | Aadhaar | Previous insurance policy (non-vehicle) |

## Travel

| Service | Required | Optional |
|---|---|---|
| Air Ticket | — | Aadhaar (ID of each traveller; more than one); Passport (current or old) — International flights |
| Train Ticket | — | Aadhaar (ID of each traveller; more than one) |
| Trip Planning | — | Aadhaar (ID of each traveller; more than one) |
| Car/Bus Booking | — | Aadhaar (ID of each traveller; more than one) |

## Bills

| Service | Required | Optional |
|---|---|---|
| Electricity Bill | Bill (or the consumer number) | — |
| Water Bill | Bill (or the consumer number) | — |
| Other Bill | Bill (or the consumer number) | — |
| Electricity new connection | Aadhaar; Property proof (house tax receipt, sale deed) — Ownership or house tax receipt; Passport-size photo | Rent / lease agreement (Tenant: with owner's NOC) |
| Electricity Change of Name | Bill (latest electricity bill); Aadhaar (new owner); Property proof — Ownership or house tax receipt | — |
| Electricity Category Change | Bill (latest electricity bill); Aadhaar | — |
| Electricity Load Change | Bill (latest electricity bill); Aadhaar | — |

## Online Applications

| Service | Required | Optional |
|---|---|---|
| Government jobs/admissions/online forms | Aadhaar; Passport-size photo; Signature (on white paper) | Education certificates / marksheets (more than one); Other document (Caste / residence / other as the form asks; more than one) |

## Vehicle Insurance

| Service | Required | Optional |
|---|---|---|
| New Vehicle Insurance | Aadhaar card | RC (existing vehicle); Vehicle sale invoice / Form 21 (brand-new vehicle); PAN card |
| Vehicle Insurance Renewal | RC; Vehicle insurance policy (Previous policy) | Aadhaar |
| Vehicle Insurance Claim Help | Vehicle insurance policy; RC; Driving licence (Of the driver at the time) | Aadhaar; Other document (FIR, repair estimate, photos; more than one) |
| Vehicle Insurance Transfer (vehicle sold) | RC (RC in the new owner's name); Vehicle insurance policy; Aadhaar (New owner) | Signed RTO forms (Form 20/26/28/29/30 etc.) — Form 29/30 or sale letter |

## New document types

Created by the loader if missing. None has OCR fields, so OCR never reads them; staff view and check them by eye. Signature, like the photo, is kept but not checked.

| Code | Name | Sensitive | Checked by staff |
|---|---|---|---|
| `BIRTH_PROOF` | Birth / age proof (birth or school leaving certificate) | no | yes |
| `SIGNATURE` | Signature (on white paper) | no | no |
| `RATION_CARD` | Ration card | no | yes |
| `BANK_PASSBOOK` | Bank passbook / statement / cancelled cheque | yes | yes |
| `PASSPORT` | Passport (current or old) | yes | yes |
| `VOTER_ID` | Voter ID card (EPIC) | yes | yes |
| `LEARNER_LICENCE` | Learner's licence | yes | yes |
| `MEDICAL_CERT` | Medical certificate (e.g. Form 1A) | no | yes |
| `RTO_FORMS` | Signed RTO forms (Form 20/26/28/29/30 etc.) | no | yes |
| `VEHICLE_INVOICE` | Vehicle sale invoice / Form 21 (new vehicle) | no | yes |
| `PREVIOUS_POLICY` | Previous insurance policy (non-vehicle) | no | yes |
| `AFFIDAVIT` | Affidavit / self-declaration | no | yes |
| `RESIDENCE_CERT` | Residence certificate (Goa) | no | yes |
| `EDUCATION_CERT` | Education certificates / marksheets | no | yes |
| `CHANGE_PROOF` | Proof of change (marriage certificate, gazette) | no | yes |
| `RENT_AGREEMENT` | Rent / lease agreement | no | yes |
| `PROPERTY_PROOF` | Property proof (house tax receipt, sale deed) | no | yes |
| `BUSINESS_PROOF` | Business / premises proof (trade licence, premises NOC) | no | yes |
| `INCOME_PROOF` | Income proof (salary slip, Form 16, ITR) | yes | yes |
| `UAN_DETAILS` | UAN / PF account details | yes | yes |
| `PENSION_ORDER` | Pension payment order (PPO) | yes | yes |

## RTO services

RTO services are on the site only (not in the catalogue). The loader finds each in its panel by code (add `"code"` to an `rto_services` entry) or by its name or one of its `match` names; if it finds none or more than one it skips that service and says so in the dry run.
