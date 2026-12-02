# Milestone 17 — Director's Command Centre + Trip Cost & Profitability: metric definitions

Stage covered so far: **17A (Trips, cash advance and settlement)**. Stages
17B (product cost, maps and routes), 17C (Director views) and 17D
(profitability page) extend this file when they are built; nothing below
is changed by them without a note here.

This document is the single place that says what every Milestone 17
figure means, how it is computed, where its data comes from and which
limitation applies -- the same purpose as `m11`–`m15-metric-definitions.md`.

## 1. Rules that hold for every figure

- **Per currency, always.** No figure adds two currencies. A trip with USD
  and ZWG cash shows two rows. There is no FX table; a cost in one currency
  is never set against sales in another ("mixed currency, not computed").
- **Every money figure states its basis.**

  | Basis | Meaning | Source |
  | --- | --- | --- |
  | ADVANCE | Cash handed to the crew before or during the trip. Provisional. | `TripCashAdvance`, issued lines only |
  | ACTUAL | What was really spent (settlement), or an entered cost. | `TripSettlementLine`, `TripCostLine` basis ACTUAL |
  | STANDARD | quantity × rate, both stored on the line (e.g. km × running cost per km). | `TripCostLine` basis STANDARD |
  | MISSING | Nothing recorded. Never shown as zero cost. | — |

- **Never blended:** advance vs actual; dispatched vs delivered; an advance
  awaiting approval vs issued cash; fuel-card spend vs cash spend.
- **Demo data** is excluded from every list unless asked for.
- **VAT basis unconfirmed.** Sales value is the approved unit price as
  stored on the order line. SalesFlow does not yet know whether those
  prices include VAT (`SapInvoice.taxTotal` is null on SalesFlow-recorded
  invoices). Until the business confirms it, sales value is labelled
  "VAT basis unconfirmed" and is never called revenue.
- **Data-completeness badge.** Every M17 view and chart carries
  `components/kpi/data-completeness-badge.tsx`, stating how much of what is
  on screen is final (e.g. settled trips) vs provisional vs missing, so a
  partly captured week is never read as a full result.

## 2. Trip (17A)

A trip is one truck run: one vehicle, one driver, one assistant, one or more
dispatches (orders), each at a drop (`TripStop`).

| Status | Entered when |
| --- | --- |
| PLANNED | The first dispatch is attached (dispatch step). Open: more orders and cash can be added. |
| DEPARTED | "Depart trip" (or departing any of its dispatches): every PLANNED dispatch on it departs together. Odometer start required while `trips.requireOdometer` = 1. Refused while any advance awaits approval. |
| COMPLETED | "Record return": every dispatch is DELIVERED or CANCELLED and the odometer end is recorded (not below the start). |
| SETTLED | Settlement saved. Afterwards only correction entries (with a reason) are possible. |
| CANCELLED | From PLANNED only, when no dispatch on it is live and every advance is voided. |

**One open trip per vehicle and driver.** While a PLANNED trip exists for a
vehicle + driver, "New trip" for that pair is refused; "Automatic" joins
it. A truck can still run two trips in a day (the first departs, then a new
one opens) and an overnight Kariba trip simply stays DEPARTED. Enforced under
a row lock on the Vehicle (`SELECT … FOR UPDATE`) because the Prisma schema
cannot express the partial unique index. A vehicle that is on two DEPARTED
trips at once (a return not recorded) is flagged on the trip list and trip
page rather than blocked, so a forgotten return never stops the next day's
dispatch.

**Drop identity (`stopKey`).** `loc:<customerLocationId>` when the order has a
customer location; otherwise `addr:<customerId>:<normalised delivery
address>`; otherwise `cust:<customerId>`. Orders with the same key are one
drop.

**Distance.** `odometerEndKm − odometerStartKm`, basis ACTUAL. Missing when
either reading is missing. Routed and estimated distances arrive with 17B.

## 3. Cash advance (17A)

Recorded on the dispatch form (same step as the crew and vehicle) or later on
the trip page, by a user with trip-cash permission (§7).

