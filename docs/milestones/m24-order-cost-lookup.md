# M24 - buying cost fetched on every order line

**Problem:** the cost box filled only after a catalogue product was picked, one request per line, and only when the
line already had a unit. Lines typed from a PO (description only), pasted or uploaded lines, and big orders stayed blank.

**Now**
- `POST /api/orders/line-cost` resolves many lines in one request (up to 300): by chosen product, else SAP code
  (exact), else description (exact name, confirmed alias, then a confident match; an ambiguous description matches
  nothing, so no cost is guessed). Same prices-permission guard as before.
- The order form asks for every line automatically (after a short pause), again when a line's product, code or
  description changes, and never replaces a cost someone typed. If the unit is blank it is filled from the cost's unit.
  A line with no product link sends the found cost with the order; the server repeats the lookup as a safety net.
- Lines say why there is no cost ("no product matched", "has no buying cost yet").
- Pack units (EA, PKT, PNT, PAC, POC...) match each other (M23), KG and BOX never match a pack.

**Data:** `scripts/load-sap-costs.ts` loads `business-data/prices/sap-avg-costs.csv` (314 items from SAP, ItemCode +
Avg_Cost; zero/blank costs left out) by exact SAP code. Dry run by default; only products with no cost unless
`--replace-existing`.
