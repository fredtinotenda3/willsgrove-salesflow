# Customer correction on an existing order — investigation (Stage 0, no code changed)

Reference case: **ORD-20261219-F2325516**. Its status history records a customer correction from
"TM Supermarkets (Pvt) Ltd - Mutare" to "TM Supermarkets (Pvt) Ltd - Sakubva Mutare".

## What I could and could not see

- I **could not read your live Neon database**. Everything below comes from the code in the zip you sent (21 Dec 2026).
- What I could not confirm without your data:
  1. whether the two TM customers have different SAP codes, price lists, currencies or payment terms;
  2. whether a reason was typed;
  3. which status the order was in when it was changed;
  4. whether the assembly form had already been printed;
  5. whether the order's delivery location or address still points at Mutare.
- The read-only SQL in `docs/redesign/reference-case-export.sql` exports exactly the rows needed. Run it in the Neon SQL editor and send me the results.

## How the change actually works today

| Step | Where | What happens |
|---|---|---|
| UI | `app/orders/[id]/order-editing.tsx` — "Edit order details" dialog | Search box lists active customers by **name and SAP code only**. Hint: "Prices already on the lines are kept; check them after changing the customer." Reason field is **optional**. |
| API | `PATCH /api/orders/[id]` (`app/api/orders/[id]/route.ts`) | CSRF check, then **any signed-in user** (`requireUserOrResponse()` with no roles). Zod schema accepts `customerId` and a reason of up to 500 characters (optional). |
| Service | `updateOrderHeader` in `lib/order-editing.ts` | One transaction, `SELECT … FOR UPDATE` on the order, policy check, then: `customer → connect new`, **`customerLocation → disconnect`**, everything else untouched. |
| Policy | `computeOrderEditPolicy` | The customer may change only when the status is DRAFT, RECEIVED, PENDING_VERIFICATION, READY_FOR_APPROVAL or APPROVED, and nothing is invoiced or dispatched. Picking in progress, picking finished, dispatched and invoiced orders are all blocked. |
| Trail | `orderStatusHistory` + `auditEvent ORDER_DETAILS_UPDATED` | Timeline note: `Order details corrected: customer <old name> -> <new name> (<reason>)`. Audit before/after holds the **customer name only**, with no customer id and no SAP code. |

In practice orders go RECEIVED → PICKING (`lib/picking/start-picking.ts`). Nothing in the application ever sets READY_FOR_APPROVAL, APPROVED or `approvedAt`. So the window for a customer change is "received, picking not started".

## Classification

Each branch is its **own `Customer` row**, with its own SAP code, branch/store code, price list, currency, terms, credit fields, locations, contacts and aliases. There is **no parent account** in the schema. So:

- **A. Same account, different branch or location.** This is your reference case. The system cannot tell A from B: both are "point the order at a different Customer row". Only the user knows it is the same company.
- **B. A different account.** Mechanically identical to A.
- **C. A typing fix on the same record.** This cannot happen through this dialog: the customer is picked from a list, never typed. A misspelt customer name is fixed on the customer record (`/customers`, admin), not on the order.

## Audit points 1–8

1. **Account, branch and delivery location do not update together; they mismatch.**
   - The location is cleared, not replaced.
   - The free-text `deliveryAddress` keeps the **old branch's address**.
   - The trip drop key then falls back to that address under the new customer (`stopKeyForOrder` in `lib/trips/rules.ts`). Plan trip would show the Sakubva order with the Mutare address, unpinned on the map, and without the place defaults (distance, tolls).
2. **Original customer only partly preserved.**
   - `customerId` is overwritten.
   - Only the old **name** survives, in the timeline note and the audit JSON. Two TM branches with near-identical names cannot be told apart from that later.
   - The original extracted text survives on the order document (`OrderDocument.extractedText`), if the order came through PO intake.
3. **Old value, new value, user and timestamp are recorded; the reason is not mandatory.** Old and new are recorded as names, not ids.
4. **Prices, currency, terms, credit and contacts are not looked at.**
   - Line prices (`customerUnitPrice`) stay from the old customer's price list or customer-specific price, with only a hint to check them.
   - The order `currency` is not compared with the new customer's currency.
   - There is no credit check anywhere in the order flow today (credit fields are only used in admin and the SAP adapter).
   - Contacts are read from the customer, so the order silently starts using the new branch's contacts.
5. **Order lines, SAP product mappings and price snapshots stay as they were.** Products and SAP item codes are customer-independent, so they stay valid. Line buying cost (`unitCost`) is not customer-dependent and stays valid. The price snapshot is the risk in point 4.
6. **After picking starts, the change is blocked** (status PICKING). The block is correct.
   - The assembly form can be printed **before** picking, and printing is **not recorded anywhere**. A form already printed with the old customer cannot be detected.
7. **Records that could become inconsistent if the change is made:**

   | Record | What can go wrong |
   |---|---|
   | `CustomerAlias` | Learned at PO-intake confirmation (`lib/review/confirm-review.ts`), it still maps the PO's customer text to the **old** branch, so the next PO from that sender repeats the mistake. |
   | Source quotation | If the order was converted from a quotation, the quotation stays on the old customer. |
   | `ApprovalRequest` rows | Rows linked to the order were raised in the old customer's price context. |
   | Outbound messages | Messages already sent stay addressed to the old branch's contacts. That is correct as history, but it is not flagged. |
   | Printed assembly form | It shows the old customer (see point 6). |
   | Dispatches, trips, invoices, claims, returns, lost sales | **Cannot** be affected, because the change is blocked once picking, dispatch or invoicing exists. |
   | SAP sales-order submission | Only quotation-converted orders are eligible. If one was submitted before picking and then corrected, SAP would hold the old customer. `handedToSapAt` is not part of the edit policy; this needs a check. |

