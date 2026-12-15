# M23 - trip sales, pack units, deliver-all

1. **Sales on trips was always 0.** The trip allocation, trip contribution and profitability queries read only
   `approvedUnitPrice` (set by an approval workflow that does not exist yet). They now use
   `approvedUnitPrice ?? customerUnitPrice`, the same rule as the order total and the invoice.
2. **Pack units match.** A cost saved as EA now applies to PKT, PNT, PAC, POC and the like (`costUnitMatches`).
   KG, G and BOX are never treated as packs, so a per-kg cost is never applied to a pack.
3. **Mark all delivered in full** (trip page, while on the road): `POST /api/trips/[id]/deliver-all` records every
   open dispatch through the normal `recordDelivery()` (same validation, claims, audit and notification), accepted in
   full, nothing rejected. Orders with rejections are still recorded one by one first.

Settlement is not required for figures: before delivery the trip uses the dispatched quantity; the delivery outcome
only makes it final.