- One line per currency and purpose (FUEL, TOLLS, DRIVER_ALLOWANCE,
  ASSISTANT_ALLOWANCE, OTHER), handed to the trip's driver or assistant.
- **State** (derived, `deriveAdvanceState`):

  | State | Rule | Counts as cash out |
  | --- | --- | --- |
  | ISSUED | no approval needed, or its approval request is APPROVED | yes |
  | PENDING_APPROVAL | its approval request is PENDING | no (shown separately) |
  | NOT_ISSUED | its approval request was REJECTED / WITHDRAWN / CANCELLED | no |
  | VOIDED | voided with a reason | no |

- **Approval.** Uses the M8 framework: an active approval policy with action
  "Trip cash advance exceeds limit" (`TRIP_ADVANCE_EXCEEDS_THRESHOLD`,
  module TRIPS) and a threshold **per currency**. The test is the trip's
  running total in that currency (issued + pending + this submission) so an
  advance cannot be split to stay under the line. If several policies
  for the currency are exceeded, the lowest threshold applies. The requester
  can never approve their own request (M8 rule).
  *Change from the 17A report:* the report proposed a SystemSetting key for
  this threshold. It is an approval policy instead because M8 policies are
  already per currency and carry the approver role, effective dates and the
  self-approval rule; a second, parallel threshold would have been a
  duplicate of an existing calculation. No threshold ships pre-set: with no
  policy, no approval is required.
- Lines are never edited: a wrong line is voided (reason recorded) and
  re-entered. Voiding every line of a pending request cancels that request.

## 4. Settlement (17A)

Per currency:

```
advanceIssued   = Σ ISSUED advance lines
cashSpent       = Σ settlement lines paid by CASH
fuelCardSpent   = Σ settlement lines paid by FUEL_CARD   (cost, but not drawn on the advance)
cashReturned    = Σ cash returns
unaccounted     = advanceIssued − cashSpent − cashReturned
  > 0  SHORTFALL  cash not accounted for (owed by the crew)
  < 0  OVERAGE    the crew spent their own money (owed to the crew)
  = 0  BALANCED
```

- Fuel line: when litres and price per litre are both entered, they must
  explain the amount to within 0.01.
- Receipts: a line with no receipt reference and no uploaded receipt is
  flagged "No receipt". With `trips.requireReceipts` = 1 a receipt reference
  is required on every line at settlement.
- **Separation of duties:** the user who issued any of the trip's cash cannot
  settle it. An ADMINISTRATOR may override with a reason of at least 10
  characters; the reason is stored on the settlement and audited
  (`TRIP_SETTLED_WITH_OVERRIDE`). The same rule applies to corrections.
- Corrections after settlement: an adjusting spend line or cash return
  (negative allowed, zero not), with a reason, audited.

### Unsettled advance (the "money out, no accounting" alert)

- A trip in PLANNED / DEPARTED / COMPLETED with at least one ISSUED advance
  line is unsettled. Its age runs from the return, else the departure, else
  the first issue.
- **Overdue** = returned more than `trips.settlementDueHours` hours ago and
  still not settled (default 0: overdue as soon as it is back). A trip still
  on the road is never overdue.
- Shown at the top of `/trips` with totals per currency.

## 5. Trip cost (17A)

Per currency (`computeTripCost`):

- **Trip cash:** ACTUAL (cash spent + fuel-card spend) once SETTLED;
  otherwise the issued ADVANCE, marked provisional; MISSING if neither.
- **Other cost lines** (not paid from the advance): VEHICLE_RUNNING,
  MAINTENANCE_ALLOCATION, LOADING_LABOUR, REFRIGERATION, OTHER — summed
  separately for ACTUAL and STANDARD lines; voided lines excluded.
- **Total** = trip cash + other ACTUAL + STANDARD of that currency, with the
  list of bases it contains. "Provisional" whenever ADVANCE is part of it.
- Shortfall/overage is not cost: it is money owed one way or the other.

