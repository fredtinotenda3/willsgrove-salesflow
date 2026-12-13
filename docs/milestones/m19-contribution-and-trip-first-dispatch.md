# Milestone 19: trip-first dispatch and Contribution per trip

Built on the "Willsgrove Trip Profit Architecture" plan and the Milestone 19 addendum. Where the two differ, the addendum wins.

## 19A. Trip-first dispatch

- **Plan trip** (`/trips/plan`): crew, vehicle and cash are set once; several invoiced orders are ticked (10 per page, ticks persist across pages and searches); one confirm creates the trip with a dispatch for each order and records the cash once for the trip.
- **Add invoice** on a PLANNED trip adds more invoiced orders until departure (`POST /api/trips/[id]/add-orders`).
- **Create trip from this run** on the route planner opens Plan trip with the run's orders ticked (`/trips/plan?orders=id1,id2`). Orders that are not invoiced yet are left out there.
- Only orders in READY_TO_INVOICE with invoiced goods not yet dispatched are listed. Each goes on the trip with everything invoiced and not yet dispatched: `min(picked, invoiced) - dispatched` per line, re-checked under the order row lock. All or nothing: one order that cannot go cancels the whole confirm and says which.
- "Same customer and place = one drop" is the existing drop logic (`stopKeyForOrder`: location id, else customer plus normalised address, else customer). Nothing new was invented.
- Order-by-order dispatch from the order page is unchanged.

## 19B. Contribution

**Names.** *Contribution per trip* and *Contribution per invoice*. Not net profit.

```
Contribution = TSP - TPP - written-off goods - trip cash cost
```

| Term | Definition |
| --- | --- |
| TSP | Sales: accepted quantity once delivered (else dispatched) x the approved order price. |
| TPP | Goods cost: quantity x the latest dated purchase price on or before the trip date (departure date, else today), in the unit the line is sold in. The date of the cost used is shown. |
| Written-off goods | Rejected quantity that staff recorded as thrown away x unit cost. |
| Trip cash cost | The cash advance until the trip is settled (**Provisional**), then the actual spend plus the company fuel account (**Settled**). Shared across the orders by the trip's allocation method: default per drop, then by value; weight or quantity stay available. |

**Decisions from the addendum**

1. VAT: invoice amounts equal order amounts. No VAT adjustment. Any invoice whose total differs from its order is flagged (`checkInvoiceAgainstOrder`, tolerance half a cent per line). An invoice that covers several orders, or an order on several invoices, is not compared to a single order and is counted as such.
2. Partial profit: when some lines have no cost the screen shows *contribution on costed lines*, labelled partial, with the number of lines missing a cost. The complete figure appears only when every line is costed. A trip with no costed line at all shows no figure. Partial amounts are never added into the complete total.
3. Rejected goods: still good = resold or back in stock, no cost impact; not okay = thrown away. Until staff record which, the goods count as back in stock and the result says "disposition not recorded".

**What is deliberately not in the figure.** Trip cost here is trip cash only (advance, then actual). Other recorded cost lines (standard running cost and similar) stay on the trip page under "What this trip cost" and on the profitability page, and are shown as a memo under the contribution. The existing profitability engine and page are unchanged.

**Where it shows.** Trip page (Trip result panel with the per-invoice table), Trips list (Sales, Trip cost, Goods cost, Contribution per trip), Director day and week reports (headline KPI plus the section "Contribution after goods and delivery"), and `/trips/contribution-guide`.

**USD only.** Orders in another currency are counted and left out. Currencies are never added together.

## 19C. Cost truth and rejected goods

- **Cost coverage** tab on Routes and costs: products on trips that left in the last 30/90/180 days, each COSTED / NO_COST / UNIT_DIFFERS with the cost date and age, gaps first, 10 per page. **Download cost template** gives the cost-import file pre-filled with item code and selling unit (Unit Cost empty); its headers are the ones the importer already recognises.
- **Rejected goods disposition**: on the delivery detail in the fulfilment dispatch panel, for any delivery with a rejected quantity. Staff enter how much was thrown away (0 up to the rejected quantity). It is recorded per delivery line with an audit event (`DELIVERY_DISPOSITION_RECORDED`) that keeps the replaced value; re-recording is a correction. The accepted and rejected quantities are never changed.

