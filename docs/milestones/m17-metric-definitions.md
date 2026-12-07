# Milestone 17 — Director's Command Centre + Trip Cost & Profitability: metric definitions

Stages covered: **17A** (trips, cash advance and settlement), **17B**
(product cost, maps and routes), **17C** (Director views) and **17D**
(profitability page). Sections 1–10 are 17A; 11–16 were added by 17B–D.
Changes 17B–D made to 17A wording are listed in section 16.

This document is the single place that says what every Milestone 17
figure means, how it is computed, where its data comes from and which
limitation applies -- the same purpose as `m11`–`m15-metric-definitions.md`.

## 1. Rules that hold for every figure

- **USD is the pricing currency** (business decision, 17B). Profitability,
  Director money figures and product cost are reported in USD. A figure in
  another currency is left out and counted ("n orders in other currencies
  excluded"), never converted.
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
  awaiting approval vs issued cash; company-fuel-account spend vs cash spend;
  confirmed lost sales vs awaiting the customer's decision; delivery-adjusted
  sales vs true margin.
- **Demo data** is excluded from every list unless asked for.
- **Prices as entered, no VAT adjustment** (business decision, 17B).
  Sales value = quantity × the approved unit price exactly as stored on the
  order line (the price the user entered or the price list supplied). No
  VAT is added or removed. It is labelled "sales value (prices as entered)".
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
fuelCardSpent   = Σ settlement lines paid on the COMPANY FUEL ACCOUNT (stored as payment
                  method FUEL_CARD, shown as "Company fuel account"): a real ACTUAL
                  trip cost, but not drawn on the cash advance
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

## 11. Product cost (17B)

- `ProductCost`: product, currency (USD), unit cost (4 dp), unit of measure,
  effective-from date, source MANUAL / IMPORT, who entered it and when.
  **Append-only**: a correction is a newer row.
- **Which cost applies:** the row with the latest effective-from on or before
  the sale date (trip departure date); for two rows on the same date the most
  recently entered wins.
- **Cost not loaded** when no row applies, or when the cost's unit differs from
  the unit the line was sold in ("cost is per KG, sold per PNT"). Never zero.
- A manual cost needs the product to have a unit of measure (the cost is tied
  to it). A cost of zero or less is refused.
- **Import** (CSV or the first sheet of an .xlsx): the operator confirms which
  column is item code, cost, and optionally currency, unit, date and note
  (the header-based suggestion is only a starting point). Every row is
  validated first ("Check every row" writes nothing); only fully valid rows
  are imported; every rejected row is listed with its reason and stored on
  `ProductCostImportBatch.rowErrors`. Numeric item codes are zero-padded to
  4 digits as SAP holds them. Duplicate (item, currency, date) rows in one
  file are both rejected. Dates: YYYY-MM-DD or DD/MM/YYYY.

## 12. Maps, routes and fleet rates (17B)

| Distance basis | Meaning |
| --- | --- |
| ACTUAL | Odometer return − departure reading. |
| ROUTED | Road distance from the routing engine (OpenRouteService or Google). |
| ESTIMATED | Straight-line (haversine) × `routing.estimatedRoadFactorPercent` / 100. Duration unknown (never guessed). |

- **Provider:** live routing only when `MAPS_PROVIDER` names a provider, that
  provider's server key is set (`ORS_API_KEY` / `GOOGLE_MAPS_SERVER_KEY`)
  **and** `routing.liveRoutingEnabled` = 1. Otherwise ESTIMATED. A provider
  failure falls back to ESTIMATED and says so. Keys live only in environment
  variables and are used server-side only.
- **RouteCache:** a route for the same coordinate sequence is reused for
  `routing.cacheDays` days.
- **Pins:** `ACTUAL_PIN` = placed or confirmed by a person on the map;
  `GEOCODED` = an address-search hit saved unconfirmed (shown amber, with the
  provider's confidence). Only ACTUAL_PIN stops are routed or optimised; a
  trip with an unpinned stop names the stop and computes nothing.
- **Trip route:** round trip depot → stops in their current order → depot.
  Each stop stores the leg that ends at it, with its basis; the return leg =
  route total − stop legs. Changing the stop order clears the stored route.
- **Cost per leg (trip page):** the trip's USD cost × leg km / route km — a
  distance share, labelled as such.
- **Stop-order suggestion:** nearest neighbour from the depot, then 2-opt,
  deterministic (ties → lower stop number). Both the current and suggested
  order are measured on the ESTIMATED basis and both are shown; the
  difference is that computed difference, not a promised saving. Applied only
  by a person, only before departure.
- **Consolidation suggestion:** orders invoiced and not yet on any dispatch,
  with a confirmed pin, ranked by the extra ESTIMATED km of inserting each
  into the trip at its cheapest point. No "worth it" threshold.
- **Fleet rates:** `VehicleCostRate` (litres per 100 km, running cost per km
  excluding fuel, dated) and `FuelPrice` (USD per litre, dated), append-only.
  "Add standard running cost" = km (actual / routed / estimated, chosen) ×
  running cost per km effective on the departure date → one STANDARD
  `TripCostLine`; refused when the distance or the rate is missing, or a
  standard line already exists.
- **Corridors and depots:** named by management; a trip carries one corridor
  and one depot (default depot otherwise).

## 13. Profit levels (17D)

```
sales value          = Σ (accepted qty if delivered, else dispatched qty) × approved price   [USD]
allocated cost       = the trip's USD cost shared by the trip's allocation method (section 6)
delivery-adjusted    = sales value − allocated cost
product cost         = Σ qty × effective unit cost        (only when EVERY line is costed in its unit)
true margin          = delivery-adjusted − product cost   (null + reason otherwise)
```

- An order with a line without a price has no sales value (not zero) and is
  counted as "missing price". A trip with no USD cost has no
  delivery-adjusted figure (unknown, not free).
- **Lines:** an order's allocated cost is split across its lines by line value.
- **Per trip:** profit per km and cost per km use actual km where recorded,
  else routed/estimated, and say which. Cost per drop = trip cost / drops.
  Advance vs actual = actual trip cash − advance issued (settled trips only).
  Fuel L/100 km = receipt litres / actual km (settled trips whose every fuel
  line has litres) against the vehicle's standard.
- **Waterfall:** sales → − delivery cost → delivery-adjusted → − delivery-
  adjusted of orders without full cost → − product cost → true margin. True
  margin therefore only ever covers fully-costed orders.
- **Minimum-order insight:** average delivery cost per drop = Σ trip cost /
  Σ drops over trips with a cost; orders worth less than that are counted.
  An observation, not a recommended minimum.
- **Leakage, side by side, never summed:** confirmed lost sales, awaiting the
  customer's decision (not lost yet), rejected at delivery (rejected qty ×
  price), credit notes (USD; a credit note with no currency recorded is not
  assumed to be USD), delivery cost.
- **Period:** trips that DEPARTED in the chosen dates (business-local);
  compared with the equal-length period before. Sparklines: last 8 Monday
  weeks. Up to 2,000 trips per period (stated when exceeded).
- **Map:** delivered orders by pinned location; circle size = orders, colour
  = sign of delivery-adjusted margin (red loss / green covered / grey no cost).

## 14. Director views (17C, rebuilt in Milestone 18)

One tab per business day -- Monday to Saturday, Sunday once reached -- and a
**Weekly summary**, for any week (`/reports/director/{mon..sun|week}?week=`).
Days are business-local (Africa/Harare, UTC+2), 00:00 to 24:00 (today: to
now). **A day tab counts only what happened that day**; nothing carries over
from another day. Comparison: the same weekday of the previous week (to the
same time when the day is still running); the week against the previous
week to the same point.

| Figure | Definition (window = the tab's day or week) |
| --- | --- |
| Orders received | `CustomerOrder.receivedAt` in the window |
| Order approval rate | of those orders, the share now APPROVED or further along (incl. dispatched/delivered) |
| Orders awaiting fulfilment | of those orders, the ones APPROVED/PICKING with no dispatch that has left |
| Order pipeline | those orders by the stage they have reached now |
| Picking availability rate | found / requested quantity, picking sessions started in the window |
| Requested vs unavailable | requested and unavailable quantity at picking x order price (USD), by product and, on the weekly summary, by day |
| Delivery acceptance rate | accepted / dispatched quantity, deliveries recorded in the window |
| Money invoiced | SAP invoices dated in the window, USD |
| Delivered (accepted) value | accepted quantity x approved price, deliveries recorded in the window |
| Lost through unavailability | unavailable at picking (value); of unavailable lines raised in the window, confirmed lost and awaiting the customer -- shown separately, never added |
| Invoice claims / exposure | claims dated in the window and the potential credit they raise (USD); today's tab also shows every open claim now |
| Invoice vs trip cost | each invoice dated in the window, the trip that carried its order, the order's share of that trip's cost (trip allocation method) and invoice minus that share; combined totals for invoices that have a trip cost |
| Trip cost | trips that departed in the window (actual once settled, advance before) |

Rates on the weekly summary are recomputed over the whole week, not averaged
across days. "Needs attention" lists only items from the tab's own window;
today's tab adds live items (open CRITICAL/HIGH recommendations, overdue
settlements) marked "(now)". Charts use one fixed colour per meaning (green
money in, red lost/unavailable, dark red confirmed lost, amber awaiting the
customer, purple trip cost, blue requested), each with a legend and exact
tooltips; today's bar is outlined.

**Route planning** (`/trips/planner`): orders invoiced and not yet on any
dispatch, with a confirmed pin, are grouped into runs by direction from the
default depot (sweep), runs balanced by number of drops (vehicle capacity
and product weight are not recorded), each run ordered by nearest neighbour
+ 2-opt; distances ESTIMATED. Suggested number of runs = active vehicles not
already on a planned or departed trip. Planned trips are listed with their
current vs shortest stop order. Nothing is created or moved from the page.

Print: A4 (every row prints, collapsed sections open). Excel: Summary sheet
(headline, needs attention, what changed, notes) plus one sheet per section.

## 15. Permissions, settings and audit (17B–D)

- Routes & costs, every cost/route/pin mutation, the trip route panel,
  Director views and their export, and the profitability page:
  SALES_MANAGER / ADMINISTRATOR, checked server-side on every route
  (`requireManagementReportAccess`), CSRF-checked on every mutation.
- Settings added: `routing.liveRoutingEnabled` (0), `routing.estimatedRoadFactorPercent`
  (100), `routing.cacheDays` (30), `director.weeklySalesTargetUsd` (0),
  `director.weeklyDeliveriesTarget` (0).
- Audit events added: `PRODUCT_COST_ADDED`, `PRODUCT_COST_IMPORTED`,
  `FUEL_PRICE_ADDED`, `VEHICLE_COST_RATE_ADDED`, `DEPOT_CREATED/UPDATED`,
  `CORRIDOR_CREATED/UPDATED`, `CUSTOMER_LOCATION_PINNED`,
  `CUSTOMER_LOCATION_PIN_CLEARED`, `TRIP_ROUTE_COMPUTED`,
  `TRIP_STOPS_REORDERED`, `TRIP_CORRIDOR_SET`,
  `TRIP_STANDARD_RUNNING_COST_ADDED`, and report exports `director-<view>`.

## 16. Changes to 17A wording made in 17B–D

- "VAT basis unconfirmed" removed: prices are used as entered, no VAT
  adjustment (section 1).
- Payment method FUEL_CARD is shown as **"Company fuel account"**: the
  business draws fuel on a company account, not fuel cards. It is counted in
  full as an ACTUAL trip cost; it is not drawn on the cash advance, so it is
  not part of the cash the crew must account for (counting it against the
  advance would show a false overage). The enum value is unchanged (stored
  data, additive migrations only).
- Cost-structure chart: pie (donut) is shown first, stacked bar on a toggle.

