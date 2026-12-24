# SalesFlow redesign — Stage 5 verification (M49)

What was checked, what it found, what was fixed, and what only you can run. "Ran" means I executed it in the
sandbox; "read" means I checked the code by reading it.

## 1. Cost visibility (the rule: cost, goods cost, margin and contribution only for users with the prices or management-report permission)

| Where | How it is gated | Result |
|---|---|---|
| Order details, line costs | `canSeeCosts` (price permission) around the cost cells | OK (read; M21 tests) |
| New order, typed and looked-up costs | `canSeeCosts`; the API drops a typed cost from anyone else | OK (read) |
| `/api/orders`, `/api/orders/line-cost`, `/api/orders/[id]/lines/[lineId]/cost`, `/api/orders/buying-cost` | price guard / price permission | OK (read) |
| `/api/orders/[id]` (order JSON) | returns no cost fields | OK (read) |
| Prices, buying tab, `/api/prices/*` | `guardPrices` / `priceMutation` | OK (read) |
| SAP handover with cost | only generated, downloaded or e-mailed with price permission | OK (read) |
| Director page, brief, analysis, Excel export | management roles; cost figures also per `canSeeCosts` | OK (read; M41–M44 DB tests) |
| Profitability, Routes and costs, Management reports and their exports | management roles on the server | OK (read; guard test) |
| Product list, product profile, catalogue health | no cost fields returned | OK (ran: M47 DB test) |
| Global search | identifiers, names and statuses only | OK (ran: M45 DB test) |
| **Trips list** | **was not gated: Sales, Trip cost, Goods cost and Contribution showed for every role** | **Fixed**: computed and shown only with `canSeeCosts` |
| **Trip page** | **was not gated: the profit graphs and the Trip result panel showed for every role** | **Fixed**: shown only with `canSeeCosts`; others see "Trip result not shown" |

`tests/m49-stage5.test.ts` now fails if a page mounts a cost component or loads contribution without a per-user
`canSeeCosts` decision, or if a management-only page stops refusing other roles.

## 2. Empty database

Ran on a database with every migration applied and no data (`tests/m49-empty-database-db.integration.test.ts`):
Director brief for a day, a week and a month, with and without cost permission; the evidence sections; the Orders
list; search. Nothing crashed, no figure was NaN, collected cash and approvals stayed "not tracked / unavailable"
(never 0), contribution was never shown as an actual 0.00, no insight, trend, trip or customer row appeared, and
Needs you was empty.

Partial costs ("40% of costs loaded"): covered by the M41 unit tests (share of fully costed trips, gaps listed as
tasks, hidden without permission). Not re-run against a partially costed database.

## 3. Fresh installation finding: one migration is out of order

`prisma/migrations/20261110140630_add_invoice_reconciliation` alters `SapInvoiceLine`, which is created by the later
`20261110190000_add_invoice_reconciliation`. On an empty database `prisma migrate deploy` stops at the first one.
Your existing databases are not affected (they already have both). Applied migrations are never edited, because
production records their checksums. To set up a **new** database (a test copy, a new branch on Neon):

```
npx prisma migrate resolve --applied 20261110140630_add_invoice_reconciliation
npx prisma migrate deploy
npx prisma db execute --file prisma/migrations/20261110140630_add_invoice_reconciliation/migration.sql --schema prisma/schema.prisma
```

I verified the order itself by applying the SQL files directly (all 43 migrations, 88 tables). I could not run
the Prisma CLI commands above in the sandbox (its schema engine is not available here).

## 4. Error, not-found and loading states

- Added `app/error.tsx` (any page that fails: retry, back to the dashboard, and the error reference only — never the
  message), `app/global-error.tsx` (failure in the root layout) and `app/not-found.tsx` (53 pages call `notFound()`;
  they now get this page with Search and Dashboard links instead of the framework default).
- Loading: the Director evidence streams behind a skeleton (M44). I did not add a root `loading.tsx`: it would wrap
  every page in a new Suspense boundary and change how every page streams; worth doing page by page later.

## 5. Layouts

Screenshots taken in earlier stages: Director at 1440, 1024 and 390 px (M44), sidebar (M45), page header and
breadcrumbs (M46), pricing tabs (M47). The picking screen's 44 px touch targets were checked in the compiled CSS
only (M47). Not screenshot-tested: the Change customer dialog (M48) and the Orders list with the new columns at 390 px.

## 6. What only you can run (checklist)

1. `npm audit` — and follow the Next.js security notice the CLI showed in the sandbox, as a separate upgrade.
2. `npx tsc --noEmit`, `npm run lint`, `npx vitest run` — all clean here (2,174 tests pass; the database tests are skipped without a database).
3. `npm run build` — **not run here** (the sandbox cannot download Google Fonts). Run it locally or let Vercel build.
4. Database tests on a copy, never production:
   `set RUN_DB_INTEGRATION_TESTS=1` then `npx vitest run tests\m48-customer-change-db.integration.test.ts`
   (and the M45/M47 ones).
5. Sign in as a **salesperson without price permission** and open: a trip, the trips list, an order, Prices,
   the Director link (should not show), Profitability (should redirect). No cost, goods cost, margin or
   contribution anywhere.
6. Sign in as a manager and repeat: everything visible, with its basis (Actual, Settled, Provisional, Estimated,
   Pending, Missing, Unavailable).
7. Exports as both users: Director Excel (manager only), Management report exports, SAP handover with and without cost.
8. Signed in, open `/this-page-does-not-exist` — the new not-found page (signed out, you are sent to the login page first; I confirmed that redirect in Next dev).
9. On a phone: Orders, an order, Picking, Trips, the Director brief.
