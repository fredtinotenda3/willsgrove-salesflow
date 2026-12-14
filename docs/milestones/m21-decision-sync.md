# M21 - Decision Intelligence: faster sync, stale findings close themselves

## Problem
1. Every view of Decision Intelligence ran two database queries per recommendation, one row at a time. With about 2,650 "no purchase history" customer rows that took minutes.
2. A stored recommendation stayed OPEN forever once created. After the test orders and their lost sales were deleted, the Director page still showed "Significant lost demand ... (open now)" because it reads stored rows.

## Change
- `lib/reporting/decision-sync-plan.ts` (pure, tested) decides what to create, update, touch, reopen and close. `lib/reporting/decision-intelligence-queries.ts` applies the plan in bulk: one read of stored rows, one statement per 400 unchanged rows, bulk create with a bulk CREATED event.
- A stored finding that is no longer detected is closed automatically (status RESOLVED, a RESOLVED event, note "Closed automatically: no longer detected on the current data."). This runs only on the full default view (no date, customer, product, salesperson, SAP item, category, search, reason or non-USD currency filter), because a filtered view sees fewer findings and must not close the rest.
- A finding the system closed that is detected again is reopened (REOPENED event). A person's own resolve or dismiss is never changed or reopened.

## To clear the Director page now
Open Reports -> Decision Intelligence with no filters (press Reset) once. The stale findings are closed during that load; refresh the Director page.

## Not verified here
No live database or browser: the plan logic is unit-tested, the bulk statements compile but have not run against Postgres.

## Customers with no purchase history are no longer listed
The "No purchase history on record" observation was produced for every customer that had never been invoiced: 2,650 informational rows for an imported customer master, none of which implied an action. Only customers who bought and then went quiet (last invoice 90+ days before the as-of date) are reported now. The stored rows close automatically on the next full default-view load. The rule function itself is unchanged.