8. **Restriction and concurrency.**
   - **Any role** (including SALESPERSON) can change the customer on **any** order.
   - Status rules are enforced on the server.
   - The row lock serialises concurrent writes. There is **no version check**, so two people editing from stale dialogs are last-write-wins.
   - A repeated request with the same customer is a no-op ("Nothing to change").

## Field-by-field: what a customer correction should do

| Field | Should change | Keep as historical snapshot | Needs explicit confirmation |
|---|---|---|---|
| `customerId` | ✔ | old id + SAP code kept in the audit entry | |
| Delivery location (`customerLocationId`) | ✔ the new customer's default or a chosen location | old location in the audit entry | ✔ choose the location in the dialog |
| `deliveryAddress` (free text) | ✔ cleared or replaced from the chosen location | old text in the audit entry | ✔ shown in the preview |
| Line selling prices (`customerUnitPrice`) | only if the user accepts re-pricing | old prices in the audit entry | ✔ per-line diff and accept / keep |
| Order `currency` | **never** silently; block if the new customer's currency differs, until decided | | ✔ |
| Payment terms, credit hold | not stored on the order (read live) | | ✔ warn if the new customer is on credit hold |
| Contacts | follow the new customer automatically (read live) | messages already sent stay as sent | |
| Customer PO reference, dates, notes | no | | |
| Lines, products, SAP item codes, quantities, units | no | | |
| Line buying cost (`unitCost`) | no (not customer-dependent) | | |
| `CustomerAlias` learned from this order | ✔ re-point to the new customer | old mapping in the audit entry | ✔ "next PO with this text goes to the new branch" |
| Linked quotation / approval requests | no | stay as they were | ✔ warn they belong to the old customer |
| Assembly form | regenerate | | ✔ "re-print the assembly form" if it may have been printed |
| Salesperson / account manager | no | | |

## The actual bug and its root cause

- **Bug.** After a customer correction, the order belongs to the new branch but still carries the **old branch's delivery address and none of its locations**. Its prices are silently the old branch's. The trail cannot say which customer record it was.
- **Root cause.** `updateOrderHeader` treats the customer as one more header field. It does exactly one thing (disconnect the location) and leaves every customer-dependent value as it was. There is no preview, no mandatory reason, no role restriction and no id in the audit.
- **Affected files:**
  - `lib/order-editing.ts`
  - `app/api/orders/[id]/route.ts`
  - `app/orders/[id]/order-editing.tsx`
  - `lib/matching/aliases.ts` (not called on correction)
  - `lib/trips/rules.ts` (address fallback)

## Recommended safe workflow (Stage 4, only if you approve)

1. **Who.** SALES_MANAGER and ADMINISTRATOR, plus SALESPERSON on orders they captured, if you want that.
2. **When.** Before picking starts, and never after an SAP sales order was submitted. After picking, dispatch or invoicing: refuse and point to cancel-and-re-enter, or the claim and credit-note route.
3. **"Change customer" is its own dialog**, separate from "Edit details". It has three parts:
   - Pick the customer, showing SAP code, branch/store code, town, price list and currency, so near-identical branches are distinguishable.
   - Choose the delivery location.
   - Type a reason (required, at least 10 characters).
4. **Preview before saving.** It shows:
   - old and new customer with SAP codes;
   - the location and address change;
   - a per-line price diff from the new customer's price list, with "re-price" or "keep current prices";
   - a currency block if the currencies differ;
   - credit-hold and terms warnings;
   - the linked quotation or approvals;
   - "this will also teach PO intake: '…' → new branch";
   - "re-print the assembly form".
5. **Save in one transaction.**
   - Version check (the expected `updatedAt`) so stale dialogs fail.
   - Write an immutable audit event `ORDER_CUSTOMER_CHANGED` with old and new ids, SAP codes, location, address, per-line old and new prices, the alias change and the reason.
   - Add a timeline note naming both SAP codes.
6. **Idempotent.** A repeat with the same target is a no-op. A double submit is blocked by the version check.

**Tests needed**
- Policy: each status, and SAP-submitted.
- Role checks.
- Mandatory reason.
- Location re-point and address replacement.
- Re-price versus keep, and currency block.
- Alias re-point.
- Version conflict.
- Audit contents.
- Trip stop key after correction.
- A database test on a copy of the reference case.

## Decisions you need to make

1. Who may change the customer: managers only, or also the salesperson who captured the order?
2. On a branch change, re-price by default, or keep the prices by default?
3. A different currency: block outright, or allow with re-pricing?
4. Should a correction re-teach PO intake (the customer alias) automatically, or ask each time?
5. Should printing the assembly form be recorded (a small additive table or audit event), so a reprint can be demanded after a correction? That is a schema decision, so I'm asking.
6. Do you want a parent "account" grouping for branches (TM Supermarkets → its branches)? That is a schema change. Without it, "same account" cannot be shown or enforced.
