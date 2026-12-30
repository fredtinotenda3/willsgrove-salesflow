import { Trail } from "@/components/system/trail";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getCostCoverage, listCorridors, listDepots, listFuelPrices, listLocationsForPinning, listProductsWithCost, listRecentCostImports, listVehicleOptions, listVehicleRates, type CostFilter, type PinFilter } from "@/lib/costs/queries";
import { getRoutingStatus } from "@/lib/maps/provider";
import { COVERAGE_WINDOWS, loadSoldCoverage, parseWindow } from "@/lib/costs/coverage-queries";
import { PaginationLinks } from "@/app/components/pagination";
import { DataCompletenessBadge } from "@/components/kpi/data-completeness-badge";
import Sidebar from "../components/sidebar";
import { AddFuelPrice, AddProductCost, AddVehicleRate } from "./_components/cost-forms";
import { CostImport } from "./_components/cost-import";
import { AllowanceDefaults, LocationDefaultsTable } from "./_components/trip-defaults";
import { listLocationDefaults, loadPlanDefaults, DEFAULTS_PAGE_SIZE } from "@/lib/trips/defaults";
import { LocationPins } from "./_components/location-pins";
import { NewRateForm, RatesTable, RoutesPanel } from "./_components/trip-cash-rates";
import { listRates, listRoutes, RATES_PAGE_SIZE } from "@/lib/trips/rates";
import { rateDateFor, type RateStatus } from "@/lib/trips/rates-core";
import { CorridorEditor, DepotEditor } from "./_components/network-forms";

/**
 * Milestone 17B -- Routes & costs: the reference data profitability rests on.
 * Management-only (SALES_MANAGER/ADMINISTRATOR); every API it calls re-checks
 * the role server-side. Every list shows at most 10 rows.
 */
export const instant = false;

const TABS = [
  { id: "products", label: "Product costs" },
  { id: "coverage", label: "Cost coverage" },
  { id: "import", label: "Import costs" },
  { id: "fuel", label: "Fuel prices" },
  { id: "vehicles", label: "Vehicle rates" },
  { id: "triprates", label: "Trip cash rates" },
  { id: "tripdefaults", label: "Trip defaults" },
  { id: "locations", label: "Customer locations" },
  { id: "network", label: "Depots & corridors" },
] as const;
type Tab = (typeof TABS)[number]["id"];

type SP = { tab?: string; page?: string; q?: string; filter?: string; days?: string };

const box = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";

