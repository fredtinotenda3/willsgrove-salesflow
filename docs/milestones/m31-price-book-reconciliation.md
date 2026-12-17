# M31 - Dual price-book reconciliation

**Rule.** Two books, two fields, never mixed:

| Source | Lands in | Feeds |
|---|---|---|
| Selling Prices book (`Order Code, Name, Supplier, Nett Cost`) | Selling price list (`PriceListEntry`) | Order line **Unit Price** |
| Buying Costs book (`ItemCode, Description, ..., Avg_Selling_Price, Avg_Cost`) | Buying costs (`ProductCost`) | Order line **Unit Cost** |

The buying book's `Avg_Selling_Price` column is never read. A book loaded into the wrong tab is refused.
There is no fallback in either direction: a product with no verified selling price has none, and the same for cost.

## Matching (lib/pricing/price-book-core.ts)

1. **SAP code** - the buying book's `ItemCode`. A code not in the catalogue is never moved to another item by its description.
2. **Confirmed name** (`PriceSheetAlias`) - re-checked: a confirmed name that contradicts the product (e.g. `TSUNGA BUNCH` -> `Tsunga - Cater Bunch`) is held.
3. **Exact identity** - same product after normalising case, punctuation, word order, plurals, fractions (`1/2`, `½`, `HALF`), weights (`250 G`, `0.25KG`, `250GR`), per-kg wording (`P/KG`, `PER KG`, `/KG`, bare `KG`) and a closed list of evidence-backed abbreviations (`R/G`, `G/S`, `G/D`, `T/R`, `CRISP PINK`, ...; each entry cites where it was seen).
4. **Near identity** - same core product but a detail on one side only (size, pack word, LOCAL/ECON/IMPORTED, 1 KG pack vs per kg). Always a person's decision.
5. **Nothing safe** - unresolved, closest products shown.

Identity is attribute-based: variety, colour, grade, size, count, multipack, fraction, pack type must agree.

**HIGH** = identity and unit compatibility established -> applied. **MEDIUM** -> a person confirms. **LOW** -> unresolved.
A HIGH row is also held when: the catalogue unit contradicts what the price is per (e.g. `Apples Fuji 1.5Kg` with unit KG),
the price is below 0.10, or a selling price is under half / over ten times the verified cost of the same product.
Placeholder prices (0, 0.001, anything below 0.05) are invalid and never saved.

Selling only: catalogue duplicates (two SAP items with the identical description and a fitting unit, e.g. `Apple Fuji Per Kg` 0003 and
`Apples Fuji Kg` 0624) receive the same price, recorded as `equivalentOf`. Buying never: each SAP item has its own cost.

**1 KG pack vs per kg.** The book itself prices them differently (TOMATOES PNT 1KG 0.70 vs TOMATOES P/KG 0.45; BANANAS 1KG 1.001 vs
BANANA P/KG 0.751), so `Apples R/Gala 1Kg` is never given the per-kg price automatically. It is offered for confirmation; an existing
"Same price as" link keeps working.

## Import (Prices -> Import a price book)

- Plan and Save each upload the file; the server reads and reconciles it each time. The browser sends only a person's decisions
  (product, or leave out) - never a price. The saved file must be the one reviewed (SHA-256).
- MEDIUM rows are not pre-accepted (M20 pre-ticked fuzzy suggestions).
- The whole book is saved in **one transaction**: a refused row rolls everything back. Re-importing the same book changes nothing.
- Selling: a new price ends the old one the day before (history kept); a same-day re-import corrects in place (audited). A product with
  a price starting after the chosen date is refused. Followers of a "Same price as" link are priced through their leader.
- Buying: append-only `ProductCost` rows in the product's own unit, one `ProductCostImportBatch` per import. A product with no unit is refused.

## Provenance (migration 20261217090000_m31_price_book_provenance, additive)

`PriceListEntry.source` (`MANUAL | PRICE_BOOK | LINKED | SAP_IMPORT`, null = before M31), `PriceListEntry.provenance`, `ProductCost.provenance`:
file name, SHA-256, sheet, row, source code, source description, source price, imported price, method, confidence, ENGINE/PERSON, actor, time.

## Order form

Unit Price is prefilled from the customer's price list and Unit Cost from Buying costs (unchanged). New: a gross-contribution panel
(selling total, buying total, contribution, %) for users who can see costs - goods only, partial when a line lacks a price or cost.
The line Total preview now rounds half-up like the order pages (it truncated before). Order lines still freeze their price and cost
at creation, so a later book never changes an existing order.

## Command line

`npm run db:reconcile-price-books -- --selling <book> --buying <book> [--catalogue <csv>] [--apply [--confirm]]` writes
`summary.txt`, `*-reconciliation.csv`, `catalogue-coverage.csv`, `proposed-unit-corrections.csv` and `*-decisions-template.csv`.
`db:load-price-sheets` is retired.

Tests: `tests/m31-price-book-reconciliation.test.ts` (pure, includes the real books), `tests/m31-price-book-db.integration.test.ts` (database).
