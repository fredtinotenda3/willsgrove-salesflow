# Milestone 33 — Validation report

## What I could and could not see
- I had the project, both price books and the M31 live reconciliation files. I did **not** have your production database.
- So the actual line values on the four trip-1 orders, and the TRP-20261217 settlement rows, were not visible to me.
- Everything below that names production numbers comes from your description, the files in the project, or a run of the new code on a copy of the lines in a test database. The production correction counts come from **your** run of the audit command (step 4 of the commands).

## TRP-20261217-F2A8583E — trip cost ignored the cash advances
- **What was wrong:** the trip was settled with no spend lines and no cash returned. A settled trip took its cost only from spend lines, so it cost 0. The page said "No trip cost recorded" and contribution was "not computed".
- **What was fixed:** a settled trip with no itemised spend now costs the cash given less cash returned. Here that is **USD 432.00 (Fuel 402.00, Driver allowance 30.00)**, marked **Provisional**. Contribution computes. Adding the real spend under "Correction to a settled trip" makes it **Settled** (actual). New settlements can no longer be saved with nothing recorded against cash given.
- **Evidence:** database test `m33-trip-cost-db` builds this exact case: 402 + 15 + 15 issued, settled with nothing.
  - Trip page cost 432.00, provisional. Trip result tripCost 432.00, basis PROVISIONAL, breakdown Fuel 402 / Driver allowance 30.
  - After a 402.00 correction: 402.00, basis SETTLED.
  - With the fallback switched off, the test fails.
- **Does trip cost now appear?** Yes, as soon as the code is deployed. No data change is needed for this trip.

## TRP-20261215-61DC2789 — prices and costs on the four orders
- **What is wrong (from the files):** `line-unit-mismatches.csv` lists 20 lines on ORD-…491A63ED (PnP Masvingo), 17 on ORD-…F1F88EAC (Chivhu), 5 on ORD-…C9A5C109 (Balmain Spar) and 1 on ORD-…3E1E94C5 (Great Zimbabwe Hotel). On these lines the line's unit differs from the product's unit.
  - M31 held the matching book costs for review because of that unit problem, so the order form had no cost in the line's unit and required a typed Unit Cost.
  - Masvingo's goods cost (1,299.98) is almost exactly its sales (1,301.10). That fits typed costs equal to the price.
  - Code paths were checked: Unit Cost is filled only from Buying costs and Unit Price only from the price list or PO. No code copies one into the other.
- **Selling prices:** TM's PO wording equals the Selling Prices book's names for 28 of the 32 distinct trip-1 items checked, so their prices can be verified with certainty. The 4 Spar/hotel wordings ("Apples Fuji 1.5Kg" and the like) are matched through the product instead.
- **End-to-end run** (test database; the real books; the 20 Masvingo lines with their real wording and units; costs typed equal to price; one price deliberately wrong):
  - **10 of 20 lines corrected:** 9 costs (e.g. APPLE FUJI 1.5KG 2.75 → 2.53, STRAWBERRIES 250G 2.00 → 1.25, PEACHES PNT 500G 2.50 → 0.55) and 1 price (TOMATOES PNT 1KG 0.40 → 0.70).
  - 10 audit events. A second run finds 0 to correct.
  - The run also caught a database check that blocked the new cost source. Nothing was saved; migration `m33_line_cost_from_price_book` fixes it.
- **Left for a person, never written** (from that run):
  - **Size or wording differs:** "Apples G/Del 1.5 Kg" vs "APPLES G/D ECON 1.5KG"; "Baby Corn 100G" vs "BABY CORN PNT"; "Fresh - Chef'S Mix 400G Satchet" vs "CHEFS MIX 400G"; "Fresh - Pea Medley 400G" vs "PEA MEDLEY 400G"; "Cabbage Red Head" vs "RED CABBAGE EACH"; "Stir Fry 400G" vs "STIR FRY MIX 400G"; "Tomatoes 500G" vs "TOMATOES PNT 1KG".
  - **Line unit doesn't fit the book:** MANGETOUT (line unit G), PEARS PACKHAM (line unit KG, product is a box).
  - **No Buying Costs row:** 0141 Garlic Socks, 0748 Kidz Pack, 5363 Mangetout, 0686 Pears Packham.
- **Real loss lines in the books themselves:** LEEKS PNT 300G costs 1.01 against a selling price of 0.94. Also seen in the books: APRICOT PNT 500G costs 2.09 against 0.321, and GOOSEBERRY PNT 125G costs 2.58 against 2.50.

## Checks run (sandbox)
- **tsc:** clean.
- **eslint:** clean on every changed file.
- **Unit suite:** 2,022 passed. 1 failure is not from this change: `admin-nav` fails because `app/settings` exists in the project.
  - New: `m33-line-audit` 17 tests, `m33-trip-cost-and-orders` 24 tests.
  - Updated older test payloads for the newly required order fields: `order-validation`, `m21-order-line-cost`, `line-items-body-limit`.
- **Database suites (embedded Postgres 16):** m33-trip-cost-db 3/3, m32 8/8, m31 9/9, fulfilment 6/6, delivered-orders 5/5, orders 1/1, order-workflow 3/3, prices 2/2.
- **Not run:** `next build` (the earlier sandbox blockers apply). The pages typecheck and lint, but I did not view them in a browser.