export default async function RoutesCostsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/");
  const sp = await searchParams;
  const tab: Tab = TABS.some((t) => t.id === sp.tab) ? (sp.tab as Tab) : "products";
  const requested = Number(sp.page);
  const page = Number.isInteger(requested) && requested > 0 ? requested : 1;
  const q = (sp.q ?? "").trim().slice(0, 100);
  const href = (extra: Record<string, string>) => `/routes-costs?${new URLSearchParams({ tab, ...(q ? { q } : {}), ...(sp.filter ? { filter: sp.filter } : {}), ...extra }).toString()}`;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Routes and costs"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Routes &amp; costs</h2>
          </div>
        </header>
        <div className="space-y-6 p-8">
          <section>
            <h1 className="text-2xl font-bold tracking-tight text-[#17251E]">Routes &amp; costs</h1>
            <p className="mt-1 max-w-3xl text-sm text-gray-500">
              The reference data behind trip cost and profitability: what each product costs, fuel prices, each vehicle&apos;s standard running figures,
              where customers really are, and the depots and corridors trips run on. All money is in USD. History is never edited: a correction is a newer entry.
            </p>
          </section>
          <nav className="flex gap-5 overflow-x-auto border-b border-gray-200" aria-label="Routes and costs sections">
            {TABS.map((t) => (
              <Link key={t.id} href={`/routes-costs?tab=${t.id}`} aria-current={tab === t.id ? "page" : undefined} className={`shrink-0 border-b-2 py-3 text-sm font-medium ${tab === t.id ? "border-[#28583F] text-[#28583F]" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
                {t.label}
              </Link>
            ))}
          </nav>
          {tab === "products" ? <ProductsTab page={page} q={q} filter={(["all", "missing", "loaded"].includes(sp.filter ?? "") ? sp.filter : "all") as CostFilter} href={href} /> : null}
          {tab === "coverage" ? <CoverageTab page={page} days={sp.days} href={href} /> : null}
          {tab === "triprates" ? <TripRatesTab page={page} filter={sp.filter} href={href} isAdmin={user.role === "ADMINISTRATOR"} /> : null}
          {tab === "tripdefaults" ? <TripDefaultsTab page={page} q={q} href={href} /> : null}
          {tab === "import" ? <ImportTab /> : null}
          {tab === "fuel" ? <FuelTab page={page} href={href} /> : null}
          {tab === "vehicles" ? <VehiclesTab page={page} href={href} /> : null}
          {tab === "locations" ? <LocationsTab page={page} q={q} filter={(["all", "unpinned", "geocoded", "pinned"].includes(sp.filter ?? "") ? sp.filter : "all") as PinFilter} href={href} /> : null}
          {tab === "network" ? <NetworkTab /> : null}
        </div>
      </main>
    </div>
  );
}

function SearchForm({ tab, q, filter, filters }: { tab: string; q: string; filter: string; filters: { value: string; label: string }[] }) {
  return (
    <form className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-6 py-3" action="/routes-costs">
      <input type="hidden" name="tab" value={tab} />
      <input name="q" defaultValue={q} aria-label="Search" placeholder="Search" className="h-9 w-64 rounded-md border border-gray-200 px-3 text-sm" />
      <select name="filter" defaultValue={filter} aria-label="Show" className="h-9 rounded-md border border-gray-200 bg-white px-2 text-sm">
        {filters.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
      </select>
      <button type="submit" className="h-9 rounded-md bg-[#17251E] px-3 text-sm font-semibold text-white">Show</button>
    </form>
  );
}

async function ProductsTab({ page, q, filter, href }: { page: number; q: string; filter: CostFilter; href: (e: Record<string, string>) => string }) {
  const [{ rows, pagination }, coverage] = await Promise.all([listProductsWithCost({ page, search: q, filter, includeDemo: false }), getCostCoverage(false)]);
  return (
    <section className={box}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div>
          <h3 className="text-sm font-bold text-[#17251E]">Unit cost per product (USD, in the product&apos;s selling unit)</h3>
          <p className="mt-1 max-w-2xl text-xs text-gray-500">A product without a cost shows &quot;cost not loaded&quot;, never zero, and true margin is not computed for it. The cost used for a sale is the latest one effective on the sale date.</p>
        </div>
        <DataCompletenessBadge subject="active products" total={coverage.active} parts={[{ label: "with a USD cost today", count: coverage.loaded, tone: "good" }, { label: "cost not loaded", count: coverage.missing, tone: "missing" }]} />
      </div>
      <SearchForm tab="products" q={q} filter={filter} filters={[{ value: "all", label: "All products" }, { value: "missing", label: "Cost not loaded" }, { value: "loaded", label: "Cost loaded" }]} />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
            <tr><th className="px-6 py-2.5">Product</th><th className="px-3 py-2.5">Unit</th><th className="px-3 py-2.5">Current USD cost</th><th className="px-3 py-2.5">Recent history</th><th className="px-6 py-2.5">Add</th></tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.length === 0 ? <tr><td colSpan={5} className="px-6 py-6 text-center text-gray-500">No products match.</td></tr> : null}
            {rows.map((r) => (
              <tr key={r.id} className="align-top">
                <td className="px-6 py-3"><p className="font-semibold text-[#17251E]">{r.itemName}</p><p className="text-gray-500">{r.sapItemCode}</p></td>
                <td className="px-3 py-3">{r.unitOfMeasure ?? <span className="text-amber-700">none</span>}</td>
                <td className="px-3 py-3 tabular-nums">
                  {r.currentUsd ? <><span className="font-semibold">USD {r.currentUsd.unitCost}</span><br /><span className="text-gray-500">from {r.currentUsd.effectiveFrom} · {r.currentUsd.source === "IMPORT" ? "import" : "manual"} · {r.currentUsd.enteredBy}</span></> : <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold text-gray-500">Cost not loaded</span>}
                  {r.nextUsd ? <p className="text-gray-500">Next: USD {r.nextUsd.unitCost} from {r.nextUsd.effectiveFrom}</p> : null}
                  {r.otherCurrencies.length > 0 ? <p className="text-gray-500">Also in {r.otherCurrencies.join(", ")} (not used for USD margin)</p> : null}
                </td>
                <td className="px-3 py-3 text-gray-500">{r.history.length === 0 ? "—" : r.history.slice(0, 3).map((h) => <p key={h.id} className="tabular-nums">{h.effectiveFrom}: {h.currency} {h.unitCost}{h.note ? ` (${h.note})` : ""}</p>)}</td>
                <td className="px-6 py-3"><AddProductCost productId={r.id} unit={r.unitOfMeasure} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PaginationLinks info={pagination} hrefFor={(p) => href({ page: String(p) })} noun="products" />
    </section>
  );
}

const COVERAGE_PAGE = 10;
const COVERAGE_LABEL: Record<string, string> = { COSTED: "Cost loaded", NO_COST: "No cost", UNIT_DIFFERS: "Cost in another unit" };

async function CoverageTab({ page, days, href }: { page: number; days: string | undefined; href: (e: Record<string, string>) => string }) {
  const window = parseWindow(days);
  const { coverage, since, asOf } = await loadSoldCoverage(window, false);
  const totalPages = Math.max(1, Math.ceil(coverage.rows.length / COVERAGE_PAGE));
  const current = Math.min(page, totalPages);
  const rows = coverage.rows.slice((current - 1) * COVERAGE_PAGE, current * COVERAGE_PAGE);
  const gaps = coverage.noCost + coverage.unitDiffers;
  return (
    <section className={box}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div>
          <h3 className="text-sm font-bold text-[#17251E]">Cost coverage of what was sold</h3>
          <p className="mt-1 max-w-3xl text-xs text-gray-500">Products on trips that left between {since} and {asOf}. A product with no USD cost, or a cost in a different unit from the one it is sold in, leaves the contribution of every trip carrying it partial. Fix the gaps below; the template is pre-filled with each item code and selling unit.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {COVERAGE_WINDOWS.map((d) => (
            <Link key={d} href={href({ days: String(d), page: "1" })} className={`rounded-full border px-3 py-1 ${d === window ? "border-[#28583F] bg-[#E8F3EC] font-semibold text-[#28583F]" : "border-gray-200 text-gray-500"}`}>{d} days</Link>
          ))}
          {gaps > 0 && <a href={`/api/costs/coverage-template?days=${window}`} className="rounded-md bg-[#173D2E] px-3 py-1.5 font-semibold text-white hover:bg-[#122E23]">Download cost template ({gaps})</a>}
        </div>
      </div>
      <p className="border-t border-gray-100 px-6 py-3 text-xs text-gray-600">{coverage.total} product(s) sold: {coverage.costed} with a usable cost, {coverage.noCost} with no cost, {coverage.unitDiffers} with a cost in another unit.</p>
      {coverage.rows.length === 0 ? (
        <p className="px-6 pb-5 text-xs text-gray-500">No product left on a trip in this period.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
              <tr><th className="px-6 py-2.5 font-semibold">#</th><th className="px-3 py-2.5 font-semibold">Item code</th><th className="px-3 py-2.5 font-semibold">Product</th><th className="px-3 py-2.5 font-semibold">Sold per</th><th className="px-3 py-2.5 font-semibold">Lines</th><th className="px-3 py-2.5 font-semibold">Status</th><th className="px-3 py-2.5 font-semibold">Latest cost</th><th className="px-3 py-2.5 font-semibold">Cost date</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {rows.map((r, i) => (
                <tr key={`${r.productId}-${r.unit}`} className={r.status === "COSTED" ? "" : "bg-amber-50/40"}>
                  <td className="px-6 py-2.5 tabular-nums text-gray-500">{(current - 1) * COVERAGE_PAGE + i + 1}</td>
                  <td className="px-3 py-2.5">{r.itemCode ?? "—"}</td>
                  <td className="px-3 py-2.5">{r.name}</td>
                  <td className="px-3 py-2.5">{r.unit}</td>
                  <td className="px-3 py-2.5 tabular-nums">{r.lines}</td>
                  <td className="px-3 py-2.5"><span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${r.status === "COSTED" ? "bg-emerald-50 text-emerald-700" : "bg-amber-100 text-amber-800"}`}>{COVERAGE_LABEL[r.status]}</span></td>
                  <td className="px-3 py-2.5 tabular-nums">{r.unitCost ? `USD ${r.unitCost} per ${r.costUnit}` : "—"}</td>
                  <td className="px-3 py-2.5 tabular-nums">{r.costDate ?? "—"}{r.costAgeDays !== null ? <span className="block text-[10px] text-gray-500">{r.costAgeDays} day(s) old</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PaginationLinks info={{ page: current, pageSize: COVERAGE_PAGE, totalItems: coverage.rows.length, totalPages }} hrefFor={(p) => href({ page: String(p), days: String(window) })} noun="products" />
    </section>
  );
}

const RATE_FILTERS = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "approved", label: "Approved" },
  { value: "retired", label: "Retired" },
] as const;

