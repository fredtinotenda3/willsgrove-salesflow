# M34: product end unit and exact buying cost

## Rules
1. **A product's unit is the last unit word of its description.**
   - "Apple Top Red Per Kg" is KG. "Apples Fuji Mk4 18Kg Box" is BOX. "Grapes R/Seedless 500G Pnt" is PNT.
   - A pack written as `N X weight` ("Apples G/Smith 8 X 1.5Kg Econo") is BOX.
   - A size or count at the end with no unit word is EA, unless a case word (BOX, TRAY, NET, POC) comes just before it ("Pears Forelle J/Pack Box 9Kg" is BOX).
   - Trailing marks such as Econo, Large, Mk4, J/P are skipped.
   - Code: `lib/products/end-unit.ts`.
2. **The buying cost is exactly the `Avg_Cost` of the product's row in the Buying Costs book, per the product's unit.**
   - No rounding, no conversion, and never taken from the selling book.
3. **A line keeps its quantity, unit and selling price.**
   - The cost is written only when the product's unit is the same kind as the line's unit.
   - If the product's unit is a different kind (a per-kg PO line linked to an 18 kg box product), the line is moved to the product that is the PO item:
     - **Automatically,** when exactly one catalogue product matches. It must match the PO wording (only grade or origin may differ) and be sold the way the PO line is.
     - **By a person,** with `--relink ORD-…:LINE=CODE`, when several match. For example APPLES T/R P/KG matches both 0007 (1.50) and 0667 (1.72). The decision is refused if the product doesn't exist, has no buying row, or isn't sold like the PO line.
4. **Selling prices that differ from the book only by rounding (below 0.005) count as OK.**
   - The TM book uses 3 decimals. Costs stay exact.

## Tools
- `npm run db:fix-product-units` corrects catalogue units to the end unit.
  - Dry run by default; `--confirm` to save.
  - Only changes that affect costing are made.
  - Writes a CSV of every change and records one audit event per product.
- `npm run db:audit-line-prices` re-links lines when needed. New options: `--relink`, plus the CSV columns RELINK_TO, RELINK_UNIT, RELINK_WHY and CHOICES.
  - Each re-link is written with a before/after audit event.
  - The re-link is re-checked under the row lock.

## Verified (sandbox, real catalogue of 7,534 products and the real 191 lines)
- Unit fix: 132 products corrected.
- Buying re-import after the unit fix: HIGH matches went from 288 to 308, and MEDIUM unit problems from 20 to 0.
- Line audit with the two apple decisions: 29 costs corrected, including 4 re-links:
  - APPLES G/S P/KG → 0643, cost 1.38/KG
  - APPLES T/R P/KG → 0007, cost 1.50/KG
  - PEARS PACKHAM ECON 1.5KG → 0690, cost 2.15/PKT
  - TOMATOES PNT 1KG → 0123, cost 0.35/PNT
- A second run found 0 lines to correct.
- Left for a person: 9 lines where the PO item and the product differ in size or count. Also 40 lines whose code has no row in the Buying Costs book.
- Checks:
  - tsc and eslint clean.
  - Unit suite 2,072 passed. 1 failure (admin-nav) was already failing before M34.
  - DB suites m31, m32, m33, prices and orders all passed.
