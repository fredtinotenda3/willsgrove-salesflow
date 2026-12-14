# M21 - Buying cost on order lines

## What changed
- New order: the **Notes** column is gone. **Unit Cost** and **Total Cost** columns follow Unit Price and Total.
- Unit Cost fills itself from **Prices -> Buying costs** when the product has a cost in the same unit as the line (a per-KG cost is never put on an EA line). Where there is none, the box says so and a person types it. Typing over an automatic cost replaces it; clearing the box goes back to the cost on file.
- Total Cost is quantity x unit cost, or type a total and the unit cost is worked out from it (4 decimals).
- Costs are management data: the columns appear only for users with the prices permission (sales manager, administrator, or `canManagePrices`). `GET /api/orders/line-cost` answers only those users, and `POST /api/orders` drops any cost typed by anyone else.

## Stored
`OrderLine.unitCost` and `unitCostSource` (`BUYING_COST` or `ENTERED`), frozen at creation like the selling price. For every way an order is created (form, PO review, quotation conversion) the server fills the cost from Buying costs when the line has none and the unit matches; it never guesses. Migration `20261214120000_m21_order_line_cost` is additive (two nullable columns, two CHECK constraints).

## Reports and the order page
- **Order page:** users with the prices permission see Unit Cost and Total Cost per line (others never receive the data; it is loaded separately from the order and not part of the order API).
- **Profitability and contribution:** a line is costed from Buying costs as before. Only when no Buying cost applies does the cost frozen on the order line fill in (USD orders, the line's own unit). A Buying cost on file always wins, and a unit mismatch is still reported, not papered over.
- **Editing:** changing a line's product or unit looks its cost up again (or clears it). Lines added after the order was received get the cost too.

## Tests
`tests/m21-order-line-cost.test.ts`: arithmetic (no floats), unit matching, validation, and source checks that costs stay private.

## Orders created before M21
Their lines have no frozen cost. Run once, after the Buying costs are loaded:
`npx tsx --conditions=react-server scripts/backfill-order-line-costs.ts` (dry run), then add `--confirm`. Optional `--order <REF>` (repeatable) limits it to named orders. It costs only lines that have none, with the cost in force today, in the order's currency and the line's own unit; everything else is left empty and counted. Safe to run twice. Until it is run, reports still cost delivered lines from Buying costs at the delivery date as before; only the order page's cost columns stay empty.

## Editing a cost on the order page
Unit Cost and Total Cost on an order are editable by users with the prices permission. Type a unit cost, or a total and the unit cost is worked out from the quantity; it saves when you leave the box or press Enter. Clearing the unit cost removes the cost from the line. A typed cost shows a small "typed" mark. `PUT /api/orders/[id]/lines/[lineId]/cost` checks the permission and same-site origin, and every change is audited (`ORDER_LINE_COST_UPDATED`, old and new value). It works at any stage of an order except a cancelled one, because it corrects management data, not what was ordered.

## Unit Cost is required on a new order
For users who see costs, every line needs a unit cost, exactly like Unit Price: filled from Buying costs when the product has one in the line's unit, otherwise typed. The form blocks the submit, and the server refuses the order (`lines.N.unitCost`) if a line has neither a typed cost nor a matching Buying cost. Users without the prices permission are not asked for a cost; the server still fills it when it can. Orders from PO review and quotation conversion are unchanged (cost filled when found, otherwise left empty).

## Unit Cost on the SAP Invoice Handover (M22)
Excel, CSV and clipboard handovers gain a `Unit Cost` column (the order line's frozen buying cost, in the order's currency; empty where a line has none). It is management data, so:
- only a user with the prices permission can ask for it (re-read from the database on the request; others get a 403 if they force it, and are never offered it); the panel checkbox defaults to on for them;
- the generated file is marked (`OrderHandover.includesCost`, migration `20261214130000_m22_handover_includes_cost`, named `...-with-cost.xlsx/.csv`);
- such a file can only be downloaded by a user with the prices permission and is never emailed (the "Email to invoicing" route answers 409): untick the box to generate the version for invoicing;
- without the box, output is byte-for-byte what it was before.
