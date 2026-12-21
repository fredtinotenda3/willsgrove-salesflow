# SalesFlow unified redesign — Stage 0 audit

Read from the code in `willsgrove-salesflow-main.zip` (21 Dec 2026). **No code was changed.** I did not read your live database.
The customer-correction investigation is a separate file: `docs/redesign/CUSTOMER-CORRECTION-INVESTIGATION.md`.

## Summary: five findings that change the plan

1. **The order approval step does not exist in the running app.**
   - Nothing sets an order to READY_FOR_APPROVAL or APPROVED, or writes `approvedAt`, `approvedUnitPrice` or order totals (only seed and scripts do).
   - `lib/integrations/sap/order-eligibility.ts` already documents this.
   - Real orders go RECEIVED → PICKING → READY_TO_INVOICE → dispatched → delivered.
   - All three creation paths (manual, PO intake, quotation conversion) go through `createOrderCore` and start at RECEIVED.
   - So any screen that shows "Approved", "awaiting approval" or "time to approve" for orders is showing a step that never happens:
     - the Director ladder, Needs you and Flow I built in M41–M42;
     - the home dashboard's APPROVED count (`lib/reporting/operational-dashboard.ts:91`);
     - the pipeline report's READY_FOR_APPROVAL count and its "progressed" rate, which counts APPROVED (`lib/reporting/sales-pipeline.ts`).
2. **Several Director and report calculations price lines with `approvedUnitPrice` alone.**
   - Because that field is never set, those lines count as "no price" and their values come out as zero.
   - **Delivered value and returned-at-delivery value on the Director page** (`lib/director/day-facts.ts:158`, `lib/director/analysis-queries.ts:114`).
   - **The picking-shortage values in Management reports** (`lib/reporting/management-reports.ts:423, 484`).
   - Everywhere else the code uses `approvedUnitPrice ?? customerUnitPrice`. These four places are the exceptions, and the first two were carried into my own M41–M42 work. **Fix first in Stage 1.**
3. **Only three roles exist: SALESPERSON, SALES_MANAGER and ADMINISTRATOR**, plus the per-user `canManagePrices` flag.
   - Warehouse, dispatch, finance and procurement staff are SALESPERSON accounts.
   - "Design for each role" therefore means designing for jobs inside those three roles; no role or permission changes.
4. **Customer correction on an order is unsafe** (see the investigation).
   - Any signed-in user can change the customer.
   - The delivery location is dropped, but the old branch's address and prices stay.
   - The trail records names only and the reason is optional.
5. **Contrast.** The greys used most for secondary text fail WCAG AA for small text.
   - `#849087` is 3.3:1 and `#89948D` is 3.1:1 on white; `text-gray-400` is 2.5:1.
   - They are used with `text-[10px]` (467 uses) and `text-[11px]` (509 uses).
   - Fixing the tokens fixes most pages at once.

## a. Architecture