## 6. Allocation of a trip's cost to its orders (17A)

Run once per cost currency over the trip's non-cancelled orders
(`allocateTripCost`). The method is stored on the trip and shown next to
every allocated figure.

| Method | Formula | Refused when |
| --- | --- | --- |
| **PER_DROP_THEN_VALUE (default)** | cost ÷ drops to each drop; inside a drop, by sales value | orders inside one drop are priced in different currencies. A drop whose orders have no usable value is split equally inside the drop, and the explanation says so. |
| SALES_VALUE | cost × order value ÷ trip value | any order has no value; mixed currencies; zero total |
| EQUAL_PER_ORDER | cost ÷ orders | never (empty trip only) |
| QUANTITY_SINGLE_UNIT | cost × order quantity ÷ trip quantity | orders are not all in one unit of measure |

By weight and by routed distance are proposed for 17B (they need product net
weight and routed legs).

Rounding: each share is rounded to 4 decimals (half up); the remainder goes
to the last order in a stable order (drop key, then order id), so the shares
always add up to the cost exactly.

**Order sales value on a trip** = Σ over its dispatch lines of
(accepted quantity once a delivery outcome exists, else dispatched quantity) ×
`OrderLine.approvedUnitPrice`. Basis "actual" when every line has an outcome,
else "provisional". Missing when any line has no approved price.

**Delivery-adjusted sales (per order)** = sales value − allocated delivery
cost, only when the order is priced in the cost's currency; otherwise
"mixed currency, not computed".

## 7. Permissions

| Action | Who |
| --- | --- |
| Attach to a trip at dispatch, depart, record return, cancel, change crew | any signed-in user (same as dispatch, M10) |
| Record / void advance lines, settle, corrections, cost lines, allocation method, receipts | SALES_MANAGER, ADMINISTRATOR, or a user an administrator flagged `canManageTripCash` (Administration › Users) |
| Settle a trip you issued cash on | nobody, except an ADMINISTRATOR with an audited reason |
| Approve an advance above a policy limit | the policy's approver role (M8); never the requester |

## 8. Settings (Administration › Configuration › Trips and trip cash)

| Key | Default | Effect |
| --- | --- | --- |
| `trips.requireOdometer` | 1 (on) | Depart and Return need an odometer reading. |
| `trips.requireReceipts` | 0 (off) | When on, settlement needs a receipt reference on every line. When off, missing receipts are flagged. |
| `trips.settlementDueHours` | 0 | Hours after return before an unsettled trip is overdue. |

The advance approval limit is an approval policy (§3), not a setting.

## 9. Audit events added

`TRIP_CREATED`, `TRIP_DISPATCH_ATTACHED`, `TRIP_ADVANCE_RECORDED`,
`TRIP_ADVANCE_VOIDED`, `TRIP_DEPARTED`, `TRIP_RETURNED`, `TRIP_CANCELLED`,
`TRIP_CREW_CHANGED` (plus one `DISPATCH_ASSIGNMENT_CHANGED` per dispatch, so
the order's fulfilment history keeps working), `TRIP_SETTLED`,
`TRIP_SETTLED_WITH_OVERRIDE`, `TRIP_SETTLEMENT_CORRECTED`,
`TRIP_COST_LINE_ADDED`, `TRIP_COST_LINE_VOIDED`,
`TRIP_ALLOCATION_METHOD_CHANGED`, `TRIP_ATTACHMENT_UPLOADED`,
`USER_UPDATE_TRIP_CASH_PERMISSION`, and the existing
`DISPATCH_RECORD_DEPARTED` per dispatch on departure.

## 10. Decisions recorded for later stages

- **Cost-structure chart (17D):** stacked bar by default, with a donut/pie
  option (the Director prefers pies); both read from the same figures and
  carry the completeness badge.
- **Director views and every chart (17C/17D):** data-completeness badge is
  mandatory.
- **Currency:** no FX conversion in 17A. A rate table, if wanted, is a 17B
  decision.
