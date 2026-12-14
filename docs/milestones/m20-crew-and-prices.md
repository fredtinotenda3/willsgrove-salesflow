# Milestone 20: two assistants per trip, the Prices workspace, price-sheet loading

## What changed

### 1. A trip carries one driver and one or two assistants
- `Trip.secondAssistantId` and `DispatchRecord.secondAssistantId` (optional). The first assistant stays required, so every existing trip is valid without a backfill. A CHECK constraint refuses the same person in both assistant slots.
- Plan trip, the trip page (Change crew), the order-page Dispatch panel and the crew history show both assistants.
- Trip cash can be handed to the driver or either assistant. "Fill tolls and allowance lines" creates one assistant-allowance line per assistant (default allowance is per assistant).
- Order and delivery lists show assistants as "A & B".

### 2. Prices workspace (`/prices`)
- Everyone signed in can look prices up. Changing prices needs the **prices permission**: sales managers and administrators always have it; an administrator can grant it to a named user (procurement desk) from Admin -> Users -> "Prices: not allowed". Checked on the server on every request; granting/revoking is audited (`USER_UPDATE_PRICES_PERMISSION`).
- **Selling prices** (price list entries): add, change, end, remove.
  - "The price changed": the old price ends the day before and stays on record; the new one starts on the chosen date.
  - "Typing mistake": replace in place (audited with before and after).
  - End: sets the last day. Remove: only for a mistaken entry, needs a reason.
  - A product cannot have two open prices on one list.
  - Orders copy the price onto the order line, so no change here touches an existing order.
- **Buying costs** (visible only to price editors): add a cost, see history. Append-only: a new cost is a newer dated row. A product with no selling unit cannot take a cost (the unit comes from the item-master-extension import).
- **Import a price sheet** (.csv or .xlsx): reads the headings, matches each row to a product, shows the plan, and saves only the rows a person confirmed. Zero/placeholder and missing prices are left out and listed with the sheet's own row numbers. Confirmed names are remembered (`PriceSheetAlias`) so the next sheet matches itself.
- All tables show 10 rows with pagination. USD only; no VAT adjustment; prices are used as entered.

### 3. Security change to an existing route
`PATCH /api/price-lists/entries/[id]` previously let any signed-in user change a price. It now needs the prices permission (this is the same permission the new screen uses). Salespeople who used the inline edit on `/price-lists/[id]` will get a refusal unless granted the permission.

### 4. Scripts (dry run by default; `--confirm` to save)
- `npm run db:setup-crew` adds the drivers Anelka, Spencer, Patson and assistants Sewell, Trevor, Eria, Wilbur, Ozwell (first names only). Safe to re-run.
- `npm run db:load-price-sheets -- --selling <file> --buying <file>` loads only rows whose product is certain (identical name or confirmed alias) and writes review files to `business-data/prices/`.

## Matching rules (nothing is guessed)
| Status | Rule | Saved |
|---|---|---|
| Matched | Confirmed alias, or an identical normalised name belonging to exactly one product | Yes |
| Suggested | One clearly closest product (similarity >= 0.8, same pack size) | Only after a person accepts it |
| Needs a choice | Several equal, weak, or none | Only after a person picks a product |

## Go-live steps (PowerShell, from the project root)
```powershell
npx prisma migrate deploy
npx prisma generate
npm run db:setup-crew
npm run db:setup-crew -- --confirm
npm run db:load-price-sheets -- --selling "C:\path\TM-OK-BHOLA-PRICES.xlsx" --buying "C:\path\PURCHASING_PRICES.xlsx"
npm run db:load-price-sheets -- --selling "C:\path\TM-OK-BHOLA-PRICES.xlsx" --buying "C:\path\PURCHASING_PRICES.xlsx" --confirm
```
Then open **Prices -> Import a price sheet** and finish the suggested and unmatched rows ("Accept every suggestion" accepts the closest product for all suggested rows after you have looked at them). Assign TM, OK and Bhola customers to the new price list on **Customer Pricing**.

## Known limits
- Retail codes in the TM/OK/Bhola sheet do not match SAP item codes; matching is by name. Only a small share of names match exactly, the rest need a person.
- A buying cost for a product with no selling unit is saved with a unit read from the name ("P/KG" -> KG, "PNT" -> PNT, "250G"/"6S"/"each" -> EA) or EA (each) when the name does not say. Costs apply only to lines sold in the same unit, so a wrong unit can never mis-cost an order; add a newer cost once the unit is known. In the import wizard, suggested rows start accepted.
- The TM/OK/Bhola sheet is treated as the **selling** price list for those chains (its "Nett Cost" column is the price those chains pay). Confirm this before loading.
- Not run in the build environment: `next build`, a live database, the DB integration tests (`tests/prices-db.integration.test.ts`), browser testing of the new screens.

## Matching rules (M20H)

A sheet name is matched to a product in this order: a name a person confirmed before (alias), the identical name of exactly one product, then the closest similar product.

- Abbreviations are read on both sides: G/S = Granny Smith, G/D = Golden Delicious, T/RED = Top Red, R/G = Royal Gala, C/PINK = Crisp Pink, PTN / PNP = punnet, plus common misspellings (BROCCOLLI, FORRELLE, SPINCH, BLUE BERRIES).
- A close product (score 0.7 or more) is pre-selected only when it is safe: the same kind of unit (a per-kg sheet name never picks an "each" product), no more than two extra words, a very short name never picks a longer one, and a case ("10 X 500G") is never picked for a single pack.
- When duplicate products fit equally well, the one with the same unit wording, then the plainer name, is pre-selected and the row says so.
- Everything else stays "Needs you". Nothing is saved without the person pressing Save, and a wrong pick can be changed in the wizard or corrected later with a newer cost or price.
- Measured on the 7,533 named SAP products: purchasing sheet 177 rows -> 19 matched, 86 suggested, 72 need a choice; selling sheet 221 rows -> 22 matched, 87 suggested, 112 need a choice. About 50 rows are not in the SAP list at all (asparagus, cherries, blueberries, baby gems, Farmers Selection and similar), so they need a product created or a manual pick.


## Buying costs from import invoices (scripts/invoice-costs.ts)
Import invoices (HARARE INVOICE L117/L119/L122) price a carton; products are priced per KG or each. `prepare` reads the invoices and writes `business-data/prices/invoice-costs-review.csv` (one row per product family, newest invoice, carton cost weighted by cartons; COSTING++ by default, `--basis retail` for the RETAIL column). A per-unit cost is filled only when the invoice name states the pack (`10*1KG`, `DATES 10KG`, `*6`); coded cartons (T12D, M18T, J09T) have no stated weight and stay blank. `load` saves only rows a person marked Y, refuses a unit that differs from the product's own unit, and by default adds a cost only for products that have none.