| Area | What exists |
|---|---|
| Stack | Next.js 16 App Router with Cache Components (`instant = false` per page), React 19, Prisma 6 on Neon Postgres, Tailwind 4, shadcn/ui kit (`components/ui`), Geist via `next/font`. |
| Size | 117 pages, 271 API routes, 190 test files (unit + opt-in database tests). |
| Navigation | `app/components/sidebar.tsx`: 6 groups, 34 entries. Role filtering is cosmetic; every page also guards on the server. No breadcrumbs: 72 pages hard-code a "Workspace / …" string. Global search exists **only inside Admin** (`app/admin/_components/global-search.tsx`). A lifecycle stepper exists (`app/components/order-lifecycle-stepper.tsx`) on order, fulfilment and delivered pages only. |
| Design tokens | `app/globals.css`: background `#f7f8f6`, primary `#173d2e`, radius 12px. Pages bypass the tokens with hard-coded hex: `#17251E` (533 uses), `#173D2E` (272), plus about 20 more greens and greys. Several near-duplicate brand greens (`#17251E`, `#173D2E`, `#1F7A4D`, `#315C43`, `#28583F`, `#1F5135`). |
| Data layer | `lib/*` engines: director, contribution, profitability, reporting, trips, costs, pricing, picking, fulfilment, invoice-claims, returns-credits, lost-sales. Server components query Prisma directly; client components call `/api/*`. Only 9 files use Suspense; 1 `loading.tsx`, 0 `error.tsx`. |
| Auth and permissions | Session cookie; `proxy.ts` only checks the cookie exists. Pages and APIs call `getCurrentUser` / `requireUserOrResponse(roles?)` / `requireManagementReportAccess` / `requireAdminPage` / `adminRead`. Cost visibility: `hasPricePermission` (managers, admins, or `canManagePrices`). Order details, trips, plan trip, prices and the Director page already gate cost on the server. |
| Calculations | Two separate trip methods: **Contribution** (`lib/contribution`, Director and trip pages) and the **trip-cost report** (`lib/profitability`, `/reports/profitability`). Each has its own wording. A wording guard test forbids "net profit". |
| Exports | 21 export routes (CSV / Excel). The Director Excel and the management pack are manager-only. Admin exports go through `adminRead`. Print pages: quotation, assembly form, management pack, Director brief. **No export route carries buying cost** except manager-only Director and management outputs. |
| Validation | Zod on every mutating API, CSRF origin check, row locks (`FOR UPDATE`) on order edits, compare-and-set on admin status changes. |
| Audit | `AuditEvent` (actor, action, entity, before/after JSON) and `OrderStatusHistory` (timeline). Admin audit log with filters and CSV export at `/admin/audit`. **No before/after diff view** (raw JSON). |

## b. Page by page

Findings come from reading each page's server code and component size, not from using the app against your data.

| Page | Purpose / decision | Problems and risks |
|---|---|---|
| `/` Dashboard | Daily overview; money shown to managers only | 796 lines of mixed KPIs and charts; overlaps the Director page for managers. Salespeople get a reduced view with no clear "my work". |
| `/orders` | Order queue by stage | Its status set includes READY_FOR_APPROVAL and APPROVED, which never occur (`lib/order-stage-where.ts`). I found no age-in-stage, saved views or bulk actions in the orders list code. Title "Order Management". |
| `/orders/new` | Capture an order (title says "Order Received") | 2,481 lines. Price and cost resolution with the M36 buying-cost fix-up. Title does not match the sidebar ("New Order"). |
| `/orders/intake`, review | PO intake from documents and messages | **Developer labels in the UI**: "PO intake (Milestone 2A)", "Review & confirm (Milestone 2B)". Confirming teaches customer and product aliases, so a wrong customer here repeats on the next PO. |
| `/orders/[id]` | Everything about one order | 2,872 lines, the heaviest screen. Stepper present. Edit dialogs: see the investigation. Cost columns correctly gated. Next action not always explicit. |
| `/quotations` | Quote pipeline | Only quotation-converted orders can go to SAP (documented limitation). |
| `/approvals` | Pending approval requests (quotation price exceptions) | Manager-only and real. **Not shown in the Director's Needs you today.** |
| `/fulfilment`, `/fulfilment/[id]` | Picking queue and picking screen | Picking screen is 2,291 lines; touch-target sizes need a tablet pass. Authorising a pick is manager-only. |
| `/deliveries`, `/deliveries/history`, `/delivered-orders` | Dispatch queue, delivery recording, delivered archive | **Two "Delivered Orders" archives** with different scopes and the same title. One must become the archive, the other a filtered view. |
| `/trips`, `/trips/[id]`, `/trips/plan`, `/trips/planner` | Trip lifecycle, cash, contribution, planning | Strong: provisional labels, fix lists, hired truck (M40). The trip page is 1,879 lines. Plan trip uses the delivery address when an order has no location (see the investigation). |
| `/invoice-claims`, `/invoice-reconciliation`, `/returns-credits`, `/lost-sales` | After-sales money | Milestone wording in claim pages ("tracked in Milestone 6B"). The queues work, but exposure versus confirmed is not consistent across pages. |
| `/customers`, `/customers/[id]` | Customer master | Branch = separate customer row; no parent account. The customer page shows "Milestone 12" text. No contribution or reliability view yet. |
| `/products`, `/products/[id]`, `/stock`, `/catalogue/health` | Catalogue | Pages render no data on the server (empty guard) and rely on the cookie gate plus APIs. Check APIs for cost fields during rollout. |
| `/prices`, `/price-lists`, `/price-lists/import`, `/price-lists/customers` | Pricing | **Four sidebar entries for pricing.** The import already plans changed, new and unchanged entries before applying (`lib/price-list-import.ts`). Keep that, and present it as a side-by-side diff. |
| `/routes-costs` | Places, distances, tolls, allowances | Manager-only; works. |
| `/reports`, `/reports/*` | Reports hub, Director, profitability, management, intelligence | Profitability keeps its own method (tabs: overview, trips, routes, products), which is correct. Management picking-shortage values are broken (summary point 2). |
| `/admin/*` | Administration | Parallel admin copies of orders, customers, products, price lists, claims and invoices. Good audit log. A `settings` page left over from the M28 removal makes `tests/admin-nav.test.ts` fail. |

