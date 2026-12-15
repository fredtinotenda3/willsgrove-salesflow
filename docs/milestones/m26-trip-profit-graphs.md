# M26 - trip profit graphs and clickable Director rows

- **Trip page** (`/trips/[id]`): a "Trip profit" section above the trip result: waterfall TSP - TPP - fuel - tolls -
  allowance = net profit, the trip cost pot, the trip result card, the "shared out" rule, and one row per invoice
  (invoice, drop, TSP, TPP, goods margin, trip cost share, net profit, profit bar) with a trip total.
  Figures come from the trip result already computed (`lib/contribution`); nothing is recalculated differently.
  Drawn only when the trip result is COMPLETE (every line priced and costed). Net profit is before overheads.
- **Director's Command Centre:** rows of the invoice, contribution and trips tables open the trip (or the order when
  the invoice is not on a trip). New chart "Where each trip's sales went" (TSP, TPP, trip cost, net profit per trip).
  The "Each invoice against the trip cost" chart is labelled by customer and invoice.
- `DTable.rowHrefs` (screen only; print and Excel are unchanged).