/** Milestone 32 -- standard trip cash: routes, and dated rates that fill Plan trip once approved. */
async function TripRatesTab({ page, filter, href, isAdmin }: { page: number; filter: string | undefined; href: (e: Record<string, string>) => string; isAdmin: boolean }) {
  const f = RATE_FILTERS.some((x) => x.value === filter) ? (filter as (typeof RATE_FILTERS)[number]["value"]) : "all";
  const status = (f === "all" ? "ALL" : f.toUpperCase()) as RateStatus | "ALL";
  const [routes, { rows, total, counts }] = await Promise.all([listRoutes(), listRates({ status, page })]);
  const totalPages = Math.max(1, Math.ceil(total / RATES_PAGE_SIZE));
  const current = Math.min(page, totalPages);
  return (
    <>
      <section className={box}>
        <div className="px-6 py-4">
          <h3 className="text-sm font-bold text-[#17251E]">Standard trip cash</h3>
          <p className="mt-1 max-w-3xl text-xs text-gray-500">
            Dated standard amounts for tolls, meals and accommodation. Only <strong>approved</strong> rates fill Plan trip, and the person planning can still change every amount; the standard is kept beside what was given, and settlement shows the difference.
            Managers add drafts; {isAdmin ? "you, as an administrator, approve them." : "an administrator approves them."} An approved rate is never edited: to change it, add a new rate with the date the change starts, and approving it closes the old one the day before. Fuel has no standard.
          </p>
          {counts.DRAFT > 0 ? <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">{counts.DRAFT} draft rate(s) waiting for approval. Drafts are never used on trips.</p> : null}
        </div>
        <div className="border-t border-gray-100 px-6 py-4"><NewRateForm routes={routes} today={rateDateFor(new Date())} /></div>
        <nav className="flex gap-4 border-t border-gray-100 px-6 pt-3 text-xs" aria-label="Show rates">
          {RATE_FILTERS.map((x) => (
            <Link key={x.value} href={href({ filter: x.value, page: "1" })} aria-current={f === x.value ? "page" : undefined} className={f === x.value ? "font-semibold text-[#28583F]" : "text-gray-500 hover:text-gray-700"}>
              {x.label}{x.value !== "all" ? ` (${counts[x.value.toUpperCase() as RateStatus]})` : ""}
            </Link>
          ))}
        </nav>
        <div className="pt-3"><RatesTable rows={rows} routes={routes} isAdmin={isAdmin} /></div>
        <PaginationLinks info={{ page: current, pageSize: RATES_PAGE_SIZE, totalItems: total, totalPages }} hrefFor={(p) => href({ filter: f, page: String(p) })} noun="rates" />
      </section>
      <section className={box}>
        <div className="px-6 py-4">
          <h3 className="text-sm font-bold text-[#17251E]">Routes</h3>
          <p className="mt-1 max-w-3xl text-xs text-gray-500">Plan trip suggests the route from the delivery places on the trip: a route is suggested when its name, or one of its other words, appears in a place&apos;s name or address. The person planning can change the routes.</p>
        </div>
        <RoutesPanel routes={routes} />
      </section>
    </>
  );
}

async function TripDefaultsTab({ page, q, href }: { page: number; q: string; href: (e: Record<string, string>) => string }) {
  const [{ rows, total, withDefaults }, plan] = await Promise.all([listLocationDefaults({ page, search: q, includeDemo: false }), loadPlanDefaults()]);
  const totalPages = Math.max(1, Math.ceil(total / DEFAULTS_PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const allowance = (p: string) => plan.allowances.find((a) => a.purpose === p)?.amount ?? "";
  return (
    <>
      <section className={box}>
        <div className="px-6 pt-4">
          <h3 className="text-sm font-bold text-[#17251E]">Allowance per trip</h3>
          <p className="mt-1 max-w-3xl text-xs text-gray-500">Set once, change any time. Plan trip suggests these as cash lines; the person planning the trip can still change every amount.</p>
        </div>
        <AllowanceDefaults driver={allowance("DRIVER_ALLOWANCE")} assistant={allowance("ASSISTANT_ALLOWANCE")} />
      </section>
      <section className={box}>
        <div className="px-6 py-4">
          <h3 className="text-sm font-bold text-[#17251E]">Distance and tolls per delivery place</h3>
          <p className="mt-1 max-w-3xl text-xs text-gray-500">Distance from the default depot and the usual tolls for a return trip, per place. Plan trip adds up the tolls of the distinct places on a trip and suggests the total; two places on the same road are counted twice, so check the breakdown it shows. {withDefaults} place(s) have a distance or toll set.</p>
        </div>
        <LocationDefaultsTable rows={rows} startIndex={(current - 1) * DEFAULTS_PAGE_SIZE + 1} />
        <PaginationLinks info={{ page: current, pageSize: DEFAULTS_PAGE_SIZE, totalItems: total, totalPages }} hrefFor={(p) => href({ page: String(p) })} noun="places" />
      </section>
    </>
  );
}

async function ImportTab() {
  const imports = await listRecentCostImports();
  return (
    <section className={box}>
      <div className="px-6 py-4">
        <h3 className="text-sm font-bold text-[#17251E]">Import product costs from a file</h3>
        <p className="mt-1 max-w-3xl text-xs text-gray-500">One row per product. You choose which column is the item code, the cost and (optionally) the currency, unit and date. Every row is checked first; only fully valid rows are imported, and every skipped row is listed with its reason. Imported rows are added to the history -- nothing is overwritten.</p>
      </div>
      <CostImport />
      <div className="border-t border-gray-100 px-6 py-4">
        <h4 className="text-xs font-semibold text-[#17251E]">Recent imports</h4>
        {imports.length === 0 ? <p className="mt-1 text-xs text-gray-500">None yet.</p> : (
          <ul className="mt-1 space-y-0.5 text-xs text-gray-600">{imports.map((i) => <li key={i.id}>{new Date(i.importedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })} · {i.originalFileName} · {i.importedCount} imported, {i.skippedCount} skipped of {i.rowCount} · {i.importedBy}</li>)}</ul>
        )}
      </div>
    </section>
  );
}

async function FuelTab({ page, href }: { page: number; href: (e: Record<string, string>) => string }) {
  const { rows, pagination } = await listFuelPrices(page);
  return (
    <section className={box}>
      <div className="px-6 py-4">
        <h3 className="text-sm font-bold text-[#17251E]">Fuel price per litre (USD)</h3>
        <p className="mt-1 max-w-3xl text-xs text-gray-500">Used for STANDARD fuel cost (km x the vehicle&apos;s litres per 100 km x this price) and to compare the price on fuel receipts. Fuel drawn on the company fuel account is recorded on the trip settlement as a company-account cost.</p>
      </div>
      <AddFuelPrice />
      <table className="w-full text-left text-xs">
        <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500"><tr><th className="px-6 py-2.5">Effective from</th><th className="px-3 py-2.5">Price per litre</th><th className="px-3 py-2.5">Note</th><th className="px-6 py-2.5">Entered</th></tr></thead>
        <tbody className="divide-y divide-gray-50">
          {rows.length === 0 ? <tr><td colSpan={4} className="px-6 py-6 text-center text-gray-500">No fuel price recorded yet.</td></tr> : null}
          {rows.map((r) => <tr key={r.id}><td className="px-6 py-2.5 tabular-nums">{r.effectiveFrom}</td><td className="px-3 py-2.5 font-semibold tabular-nums">{r.currency} {r.pricePerLitre}</td><td className="px-3 py-2.5 text-gray-600">{r.note ?? "—"}</td><td className="px-6 py-2.5 text-gray-500">{r.enteredBy} · {new Date(r.enteredAt).toLocaleDateString("en-GB")}</td></tr>)}
        </tbody>
      </table>
      <PaginationLinks info={pagination} hrefFor={(p) => href({ page: String(p) })} noun="prices" />
    </section>
  );
}

async function VehiclesTab({ page, href }: { page: number; href: (e: Record<string, string>) => string }) {
  const [{ rows, pagination }, vehicles] = await Promise.all([listVehicleRates(page), listVehicleOptions()]);
  return (
    <section className={box}>
      <div className="px-6 py-4">
        <h3 className="text-sm font-bold text-[#17251E]">Vehicle standards</h3>
        <p className="mt-1 max-w-3xl text-xs text-gray-500">Fuel standard (litres per 100 km) is compared with the litres on fuel receipts to show fuel efficiency against standard. Running cost per km (excluding fuel) is what &quot;Add standard running cost&quot; on a trip multiplies by the distance; that line is labelled STANDARD, never actual.</p>
      </div>
      <AddVehicleRate vehicles={vehicles} />
      <table className="w-full text-left text-xs">
        <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500"><tr><th className="px-6 py-2.5">Vehicle</th><th className="px-3 py-2.5">Current and recent rates</th></tr></thead>
        <tbody className="divide-y divide-gray-50">
          {rows.length === 0 ? <tr><td colSpan={2} className="px-6 py-6 text-center text-gray-500">No vehicles registered.</td></tr> : null}
          {rows.map((v) => (
            <tr key={v.id} className="align-top">
              <td className="px-6 py-2.5"><p className="font-semibold text-[#17251E]">{v.registrationNumber}</p><p className="text-gray-500">{v.description ?? ""}</p></td>
              <td className="px-3 py-2.5">{v.rates.length === 0 ? <span className="text-gray-500">No standards recorded</span> : v.rates.map((r) => <p key={r.id} className="tabular-nums">From {r.effectiveFrom}: {r.fuelLitresPer100Km ? `${r.fuelLitresPer100Km} L/100 km` : "fuel standard not set"} · {r.runningCostPerKm ? `${r.currency} ${r.runningCostPerKm}/km running` : "running cost not set"} <span className="text-gray-500">({r.enteredBy})</span></p>)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <PaginationLinks info={pagination} hrefFor={(p) => href({ page: String(p) })} noun="vehicles" />
    </section>
  );
}

async function LocationsTab({ page, q, filter, href }: { page: number; q: string; filter: PinFilter; href: (e: Record<string, string>) => string }) {
  const [{ rows, pagination, completeness }, depots, routing] = await Promise.all([listLocationsForPinning({ page, search: q, filter, includeDemo: false }), listDepots(), getRoutingStatus()]);
  return (
    <section className={box}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
        <div>
          <h3 className="text-sm font-bold text-[#17251E]">Customer delivery locations</h3>
          <p className="mt-1 max-w-2xl text-xs text-gray-500">Only confirmed pins are used to route trips and suggest stop orders. {routing.reason}</p>
        </div>
        <DataCompletenessBadge subject="active locations" total={completeness.total} parts={[{ label: "confirmed pin", count: completeness.pinned, tone: "good" }, { label: "geocoded guess", count: completeness.geocoded, tone: "warn" }, { label: "not pinned", count: completeness.unpinned, tone: "missing" }]} />
      </div>
      <SearchForm tab="locations" q={q} filter={filter} filters={[{ value: "all", label: "All" }, { value: "unpinned", label: "Not pinned" }, { value: "geocoded", label: "Geocoded guess" }, { value: "pinned", label: "Confirmed" }]} />
      <LocationPins rows={rows} depots={depots.filter((d) => d.isActive)} liveSearch={routing.mode !== "manual"} />
      <PaginationLinks info={pagination} hrefFor={(p) => href({ page: String(p) })} noun="locations" />
    </section>
  );
}

async function NetworkTab() {
  const [depots, corridors] = await Promise.all([listDepots(), listCorridors()]);
  return (
    <div className="space-y-6">
      <section className={box}>
        <div className="px-6 py-4"><h3 className="text-sm font-bold text-[#17251E]">Depots</h3><p className="mt-1 text-xs text-gray-500">Every trip is routed as a round trip from its depot (the default depot unless the trip names another).</p></div>
        <DepotEditor depots={depots} />
      </section>
      <section className={box}>
        <div className="px-6 py-4"><h3 className="text-sm font-bold text-[#17251E]">Corridors</h3><p className="mt-1 text-xs text-gray-500">Named delivery routes. Set one on each trip so cost and margin can be compared by corridor.</p></div>
        <CorridorEditor corridors={corridors} />
      </section>
    </div>
  );
}
