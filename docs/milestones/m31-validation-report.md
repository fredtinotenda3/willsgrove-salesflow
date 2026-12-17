# M31 validation report: dual price-book reconciliation

Date: 2026-12-17. Inputs: `willsgroove_Selling_price_book.xlsx` (sheet RetailManager, 235 data rows),
`Willsgrove_Buying_costs_price_book.xlsx` (sheet Sheet1, 350 data rows), `products_with_units_corrected.csv` (7,533 products,
identical to `business-data/products_with_units_corrected.csv`). Source workbooks were read only, never modified.

## Causes of the existing price-mapping errors (found in the M20-M30 code and data)

1. **The import screen pre-accepted fuzzy matches.** SUGGESTED rows (similarity >= 0.7) started ticked; one click on Save wrote them.
2. **The buying import ignored the SAP code.** The Buying Costs book carries `ItemCode` for every row, but rows were matched by name only.
   The new book could not even be read (`Avg_Cost` was not a recognised price heading).
3. **Costs were copied to look-alike products.** Every product whose description "meant the same" got the cost, although each SAP item
   has its own cost (e.g. 0003 Apple Fuji Per Kg costs 1.40, 0624 Apples Fuji Kg costs 1.44).
4. **Prices travelled from the browser.** The save request carried the price per row; nothing tied a saved price back to the book.
5. **No record of where a price came from.** `PriceListEntry` had no source; manual and imported prices looked the same.
6. **Rows were saved one transaction at a time.** A failure part-way left half a book loaded.
7. **Reviewed name maps contained wrong pairs**, e.g. `willsgrove-selling-map3.csv` maps `TSUNGA BUNCH` (0.451) to 0182
   `Tsunga - Cater Bunch` (buying cost 5.00; other lists 5.00-11.20) and `LETTUCE` (0.75) to `Lettuce Pnt` while the book's own
   `LETTUCE PNT` is 1.15. If those were loaded, those prices are wrong in the database now. Confirmed names are now re-checked on every
   import; these rows come back as "needs a person".
8. **The `--use-sold-products` loader option** accepted a guessed product. The loader is retired.
9. The order form's line Total preview truncated (0.5 x 0.0001 showed 0.0000; the order page shows 0.0001).

## Reconciliation of the supplied books (offline run against the 7,533-product catalogue)

| | Selling book | Buying book |
|---|---:|---:|
| Source records | 235 | 350 |
| Usable price | 219 | 312 |
| **HIGH, applied automatically** | **124 rows -> 145 products** (exact identity) | **288 rows -> 288 products** (SAP code) |
| MEDIUM, a person must confirm | 51 (12 unit contradictions, 1 price below 0.10, 1 selling < half of cost, 1 vaguer duplicate of LETTUCE PNT, 36 near matches) | 21 (20 catalogue unit contradictions, 1 cost below 0.10) |
| LOW, unresolved | 44 | 3 (SAP codes 7358, 7459, 7382 not in the catalogue) |
| Invalid price (0, blank, 0.001-0.021) | 16 | 38 |
| Duplicates / conflicts | 0 / 0 | 0 / 0 |
| Every row has exactly one outcome | yes | yes |

Catalogue coverage (HIGH prices only): **106** products have both a verified selling price and a verified buying cost; 39 selling only;
182 buying only. Of 947 fresh-produce catalogue products, 841 still lack one or both prices. **Reconciliation is NOT complete:**
119 rows need a person. Nothing uncertain was priced.

Review flags (not blocking): 7 selling prices are below their verified cost (e.g. GRAPES BLACK 500G 2.95 vs cost 3.25,
NECTARINES PNT 500G 2.00 vs 2.84). Held: APRICOT PNT 500G sells at 0.321 against a cost of 2.09.

20 catalogue products have a unit the books contradict (e.g. `Apples Fuji 1.5Kg`, unit KG, priced per 1.5 kg pack; `Cabbage Head`,
unit KG, priced per head). `proposed-unit-corrections.csv` lists them in the `correct-product-units.ts` format for review.

The directive's examples: `APPLES R/G P/KG` = `Apple Royal Gala Per Kg` (HIGH); `1/2 CABBAGE` = `Cabbage - Half` (same product,
held because its catalogue unit is KG); `Baby Corn 250 G` = `Baby Corn 250G` (HIGH); `Apples R/Gala 1Kg` vs `APPLES R/G P/KG` and
`Tomatoes 1Kg` vs `Tomatoes P/KG` are offered for confirmation, never applied: the book prices 1 kg packs and loose per-kg differently
(TOMATOES PNT 1KG 0.70 vs TOMATOES P/KG 0.45).

