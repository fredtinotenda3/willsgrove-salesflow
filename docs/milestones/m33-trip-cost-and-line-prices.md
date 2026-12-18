# Milestone 33 — Trip cost of unitemised settlements, order-line price audit, trip fix list, order form rules

## 1. Trip cost when a trip is settled without recording the spend (TRP-20261217-F2A8583E)
**Cause.** A settled trip's cost was taken only from the settlement's spend lines; the advances were ignored. A settlement saved with no lines and no return (allowed by the schema) therefore cost 0. The trip page showed "No trip cost recorded" and contribution was "not computed", although USD 432 had left the business.

**Fix.**
- `lib/trips/cost-summary.ts`: when a trip is settled but has no itemised spend in a currency (no cash and no fuel-account line), the trip cash is **the issued advance less cash returned**. It is shown as ADVANCE (provisional) and flagged `settledWithoutSpend`.
- A settlement correction that records the spend makes the cost ACTUAL.
- If all the cash was returned, the cost is 0 and nothing is invented.
- The fix is used everywhere through the trip page, the trip result (contribution) and Profitability.
- **Prevention.** `settleTrip` refuses a settlement that records neither spend nor a return against cash given in a currency. The settle form gains "Fill spend from the cash given" and disables Settle until something is entered.

## 2. Order-line price audit and correction (TRP-20261215-61DC2789)
`npm run db:audit-line-prices` / `scripts/audit-order-line-prices.ts`; rules in `lib/pricing/line-audit-core.ts`.
- Unit Price is checked against the **Selling Prices book only**; Unit Cost against the **Buying Costs book only**. Neither book is ever a fallback for the other.
- A book value is written only when it is HIGH confidence **for that line**:
  - **Selling:** the book row is named exactly as the PO line (TM's POs use the book's names), or it is the line product's HIGH match with the same item wording.
  - **Buying:** the row has the line's SAP code, and its description is the same item and size as the PO wording.
  - **Both:** the book's price basis must fit the line's unit. Units are never converted.
- Example: "Apples Fuji 1.5Kg" costs 2.53 per 1.5 kg pack. That cost fits a PKT line "APPLE FUJI 1.5KG", even though the catalogue product is per KG; multiplying by weight would give a wrong 3.80. "Tomatoes 500G" never costs a "TOMATOES PNT 1KG" line, although both lines point at product 0125.
- Near matches, other sizes, unit problems and disagreeing rows are listed for a person.
- A price is not changed when the customer was invoiced in SAP at the line's price.
- **Writes** happen in one transaction, only with `--apply --confirm`, and only within the trips/orders named. Each line is re-checked under a row lock before writing.
  - Price → `approvedUnitPrice`; the customer's submitted price is kept.
  - Cost → `unitCost` with `unitCostSource = 'PRICE_BOOK'`.
  - Each change writes an `ORDER_LINE_CORRECTED_FROM_PRICE_BOOK` audit event with before and after values, the book file, its SHA-256 and the row.
  - Re-running finds nothing to do.
- **Cost rule** (`lib/contribution/line-unit-cost.ts`, plus the same rule in Profitability): a PRICE_BOOK line cost comes before the catalogue cost. It is the cost of exactly the item on the line. Every other line keeps the locked rule.
- **Migration** `20261218120000_m33_line_cost_from_price_book` widens the M21 check on `unitCostSource` to allow `PRICE_BOOK`.

**Why trip 1's goods cost was close to its sales.** Most PnP Masvingo lines are packs (PKT/PNT/HEAD) of products catalogued per KG/EA/BOX. M31 held those book costs for review because of the unit problem, so no cost was on file in the line's unit. The order form then required a typed Unit Cost. Where the typed figure is the price, goods cost equals sales. The audit replaces those figures with the book cost wherever the book item is certain.

## 3. Lines to fix
When the trip graphs cannot be drawn, the trip page now lists:
- **no trip cost**, with what to do; and
- **each order line without a selling price or buying cost**, with the reason (not loaded, or loaded per another unit), a link to the order and links to Prices (selling/buying tab, product pre-searched).

Provisional settled-without-spend trips carry a banner. Meals count as allowance in the trip cost graph.

## 4. New Order page
- **Required:** Customer PO reference, Order date, Requested delivery date, Salesperson, Delivery address. These are checked on the page and again by `POST /api/orders` (`createOrderSchema`).
- Requested delivery cannot be before the order date.
- The salesperson must be an active salesperson or sales manager.
- The delivery address fills from the chosen location until the person types their own.
- Orders created from a confirmed PO review or a quotation keep their own rules.
- **Cost above price** is not blocked, but cannot be missed: a red note on the line, a banner listing the lines, a toast when it appears and a toast on save.
