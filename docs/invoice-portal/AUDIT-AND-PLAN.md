# SAP invoice reconciliation, invoice ageing, customer portal and BI — audit and plan

Written for the master brief of 24 December 2026, against the project uploaded that day.
Phases 1–3 of the brief: audit, analysis, architecture and plan. No application code was changed.
Everything below marked **(checked)** was confirmed by reading or running code or data; everything marked
**(proposed)** is a design decision awaiting approval.

---

## 0. Before anything else

- **M49 is not in the upload (checked).** The project matches M48 exactly (plus your command files and price-book
  files). `app/error.tsx`, `app/not-found.tsx`, the trip-cost gating and `docs/redesign/STAGE-5-VERIFICATION.md`
  are missing, so **salespeople can still see trip cost and contribution on the Trips list and trip pages**. Apply
  `willsgrove-salesflow-m49.zip` before anything here.
- `.env.example` in this upload holds placeholders only (checked: no real secret values).
- Stack (checked): Next.js 16.4.4, React 19.3.0, Prisma 6.19 / PostgreSQL (Neon), Tailwind 4, zod 4, bcryptjs,
  DB-backed sessions, Cloudflare R2 storage driver, Anthropic extraction provider, Vercel.

---

## 1. What the invoice example shows (checked — both pages viewed as images)

The example is **a scanned print, not an SAP export**: a 2-page PDF produced by a Ricoh MP 3054 copier with
**no text layer** (0 extractable characters on either page). Any design that assumes SAP CSV/Excel exports or
PDF text extraction would not read it.

| Field | On the document | Notes |
|---|---|---|
| Document type | "FISCAL TAX INVOICE" | Fiscalised (ZIMRA FDMS QR code and verification code) |
| Number | HRE666661 | Branch-prefixed SAP document number |
| Date | 22/12/2026 | dd/mm/yyyy |
| Reference / Vendor Inv# | 221096 / 221096 | Most likely the customer PO number — the matching key to `customerPoReference` |
| Customer code | HREC0D682 | Exists in `business-data/customer-master-import.csv` as "TM Supermarkets (Pvt) Ltd - Gweru" |
| Customer name | TM Supermarkets (Pvt) Ltd - Gweru | |
| Address | 194 Mutare Road, Msasa, Harare | **Contradicts the name** (a Gweru branch with a Harare Msasa address) |
| Lines | Line, Item, Description, Quantity, Unit, Price, Discount, VAT, Total | 16 lines on page 1 |
| Item codes | 0618, 0602, … 0170 | **All 16 exist exactly in `business-data/items-import.csv`** |
| Units | PKT, BOX, PNT, EA | SAP units, matching the catalogue's unit convention |
| Totals | Sub Total 1,631.88 · Discount 0.00 · VAT 2.82 · Total 1,634.70 (USD) | |
| Page 2 | Same header, **same totals**, no lines | Totals repeat on every page |

How the numbers are built (checked by arithmetic):

- The **Total column is VAT-inclusive**. Ginger: Total 21.00, VAT 2.82, so the net is 18.18. Quantity × Price is
  20 × 0.91 = 18.20, because the printed Price is a rounded ex-VAT unit price (implied VAT rate 15.5%).
- Σ line Totals = 1,634.70 = document Total. Sub Total 1,631.88 = Total − VAT, i.e. the **ex-VAT net**.
- Σ (Quantity × Price) = 1,631.90 — **2 cents off the real net**. Multiplying quantity by price is therefore wrong
  even on this small invoice, exactly as the brief warns.
- Because totals repeat on page 2, an extractor that reads pages independently would **double the invoice**.

What this means for the design:

1. Reading needs vision (OCR/AI). The project already sends PDFs and images to Claude for PO intake
   (`lib/extraction/router.ts`, `providers/anthropic.ts`); invoices should use the same provider with an
   invoice schema, never a second AI integration.
2. The extraction is checked by arithmetic, not trusted: Σ line totals = document total; Sub Total + VAT −
   Discount = Total; per line |Qty × Price − (Total − VAT − Discount)| within rounding; item codes exist in the
   catalogue; one document total per invoice regardless of page count. Any failure is shown to the person
   verifying, field by field.
3. Stored values are what SAP printed: net = Total − VAT − line discount, VAT as printed, gross = Total.
   Quantity × Price is used only as a cross-check.
4. **Customer code is the identity.** The master file has 9 "TM Supermarkets … Gweru" business partners
   (HREC0D682, HREC682, BYOC138, BYOC0D168, BYOC137 "Gweru Zig", the Megawatt Gweru ones) and 203 TM records in
   total. Name and address may only corroborate; on this very document they disagree with each other.
5. The fiscal verification code is unique per fiscal invoice: together with the document number and a SHA-256
   of the file, it makes duplicate uploads detectable even when the same invoice is scanned twice.

---

## 2. Audit of the existing system (checked)

### 2.1 What already exists for invoices — reuse, do not rebuild

| Capability | Where | State |
|---|---|---|
| SAP invoice header/lines | `SapInvoice`, `SapInvoiceLine`, `SapInvoiceImportBatch` | Exists (Milestone 5): doc number, DocEntry, customer code and name, date, currency, status, order reference, subtotal/tax/total, line item code, quantity, unit, unit price, discount, tax code, line total, raw source data |
| Import | `/invoice-reconciliation/import`, `lib/invoice-reconciliation/*` | **CSV only**, with a column-mapping step; preview is stateless; duplicate check on DocEntry/DocNum |
| Matching | `lib/invoice-reconciliation/matching.ts` | Conservative: item code only, never descriptions; ambiguous → unmatched; PO reference narrows to one order |
| Reconciliation status | `InvoiceReconciliationStatus` | Derived from line matches; cancelled/reversed invoices never count |
| Native invoice recording | `lib/invoice-recording/*`, "Record invoice" on the order page | Writes `SapInvoice` rows with a **generated** document number, **typed/order prices**, `taxTotal = null`, `total = subtotal` |
| Credit notes | `CreditNote`, `CreditNoteImportBatch` (Milestone 6B) | Exists, linked to invoices |
| Claims | `InvoiceClaim*` (6A) | Exists |
| Delivery outcome per invoice | `InvoiceDeliveryRecord`, `/delivered-orders` | Exists |
| Order progress | `lib/order-progress.ts` | Invoiced quantity vs picked ("authorised") quantity |

So most of the data model is in place. What is missing is: reading scanned or printed invoices, a verification
step, net/VAT/gross per line, duplicate keys for documents, an ordered-vs-invoiced comparison with reasons, and
reporting that knows which invoices are real SAP documents.

### 2.2 Weaknesses that would mislead reports today

