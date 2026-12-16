# M30 - Prices: both tabs list the same products

**Why.** After the SAP product import (7,500 products updated with their units) the
Selling tab still showed only products that already had a price on the chosen
list (searching "apple" gave two), while the Buying tab listed a different
subset. Both tabs now list the same product catalogue; only the price columns differ.

**Selling tab**
- Default view "All products": every active, real product (search by name or code),
  with its price on the selected list: the one in force, else the next to start,
  else the latest ended. A product with no price shows "No price yet" and an
  "Add price" action that pre-fills the product.
- "Current prices only", "Ended prices" and "Everything" remain as price-entry views
  (unchanged queries), with Change / End / Remove.
- Unit always comes from `Product.unitOfMeasure`.

**Buying tab**
- "All products" (default) lists every active, real product. "Sold before, no cost yet" is unchanged.

**No database change. No change to costs, prices or permissions.** Pure logic is in
`lib/pricing/price-core.ts` (`pickShownEntry`, `sellingStateOf`). Tests: `tests/m30-selling-all-products.test.ts`.

**Data note.** The unit is only as good as the imported file. Review units where the
name and unit disagree (for example "Apples C/Pink 500G" with unit KG, or "... Kg" with unit EA);
fix them with the Set unit action or a corrected re-import.

## M30b - correcting wrong product units

The product import only FILLS empty units; it never overwrites one, so a wrong unit from
the SAP file stays wrong after a re-import. `scripts/correct-product-units.ts` applies
`scripts/data/product-unit-corrections.csv` (317 rows). Rules, in order:
1. The last word of the description is the unit: Net, Poc, Box, Pnt/Pnts/Punnet, Pkt/Packet/Pack/Pac, Tray, Bunch/Bunches, Crate.
2. "N x weight" multi-packs (8 X 1.5Kg) are a BOX.
3. "Kg" or "/kg" or "per kg" in the name with unit EA becomes KG.
4. A single fixed gram/ml weight with unit KG becomes EA.
A product changes only if it still holds the old unit; each change is audited
(PRODUCT_UNIT_CORRECTED); dry run by default. Names that rules do not settle (for example
"Apples Local 1Kg") are left and listed in the review file.