**Across pages**
- Page titles vary in size (`text-2xl` vs `text-lg`).
- Status is often colour only.
- No standard page header (title, purpose, status, primary action).
- Lists differ in table component and density.
- Empty states are honest in reports but inconsistent elsewhere.
- **Operational and financial mistakes this allows:**
  - changing an order's customer without re-pricing or a location (the investigation);
  - reading a Director "Delivered USD 0.00" as real (summary point 2);
  - two delivered archives disagreeing.

## c. Director page

What M41–M42 already built:
- control bar, two-minute brief, money ladder, Needs you, completeness, Money;
- Flow and bottleneck, Supply, Trips and routes, Customers, Insights, Methodology;
- printable brief, development fixture.

Against the new brief:

**Must fix (honesty)**
- **Approved** rung: shows USD 0.00 "Actual". It must say "Unavailable: SalesFlow does not record order approval".
- **Needs you**: "orders awaiting approval" never fires. Pending **approval requests** (`ApprovalRequest`, already loaded by `positions()`) are missing and should replace it.
- **Delivered** rung and **Returned at delivery**: zero because of the `approvedUnitPrice`-only bug. The customer-rejection insight can never fire for the same reason.
- **Flow**: "Approval" and "Waiting to pick" measure `approvedAt`, which is never set. Replace them with "Received → picking started".

**Missing versus the brief**
- Control bar: no Month, no comparison choice, no last-updated time, no completeness meter in the bar.
- Needs you: no overdue deliveries (`requestedDeliveryDate` exists), no repeated-shortage row, no abnormal-trip-cost rule.
- Money: no cost date shown; credit notes and returns are shown separately rather than together.
- Trips: no cost per drop or per km (km exists in economics); no rejection reasons.
- Customers and products: the existing intelligence queries (`/reports/customer-intelligence`, `/reports/product-intelligence`) are not reused.
- Methodology is not collapsible.
- On phones the lower sections do not collapse.
- No Suspense streaming: the whole page waits for the slowest query.

**Click-throughs**
- Needs you links to unfiltered queues: `/invoice-claims`, `/lost-sales` and `/prices?tab=buying` are not filtered to the records meant.
- Brief "Show the lines" jumps to a section rather than opening the records.
- Trip cost detail needs the trip page.
- "Full detail" repeats Trips, Money and Availability under the older layout, so two versions of the same figure compete.

**Figures without a basis label**
- every KPI in Full detail;
- Flow times (Actual, but unlabelled);
- Supply values (should be Estimated when lines are unpriced);
- Customers table values;
- insight impacts.

**Data gaps that limit the page**
- No order approval.
- No collected cash.
- No parent account for branches.
- Assembly-form printing not recorded.
- Requested delivery date often empty (needs checking on your data).
- Little history yet after your data reset, so most insights will stay silent for weeks. That is correct behaviour.

## d. What works and must be preserved

- **Contribution engine and its separation from the profitability method:**
  - trip cash with provisional and settled bases;
  - hired truck (M40);
  - buying-cost resolution and the M34–M36 fixes;
  - price snapshots on lines;
  - USD/ZWG separation everywhere.
