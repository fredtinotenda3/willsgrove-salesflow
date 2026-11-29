# Round 5 – order intake, lifecycle and analytics improvements

The base brief was the "improve only, curate charts first" version. Items were only built where the existing system lacked them; most of the requested chart specs were already implemented and were left as they were.

## Order creation
- **Customer search** (`lib/customer-queries.ts`). Searching "bindura" only ever showed 8 results sorted by name, so "TM Supermarkets - Bindura" (result 9) never appeared. The New Order page now asks for 30 results. The search also matches word by word ("tm bindura") across names, SAP/store/branch codes and delivery locations. Results are grouped by chain.
- **"All categories" filter**. 2,648 of 2,652 imported customers have no category, so the category list hid almost everyone. The filter now shows "All categories (total)" and "Uncategorised (n)".
- **Customer missing from the PO**. "Create customer from PO" opens a dialog pre-filled from the Deliver To block (name, address, town, phone) with a SAP code field. Alternatively the operator assigns an existing customer with the search.
- **Learning**. After the order is submitted, the system remembers the choices through `POST /api/orders/parse-po/learn`:
  - It links the Deliver To block (name plus address) to the chosen customer. A bare "Bindura" is never remembered on its own.
  - It links each line's PO wording to the chosen product, for that customer only.
- **Add product without leaving the page**. "+ Not in the catalogue? Add it from SAP" in the product dropdown calls `POST /api/products`. It is limited to SALES_MANAGER and ADMINISTRATOR, needs a unique SAP code, and is audited as `PRODUCT_CREATED_FROM_ORDER`.
- **Unit from the item name**. Units are read from name suffixes: P/KG, PER KG and LSE-KG give KG; PNT, PTN and 250G-PTN give PNT; EACH, BOX, TRAY, PAC and so on map to their own codes. A bare pack size such as "Sugar 2KG" is never read as a unit.
- **Product search dropdown**:
  - It searches again every time the field gets focus, so leaving and returning no longer leaves it dead.
  - It closes when the field loses focus and on Escape.
  - It sits above the table with higher contrast, and the amber PO notes are easier to read.
- **Validation**:
  - The submit bar is sticky and shows the error.
  - A toast also appears, and the page scrolls to the problem line or to the Customer card.
  - The error message names the line number.
- **PO matching**:
  - Candidate retrieval requires every word to match first, so common words no longer crowd out the right item.
  - Selling-unit, pack-size and abbreviation evidence is used ("R/G" matches "R/Gala").
  - An item is only auto-selected when its pack size equals the one the customer wrote.
  - On the sample PO, 22 to 24 of 43 lines now match automatically, up from 12. The remaining lines show the right item as the first suggestion in most cases.

## Order lifecycle
- **Add items after the order exists** (`POST /api/orders/[id]/lines`, `lib/order-amendments.ts`). Lines are appended, priced from the price list in the order's currency, and recorded on the timeline and the audit log. This only works before picking starts. After that, a "Create follow-up order" option appears, using `?repeatFrom=…&followUp=1`, because the pick list, handover and dispatch are built from the existing lines.
- **Dispatch button reappearing**. A cancelled dispatch made "Dispatch" come back after the live dispatch was delivered. Cancelled dispatches are now ignored.
- **Print Warehouse Assembly Form** is hidden once goods have left or the order is complete.
- **Repeat this order** is kept, because it is a new order and not a step that can be "done".
- **Orders list**. Orders are sorted by order date, newest first, under Today / Yesterday / This week / month headers. Badges show Due today, Overdue and Tomorrow. Only this page uses the new sort.
- **SAP Invoice Handover Excel**. The workbook now has:
  - a brand title band and an order summary;
  - a styled table with a frozen header row and filters;
  - highlighted attention rows and per-unit totals (KG is never added to PNT);
  - print setup.
  
  The rows and quantities are unchanged, and so are the CSV and clipboard formats.

## Analytics
- **Removed duplicates** from Lost Sales analytics: the dual-axis "Quantity vs. lost value over time" and "Requested and found quantity vs. sales amount, by product". The single-axis charts with drill-down already cover them.
- **"What to do" lines** (`lib/lost-sales/insights.ts`) are computed from the data. They appear under every remaining chart and under the claims, exposure and rejected-vs-returned charts. They are also collected into a "Management & decisions" panel.
- **"Money we get vs. lost sales"**. On the dashboard it has Daily, Weekly and Monthly options and replaces the duplicated value trend there. On analytics it follows the page's period. Details:
  - invoiced SAP line value, estimated lost and confirmed lost are shown together;
  - there is one chart per currency;
  - lost value is attributed to the currency of the order it was priced from;
  - only management roles see it.

## Not done, on purpose
- No schema changes or migrations.
- The chart specs that were already implemented were left unchanged: shortage rate with 3+ records, composition reconciliation, distribution with n ≥ 30, unit and currency separation, claims by reason, exposure per currency, and rejected vs returned per unit.
- `components/charts/dual-axis-chart.tsx` is now unused and can be deleted.