## Trip defaults and drops (added after the first delivery)

- **Merge or split drops** on Plan trip (section 4): default is "same customer and place = one drop" (the existing `stopKeyForOrder`); each ticked order has a Drop number, and orders with the same number are one drop. The grouping is saved on the trip's stops (`manual:<n>`), so the cost allocation per drop follows it. Changing which orders are ticked resets the drops to the default rule. Orders added later with Add invoice use the default rule.
- **Master data** (Routes and costs > Trip defaults, SALES_MANAGER/ADMINISTRATOR, audited): per delivery place, the distance from the depot (km, one way) and the usual tolls (USD, return trip); per trip, the driver and assistant allowance (USD). Tables `LocationTripDefault` and `TripCashDefault`, migration `20261213100000_m19_trip_defaults` (additive, with non-negative checks).
- **Suggestions** on Plan trip: tolls = sum of the tolls of the distinct places on the trip, with a breakdown; allowances from the defaults. A place with no toll default is listed as missing, never treated as free. "Fill tolls and allowance lines" copies the suggestion into the cash lines; every amount stays editable. Fuel is never suggested (entered per trip). Because tolls are added place by place, two places on the same road are counted twice: check the breakdown.
- Distance is stored and shown for reference. It does not enter the contribution figure, and distance-weighted allocation is not part of Milestone 19.

## Risks (also on `/trips/contribution-guide`)

1. **Cost truth**: fresh produce prices change daily and differ by supplier. The cost date is shown, but no staleness threshold is applied (none was given).
2. **Shrinkage**: spoilage, trimming and over-picking are not captured.
3. **Overheads**: depreciation, insurance, driver pay beyond the allowance and warehouse costs are not counted. This is a contribution, not full profit.
4. **Timing**: trip cost is provisional until settled; customers pay later. Every figure says Provisional or Settled.
5. **Cost sharing**: by value can flatter a cheap, heavy invoice. Default stays per drop, then by value.

## Next phase (not Milestone 19)

Warehouse spoilage and shrinkage tracking; overhead allocation to reach full profit; cash collected against invoiced.

## Data changes

One additive migration, `20261213090000_m19_rejected_goods_disposition`: four nullable columns on `DeliveryLine` (`writtenOffQuantity`, `dispositionRecordedAt`, `dispositionRecordedById`, `dispositionNote`) and a CHECK that a written-off quantity is never negative and always has a recorded time. Existing delivery lines stay valid and read as "disposition not recorded".

## Verification checklist (Windows PowerShell, from the project root)

```powershell
npx prisma migrate deploy
npx prisma generate
npx tsc --noEmit
npm test
npm run build
```

Then, by hand:

1. Trips > Plan trip: tick two invoiced orders for the same customer and place, confirm the summary says 1 drop, add fuel/tolls/allowance, confirm. The trip opens with both orders and one cash advance.
2. On a PLANNED trip use Add invoice; the new order appears under Drops and orders.
3. Trip page: the Trip result says Provisional. Settle the trip; it says Settled and the cash cost changes to the actual spend.
4. Remove a product's cost (or use one with none): the result shows "contribution on costed lines (partial)" with the missing-line count, never a complete figure.
5. Routes and costs > Cost coverage: the gap appears; download the template, fill Unit Cost, import; the trip becomes complete.
6. Record a delivery with a rejected quantity: the result says "disposition not recorded". Record it as thrown away: a write-off line appears and the contribution drops by quantity x cost. Record it as 0: no cost impact.
7. Director day and week: "Contribution after goods and delivery" shows complete trips apart from partial ones.
