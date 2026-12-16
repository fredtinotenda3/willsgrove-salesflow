# M30 — Product unit bulk fill via Products CSV import

## Problem
Many products had no `unitOfMeasure`. Prices (Selling / Buying) showed **no unit set**, contribution stayed **partial**, and costs stored under a guessed unit caused **unit mismatch**.

## Change
The SAP product CSV importer now accepts an **optional `UNIT` column**.

| Behaviour | Detail |
|-----------|--------|
| New products | `unitOfMeasure` is set from UNIT when provided |
| Existing products with **empty** unit | UNIT is written |
| Existing products that **already have** a unit | UNIT is **ignored** (never overwritten) |
| Invalid UNIT values | Row still imports; unit left blank; warning raised |
| Files without UNIT | Behave exactly as before |

Allowed codes (examples): `KG`, `EA`, `PNT`, `BOX`, `TRAY`, `BAG`, `BUNCH`, `PKT`, `CTN`.

## Files changed
- `lib/sap-product-csv.ts`
- `lib/product-import.ts`

## After install
1. Copy the two `lib/` files into your project (overwrite).
2. Upload `products_with_units.csv` via **Products → Import** (same flow as SAP product import).
3. Confirm the preview shows updates (units being filled count as changes).
4. Run the import.
5. Open **Prices → Selling prices** and **Buying costs**: "no unit set" should clear for products that received a unit.
6. Re-check a trip contribution: fewer partial / unit-mismatch lines.

## Note on old costs
If a buying cost was previously saved with the **wrong** unit (e.g. EA while the product is now KG), that historical cost row still has its own `unitOfMeasure`. Contribution matches cost unit to line/product unit. For those products, enter a **new** cost in the correct unit (or correct via Prices) so the latest cost aligns.

## Safety
- Additive only (no migration).
- Never overwrites an existing product unit.
- Other columns (code, description, barcode, group) behave as before.