- **Order editing rules:** row locks, the edit policy, line numbers never reused, audit plus timeline for every change.
- **Admin:** status changes by compare-and-set; deletion policy; delete and restore scripts (M38–M39); audit log with export.
- **Permissions:** server-side role checks on every page and API; cost gating on the order, trip, plan and Director pages; manager-only Director Excel and management pack.
- **Periods and data:** Harare time and Monday–Sunday weeks (`lib/director/period.ts`); demo-data exclusion; all 21 exports and the print pages.
- **Tests and wording:** the 190 test files; the wording guard tests ("Contribution", never "net profit").

## e. Customer correction

See `docs/redesign/CUSTOMER-CORRECTION-INVESTIGATION.md`, and `docs/redesign/reference-case-export.sql` for the rows to export. All 13 statements ran read-only against my test database with your current schema.

## f. Staged plan and risks

Your delivery protocol, adjusted for what is already built. Each stage returns a zip of changed files, commands, a checklist and an honest run list, then waits for "Stage N done".

| Stage | Scope | Main risks |
|---|---|---|
| **1** | ① Static HTML mock-ups of the Director page and order details at 1440 and 390 px, with labelled placeholder data. **Stop for approval.** ② Honesty fixes from section c, plus the same price fallback in Management reports. ③ Missing primitives: PageHeader, StateBlock, StageTracker (lifecycle without the phantom approval step), ConfirmDialog, audit diff view; extend Figure with a lines drawer and a methodology tooltip. ④ Contrast and colour tokens (one brand green, AA greys, no text below 11px for figures and labels). ⑤ Director: control bar (Day, Week, **Month**, comparison, last updated, completeness meter, Export, Print), Needs you with approval requests and overdue deliveries, Money with cost dates. | Month adds a third period type to `lib/director/period.ts`; Harare-time boundaries need tests. Token changes touch every page, so a screenshot pass is needed. |
| **2** | Rest of the Director page: Flow redefined on recorded steps, Supply repeats by customer and product, Trips (cost per drop and km, rejection reasons, overdue trips), Customers and products reusing the intelligence queries with minimum samples, Insights showing impact with basis and "what to consider", collapsible Methodology, Suspense streaming, phone collapse, a one-page printable brief redesign, and removal of the duplicated Full-detail sections (the Excel export keeps everything). | Removing Full detail must not lose any figure: map each old figure to its new home or keep it in the export. |
| **3** | Shared rollout page by page: Orders and Order details → Fulfilment and dispatch → Plan trip and Trips → Claims → Profitability → Prices and costs → Customers and Products → Administration. Sidebar regrouped (Today, Sell, Fulfil, Deliver, Money, Insights, Admin), breadcrumbs, one Delivered archive, milestone labels removed, global search for orders, customers, products and trips. | Biggest surface. Order details and picking are large client components, so they are refactored behind the same APIs, not rewritten. Global search must respect cost gating and demo exclusion. |
| **4** | Customer-correction workflow, only if you approve and answer the decisions in the investigation. | Touches pricing snapshots and PO-intake aliases. Needs a database test on a copy of the reference case. |
| **5** | Verification: workflows, permissions (a user without cost permission sees no cost anywhere, including exports), the "40% of costs loaded" and empty-database checks, responsive layouts, loading and error states, exports, `next build`. | `next build` cannot fetch Google Fonts in my sandbox, so the production build must be run on your machine or on Vercel. I will say so rather than claim it passed. |

## Decisions I need from you before Stage 1

1. **Order approval.** Should the Director page and stage tracker simply leave the approval step out? Or do you want a real order-approval step built? The second is a workflow change, not a redesign.
2. **Month period.** Calendar month (1st to month end, Harare time)? Compared with the previous month to the same day?
3. **Full detail.** Remove it once every figure has a new home, keeping the Excel export complete? Or keep it collapsed at the bottom?
4. **Delivered archive.** Keep `/delivered-orders` (per order) as the archive and turn `/deliveries/history` into a filter of it?
5. **Navigation.** May I regroup the sidebar and rename entries ("Price Lists Import" becomes a tab of Price lists, and so on)? Every URL stays valid.
6. The customer-correction decisions listed at the end of the investigation.