1. **Native "Record invoice" rows look like SAP invoices.** They have a SalesFlow-generated number and order
   prices, but sit in the same table with nothing marking their source except `rawSourceData`. Every report that
   reads `SapInvoice` (the Director's "Invoiced", Delivered orders, claims) counts them as SAP invoices.
2. **The Director's "Invoiced" adds `SapInvoice.total`** (`lib/director/day-facts.ts`). For a fiscal invoice,
   total is VAT-inclusive, so revenue would include VAT, which belongs to ZIMRA.
3. **Invoice matching compares against picked quantity, not ordered quantity.** That is right for "over-invoiced?"
   checks but cannot answer "what did the customer ask for vs what was invoiced", which the brief needs.
4. **Only CSV is accepted.** The invoicing team has scans.
5. `SapInvoice.sapDocNum` is not unique (native rows forced that), so duplicates of real SAP numbers are only
   caught by the importer's pre-check, not the database.
6. **No scheduler exists** (no `vercel.json` crons, no job runner). Nothing can notice "this order has waited
   three days for an invoice" unless someone opens a page.
7. `requireUserOrResponse()` with no role list accepts **any** signed-in `User` (127 API routes use it that
   way). Customers can therefore never be ordinary `User` rows, or they would reach internal APIs such as order
   lists and search.
8. One migration is out of order for fresh databases (`20261110140630` alters a table created by
   `20261110190000`), as documented in M49. This matters for test databases used in this work.

### 2.3 Other relevant facts (checked)

- **Roles:** only SALESPERSON, SALES_MANAGER, ADMINISTRATOR, plus the per-user `canManagePrices` flag. There
  is no warehouse, invoicing or finance role.
- **Approval:** the app never sets `READY_FOR_APPROVAL`/`APPROVED`. Orders run RECEIVED → PICKING →
  READY_TO_INVOICE → dispatched → delivered. The brief's approval-rate and awaiting-approval metrics have no data.
- **Notifications:** in-app `Notification` rows (bell), created in the same transaction as the event. Outbound
  email and WhatsApp adapters exist (`lib/channels/*`), "mock" unless `CHANNEL_EMAIL_PROVIDER=live`.
- **Documents:** R2 storage with content sniffing (`lib/storage`); PO documents are stored with extraction runs.
- **Customers:** one `Customer` per SAP business partner, i.e. per branch **and** per currency (e.g. "Gweru Usd"
  and "Gweru Zig" are different BP codes). Each has an optional price list and customer-specific prices.
- **Auth:** bcrypt passwords, DB sessions, login rate limit, CSRF origin check, no self-service password reset.
- **SAP Service Layer scaffold** (`sap-submit`, `IntegrationOperation`, `SAP_B1_*` env) exists but is unconfigured.
  It stays off; nothing below depends on it.

---

## 3. Conflicts between the brief and earlier decisions — you need to choose

Your earlier rules, as recorded during the build, and where the brief changes them:

| # | Earlier rule | Brief | Recommended resolution |
|---|---|---|---|
| A | SalesFlow runs independently of SAP; profitability must not depend on SAP invoice imports; Contribution uses order prices ("invoice amounts equal order amounts") | Verified SAP invoice prices are authoritative for invoiced revenue | **Both, with a basis label.** A line covered by a *verified* SAP invoice uses the invoice's net value (basis "Actual — SAP invoice"); a line without one keeps the order price (basis "Estimated — order price"). Contribution, revenue and lost sales show the split. Nothing stops working when no invoice is uploaded. |
| B | No approval step (Stage 0) | "Do not bypass the approval process" | Internal orders unchanged. **Portal orders get one gate:** they arrive as `PENDING_VERIFICATION` ("Submitted by customer") and need a staff member to accept them before picking. Approval-rate metrics are left out because there is no approval data. |
| C | Do not create roles or change permissions (redesign brief) | Permissions for warehouse, invoicing and finance | Add **one capability flag**, `canReconcileInvoices`, like `canManagePrices`; managers and admins always have it. Who may see cost stays exactly as now. Customers are a separate principal (section 5.6), not a role. |
| D | Native "Record invoice" | SAP invoices are the source of truth | Keep "Record invoice" (it unblocks dispatch when the paper invoice isn't scanned yet), but mark those rows `source = SALESFLOW_RECORD`, basis "Recorded, not yet verified", **excluded from "Actual invoiced revenue"**. When the scanned SAP invoice for that order is verified, it supersedes the record (kept for audit). |
| E | — | Revenue figures | Revenue is reported **ex-VAT** (net), with VAT and gross shown beside it. |

---

## 4. Proposed architecture

### 4.1 Invoice processing (reuses `SapInvoice` / `SapInvoiceLine`)

```
Upload (PDF/JPEG/PNG; CSV/Excel keep the existing importer)
  -> InvoiceDocument (R2, SHA-256 unique, size/type sniffed, uploader, time)
  -> extraction run (existing Anthropic provider, invoice schema; mock provider in tests)
  -> deterministic validation (arithmetic, item codes, one total per document, currency, dates)
  -> duplicate check (file hash; fiscal verification code; customer code + document number)
  -> SapInvoice + lines with verificationStatus = EXTRACTED  (never counted anywhere yet)
  -> match proposal: customer by code (exact), order by PO reference within that customer,
     corroborated by name/address/date; lines by item code (existing matching.ts)
  -> VERIFY screen (canReconcileInvoices): page image beside the extracted fields, every failed check
     and low-confidence field highlighted; edit, choose the order, confirm
  -> verificationStatus = VERIFIED (who, when, what was changed: AuditEvent with before/after)
  -> order progress, delivered orders, claims and reports start counting it
```

Match outcomes (the brief's "intelligent but not careless"):

| Evidence | Outcome |
|---|---|
| Customer code exact **and** PO reference equals one open order of that customer | **Strong**: proposed, still confirmed by a person |
| Customer code exact, no PO match, exactly one open order of that customer with ≥ 1 shared item code | **Partial**: flagged, the reason shown |
| Customer code exact, several candidate orders | **Ambiguous**: the person chooses; nothing preselected |
| Customer code unknown or missing, or name/address contradict the code | **Unassigned**, listed under "Invoices needing a customer" |
| Name or address similarity alone | **Never** enough to propose a match |

Line semantics stored per line: printed unit price, quantity, unit, discount, VAT amount, **net** (= Total − VAT,
or computed only where SAP prints net), **gross** (= printed Total), extraction confidence per field. Header: number,
date, PO reference, customer code/name/address as printed, currency, subtotal, discount, VAT, total, fiscal code.

### 4.2 Ordered vs invoiced (product-level reconciliation)

For each order line: **ordered** (immutable `requestedQuantity`), **picked** (existing found quantity),
**invoiced** = Σ verified invoice lines − Σ credit-note lines (cancelled/reversed invoices never count),
difference and **reason**. Reasons come from a fixed list: customer cancelled, customer changed quantity,
substituted (with the substitute line), invoicing correction, order entry error, product unavailable (confirmed),
omitted from invoice, still to be invoiced, **unresolved (default)**. A difference is never classified
automatically except "still to be invoiced" while the order is not fully invoiced, and "product unavailable"
**only** where picking already recorded the shortage with that reason. Reasons are append-only history (who, when,
note). Invoice lines with no order line (an extra product) are shown as "Not on the order" and need a decision.

Units: an invoice line in a different unit from the order line is compared only through an explicit conversion
already known for that product (the catalogue's unit rules); otherwise it is shown as "different unit — not
compared", never silently converted.

Multiple invoices per order, partial invoicing, re-uploads, credit notes and corrected invoices: all are rows in
the same tables, linked to the order; a corrected invoice supersedes the earlier one (`supersededById`), so it
never adds to it.

### 4.3 Invoice ageing and notifications

- The clock starts when an order reaches **READY_TO_INVOICE** (picking authorised) — before that, the order is
  waiting for picking, not invoicing. Shown stages: awaiting picking, picking, awaiting invoice, partially
  invoiced, invoiced, cancelled.
- Thresholds configurable by admins (defaults proposed: approaching at 24 h, overdue at 48 h, significantly
  overdue at 96 h, counted in Harare time).
- An **Invoice ageing** page lists customer, PO, order, received date, picking authorised date, time waiting,
  deadline, responsible person (the order's capturer), status.
- A Vercel Cron job (every 30 minutes) calls a secret-protected route that raises **one** notification per order per
  threshold (unique key `order + event + threshold`), to configurable recipients (default: sales managers and
  users with `canReconcileInvoices`). Unmatched uploads and verifications failing checks notify immediately, in the
  upload transaction. Every notification is kept, so follow-ups can be shown.

### 4.4 Reporting

- **Invoiced revenue** = Σ net of verified SAP invoice lines − verified credit notes, per currency, never
  combined. Native records are reported separately as "Recorded, not verified".
- **Price variance:** catalogue price at invoice date vs order price vs invoiced price, per line.
- **Gross profit** only where every line has a buying cost; otherwise "incomplete (n of m lines costed)".
- **Lost sales:** confirmed unavailable (picking reason) valued at the invoiced price where one exists, otherwise
  the order price, labelled *Estimated*. Cancellations, substitutions and unresolved differences are separate
  categories and never counted as lost sales.
- Ordered value, invoiced revenue, delivered value and collected cash ("not tracked") stay separate, as on the
  Director page today. Every figure keeps its basis label and drill-down.

### 4.5 Customer portal

- **Separate principal:** `PortalAccount` (email, bcrypt hash, status, the one `Customer` it belongs to),
  `PortalSession` (own cookie, own expiry), hashed single-use tokens for invitation and password reset. Portal
  pages under `/portal`, portal APIs under `/api/portal/*`. Every portal query takes `customerId` **from the session
  only**, never from the request. Internal guards never accept a portal session, and portal guards never accept an
  internal one.
- **Accounts:** staff invite a customer contact from the customer page. The invitation link is emailed when email
  is live, or shown for staff to copy. Password reset works the same way. Login is rate-limited, CSRF applies, and
  accounts can be disabled.
- **Ordering:** search or browse the catalogue (active products only, no codes or costs unless chosen), fast entry
  (type-ahead, quantity, Enter adds the next line), drafts in a separate portal table (staff don't see drafts),
  delivery instructions, PO number, and a review step. Submitting goes through the **existing `createOrderCore`**
  with source `CUSTOMER_PORTAL`. Prices are hidden by default, per customer setting (section 6 question 5).
- **PO upload:** the file is stored and read by the existing PO-intake extraction and product matching. The
  customer reviews matched lines (low-confidence lines must be confirmed or replaced), then submits; source
  `CUSTOMER_PORTAL_UPLOAD` with the original document attached to the order.
- **History, reorder, lists:** order history (search, filter), "order again" copies lines into a new draft (the
  original is never touched), frequently ordered products, saved lists.
- **Tracking:** derived from the same effective status the internal app uses: Submitted, Accepted, Picking, Awaiting
  invoice, Invoiced (verified SAP invoice only), Dispatched, Delivered (delivery outcome recorded), Cancelled. A
  status never shows before its event exists.
- **Customer notifications:** in-portal always; email when the email channel is live (submitted, accepted, needs
  clarification, invoiced, dispatched, delivered, cancelled).

### 4.6 Security model

| Who | Can |
|---|---|
| Salesperson | as now; upload invoices; cannot verify unless flagged |
| `canReconcileInvoices` | upload, verify, match, set difference reasons, supersede |
| Sales manager / admin | everything above; ageing thresholds; notification recipients; portal accounts |
| Cost visibility | unchanged: price permission or management roles only, including new reports and exports |
| Portal account | only its own customer's orders, drafts, documents, invoices (verified ones, header and lines; no costs, no other customers) |

Uploads: type sniffing (PDF/JPEG/PNG only for scans), 15 MB limit, private R2 keys, files streamed through an
authorised route (no public URLs), SHA-256 recorded.

---

## 5. Database changes (all additive; no column dropped or retyped; existing rows untouched)

| Change | Purpose |
|---|---|
| `SapInvoice`: `source` (CSV_IMPORT, SALESFLOW_RECORD, DOCUMENT_UPLOAD), `verificationStatus` (EXTRACTED, VERIFIED, REJECTED), `verifiedById/At`, `documentId`, `fiscalVerificationCode @unique`, `customerAddressRaw`, `discountTotal`, `supersededById` | Source, verification, duplicates, corrections |
| Backfill (in the migration, data-only): existing native rows → `SALESFLOW_RECORD`, CSV rows → `CSV_IMPORT`; both `VERIFIED` so nothing that counts today stops counting | Keeps current figures stable |
| `SapInvoiceLine`: `taxAmount`, `netAmount`, `grossAmount`, `fieldConfidence Json?` | Financial semantics |
| `InvoiceDocument` (+ extraction runs as JSON on it) | Original file and what was read from it |
| `OrderLineDifference` (append-only) | Reason history per order line |
| `InvoiceAgeingSetting`, `NotificationEvent` (unique key) | Ageing and dedupe |
| `User.canReconcileInvoices` | Capability |
| `OrderSource`: + CUSTOMER_PORTAL, CUSTOMER_PORTAL_UPLOAD | Order source |
| `PortalAccount`, `PortalSession`, `PortalToken`, `PortalDraft`, `PortalSavedList`, `Customer.portalShowPrices` | Portal |

Migration safety: one migration per phase, additive, tested on a fresh database and on a copy of production
before `migrate deploy`. The backfill runs inside the same migration and is idempotent.

---

## 6. Decisions — recommended defaults in bold

1. **Price authority (A):** **verified SAP invoice wins where it exists; order price stays as the labelled
   estimate elsewhere** / SAP invoice only (no figure without an invoice).
2. **Portal approval gate (B):** **portal orders need staff acceptance before picking** / portal orders go straight
   to Received.
3. **Invoicing permission (C):** **new `canReconcileInvoices` flag** / any signed-in user may verify invoices.
4. **Native "Record invoice" (D):** **keep it, labelled unverified and excluded from actual revenue** / remove it once
   scanning is in use.
5. **Portal prices:** **hidden by default, switchable per customer** / shown to all portal customers.
6. **Revenue (E):** **ex-VAT net, VAT shown beside it** / VAT-inclusive.
7. **Portal account scope:** **one account belongs to one branch (one SAP customer); a contact needing two branches
   gets two accounts** / a head-office login covering several branches (needs the parent-account grouping you
   declined in Stage 4).
8. **Ageing thresholds:** **24 h approaching, 48 h overdue, 96 h significantly overdue, from picking authorised** /
   other values.
9. **Email for notifications:** **in-app now; customer and staff email once you configure the email provider**
   (needs a sending domain and API key) / no email at all.

Facts only you can confirm (they change matching, so they are asked rather than assumed):

- Is the invoice **Reference** (221096 here) always the customer's PO number? If not, what is it?
- Does the invoicing team scan every invoice on the copier, or can staff download the PDF from SAP directly (a
  text PDF would be read more reliably and more cheaply)?
- How many existing `SapInvoice` rows are native records? Run on Neon:
  `SELECT "rawSourceData"->>'source' AS source, count(*) FROM "SapInvoice" GROUP BY 1;`
  (`NATIVE_RECORDING` = typed in SalesFlow; empty = imported from a SAP CSV.)

---

## 7. Implementation sequence

Invoices come first because the portal's tracking ("Invoiced") and every revenue report depend on verified
invoices existing.

| Step | Content | Depends on |
|---|---|---|
| **M50** | Invoice document upload, AI extraction with arithmetic validation, duplicate detection, verify screen, matching proposal, verified invoice pricing (net/VAT/gross), `source` and backfill, `canReconcileInvoices` | M49 applied; decisions 1, 3, 4, 6 |
| **M51** | Ordered vs picked vs invoiced per order line; difference reasons; extra lines; units; multiple, corrected and cancelled invoices; credit notes netting | M50 |
| **M52** | Invoice ageing page, thresholds, Vercel Cron, notification events and history | M50; decision 8 |
| **M53** | Reporting: actual invoiced revenue, price variance, gross profit with completeness, lost-sales categories, Director integration with basis labels | M50–M51 |
| **M54** | Portal foundation: accounts, invitations, login/logout/reset, session isolation, catalogue ordering, drafts, submission into the workflow with acceptance, history, reorder, tracking | decisions 2, 5, 7 |
| **M55** | Portal PO upload through the intake pipeline, saved lists and frequent products, customer notifications | M54; decision 9 |
| **M56** | Verification: isolation and permission tests, financial tests, full regression, security review, build checklist | all |

Tests per step: the brief's lists in section 15, as unit tests for pure rules and database tests for flows,
including adversarial ones (a portal session requesting another customer's order id; the same invoice scanned
twice; a credit note; a corrected invoice; a USD invoice against a ZWG customer; this example invoice as a fixture,
using the mock provider with the values read from it).

## 8. Risks

- **Scan quality:** faint or skewed scans will fail arithmetic checks more often. That is the intended outcome
  (it goes to a person), but it costs staff time. Downloading PDFs from SAP is the cheaper fix if possible.
- **AI cost:** about one vision call per invoice page. Only uploads trigger calls, and the mock provider is used in
  tests.
- **Wrong-branch invoices** (like the name/address mismatch here) will be common with 200+ TM partners. Codes are
  authoritative, and mismatches are shown rather than resolved silently.
- **Portal adoption:** customers already send WhatsApp POs. PO upload in the portal reuses the same reader, so both
  paths stay consistent.
- **Cron on Vercel:** the plan's cron frequency must be checked. If it can only run once a day, ageing is still
  correct but notifications are later.

---

## 9. Decisions taken (24 December 2026)

Answers given:
- The invoice **Reference** is the **Customer PO Reference** typed on the order, so it is the key for proposing the
  order (within the customer found by code).
- Staff save invoices as PDFs like the example (scans), so reading uses the AI reader with arithmetic checks.
- **SalesFlow is only for orders; invoicing is done in SAP.** So typing an invoice into SalesFlow ("Record
  invoice") is retired: the SAP invoice is uploaded and verified instead (decision 4, stronger than the default).

Defaults applied for the rest: decisions 1, 3, 6 as recommended (verified SAP invoice is authoritative where it
exists; `canReconcileInvoices` flag; revenue ex-VAT). Decisions 2, 5, 7, 8, 9 apply to later milestones and are
still open to change.

## 10. M50 — built

- Upload (PDF/JPEG/PNG, 15 MB, type sniffed, sha256 de-duplicated, private storage, streamed to signed-in staff).
- Reading with the existing Anthropic set-up; without a key the invoice is typed in on the verify screen.
- Checks: required fields, real dates, USD/ZWG, line arithmetic within cent rounding, totals, VAT, repeated lines,
  discounts, credit notes refused as invoices.
- Verify screen: document beside the editable reading, live checks, customer by code (name shown only as a
  cross-check), order proposed by PO reference, confirm/choose/leave unlinked; mismatches only with confirmation
  and a reason.
- Verification (managers, admins, `canReconcileInvoices`): one transaction creates the SapInvoice with printed net,
  VAT and gross per line, matches lines to the chosen order (only once its picking is authorised), replaces any
  SalesFlow-typed record on that order, writes the audit (as read, as saved, changed fields, reason).
- Duplicates refused: same file, same fiscal verification code, same SAP number for the same customer.
- "Record invoice" retired (the API answers 410); every "Mark as Invoiced" action now opens the upload page; the
  order page lists its SAP invoices and uploads waiting for verification.
- Director "Invoiced" is now ex-VAT (sub total), and says so.
- Migration `20261224120000_m50_invoice_documents`: additive; backfills existing typed invoices as `SALESFLOW_RECORD`.

## 11. M51 — built: ordered, picked, invoiced, and why they differ

**What each line shows (order page, "Ordered, picked, invoiced").** Ordered, picked (authorised picking), invoiced
(matched lines of SAP invoices that are not cancelled), picked-but-not-invoiced, and one status in words with an icon:

| Status | Meaning |
|---|---|
| Not picked yet | No authorised picking and nothing invoiced |
| Nothing picked (see the picking shortage) | Picked 0, invoiced 0 — the follow-up lives in the picking shortage, not here |
| Waiting for the SAP invoice | Picked, no invoice yet on the order |
| Fully invoiced | Invoiced = picked |
| Difference explained | A reason recorded against these exact picked and invoiced quantities |
| Difference not explained | Invoiced < picked, no reason |
| Invoiced more than picked | Invoiced > picked |
| Quantities changed since the reason was given | A reason exists, but picked or invoiced has moved since |
| Units differ | The invoice line's unit is not the order line's unit — never compared as numbers |

**Two different gaps, never mixed.** Ordered − picked is the picking shortage, already followed up by
`UnfulfilledDemand` (cancelled / substituted / confirmed lost); it is shown beside the line, not re-asked. Picked −
invoiced is the invoicing difference this milestone adds. Nothing is ever classified as "stock unavailable"
automatically; a person picks the reason.

**Reasons** (`OrderLineInvoiceDifference`, append-only, history kept): still to be invoiced on another invoice;
customer reduced the quantity at invoicing; customer cancelled; not available at invoicing; substituted on the invoice
(note required); left off the invoice; invoicing correction; order entry error (note required); other (note required).
Each row stores the picked and invoiced quantities it explains, which is how an outdated reason is detected. Who may
record: the same people who verify invoices. Recording locks the order row and is audited
(`ORDER_LINE_INVOICE_DIFFERENCE_EXPLAINED`). The order line itself is never edited.

**Invoices on an order.** `SapInvoice.assignedOrderId` records the order a verified upload was attached to (backfilled
from the M50 verification audit), so an invoice with extra or unmatched lines still belongs to its order. Lines on the
invoice that match no order line, or matched another order, are listed under "On the invoice but not on this order".
The matcher never puts more on a line than is left to invoice, so over-invoicing shows up there rather than silently.

**Cancelled in SAP.** A verifier marks an uploaded or imported invoice "Cancelled in SAP" with a reason (≥10
characters): `isCancelledOrReversed`, who, when, audit `SAP_INVOICE_CANCELLED`. Its quantities stop counting at once.
Refused when the invoice has a delivery outcome, claims or credit notes, or was typed in SalesFlow (those use the
existing reset). Credit notes stay money-only (no quantities) and are shown as credited amounts, never as negative
sales.

**Order progress and lists** now count invoices per line (an invoice that also carries another order's lines counts
here only for this order's lines). "Ordered vs invoiced" (`/invoice-reconciliation/differences`) lists, across orders
invoiced in the last 120 days, every line that needs a reason or a check and every unmatched invoice line.

**Fixed while running the full database suite** (these suites had been skipping silently without the seed customer):
- A claim whose only recommendation was rejected could never take a new one (stuck in "awaiting internal action");
  a new recommendation is now allowed once none is pending, and refused (409) while one is.
- Intake product matching could miss the product a description names exactly on the full catalogue (any-word
  prefilter capped at 50, unordered); candidates now always include names containing every word.
- A quotation approval resubmitted after an edit invalidated the pending request lost its link to it; it now chains.
- 40+ stale test assertions (decimal formatting, invoice-before-dispatch, standard rejection reasons, renamed labels,
  picking page scope, report date ranges) brought in line with current behaviour; cleanups made complete.

**Known, not changed here:** a lifecycle duration that starts or ends on the SAP invoice date (a date with no time)
shows "Not Available" when picking, invoicing and dispatch fall on the same day; a day-level duration would be
better. `isForeignKeyViolation` in personnel/vehicles recognises the Prisma engine's P2003 only — correct today, but
it will need the driver-adapter error too if the project moves to Prisma driver adapters (Prisma 7).

Migration `20261224180000_m51_invoice_differences`: additive (one enum, one table, three nullable columns, indexes,
the backfill).

## 12. M52 — built: reminders for orders waiting too long for an invoice

Decision 8 taken with its default: **approaching at 24 h, overdue at 48 h, significantly overdue at 96 h, counted
from picking authorised**, elapsed hours (nights and weekends included), times shown in Harare. Decision 9 as
recommended: **in-app (notification bell) now**; email waits for the email provider.

**When an order is waiting.** The clock starts at the newest authorised picking of the order. A picked line keeps it
running while it is not invoiced (no live invoice line covers it) and has no reason that closes it — "still to be
invoiced on another invoice" keeps it running, any other M51 reason given for the current quantities stops it. An
invoice in another unit counts as an invoice (M51 shows the unit problem). Demo orders are excluded. Re-authorised
picking starts a new clock.

**Invoice ageing page** (`/invoice-reconciliation/ageing`, sidebar under Money): counts per level; every waiting
order with customer, PO, received, picking authorised, wait, level (words and icon) and when the next level falls,
"no SAP invoice yet" or "partly invoiced: n of m lines still waiting", who captured it and the salesperson, and the
reminders already sent. Filters by level. "Check now" for managers, administrators and invoice verifiers.

**Reminders.** One per order, level and clock start (`InvoiceAgeingAlert`, unique key), only for the highest level
reached — an order first seen already significantly overdue gets one reminder, not three. They go to active sales
managers, administrators and users allowed to verify invoices; with `invoicing.ageingRemindCapturer` = 1 also to the
order's capturer and salesperson for their own orders. More than 5 new reminders for one person in one check arrive
as one summary linking to the page. Orders whose clock started more than 30 days ago are listed but not pushed, so the
first check after deployment cannot flood anyone with old backlog. Alerts, notifications and an audit record
(`INVOICE_AGEING_REMINDERS_SENT`) commit together under a lock; alerts are never deleted.

**When the check runs.** Your Vercel account is a personal (Hobby) account, where a cron runs at most once a day, so:
- Vercel Cron, daily at 04:30 UTC = 06:30 Harare (`vercel.json`), on `/api/cron/invoice-ageing`, which needs
  `Authorization: Bearer <CRON_SECRET>` and refuses everything when `CRON_SECRET` is not set. Hobby crons fire
  within the hour, not on the minute.
- Staff activity: the notification bell polls every 30 seconds; after its response is sent, a check runs if the
  last one started at least 15 minutes ago (one look per server instance per minute). So reminders arrive within
  about 15 minutes during working hours.
- "Check now" on the page.
Each check is an `InvoiceAgeingRun` (trigger, counts, error). Two checks never run at once; a run that died is
ignored after 10 minutes.

**Settings** (Administration → Business configuration → Invoice ageing): the three hours (1–720, each strictly
above the previous, enforced) and the capturer flag. Changes need a reason and are audited, like every setting.

Migration `20261224200000_m52_invoice_ageing`: additive (one notification type, one enum, two tables).

## 13. M53 — built: invoiced revenue, price variance, gross profit, lost-sales categories

**One engine** (`lib/invoiced-revenue/core.ts`) decides each invoice's basis from SAP's own numbers:

| Basis | When | Counted as revenue? |
|---|---|---|
| Actual — SAP invoice, excluding VAT | net = SAP total − VAT total (after any document discount); with no VAT figure only when sub total, total and lines all agree | Yes |
| SAP import — VAT treatment not confirmed | a CSV import whose figures do not show the net (e.g. no VAT total) | No — shown beside, as stored |
| Recorded in SalesFlow — not a SAP invoice | the retired "Record invoice" rows | No — shown beside |

Per-line values (products, price variance, gross profit) are used only where they are known to be net: a verified
upload (net per line checked in M50), or a CSV import whose line values add up to its pre-VAT sub total (or to the
net). This keeps the M12 decision — the VAT treatment of SAP CSV line totals is not assumed — but proves it per
invoice where SAP's numbers allow. Credit notes (one amount, no VAT split) are shown beside revenue, never subtracted.
Cancelled invoices are counted, not added. Currencies are never added together. Demo data is excluded.

**Invoiced revenue report** (`/reports/invoiced-revenue`, managers and administrators; Reports → Financial):
revenue by basis and currency; gross profit on goods; prices invoiced against the order (with the customer's price
list price on the invoice date for the listed lines); lost sales and other shortfalls; customers and products.
CSV export of every net invoice line (audited as `DATA_EXPORT`); numbers stay numeric, text is formula-safe.

**Gross profit on goods** = net invoiced − buying cost, per currency, only for users with the prices permission:
it is not computed, returned or exported otherwise. Cost per line: the cost frozen on the order line (same unit and
currency), else the buying cost in effect on the invoice date (same unit). Complete only when every line is costed and
every actual invoice has net line values; otherwise "Incomplete — n of m lines costed", with the uncosted revenue
named. Trip and overhead costs are not deducted (that is the Director's contribution, not changed).

**Lost-sales categories** (raised in the period): lost at picking (customer will not take it) and lost at invoicing
(a person recorded "not available at invoicing") are lost sales; customer cancelled or reduced, substituted, awaiting
the customer's decision, still to be invoiced, and corrections are their own categories and never added to lost
sales. Valued at the same order line's invoiced net price where one exists (actual), otherwise the order's price
(estimate); lines with no price are counted, not valued. Unexplained differences are counted and linked to
Ordered vs invoiced, not valued.

**Director, corrected.** Its "Invoiced revenue … excluding VAT" added SAP *totals* (VAT included), and so did
"after delivery cost"; SalesFlow-typed records were counted as invoiced. Both now use the engine's net; invoices not
added are counted and named in the note; invoices link to their order by the assigned order (M51), else the header
match. The trip contribution's invoice check (M19 "invoice equals order") now compares the net (total − VAT) with the
ex-VAT order amount, so a VAT-rated invoice is no longer flagged as differing.

**Not changed here (follow-up):** the older report modules that sum `SapInvoiceLine.lineTotal` under the label "SAP
invoice line value" (sales performance, customer and product intelligence, etc.) keep their label and still include
SalesFlow-typed records; moving them onto this engine is a separate, larger change.

No schema change.

## 14. M54 — built: customer portal foundation

**Decisions (25 December 2026):** staff accept every portal order before picking; prices hidden unless switched on
per customer; one portal login per SAP customer (a buyer for two branches has two logins, so two email addresses).

**Schema (additive, migration `20261225120000_m54_customer_portal`).** New enum values `OrderSource.CUSTOMER_PORTAL`,
`OrderStatus.AWAITING_ACCEPTANCE`, `NotificationType.PORTAL_ORDER_SUBMITTED`. New tables `PortalAccount` (one per
customer, unique email), `PortalSession`, `PortalToken` (invite / reset, SHA-256 only), `PortalAuthAttempt` (rate
limits), `PortalDraft`, `PortalDraftLine`. New columns `Customer.portalPricesVisible` (default off) and
`CustomerOrder.portalAccountId`, `acceptedById`, `acceptedAt`. No existing column changed.

**Identity is separate from staff.**
- Customers are never `User` rows. Portal cookie `sf_portal` (24 h, httpOnly, SameSite=Lax) carries a JWT signed with
  a key derived from AUTH_SECRET for the portal alone, with its own audience; the staff resolver never reads it and
  the portal resolver never accepts `sf_session`. Both directions are tested.
- Every portal query takes its customer and login from the session, never from the request. Another customer's
  draft or order answers 404.
- Sign-in, link use and reset are rate limited in the database (works across Vercel instances); an unknown email
  costs the same bcrypt time as a wrong password and gets the same answer.
- Links are 256-bit, single use (a conditional update), 7 days for an invitation, 24 hours for a reset; a new link
  replaces the old one. Using a link, disabling the login or changing its email signs the login out everywhere.
- `/portal/*` pages are `noindex`, `no-store`, not frameable, and have their own sign-in page.

**Ordering.** Catalogue: active, non-demo products with a unit; names holding every typed word first. No SAP codes
shown. Drafts are saved server-side (up to 20 open, 200 lines). Quantities: positive, up to 4 decimals; a comma is
refused rather than guessed. Submission is idempotent (`portal-draft:<id>`), re-checks every product, and creates the
order through the same `createOrderCore` as staff orders, as *Awaiting acceptance*, with the delivery instructions in
the order's source text. Managers, administrators and the customer's account manager are notified.

**Staff.** The order page shows who sent a portal order; any member of staff accepts it (→ Received) or rejects it
with a 10–500 character reason the customer sees. Picking is refused until it is accepted, and the order is not
offered for invoicing. Managers and administrators manage the login and the prices switch on the customer page;
because email is not set up, the link is shown once for staff to send.

**What the customer sees.** Tracking in words and icons from recorded events only (submitted, accepted, picking,
picked, invoiced from *verified* SAP invoices, dispatched, delivered); a rejected or cancelled order stops and lists
only what happened. With prices on: ex-VAT price-list estimates labelled "not an invoice", no total while any line
lacks a price, and invoice nets only where the M53 engine confirms them.

**Not in M54 (M55):** PO upload through intake, saved lists and frequent products, customer notifications (needs
decision 9, email). **Follow-up flagged:** the *staff* sign-in limiter (`lib/auth/rate-limit.ts`) is in memory, so it
does not hold across Vercel instances; the portal's database limiter can be reused for it.

## 15. M55 — built: PO upload, saved lists, frequent products, customer notifications

**Schema (additive, migration `20261225180000_m55_portal_upload_lists_notifications`).** New tables
`PortalUploadLine`, `PortalSavedList`, `PortalSavedListLine`, `PortalNotification` (enum `PortalNotificationKind`);
nullable `PortalDraft.sourceDocumentId` and `PortalAccount.notificationsSyncedAt`. Nothing existing changes.

**PO upload.** The customer uploads a PDF, photo, Excel or CSV (15 MB, 10 per hour per login, type sniffed). It goes
through the staff intake unchanged (`createPoIntake`: storage, extraction, audit) and the staff matcher
(`matchProductDescription`, customer aliases included), recorded under the portal's inactive system user. A line
goes on the draft only when the match is confident, the product is orderable, the quantity reads cleanly and the unit
on the file agrees with the product's unit (spelling variants only: "kgs" = KG; boxes vs KG is never converted).
Every other line waits as *needs your choice* (no match, unsure, quantity, unit, repeated product); the suggestion is
listed but never pre-selected; the draft cannot be submitted while a line waits. PO number and delivery date are
taken from the file's header. On submission the file is attached to the order, as staff uploads are.
- A file read by the *mock* reader (no AI key) is refused outside tests: its lines are a sample, not the order.
- A price list, delivery note or unrelated file is refused.
- **Deviation from §4.5, on purpose:** no separate `CUSTOMER_PORTAL_UPLOAD` source. Acceptance, tracking, filters
  and labels all key on `CUSTOMER_PORTAL`; the attached file and the order's source text say it came from a file.
- **Double-order guard:** a customer's upload is not staff intake work. It is hidden from the PO intake list, and the
  review workspace and review confirmation refuse it (409), identified by its uploader, so even a deleted draft's
  file can never be reviewed into a second order.

**Saved lists.** Per login, up to 30, named; saved from the order form (products and quantities only), replaced by
name, renamed, deleted; "Order from this list" copies the products that can still be ordered into a new draft.

**What you order most.** The customer's products by number of orders in the last 180 days (staff-taken orders
included; rejected, cancelled and demo orders excluded), still orderable, with the latest quantity in the product's
own unit; shown on the home page and as quick-add buttons on the order form (price only if prices are on).

**Customer notifications (decision 9: in the portal now, email later).** Worked out from the order's recorded events,
the same ones tracking uses: accepted (portal orders), invoiced (verified SAP invoice), on its way (departure),
delivered (delivery record), not accepted, cancelled (their status-history time). One per order and kind (unique
key), at most one refresh a minute per login, only for orders created after the login existed. No staff workflow
changed. There is no "needs clarification" notice: SalesFlow has no such workflow to record it.

**Follow-ups:** email for these notices once a provider is configured; learning customer-scoped product aliases from
choices staff accept (not done: a customer's pick alone does not teach the matcher).

## 16. M56 — built: portal orders match staff orders, standard PO PDF, the orders mailbox

Asked for on 25 December 2026, after M50–M55 were verified: portal order lines must carry the customer's own
description, quantity, unit and price with the option to change them; products are SAP items only; the same required
fields as a staff order; the system must learn customers' wording; Excel orders must reach the team as a standard
PDF like the TM purchase order; a TM PO that read correctly on New order had failed in the portal; customers must
reach the portal easily; and every order goes through **orders@willsgrove.co.zw** (Microsoft 365 / Outlook).

**Root cause of the portal failure (my M55 error).** The portal used the older PO-intake extraction, which needs the
vision model even for a PDF with a text layer; New order uses `lib/po-parse` (text PDFs, spreadsheets and text read
without AI). The portal now uses the same reader and resolver as New order. Two reader bugs found on the way, fixed
for both: a column headed "Unit" was read as a second quantity column (units lost); and a data row whose numbers are
all single digits "looked like" a header and ended the table (every small spreadsheet order fell back to free text).

**Lines.** Each portal line keeps the customer's description (editable), quantity, unit and price (their own); the
product is the SAP item, shown beside it. The unit is the PO's unit — a unit column, or the selling unit at the end of
the description (P/KG → KG, PNT, PAC → PKT, EACH → EA) — else the SAP product's unit (`unitForProduct`). The same
rule now fills New order. Customer item codes (TM's "100071") never choose a product: a code equal to one of our SAP
codes would have picked the wrong item with near certainty. M54 required a SAP unit of measure to order a product,
which hid products whose unit is only in their name; orderable is now active and real, unit from the name rule.

**Required fields.** PO number, delivery date (today or later, Harare) and delivery address are required to submit
(the address of the customer's latest order is offered); order date is the submission day; the salesperson is the
customer's account manager. Lines without the customer's own price are priced from the price list by
`createOrderCore`, as staff orders are.

**Acceptance.** Every line must have a unit price (as on staff orders); when the customer has no account manager,
staff choose the salesperson. **Learning:** when staff accept a portal order, each line's customer wording is saved
as a customer-scoped product alias, so that customer's next PO — portal, upload or New order — fills it by itself.
Learning happens only after staff have checked the order (assumption; the question was left unanswered).

**Standard PO PDF** (`lib/po-pdf/standard-po.ts`, `pdf-lib`). Made from the checked lines (assumption: not by
converting a spreadsheet's cells — reading Excel directly is more accurate, and the PDF then states exactly what was
submitted). Laid out like the TM PO, and read back by our own reader to the same header and lines (tested). The
customer can preview it before submitting and download it for any of their orders; staff download it from any order;
a copy is attached to each portal order on submission. Price rule: a customer sees only prices they wrote, unless
their prices are on; staff see every price.

**Orders mailbox** (`lib/channels/email/graph-mailbox.ts`). Microsoft Graph, read-only: live change notifications
(clientState secret, constant-time), a daily job that renews the subscription and re-reads the last 3 days, and
"Check now" in the Message inbox. Each email is recorded once in the Message inbox; readable attachments kept, the
rest listed; our own replies skipped. **Create the order from this email** opens New order with the attachment or
text read in and links the email to the order. Setup for the Microsoft 365 administrator:
`docs/integrations/ORDERS-MAILBOX.md` (app registration, Mail.Read restricted to orders@ by an application access
policy). Not verified against Willsgrove's tenant — tested against a fake Graph.

**Easier portal access.** The staff sign-in page links to the customer portal; the staff panel shows the portal
address to give customers.

**Not done:** sending email (invitations, customer notices) — needs a sending domain or Mail.Send; a draft from the
same Excel file being turned into an editable spreadsheet for the customer (they edit lines on screen instead).

## 17. M57 — built: invoice-first flow (comparison replaces picking), ready-to-dispatch list, one-scroll sidebar

**Why.** SAP invoicing happens before delivery. The warehouse records what it had on the paper form and hands it to
the invoicing team; typing found quantities into SalesFlow duplicated that. The check that matters is the SAP invoice
against the order, and it can be done before anything leaves.

**Flow.**
1. **Send to invoicing** (order page): RECEIVED/APPROVED → READY_TO_INVOICE, `sentToInvoicingAt/By` recorded, a
   handover of the ORDERED quantities generated; the page offers the Warehouse Assembly Form and the handover together
   (links, not pop-ups). Requires the customer PO (it is how the invoice is found) and an SAP product on every line.
   The order stays fully editable (not the customer) until an invoice is recorded; then **Reprint forms**.
2. **Invoicing & comparison** (`/invoicing`): waiting for the SAP invoice / waiting for comparison, earliest delivery
   date first. Invoice lines now match against the ordered quantity of invoice-first orders
   (`lib/invoice-first/ceiling.ts`, used by automatic matching, the manual-match picker and over-invoicing flags).
3. **Compare** (`/invoicing/[id]`): the M51 engine compares ordered vs invoiced; a line left off the invoice is a
   difference to explain (never "not picked"). Confirming needs every difference explained and no unmatched invoice
   line (lines a verifier marked "cannot link" are settled). It sets `comparedAt/By` and, for each line whose reason
   is "not available when invoicing", writes an `UnfulfilledDemand` (source `INVOICE_COMPARISON`, linked to the reason
   row, DB check constraint) with its confirmed `LostSaleRecord` — lost sales known before delivery. Reasons are
   locked after confirming.
4. **Ready to dispatch** (`/dispatch-list`): orders whose goods may leave, by delivery date. Dispatch basis per order
   (`dispatchBasis`): picked AND invoiced for orders picked before M57; the invoiced quantity once compared; nothing
   before. Same basis in the dispatch screen, the trip planner and the in-transaction re-check.
5. **Delivered without a trip**: customer collected / own transport. One transaction writes a DELIVERED dispatch with
   no trip/vehicle/crew (method in `vehicleOrCourierReference`, date = 12:00 Harare that day) and its DeliveryRecord;
   rejected quantities open a claim through the same `createClaimFromDelivery`. No trip cost, nothing for TSP.
6. Settlement (Mark as Done, claims, delivered orders, trips/TSP) is unchanged.

**No double counting.** The invoiced-revenue report counts a comparison shortfall once, from its reason
(LOST_AT_INVOICING); comparison demands are excluded from its LOST_AT_PICKING bucket. The M51 panel's "short at
picking" note reads picking demands only.

**Picking.** No new picking sessions (refused at `POST /api/orders/[id]/picking` for an order that never had one, and
in `startPickingSession` for any order sent to invoicing). Orders already in picking finish as before;
"Picking (earlier orders)" stays in the menu for them.

**Ageing (M52).** The clock also starts at `sentToInvoicingAt`; reminders say which.

**Schema (additive).** `CustomerOrder.sentToInvoicingAt/ById, comparedAt/ById`; `UnfulfilledDemand.pickingSessionId,
pickingLineId` nullable + `source` + `invoiceDifferenceId` (unique) + check constraint; index (status, comparedAt).

**Sidebar.** Only the brand row is pinned; search, every section and the account controls scroll as one column; the
current page's link is scrolled into view. The non-functional "Sales Department / Harare Branch" button was removed.

**Assumptions taken (not answered):** one "Send to invoicing" button prints both documents; only "not available
when invoicing" becomes a lost sale (stock or quality — there is no separate quality reason); "delivered without a
trip" records the method, date and who received it.

## 18. Milestone 58 -- one comparison queue, price checks, and ordered / supplied / short by product

No schema change and no data migration.

- **Comparison replaces picking everywhere.** Every accepted order without `comparedAt` is "waiting for comparison"
  (`uncomparedWhere`), including never-sent and left-in-picking orders. Confirming moves such an order to
  `READY_TO_INVOICE` with a history row. `/fulfilment` redirects to `/invoicing`.
- **Invoice matching.** An order not yet in `READY_TO_INVOICE` is a candidate only when the invoice names it (printed
  reference, or the order a person chose at verification), so an unreferenced invoice cannot drift onto it.
- **Price, unit and quantity are required** before send, handover or warehouse-form print (server enforced). Only a
  price saved on the line counts; a price-list fallback does not.
- **Product report** (`lib/reporting/supply-shortfall*`): one row per product, unit and currency. Supplied = matched,
  non-cancelled SAP invoice lines; short = current shortage records; the rest is "not compared yet" or "neither
  invoiced nor short". Credit notes are not deducted.
- Director and management reports keep their earlier "awaiting fulfilment" and picking definitions.

## Milestone 59 -- invoice uploads, re-comparison, and Order vs invoice

**Uploads.** One or several files. A PDF that is Willsgrove's own SAP layout is read from its text layer (no AI
provider), and a print run of many invoices is split into one document per invoice. The reader is all-or-nothing: an
unreadable row or page sends the whole file to the ordinary reader, so an invoice is never partly read. Files above
3 MB are sent in signed parts (the host refuses request bodies above 4.5 MB). Several read documents can be verified
from one table; only an order whose PO matches is preselected.

**Reset comparison.** Removes the confirmation and the lost sales it created (snapshot kept in the audit event
`ORDER_COMPARISON_REOPENED`). Invoices, line matches and reasons stay. Refused once the order has a dispatch or
delivery, or a customer decision on one of those lost sales.

**Order vs invoice (`/insights`, dashboard, trip page).** Basis: ordered quantity x order price against the SAP net,
excl. VAT, one currency at a time. The bridge closes exactly. Before/after trip figures come from the existing
contribution engine and are loaded only for users with price permission.

**Settled history.** Nothing is copied or archived: "Settled (history)" is the same records filtered to orders whose
trips are all settled, or delivered without a trip. One source of truth, no drift.

**Odometer** readings are optional for now (Admin > Configuration turns the requirement back on).

**Known limits.** 400 orders per view. CSV-imported invoice lines that match no order line and no assigned order are
not listed. Next.js 16.4.4 has published advisories (fixed in 16.5.2); upgrade is a separate change.

## Milestone 60 -- Despatch Sheet and Trip Cost sheet

Sources: the blank Despatch Sheet, one filled example, the "Trip Cost" sheet, and a pasted redesign
specification used only where it matched an existing gap.

Built:
- Despatch Sheet per trip (`/trips/[id]/despatch-sheet`), screen and print, same columns as the paper.
  Stored in `DespatchSheetLine` plus `Trip.loaderChecker`. Marks record the paper only: they never change
  a delivery, claim, stock or revenue.
- A hand-typed row covers an invoice on the truck with no SalesFlow order. It is deliberately not a sale.
  It is refused if SalesFlow holds the invoice or another live trip lists it.
- Diesel budget in litres per route (`TripRoute.dieselLitres`), copied to the trip at planning time
  (`Trip.plannedDieselLitres`) so later route changes do not rewrite history; compared with settlement litres.
- Trip Cost sheet tolls added to the draft-rate loader. Travel + meals ($15 + $35) is the existing
  "Team meals + transport" $50 rate, so no new cost kind.

Decided against (already covered, or would disturb the workflow): a second dispatch record type, automatic
trips on every dispatch (Plan trip already creates trip and dispatches in one confirm), sales records from
typed invoices (needs a decision on customer, products and VAT and would bypass comparison).

Open questions: Chipinge diesel (sheet says 80 L; Mutare on the way is 200 L); what the first "Returned"
column on the paper means (signed invoice, or goods).

## M61 — Restart comparisons, hired-truck allowances, diesel price

- `npm run db:reset-for-recompare` (preview by default; `--apply --confirm <db-host>` to run). Removes trips, dispatches,
  deliveries, uploaded invoices, comparisons, invoice claims and order lost sales; keeps orders, master data, rates and audit.
  Orders that pass the Send checks are marked sent to invoicing. Writes `backups/recompare-*.json` first (gitignored; a record,
  not an automatic restore: take a Neon branch for that). Stored invoice files are not deleted from R2. Logic: `lib/reset/recompare.ts`.
- Hired truck: no driver allowance (refused in plan, advances, hire cost line and settlement). Assistant allowance and fuel unchanged.
- Setting `trips.hiredTruckRateUsd` (default 200) fills the hire cost on Plan trip.
- Plan trip: fuel cash = diesel litres x price (latest USD FuelPrice in force; editable per trip). No schema change.

## Milestone 62 -- entering paper despatch sheets after the fact

`npm run db:despatch-sheets` reads `data/despatch/*.json` (the sheets, typed by hand from photos) and records one trip per
sheet for the invoices that are uploaded and compared. Preview by default; `--apply --confirm <db-host>` writes.

Decisions:
- Same planTrip / departTrip as the screens. departTrip takes an optional past `departedAt` (server callers only); the
  audit event says it was entered after the fact. The sheets carry no time: 06:00 Harare is recorded.
- A row is left out, never guessed: reversed, no number, on two sheets, held, customer beside it does not match the
  order, or the order also has an invoice that is not on that sheet.
- One trip per sheet (marker in the trip notes). A late invoice joins it; hire and cash are not recorded again.
- Hired truck: hire, fuel and assistant allowance only. `hiredTrucksAlsoGet` adds tolls, meals or accommodation.
  This is narrower than the Plan trip screen, which still offers tolls and meals on hired trucks.
- Cash uses approved rates, Trip defaults allowances, route diesel litres x diesel price. A missing one is listed.
  When no diesel price was effective on the sheet date, the latest one is used and the line says so.
- At the owner's request (all up to date, only settlement left) each dispatch is recorded delivered in full and the trip
  returned on the sheet's dates (06:00 out, 18:00 delivered/returned). No customer message is queued. A shortage or
  rejection must be handled before running (hold the row). Late invoices may join a returned, unsettled trip.
- Sheets naming no assistant use the driver's standing crew. A date written beside a row overrides the sheet date.

## Milestone 63 -- products, units, prices and orders from SAP invoices

`npm run db:sap-catalogue` (preview; `--only <part> --apply --confirm <db-host>` saves that part; `--export` adds newly verified invoices to the files;
`--only products|prices|orders`). Files: `data/sap-catalogue/products.csv`, `selling-prices.csv`. Logic: `lib/sap-catalogue/`.

- `products.csv` has the company list's five columns only (CODE, ITEM DESCRIPTION, BARCODE, ITEM GROUP, UNIT); the proving
  invoice is on the price row. A blank cell changes nothing.
- Product identity is the SAP item code. Description and unit follow the newest invoice. Exception: SAP prints EA for some
  "... Per Kg" items; they stay KG, because quantity and price are per kilogram. The invoice comparison accepts EA for them.
- "ALL" prices come from TM invoices only (every branch pays the same). Another customer's different price becomes that
  customer's own price. A product only they buy does not change the shared list.
- Price = what the customer pays: total / quantity when the line has VAT or a discount, else the printed price.
- Prices go through the Prices page's functions: the old price ends the day before and stays on record. A "same price as"
  link is removed only when SAP charges the two products differently.
- Orders: an invoice line is proof. The product changes only for a single certain pair (same quantity, price, name and
  size) on an order not yet compared. Without an invoice only the unit's name and a close price (within 1.5x) change;
  the rest is listed to check. Customer wording, quantity and the price they wrote (`customerUnitPrice`) are never changed.
- NET and HEAD now count as one pack when matching a buying cost to a line, since SAP prints them PKT and EA.

Import pages (M63, second part):
- Products > Import: the file's UNIT now replaces the product's unit (it only filled empty ones before). Every unit change is
  listed in the preview. An empty cell changes nothing.
- Prices > Selling > import: a file with SAP codes (CODE, ITEM DESCRIPTION, UNIT, SELLING PRICE) prices each product by its code.
  A "same price as" link stays while both end at one price and is removed (audited) when the file prices them differently.
- `npm run build:import-files -- --products <list.csv> --book <selling book.xlsx>` writes both files from the invoices, and
  `selling-prices-check.csv` with the book rows that match no single SAP product for certain. Units of products on no invoice
  change only where they contradict their own description.
- TUB and BAG join the pack units for matching a buying cost to a line.

## Milestone 64 -- the New order form always asks for the price

- Before, a price was looked up only when a customer was already chosen; a product picked first stayed "Required" with no reason shown.
- One request now prices every line with a product (POST /api/price-lists/lookup). No customer yet: the shared list. Customer
  chosen or changed, or product changed: asked again. A typed price or one from the customer's PO is never replaced.
- A customer with no assigned list uses the shared list while there is exactly one active list in their currency. This holds
  everywhere prices are resolved (orders, quotations, portal).

## Milestone 65 -- one sequence of steps, reset to Received, and every order line on its SAP product

- Steps: Received -> To compare -> Ready to dispatch -> Out for delivery -> Delivered. `ORDER_STEP_WHERE` (lib/order-stage-where.ts)
  is the only definition; steps never overlap and, with "not accepted" and "cancelled", add up to the total. "Ready to Invoice" and
  "Invoiced" cards and tabs are gone: they were the stored status and an older flow, and overlapped "To compare".
- This replaces the M58 rule that every uncompared order is in the comparison queue. A received order joins it when it is sent to
  invoicing or when its SAP invoice is verified against it. The stored status READY_TO_INVOICE is unchanged; it reads "Waiting for SAP invoice".
- `npm run db:reset-to-received` (preview; `--apply --confirm <db-host>`): as the M61 reset, but orders go to Received and old picking
  records go too. Order lines are not touched.
- `npm run db:sap-catalogue -- --only orders` now covers every line, not only products on an invoice: product from the PO wording
  (lib/sap-catalogue/line-match.ts), unit from the product, price from the customer's price list. Customers other than TM keep a price
  that is already on the order. What is not certain is listed as "check" and left alone.
- Order and comparison pages show the SAP description first; the PO wording stays stored and is shown under it on the order.

## M66: prices the customer writes, pictures, the portal's New order and Notifications pages

- `OrderLine.customerWrittenPrice` keeps what the customer wrote. `priceCheck` is `TO_CONFIRM` when it is not already our price for that customer; an order cannot be accepted until each one is settled (`lib/portal/price-check.ts`).
- Settling saves the agreed price for that customer by default, so the next order fetches it. Any member of staff who can accept a portal order may do this, and it is audited. Only people who manage prices may change the price for everyone on the list.
- A price written per another unit than the product's (a box, when we sell per kg) is kept for that order only.
- `npm run db:fix-orders` leaves orders still waiting for acceptance alone, and does not change a price agreed with the customer unless an invoice shows another one.
- Pictures are chosen from the product's name (`lib/insights/produce.ts`) and only illustrate; the name is always written.
- The Orders table has fixed column widths and never scrolls sideways; narrower screens show fewer columns.

## M67: agree the total, corrections that link to the place, compact tables, one menu in order

- "Send to invoicing" first shows the order total and the file total (before VAT) with every line. The server refuses to send if the total changed since. The Excel file now carries unit price, line total and total; it is emailed when email is set up and always listed on the order page.
- The file total rounds each line to the cent, as an invoice does.
- `lib/orders-to-fix.ts` works out live which orders need a correction and links to the exact line or field (`/orders/<id>#line-3`). It feeds the bell and the dashboard.
- A portal order that is not accepted can name the lines to correct. The customer's notification opens it, and "Correct and send again" copies its details into a draft with those lines marked (`PortalDraft.correctsOrderId`, `PortalDraftLine.toFix`).
- Picking screens, routes and reports are gone. The picking tables and `lib/picking` stay, because old orders and reports refer to them.
- Table size is set once in `app/globals.css`. Use `data-roomy` on a table meant for printing.
- The menu follows the order's steps. Pages taken off it are on `/more`; add new ones in `lib/ui/navigation.ts`.

## M68: the customer receives the order

**Confirming.** While a dispatch is on the road, every portal page of its customer shows a large banner. The customer confirms on `/portal/orders/[id]/receive`: lines left empty are good; a line can carry a refused quantity with a standard reason, the price that was expected, a note and photos. `lib/portal/receiving.ts` sends it through `recordDelivery()`, the same function staff use, so the delivery record, claim, returned goods and lost-sale figures come from one place. A confirmation is not a payment.

**Claims.** Refused goods become the delivery's claim. A price claim, and anything found after the delivery, is recorded with `createInvoiceClaimCore()` against the exact SAP invoice line. A price claim covers only what was kept and never changes a quantity. Every claim starts Open; nothing is credited until staff approve it. `InvoiceClaim.submissionKey` makes a repeated submission harmless.

**The trip.** `lib/trips/auto-close.ts` runs after a customer's confirmation, after staff record a delivery, and after a claim is decided. When every order on the trip has an outcome and the customer confirmed at least one, the trip is returned and settled by the portal's system user. It is held, and managers are told why, when a claim is undecided, a cash advance waits for approval, or the odometer/receipt settings need a person. Spend is never invented: the settlement has no lines, so the cash given is a provisional cost until staff enter the spend as a correction. Setting `trips.closeOnCustomerConfirmation` turns it off.

**Contribution.** As before M68, it counts accepted quantities, so goods the customer refused leave the sales figure when the delivery is recorded, before the claim is decided. Price claims do not change it.

**What the customer may see.** Only their own order's lines, also on an invoice shared with another order. With prices switched off: no amounts and no "other price" mark. Staff reasons and staff notes are never shown.

**Dashboard.** Ordered against invoiced uses the day the order was taken for both lines, so the gap is about the same orders; it is split into waiting for an invoice and not invoiced. Most unavailable products is unavailable / requested on compared orders only; a product asked for on fewer than 3 orders never leads.

**SAP match memory.** Choosing a product on a line that had none (or a wrong one that came from the memory) saves the customer's wording as a `ProductAlias`, audited as `PRODUCT_MATCH_LEARNED`. Swapping one good product for another is not learned.

## M69: trips made ready, truck ownership, routes

**Ready-made trips.** `/dispatch-list` shows one card per run: compared orders with the same delivery date and route (overdue and undated orders leave today). Routes come from the match words in Routes & costs. Two routes are one run when a corridor names both, or when at least two trips of the last 180 days, and at least half of those on the less-driven route, carried both. Truck and crew are those of the last trip on the route, unless the truck is already on an open trip. One press calls the existing `planTrip()`; money still needs trip-cash permission. A trip is not created without that press, because a trip needs a truck and crew and hands out real cash.

**Joining by itself.** After a comparison, an order joins a trip that has not left when exactly one goes its way on its delivery date (`trips.addComparedOrders`).

**Whose truck.** `Vehicle.isHired` (null = not said) is asked once and remembered. Ours: fuel, tolls, meals, allowances. Hired: hire, fuel and the assistants' allowance. The switch on the trip page and the despatch sheet corrects the hire and, before departure only, the crew's cash. A missing rate is listed and never counted as zero.

**Routes.** `autoRouteTrip()` runs when a trip is created or takes more orders. Corridor: the one earlier trips to these places used most, else the only one the route names. Drops: shortest order when all are pinned, else nearest first when every place has a usual distance. A person's own corridor and order are kept. Distances need a depot and confirmed pins; nothing is placed at a guessed point.

## M70: the customer assistant and quotations

**One rule.** The model (or the built-in rules) decides only WHAT is asked. `lib/assistant/answer.ts` writes the answer from the records through the portal's own functions, so customer isolation and the price switch hold, and no price, date or promise can come from a model. `groundUnderstanding()` drops any number, quantity or product the model returned that is not in the message. The model is off by default (`assistant.useAi`); switched on, only the message text goes to the provider, with no records.

**Not known means a person.** Stock is not in SalesFlow, so the assistant says so. A complaint, an unknown number, a missing price or an unclear message is passed on and stays in the message inbox with the reason.

**One history.** Portal messages are `MessageIntake` rows (channel PORTAL) and replies are `OutboundMessage` rows with `inReplyToId`, in the existing inbox and sent list. Answered in full = ANSWERED.

**Email and WhatsApp.** A sender can be imitated, so a reply is only drafted, and only for a sender on file. A person sends it. Where no provider is connected, Send is replaced by Copy; nothing is recorded as sent.

**Quotations.** Prepared as ordinary DRAFT quotations: a line needs a confident product match, a quantity, an agreeing unit and an approved price; the rest is listed in the internal notes. Staff issue them, unless `assistant.autoIssueQuotations` is on and every condition in `lib/assistant/quote.ts` holds; approval policies always apply. The customer sees issued quotations only, and accepts or declines in the portal. Making it an order stays a staff action.

## M71: forecast and advice

**One page** (`/reports/outlook`, managers): what to do, sales by week with the weeks ahead, expected orders per product, each customer's standing, why sales changed, dependence on customers, trip costs, odd prices. Nothing is stored; no migration.

**Sources, not copies.** Revenue follows `classifyInvoice()` (M53): proven net only, cancelled and demo left out, one currency at a time. Demand is accepted orders by order date; shortage is `confirmedLostQuantity` on compared orders. Trip costs come from `loadEconomics()`.

**Forecast** (`lib/outlook/stats.ts`). Four simple methods; each past week is forecast from the weeks before it and the method that missed least is used (the 4-week average unless another is at least 5% better). The range is the 80% bound of its own past misses. Needs 8 complete weeks. The running week is incomplete, so it is point 0 of the forecast and next week is `NEXT_WEEK`. Range coverage is tested on a random series.

**No records, no advice.** If the newest invoice or order is older than last week, or the read limit is hit, forecasts and the advice that depends on them are withheld, with the reason. An import that is only partly complete for last week cannot be detected.

**Advice** uses `ManagementFinding`, `ManagementAction` and the existing Action Centre (report id `business-outlook`, USD only). `basis` carries the calculation, assumptions and confidence. An action is still checked against a fresh server computation.

**Limits.** Branches of one chain are separate customers, so chain dependence is understated. No customer payments are recorded, so there is no cash forecast. The analysis shows where a change is, not its cause.

## M72: hardening before daily use

- **Hire with no trip cash.** `loadContribution()` built the trip cost only when cash was given or spent, so a hired truck without cash showed "not computed". The hire now counts by itself, always PROVISIONAL (`hireOnly`), because fuel or an assistant's allowance may be missing. Entering spend makes it an ordinary trip cost.
- **Next.js 16.5.3** (from 16.4.4) closes the advisories npm reported for 16.0.0 to 16.4.4. Still reported: `exceljs` (through `unzipper` and `uuid`) and the Prisma 6 command-line tools (`effect`, `deepmerge-ts`). npm's own fixes are a very old `exceljs` or Prisma 8, so both need separate work.
- **Attempt limiter** (`lib/auth/rate-limit.ts`): one database limiter for staff and portal, atomic through a lock on the key. Staff: 8 per person and place, 60 per address, 30 per person, in 10 minutes. A correct password clears the first count. An unknown email now takes as long to refuse as a wrong password.
- **Product and item master import** need a manager or administrator, in the four API routes and on the pages. The tax code import is still open to all staff.
- **Automatic customer messages** (`messages.autoCustomerMessages`) are off by default. Nothing is stored while off, so turning it on never sends old news. The invoicing email, replies a person sends and portal messages do not use this switch.

## M73: keep only these orders

`npm run db:keep-only-orders` replaces `db:delete-orders-except`, which did not know the records added since M50 (invoice comparisons, ageing alerts, portal drafts) and would have rolled back. The rules are in `lib/reset/keep-orders.ts`. It previews by default, stops when a listed order is not found, asks separately about orders newer than the newest kept one, and needs the database host and the exact count to run. Rows are written to `backups/` first; all changes are one transaction. SAP invoices of deleted orders stay, unlinked, because they are real invoices.

## M74 -- one product source, compact portal, one-section order form, Director graphs

- **Products.** Every order form reads the Product table behind the Products page. The portal search now shares the staff search's word stems and ranking (`lib/product-queries.ts`), still limited to active products and without SAP codes. "Do you agree with this total?" corrects a line in place (`components/invoice-first/fix-line.tsx`) through the normal line edit, so rules, audit and timeline are unchanged. Sending is blocked while a correction is open.
- **Dialogs.** `askConfirm` / `askText` (`lib/ui/ask-store.ts`, `components/ui/ask.tsx`) replace every browser confirm and prompt window. A test keeps them out.
- **Portal.** Smaller type, spacing and product pictures; the order's steps are one numbered line (`order-steps.tsx`).
- **Tables.** One bold white-on-green header rule in `app/globals.css`. Product rows take a soft colour by family (`lib/ui/product-tint.ts`, contrast tested); amber stays for warnings.
- **New order.** Message, documents, customer, dates, salesperson and delivery are one section above the lines.
- **Director.** Graphs only (`lib/director/graphs-core.ts`, `graphs.ts`). Trip results need the costs permission; trips with a missing cost or price are counted, never drawn as zero. The written report remains in Print and Excel.

## M75 -- a route's invoices and despatch sheets in one run

- `npm run db:route-invoices` verifies a route's uploaded invoices, links each to its order and finishes the comparison (`lib/invoice-first/route-batch.ts`). An order is chosen by the printed PO, or by the file when everything on the invoice was ordered. Missing quantities become "not available when invoicing" because the person running it said so. Over-invoiced, other-unit and extra lines keep the order open.
- `onTheRoad` on a typed despatch sheet records the departure only. Deliveries and the return are never assumed.
- Data: `data/despatch/2026-12-28-invoices.json` and `2026-12-28-to-29.json`. Invoice PDFs and photos are not kept in the project.

## M76 -- order words find the right SAP product, and the system learns

- **One matcher.** `lib/matching/order-match.ts` (pure) reads an order's words and SAP's names as the same attributes: item, variety, size, count, pack, per kg. New order, portal upload, the review screen, the assistant, line costs and the product search all use it through `lib/matching/order-matcher.ts`. The old word-overlap scorer is removed.
- **Twins.** SAP holds one item under several codes ("Plums Kg" 0718, "Plums Per Kg" 0009); the old scorer saw a tie and chose nothing. Now: the code this customer is invoiced on, then the one SAP invoices most, then the priced one.
- **Never a guess.** Another size, variety or way of selling is never chosen, only offered with the reason. An open choice (no size written) is settled only by one fitting product, this customer's invoices, or the price on the order.
- **Learning.** Every line saved on New order, accepted from the portal or corrected on an order teaches its wording. It is looked up by meaning, not text: this customer first, then other customers while they all agree. A choice that contradicts the words counts from its second time. Demo data teaches nothing.
- **Measured** on 158 real order wordings: 81 filled by themselves before, 136 now, 154 after one order has confirmed the rest. Of the 136, 129 equal the earlier link; 7 differ (3 twins, 4 earlier links to another product or size).
- **Reader.** A weight after "per kg" ("APPLES T/R P/KG 18 kg") is the quantity, not a pack size.
- **Product box.** The list closed by a leftover timer; it now stays until the person leaves the box. Arrow keys and Enter choose. Words typed over a product without choosing another are put back.

## M77 -- boxes, twin codes and invoices on the wrong order

- **Box against kilograms.** TM orders fruit per kg and SAP invoices it by the box: 1 BOX "Mk4 18Kg Box" at 36.00 is 18 KG at 2.00. `lib/invoice-differences/order-units.ts` gives an invoiced quantity in the order's unit wherever the two are compared: comparison, lost sales, dispatch, trips, contribution, revenue, portal. The invoice is never changed. A box with no weight in its name, and a case of packs, are never converted.
- **Pack names.** NET, PKT, PNT and EA of the same product are one pack, not another unit.
- **Second look.** After matching by SAP code, lines left on an invoice are paired by meaning (`pair-by-meaning.ts`), only inside the one order the invoice names or a person chose, only onto an open line, and only when one line fits.
- **Wrong order.** `setInvoiceOrder` moves a verified invoice to another order of the same customer, or to none, with a reason and an audit record. On screen: the invoice's page, "Order this invoice belongs to". Refused once an order was compared, or a delivery outcome, claim or credit note exists.
- **Not ordered.** An invoiced item the customer did not order is settled on the comparison itself.
- **Route command.** `db:route-invoices` re-matches invoices verified earlier, takes off those marked `unlink` in the file, and prints each pairing and each line to check before anything is written.

## M78 -- which order line an unmatched item may be

- `db:route-invoices` prints the closest order lines beside each line to check, and the PO of each order, so nobody settles as "not ordered" what was ordered in another unit.
- Karoi (60FEB6AD) is held in the route file: the PO printed on its invoice (115819) is not the order's.

## M79 -- closed imports, and the customer of an order already sent to invoicing

- **Imports.** Tax codes, price lists and the SAP invoice CSV could be imported by any signed-in user. Now: tax codes, managers and administrators; price lists (and adding one), the Prices permission; SAP invoice CSV, who may verify invoices. Routes and pages both check. `tests/m79-import-permissions.test.ts` fails if an import route has no named guard. The tax-code import now records who ran it.
- **Customer.** An order sent to invoicing can move to another customer while no invoice is linked to it, by a manager or administrator only. Reason: an order taken under a duplicate customer record could never meet its invoice. Once an invoice is linked or compared, the invoice comes off first.
- The customer list in that dialog is no longer cut off.

## M80 -- every product on the invoices of 19 to 29 December

- `data/sap-catalogue/products.csv` now holds 114 products (31 new) and `selling-prices.csv` 152 prices, from 42 invoices (538 lines). Each line was checked (quantity x price + VAT = total) and each invoice against its printed total.
- A ZWG invoice now adds its products to the files, but never a USD price.
- Item 6456 prints no unit on the invoice; PNT comes from its description and the company list.
- The newest invoice sets the price. On 29 December the last two TM invoices charge more for broccoli and cauliflower (0052, 0148, 0149, 0150) than the earlier ones.
- `db:sap-catalogue` prints how many products are already in the system, to add and to correct.

## M81 -- the catalogue command saves one part at a time

- `db:sap-catalogue --apply` without `--only products|prices|orders` changes nothing. The preview used to print a save command without `--only`, which would also have changed order lines.
- Saving prices shows progress. Each price is its own transaction: a stopped run is finished by running it again.

## M82 -- the PO number ties an order to its SAP invoice

- The customer's PO on the order is the **Reference** (and Vendor Inv#) on the SAP invoice. On 42 invoices of 19 to 29 December both fields were always equal; 21 held a number, 6 held only a word ("ALLOCATION", "KADOMA", "TIGER RESORT") and 15 were empty. No number was on two invoices.
- **One rule** for the same PO (`poKey`, `samePo` in `lib/invoice-documents/reference.ts`): labels, spaces and case do not matter ("order no 268947" = "PO-268947"); a word without a number is never a PO.
- **Unique per customer, not across customers** (each shop numbers its own). A second live order with the same PO for a customer is refused on New order, the portal, quotations, Edit details and Change customer, under a lock. PO intake still asks a person to confirm. It is not a database constraint, because older orders may already repeat one.
- **Whichever comes first.** An invoice verified before its order is linked when the order is entered, accepted, or its PO or customer corrected (`lib/invoice-reconciliation/po-link.ts`). "Link by PO number" on Invoice reconciliation does the same for all waiting invoices and says why any is left.
- Never linked: more than one order with the PO, an order already compared, or an invoice a person took off that order. An order under another customer record is named, not linked.

## M83 -- the invoice list names the order

- Invoice reconciliation said "Spans multiple orders" whenever a line was still unmatched. It now lists the order or orders the invoice is on, with the PO printed on it.

## M84 -- the same PO number compares the order with its invoice

- **Rule (Stanley, 30 December):** the PO on the order and the Reference / Vendor Inv# on the invoice are the key. When they are the same, the two are compared without a person (`lib/invoice-first/compare-by-po.ts`), as soon as both are in the system: verifying an invoice, entering or accepting an order, correcting its PO or customer, "Link and compare", and `db:route-invoices`.
- Short lines become lost sales ("not available when invoicing"). Items invoiced but not ordered are settled as that and listed on the comparison. More than ordered is recorded with a note.
- An order line on the wrong SAP product takes the invoice's product and unit when the customer's words, the quantity and the price (within 1.5x) agree and there is one candidate on each side. The price on the order does not change. The wording is remembered for that customer.
- Another invoice with the same PO: the comparison is reopened and made again with both, unless the order is already on a trip.
- Left open, because a figure would be false: a unit that cannot be counted, an invoice with nothing of the order on it, a line marked as still to be invoiced. Without the same PO number nothing is automatic.
- A substitute is counted twice on purpose: the item ordered is a lost sale and the item supplied is listed as not ordered. A person can reopen and mark the line "Replaced by another product".
- "115819 ADDITION" on the order answers for 115819 on the invoice, only while no order of that customer has 115819 itself.

## M85 -- an order from an invoice that never had one

- **Decision (Stanley, 30 December):** a button on the invoice's page, never automatic. A copied order always equals its invoice, so doing it for every invoice would hide lost sales and orders nobody entered.
- `lib/invoice-first/order-from-invoice.ts`: the order is created, matched line by line and compared in one transaction, so it is at once ready to dispatch. Quantity, unit and price come from the invoice; the delivery address only from the customer's saved default location (the printed address is an office).
- Asked for a reason: the invoice has a PO with no order, or the customer has open orders with no invoice (they are listed). Blocked: the PO is on an order, here or under another customer.
- Marked with the new source `SAP_INVOICE` ("Created from invoice"). `REAL_DEMAND` (`lib/order-demand.ts`) leaves it out of supply, order vs invoice, orders by day, forecast, product demand and the sales pipeline. Revenue, trips, contribution, claims and dispatch include it.
- The customer's own order with the same PO replaces it (entered, accepted from the portal, or its PO corrected). It can also be undone by hand. Neither once it is on a trip. The copy is cancelled, not deleted, and the customer does not see it as a cancelled order.
- Migration `20270104090000_m85_order_from_invoice` adds the enum value. Run it before deploying: the reports name the value.
- Fixed from M82: "Create follow-up order" reused the PO, which the one-order-per-PO rule refused. Its PO is now "107687 ADDITION" (then "ADDITION 2"); once 107687 itself is compared, the next invoice with that number is the addition's.

## M86 -- found while writing the user guides

- Date-times are shown in Harare time everywhere. Pages rendered on the server used the server's own clock (UTC on Vercel, two hours behind) or its US date format.
- The order's steps show "Sent to invoicing" and "Compared" from the start. A received order used to show the removed Picking step until it was sent.
- A line that is only the PO ("PO 1011") or the customer is no longer read as a product.
- Assembly form, the note after sending and the portal's message say what happens now (no picking screens, "Send again").

## M87 Finishing the paper despatch sheets of December 2026

No migration. `npm run db:despatch-sheets` could record trips but left three steps by hand; each is now an explicit option, previewed first.

- **`--orders-from-invoices`** makes the order for a verified invoice on a sheet that has none, through the same function as the button (M85). Refused when the invoice is for another shop than the sheet says, when the customer has an open order waiting, or when the row has `noCopy`.
- **`--back all`** or **`--back id,id`** says that trucks typed as on the road are back and everything was accepted. The 28 and 29 December sheets have no ticks (Spencer's excepted), so this is the word of the person running it, not of the paper. Deliveries get the sheet's date unless the row has `delivered`.
- **`--settle --all-cash-spent --override "why"`** settles returned trips. The sheets never show spend, so the person running it confirms that the cash given was spent and none returned. It is settled in that person's own name, who also recorded the cash, so the separation-of-duties override and its reason are stored. A trip with an invoice missing or held is left, because a settled trip takes no more orders; `--leave-missing` settles it anyway and writes the missing numbers in its notes.

Data: five sheets were added (Kuda, Clive AHB4156, Shinard AGC3794, Spencer 28/12, Anelka 29/12). Truck and assistant are blank where the paper is blank, and such a sheet is not recorded. 673315 was crossed out and 673715 and 673850 added on 25/12; 664437 corrected to 664457; the four rows marked X on 23/12 are held; 666928, on two sheets, is taken from the one where it is ticked.

## M88 Saving despatch sheets over a slow connection

No migration. On 31 December the save stopped with "Transaction not found". Planning a trip had a fixed limit of 60 seconds, which overrode the five minutes this command asks for, and one lost connection ended the run with no report. The limit now follows the command (`PLAN_TRANSACTION`), a lost connection fails only its own sheet, and the command plans again and retries twice. A trip is found by its sheet marker, so a retry never makes a second one.

- `notDelivered` on a row: the office confirmed the goods did not reach the shop. The eight rows marked X carry it. They stay off the trip and no longer hold it open; their SAP invoices still need reversing or crediting.
- `assignedByOffice` on a sheet: the truck or assistant was not on the paper and the office said to assign anyone. It is written in the trip's notes. AHB4156 and AGC3794 are treated as company trucks until someone says they were hired.

## M89 A calmer trip page and dashboard

No migration. No figure is calculated differently; they are shown once instead of two or three times.

- **Trip page.** One strip of key figures, then tabs: Overview, Products, Orders and profit, Cash and costs, Drops and route. The open tab is in the address (`#cash`), so links and refreshes keep it. Warnings stay above the tabs and are never folded. The former profit graphs, trip result panel and product pictures are gone; `trip-money.tsx` replaces the first two. Users without the price permission still get no cost, profit or Orders and profit tab.
- **Order to invoice** (trip, dashboard, Order vs invoice page) is one chart line per reason (`StepBars`), the five biggest shortages, and a table of products to filter, search and page (`ProductTable`, rows from `lib/insights/product-rows.ts`). Product pictures are off on these pages and on the dashboard charts.
- **Dashboard.** Order vs invoice first. Three time charts share one card, two product charts share another. "Needs attention" lists only what is above zero. The lost sales table is one link away (Lost sales).
- Invoiced and Sales (TSP) can differ on a trip: TSP is the accepted quantity at the order's price. The notes under Orders and profit state both and the difference.

## M90 Lost sales analytics, rebuilt

No migration. `/lost-sales/analytics` went from about twenty sections to five questions: how much, when, which products, which customers, is it repeating. Then one searchable table and a CSV.

**What was wrong, not only crowded.** The old page read shortages alone, so "requested" was only what had been asked for on lines already short, and its availability rate was far too low. It added kilograms to packets, ranked products by that quantity, and added ZWG to USD under one sign.

- **One source** (`lib/lost-sales/shortage-report.ts`, pure; query in `shortage-report-queries.ts`): every line of real, accepted, compared orders, by the Harare day the order was taken, one currency at a time. Copies made from invoices are left out. Products, customers, dates and lines all add up to the total. Orders not compared yet are counted as waiting, never as supplied.
- **Compared with before**: the same number of days just before, only when there were orders in them.
- **The heat map** picks days, weeks or months to fit 16 columns, and appears from three dates up.
- **Removed**: quantity totals across units, found/requested/unavailable charts, composition, percentiles and histogram, rate rankings, reason and source filters. Claims by reason stay on Invoice claims; returned goods keep their page and appear here as one linked figure.
- The older export routes and `getLostSalesAnalytics` stay: the Director's brief and the dashboard use the latter.

## Milestone 91 -- correct the figures (first milestone of the analytics rebuild)

Approved by Stanley on 31 December 2026: shared trip cost per drop then by value; truck hire is trip cost; order date for
orders, invoice date for sales, departure for trips; order price for contribution; only thrown away goods are a loss; six
report pages in the end. Definitions: `docs/reports/KPI-DEFINITIONS.md`. No database change.

- Orders stand on their order date in every report (`lib/metrics/order-day.ts`). Most reports already left out orders
  copied from invoices (`REAL_DEMAND`); the Director's "Best customers" did not and now does.
- One lost sales total: the lost sales page's report is used by the dashboard, Reports, got-and-lost, exposure and
  Profitability. ZWG is never added as USD.
- Goods thrown away are the loss, at purchase cost (`lib/lost-sales/write-offs.ts`); costs are read for managers only.
- One rule for open claims; the claims list has "All open". The value card used to add closed claims too.
- Approval and picking figures are gone from the dashboard and reports; the pipeline shows compared, left, delivered.
- One contribution and one trip cost. `loadEconomics` no longer counts standard running cost lines as trip cost, which
  also changes Forecast and advice and the printed brief wherever such lines exist.
- Older reports use Harare days. Correction to the M90 note: the old lost sales analytics fed the dashboard and Reports
  page, not the Director's brief.

Known limits: the printed Director's brief still counts orders and shortages by the moment they were recorded, because it
compares part-days; the per-line sales performance and customer reports still date a confirmed loss by its confirmation.
Both are replaced in M92 to M95.

## Milestone 92 -- the Director's page and the dashboard

No database change. New dependency: `echarts`, loaded only when a chart is on the page.

- `components/charts/echarts/` is the only code that talks to ECharts: engine (what is registered), theme (colours,
  tooltip), chart (loading, failure, resize, print, a table of the same numbers). Recharts goes in M97.
- Director's page: `lib/director/overview.ts` is the single read behind the page, its print-out and its Excel file. The
  figures come from the reports that own them. The old `/brief` address opens the page.
- One chart, "What became of the orders", replaces three; its parts always add up to the ordered value. A bar opens
  `/reports/director/orders`, a waiting bar `/reports/director/waiting`. Both are for managers.
- "Needs you" lists at most five problems, the most money first, at most two of them late steps.
- The dashboard lost its "Order vs invoice" card, which showed another "supplied" percentage (invoiced orders only, by
  invoice date) next to the main one. It stays on its own page.
- A shortage counts only while its order is compared, now also in the shortfall report.
- `db:check-reports` also compares the orders waiting with the Orders page.

Assumption to confirm: the days after which an order is late. Known limits: the figures are USD, with orders in another
currency counted beside them; the old briefing engine (`lib/director/{build,brief,analysis}*`, `components/briefing`) has
no page any more and is deleted in M97.

## Milestone 93 -- Profitability

No database change, no new dependency.

- One result on every tab, the contribution. "Sales less trip cost", which left out what the goods cost to buy, is gone.
  `computeContribution` now also returns lines (`LineContribution`), so products use the same figure as trips.
- `lib/profitability/results.ts` (pure) builds trips, routes, customers, products and orders from the same lines: those
  of trips with every cost known. Each table ends on the same total. What is missing has its own tab, most sales first.
- "What to decide" separates goods sold below cost (a price matter) from drops too small for their stop (a matter of
  order size). The amounts overlap and are not added.
- The order price is used; where SAP charged another amount the page says so and the Orders tab shows it per order.
- `components/money/data-table.tsx` (sortable, prints every row) and `lib/reporting/workbook.ts` (Excel) are shared parts
  for the next milestones. New Excel export, managers only, audited.
- Removed: orders scatter, product and route heat map, leakage bars (they belong to M95), delivery map (M96 decides).
- Old links with `tab=routes` and `tab=fleet` still open the right tab.

Known limit: a trip with one missing cost is left out completely until that cost is filled in.

## Milestone 94 -- Order against invoice

No database change, no new dependency. Address unchanged: `/insights`.

- The page now goes by the order date and includes orders that still wait for their invoice, so Ordered, Invoiced, Not
  supplied and Waiting are the figures of the Director's page. Before it went by invoice date and showed only invoiced
  orders, which gave another "supplied" percentage. A database test holds the two pages together, day by day.
- `lib/insights/report-core.ts` (pure) gives every dollar between order and invoice one reason. "Not supplied" is the
  recorded lost sale, so it equals Lost sales. Invoice lines not on the order are listed beside the figures.
- "Other difference" on the Director's page and the dashboard opens the lines behind it.
- Prices too low and too high are separate findings: together they can hide each other.
- `/reports/director/orders` (M92) is gone; bars open the Orders tab here. The trip page keeps its own comparison
  (`getTripInsight`), which counts products not on the order as invoiced.
- `app/reports/_components/report-page.tsx` is the frame of every report from now on; Profitability uses it.
- The CSV export is an Excel file. The before and after trip money per order is on Profitability, for managers.

## Milestone 95 -- Lost sales, claims and returned goods

No database change, no new dependency. One report at `/lost-sales`.

- Three things side by side, never added up: lost sales (never supplied, an estimate), claims (in dispute until settled)
  and returned goods (a loss only when thrown away). Rejected goods can also be in a claim.
- `lib/lost-sales/loss-core.ts` (pure) builds claims and returns in parts that add up; `loss-report.ts` reads. Lost sales
  still come from `getShortageReport`, the cost of thrown goods from the same rule as the write-offs.
- The newest approved decision of a claim replaces an earlier one, as in credit note matching.
- The product buying list and the shortage records moved to `/lost-sales/records`. `/lost-sales/analytics` and
  `/lost-sales/returned-goods` send old links to the report with their dates and filters.
- Purchase cost needs the prices permission, on the page and in the Excel file. The CSV of short lines is now Excel, audited.

Known limits: goods taken back on a claim (not at the door) have no purchase cost and are only counted. A rejected claim
that somebody then closes counts as settled without a credit note.

## Milestone 96 -- Trips and delivery

No database change, no new dependency. Address unchanged: `/reports/fulfilment` (was "Dispatch & Delivery").

- Everything belongs to the day the goods left. Left, delivered and accepted are three counts, never one.
- `lib/trips/delivery-report-core.ts` (pure) builds deliveries, trips and trip cash; `delivery-report.ts` reads only the
  parts a tab shows. A trip costs here what the contribution costs it; a database test holds the two together.
- The Trip costs tab moved here from Profitability; old links to it are sent on. Profitability says whether a trip made
  money, this report says how it ran.
- Trip cost needs the prices permission, on the page and in the Excel file. Trip cash is open to all staff, as on the trip.
- A trip settled without any spend written down is not called a shortfall.
- Hired: a hire cost on the trip, otherwise the truck's own setting, otherwise "not said".
- The delivery map removed in M93 does not come back: a map of branches answers no question here, and which routes are
  dear is a ranking. The route planner keeps its map.

Known limits: a delivery has only the day it was recorded, so recording late looks like delivering late. Repairs, tyres
and insurance of our own trucks are not recorded, so own against hired compares the trip only.

## Milestone 97 -- six reports, one menu

No database change. Recharts is removed; every chart is ECharts.

- The reports are: Director's page, Order against invoice, Profitability, Lost sales and claims, Trips and delivery,
  Forecast and advice. All are on the menu, so the Reports list is gone.
- `lib/reports/old-pages.ts` sends every address that was merged to the report that answers the question now
  (`next.config.ts` reads it). A test checks that each destination exists and that no link in the app is dead.
- Order against invoice has two new tabs for managers: Salespeople (by the salesperson on the order) and SAP invoices
  (all of them, by invoice date: the Invoiced figure of the Director's page opens it).
- Forecast and advice keeps the forecast and the rules of M71. The Action Centre is its Actions tab; matters that repeat
  per customer are one line. Invoices without a customer no longer count as one big customer.
- Deleted: the old Director engine, management reports and pack, Decision Intelligence, the sales, customer, product,
  pipeline, revenue and exposure reports, the claims dashboard, their APIs and the tests that covered only them. The
  `DecisionRecommendation` table and its rows stay in the database, unread.
- Message health (`/reports/communications`) is no report of the business: it is under Other pages.

Not carried over: quotation acceptance rates, new against repeat customers, and the weekly pack as its own file (the
Director's page prints and exports the same week or month).

## Milestone 98 -- Power BI, read only

No change to an existing table. Two new database schemas, made by `npm run db:powerbi` and not by Prisma.

- `reporting` holds 16 views in plain names (`lib/powerbi/views.ts`). Simple facts are read live from the records with the
  rules of the app written in SQL. `lib/powerbi/check.ts` compares 19 figures with the reports, and a database test does too.
- The contribution is not written in SQL: that would be a second definition. The app stores its own result in
  `reporting_store` (`lib/powerbi/store.ts`), replaced in one transaction, each morning with the invoice reminders.
- Two logins, as in the app: one without costs and salespeople, one with. They own nothing, belong to no group and read
  only their views. The command asks the database what the login could do and undoes everything if it is more than that.
- No personal or credit data is in any view.
- Nothing is embedded or published: that waits for the licence cost.

Known limits: a change to a column that a view reads needs `--off` first. Contribution is as old as the last morning run.
Power BI itself was not tried here; the login was tested with a PostgreSQL client.