## Tests executed (actual results)

| Suite | Where | Result |
|---|---|---|
| `tests/m31-price-book-reconciliation.test.ts` (48 tests: price parsing, book detection, duplicates, recognition, identity, units, SAP code, aliases, source separation, financial maths, both real books) | sandbox | 48 passed |
| Mutation check (disabled the multipack rule) | sandbox | the suite failed as expected, then passed when restored |
| Full unit suite (`vitest run`, excluding DB integration) | sandbox | 1,949 passed, 22 skipped, 1 failed: `admin-nav` expects `app/settings` to be gone; it is in the supplied project (fails identically before this change) |
| `tests/m31-price-book-db.integration.test.ts` (7 tests: wrong-book refusal, provenance, equivalents, idempotent re-import, person decisions, Avg_Selling_Price never used, no cost copied to look-alikes, rollback of a refused row and of a part-written selling book, orders keep their price and cost after a new book) | embedded PostgreSQL with all 39 migrations | 7 passed |
| Existing DB suites `prices-db`, `price-list-customer-pricing-db`, `standalone-pricing-lostsales-db`, `orders-db`, `order-workflow-db` | same | 21 passed |
| End-to-end: real books applied to the real 7,533-product catalogue, twice | same | pass 1: 288 costs + 145 prices created; pass 2: all unchanged (idempotent); about 1.1 s per book locally |
| `tsc --noEmit` | sandbox | 0 errors |
| `next build` | sandbox (Google Fonts stubbed: no internet) | compiled, TypeScript passed, 228 pages generated; exited non-zero only at Next.js's own security-advisory gate for 16.4.4 |

Sandbox limits: the Prisma engine binary could not be downloaded, so DB tests ran through `@prisma/adapter-pg` against an embedded
PostgreSQL. Nothing was run against your Neon database.

## Outstanding

- 119 book rows need a person (Prices -> Import a price book, or the decisions templates).
- 20 catalogue units to correct, then re-run the import.
- Check the WILLSGROVE-USD prices of 0182 Tsunga - Cater Bunch, 0193 Lettuce Pnt and the other pairs in section 1, item 7.
- `prisma/migrations/20261110140630_add_invoice_reconciliation` alters `SapInvoiceLine` before `20261110190000` creates it, so
  `migrate deploy` on an empty database fails there (your live database is past it).
- `.env.example` in the supplied project contains real credentials (Neon password, AUTH_SECRET, R2 keys, admin password). Rotate them.
- `scripts/invoice-costs.ts` still uses the M20 matcher (review output only, writes nothing).

## M31b fix (after the first live run, 2026-12-17)

**Symptom.** `--apply --confirm` on the live database: `Transaction not found ... productCost.create()`; BUYING rolled back, nothing saved.

**Cause.** The save made several database round trips per row (about 900 for the buying book). Between Harare and Neon (us-east-2)
that exceeded the 55-second transaction limit, so Prisma expired the transaction. The rollback itself worked as designed.
Reproduced in the sandbox with a proxy adding 300 ms of round-trip latency: the first M31 version expired at 55.7 s on both books, and the
database held 0 costs, 0 batches and 0 prices afterwards.

**Fix.** Each book is now written in a fixed handful of queries (one read, one `updateMany`, one `createManyAndReturn`, one audit
`createMany`); "Same price as" links are re-synced in two queries; the command line allows 300 s. The same 300 ms-latency test:
buying 288 costs in 4.1 s, selling 145 prices in 5.2 s; re-run: all unchanged.

**Second finding from the live report** (`confirmed alias 153, exact identity 0`). The 227 remembered names were saved by the M20 import
for every row it applied, including pre-ticked fuzzy suggestions, so they are not proof of review. Migration
`20261217120000_m31b_alias_confirmed` adds `PriceSheetAlias.confirmedAt`; only names a person confirms in the M31 import get it.
Older names now only propose a product (MEDIUM); a row is still applied automatically when its own description matches exactly.
Expect fewer automatic selling rows and more rows to confirm on the next live report: that is the correction.

Tests after the fix: unit suite 1,952 passed (only the old `admin-nav` failure); M31 database suite 8/8 (new: an old name never writes
a price); `prices-db`, `price-list-customer-pricing-db`, `standalone-pricing-lostsales-db`, `orders-db`, `order-workflow-db` 21/21; `tsc` clean.
