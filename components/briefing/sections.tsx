import Link from "next/link";
import type { ReactNode } from "react";
import {
  AlertTriangle,
  Download,
  Lightbulb,
  Printer,
  Route,
  ScrollText,
  Timer,
  Truck,
  Users,
  PackageX,
} from "lucide-react";
import type { DirectorAnalysis } from "@/lib/director/analysis-build";
import {
  FLOW_STAGES,
  INSIGHT_RULES,
  METHODOLOGY,
  MIN_FLOW_SAMPLE,
  MIN_ROUTE_TRIPS,
  MIN_REPEAT_ORDERS,
  LOOKBACK_DAYS,
  hoursLabel,
  type TripStatusNow,
  type Evidence,
  type Flow,
  type Insight,
} from "@/lib/director/analysis";
import { BasisChip } from "@/components/briefing/primitives";
import type { Basis } from "@/lib/director/brief";
import { CollapsibleSection } from "@/components/briefing/collapsible-section";

/**
 * Milestone 42 -- the briefing's evidence sections. Server components; drill-downs are native <details> so they work
 * without JavaScript, by keyboard, and open when printed.
 */

const usd = (v: number | null) =>
  v === null
    ? "—"
    : `USD ${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (v: number | null) => (v === null ? "—" : `${v}%`);

export const BRIEFING_NAV = [
  { id: "b-brief", label: "Brief" },
  { id: "needs-you", label: "Needs you" },
  { id: "b-money", label: "Money" },
  { id: "b-flow", label: "Flow" },
  { id: "b-supply", label: "Supply" },
  { id: "b-trips", label: "Trips" },
  { id: "b-customers", label: "Customers" },
  { id: "b-insights", label: "Insights" },
  { id: "b-method", label: "Method" },
  { id: "detail", label: "Full detail" },
] as const;

export type ControlBarProps = {
  periodLabel: string;
  comparisonLabel: string;
  /** ISO instant the figures were read at. */
  generatedAt: string;
  periods: { key: string; label: string; href: string; active: boolean }[];
  completeness: { percent: number | null; gaps: number } | null;
  exportHref: string;
  printHref: string;
};

function harareTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Africa/Harare", hour: "2-digit", minute: "2-digit" });
}

/**
 * The sticky control bar (Milestone 43): period (Day / Week / Month), what it is compared with, when the figures were
 * read, how complete the cost data is (links to the gaps), Export and Print brief; then jump links to every section.
 */
export function ControlBar(p: ControlBarProps) {
  const pct = p.completeness?.percent ?? null;
  return (
    <div data-print-hide className="relative z-20 -mx-1 rounded-xl border sm:sticky sm:top-0 border-stone-200 bg-white/95 shadow-sm backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2">
        <nav aria-label="Period" className="inline-flex rounded-lg border border-stone-200 p-0.5">
          {p.periods.map((t) => (
            <Link key={t.key} href={t.href} aria-current={t.active ? "page" : undefined} className={`inline-flex min-h-[36px] min-w-[56px] items-center justify-center rounded-md px-3 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] ${t.active ? "bg-[#173D2E] text-white" : "text-stone-700 hover:bg-stone-100"}`}>
              {t.label}
            </Link>
          ))}
        </nav>
        <div className="min-w-0 text-xs leading-5 text-stone-700">
          <p className="truncate font-semibold text-stone-900">{p.periodLabel}</p>
          <p className="truncate">Compared with {p.comparisonLabel} · Updated {harareTime(p.generatedAt)} Harare</p>
        </div>
        {p.completeness ? (
          <a href="#completeness" className="inline-flex min-h-[36px] items-center gap-2 rounded-lg px-2 text-xs font-semibold text-stone-800 hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]" title="How complete the cost data is: open the list of gaps">
            <span className="sr-only">Cost data completeness: </span>
            <span className="h-2 w-16 overflow-hidden rounded-full bg-stone-200" aria-hidden>
              {pct !== null ? <span className="block h-full rounded-full bg-[#173D2E]" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /> : null}
            </span>
            {pct === null ? "No trips" : `${pct}% costed`}
            {p.completeness.gaps ? <span className="text-amber-800">· {p.completeness.gaps} gap{p.completeness.gaps === 1 ? "" : "s"}</span> : null}
          </a>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <a href={p.exportHref} className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-stone-300 px-3 text-sm font-semibold text-stone-800 hover:bg-stone-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
            <Download className="h-4 w-4" aria-hidden /> Export
          </a>
          <Link href={p.printHref} className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#173D2E] px-3 text-sm font-semibold text-white hover:bg-[#24543F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">
            <Printer className="h-4 w-4" aria-hidden /> Print brief
          </Link>
        </div>
      </div>
      <nav aria-label="Briefing sections" className="overflow-x-auto border-t border-stone-100 px-2 py-1">
        <ul className="flex w-max items-center gap-1">
          {BRIEFING_NAV.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="inline-flex min-h-[32px] items-center rounded-md px-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
                {s.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

export function ShowLines({
  evidence,
  label = "Show the lines",
}: {
  evidence: Evidence | null;
  label?: string;
}) {
  if (!evidence || evidence.total === 0) return null;
  return (
    <details className="group/lines mt-1">
      <summary className="inline-flex min-h-[32px] cursor-pointer list-none items-center gap-1 rounded text-xs font-semibold text-[#1F5135] underline decoration-[#1F5135]/30 underline-offset-2 hover:decoration-[#1F5135] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F5135]">
        <span className="group-open/lines:hidden">
          {label} ({evidence.total})
        </span>
        <span className="hidden group-open/lines:inline">Hide the lines</span>
      </summary>
      <div className="mt-2 overflow-x-auto rounded-lg border border-stone-200">
        <table className="w-full text-left text-xs">
          <thead className="bg-stone-50 text-stone-500">
            <tr>
              {evidence.columns.map((c) => (
                <th key={c} scope="col" className="px-2 py-1.5 font-semibold">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {evidence.rows.map((r, i) => (
              <tr key={i}>
                {r.cells.map((c, j) => (
                  <td
                    key={j}
                    className="px-2 py-1.5 tabular-nums text-stone-700"
                  >
                    {j === 0 && r.href ? (
                      <Link
                        href={r.href}
                        className="font-semibold text-[#1F5135] hover:underline"
                      >
                        {c}
                      </Link>
                    ) : (
                      c
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {evidence.total > evidence.rows.length ? (
          <p className="border-t border-stone-100 px-2 py-1.5 text-[11px] text-stone-500">
            Showing {evidence.rows.length} of {evidence.total}.
          </p>
        ) : null}
      </div>
    </details>
  );
}

function SectionCard({ id, icon: Icon, title, lead, children, phoneOpen = false }: { id: string; icon: typeof Timer; title: string; lead: string; children: ReactNode; phoneOpen?: boolean }) {
  return (
    <CollapsibleSection
      id={id}
      labelledBy={`${id}-h`}
      phoneOpen={phoneOpen}
      className="scroll-mt-28 rounded-xl border border-stone-200 bg-white p-4 sm:p-5"
      summary={
        <>
          <h2 id={`${id}-h`} className="flex items-center gap-2 text-base font-bold text-[#17251E]">
            <Icon className="h-4 w-4 text-[#1F5135]" aria-hidden />
            {title}
          </h2>
          <p className="mt-0.5 text-xs text-stone-600">{lead}</p>
        </>
      }
    >
      <div className="mt-4">{children}</div>
    </CollapsibleSection>
  );
}

/** A simple accessible table; `drill` puts a "show the lines" under the row's first cell. */
export function DataTable({
  columns,
  rows,
  empty,
  numericFrom = 1,
}: {
  columns: string[];
  rows: { key: string; cells: ReactNode[]; drill?: Evidence | null }[];
  empty: string;
  numericFrom?: number;
}) {
  if (rows.length === 0)
    return <p className="text-sm text-stone-500">{empty}</p>;
  return (
    <>
      {/* Phones: one card per row, label beside value, so nothing scrolls sideways. */}
      <ul className="divide-y divide-stone-100 sm:hidden">
        {rows.map((r) => (
          <li key={r.key} className="py-3">
            <div className="text-sm">{r.cells[0]}</div>
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              {r.cells.slice(1).map((c, i) => (
                <div key={i} className="contents">
                  <dt className="text-stone-500">{columns[i + 1]}</dt>
                  <dd className="text-right tabular-nums text-stone-800">
                    {c}
                  </dd>
                </div>
              ))}
            </dl>
            {r.drill ? <ShowLines evidence={r.drill} /> : null}
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="border-b border-stone-200 text-xs text-stone-500">
            <tr>
              {columns.map((c, i) => (
                <th
                  key={c}
                  scope="col"
                  className={`px-2 py-2 font-semibold ${i >= numericFrom ? "text-right" : ""}`}
                >
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {rows.map((r) => (
              <tr key={r.key} className="align-top">
                {r.cells.map((c, i) => (
                  <td
                    key={i}
                    className={`px-2 py-2 ${i >= numericFrom ? "whitespace-nowrap text-right tabular-nums" : ""}`}
                  >
                    {c}
                    {i === 0 && r.drill ? (
                      <ShowLines evidence={r.drill} />
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------------------------ flow

const STAGE_TONE = [
  "bg-[#1F5135]",
  "bg-[#3F7A57]",
  "bg-[#6A9C7D]",
  "bg-[#94BBA2]",
  "bg-[#BCD6C5]",
];

export function StageDwellBar({ flow }: { flow: Flow }) {
  const measured = flow.stages.filter((s) => s.medianHours !== null);
  const total = measured.reduce((a, s) => a + s.medianHours!, 0);
  return (
    <div>
      <div
        className="flex h-9 w-full overflow-hidden rounded-lg border border-stone-200 bg-stone-100"
        role="img"
        aria-label={`Median time per step: ${flow.stages.map((s) => `${s.label} ${s.medianHours === null ? "too few to measure" : hoursLabel(s.medianHours)}`).join(", ")}.`}
      >
        {total > 0 ? (
          flow.stages.map((s, i) =>
            s.medianHours === null ? null : (
              <div
                key={s.key}
                style={{
                  width: `${Math.max(4, (s.medianHours / total) * 100)}%`,
                }}
                className={`${STAGE_TONE[i]} relative flex items-center justify-center border-r border-white/60 text-[11px] font-semibold ${i < 3 ? "text-white" : "text-[#17251E]"} ${flow.bottleneck?.key === s.key ? "outline outline-2 -outline-offset-2 outline-red-600" : ""}`}
              >
                <span className="truncate px-1">
                  {hoursLabel(s.medianHours)}
                </span>
              </div>
            ),
          )
        ) : (
          <span className="flex w-full items-center justify-center text-xs text-stone-500">
            Too few measured orders to draw the flow.
          </span>
        )}
      </div>
      <ol className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-stone-600">
        {flow.stages.map((s, i) => (
          <li key={s.key} className="inline-flex items-center gap-1.5">
            <span
              className={`h-2.5 w-2.5 rounded-sm ${STAGE_TONE[i]}`}
              aria-hidden
            />
            {s.label}
            {flow.bottleneck?.key === s.key ? (
              <span className="font-bold text-red-700">· bottleneck</span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function FlowSection({ flow, scope }: { flow: Flow; scope: string }) {
  return (
    <SectionCard
      id="b-flow"
      icon={Timer}
      title="Flow"
      lead={`How long orders spend in each step (median of steps that finished ${scope}) and how many sit in each step now.`}
    >
      {flow.bottleneck ? (
        <p className="mb-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            <strong>Bottleneck: {flow.bottleneck.label}.</strong>{" "}
            {flow.bottleneck.reason}
          </span>
        </p>
      ) : null}
      <StageDwellBar flow={flow} />
      <p className="mt-2 text-[11px] text-stone-500">{flow.note}</p>
      <div className="mt-4">
        <DataTable
          columns={[
            "Step",
            "Measured",
            "Median",
            "Slowest 10% from",
            "In this step now",
            "Oldest now",
          ]}
          empty="No steps."
          rows={flow.stages.map((s) => ({
            key: s.key,
            drill: s.evidence,
            cells: [
              <span key="n">
                <span className="font-semibold text-stone-900">{s.label}</span>
                <span className="block text-[11px] text-stone-500">
                  {FLOW_STAGES.find((f) => f.key === s.key)!.from} →{" "}
                  {FLOW_STAGES.find((f) => f.key === s.key)!.to}
                </span>
              </span>,
              `${s.sample}${s.excluded ? ` (+${s.excluded} left out)` : ""}`,
              s.enough ? (
                hoursLabel(s.medianHours)
              ) : (
                <span key="m" className="text-stone-500">
                  too few (under {MIN_FLOW_SAMPLE})
                </span>
              ),
              s.enough ? hoursLabel(s.p90Hours) : "—",
              String(s.wipNow),
              hoursLabel(s.wipOldestHours),
            ],
          }))}
        />
      </div>
    </SectionCard>
  );
}

// ---------------------------------------------------------------------------------------------------------------- supply

const qty = (v: number | null, unit: string) => (v === null ? "—" : `${v.toLocaleString("en-GB", { maximumFractionDigits: 2 })} ${unit}`);

function Stat({ label, value, note, basis }: { label: string; value: string; note?: string; basis?: Basis | null }) {
  return (
    <div className="rounded-lg border border-stone-200 p-3">
      <dt className="text-xs font-semibold text-stone-600">{label}</dt>
      <dd className="mt-1 flex flex-wrap items-center gap-2 text-lg font-bold tabular-nums text-stone-900">
        {value}
        {basis ? <BasisChip basis={basis} /> : null}
      </dd>
      {note ? <dd className="text-[11px] text-stone-600">{note}</dd> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- supply

export function SupplySection({ a, scope }: { a: DirectorAnalysis; scope: string }) {
  const s = a.supply;
  const valueBasis: Basis = s.unpricedLines ? "ESTIMATED" : "ACTUAL";
  return (
    <SectionCard id="b-supply" icon={PackageX} title="Supply reliability" lead={`What could not be supplied at picking ${scope}, by product (value at order prices, USD; quantity where one unit is used), and repeat shortages for the same customer.`}>
      <dl className="mb-4 grid gap-2 sm:grid-cols-3">
        <Stat label="Availability at picking" value={s.availabilityRate === null ? "No picking" : `${s.availabilityRate}%`} note="found ÷ requested quantity" basis={s.availabilityRate === null ? null : "ACTUAL"} />
        <Stat label="Value requested" value={usd(s.requestedValue)} note={s.unpricedLines ? `${s.unpricedLines} picking line(s) without a USD price are not valued` : "Every picking line has a USD price"} basis={valueBasis} />
        <Stat label="Value not supplied" value={usd(s.unavailableValue)} note={`${s.shortLines} short line(s)`} basis={valueBasis} />
      </dl>
      <DataTable
        columns={["Product", "Orders short", "Requested", "Not supplied", "Value requested", "Value not supplied", "Availability (value)"]}
        empty={`Nothing was short at picking ${scope}.`}
        rows={s.products.slice(0, 15).map((p) => ({
          key: p.name,
          drill: p.evidence,
          cells: [<span key="p" className="font-semibold text-stone-900">{p.name}<span className="block text-[11px] font-normal text-stone-600">{p.units}</span></span>, String(p.ordersShort), qty(p.requestedQty, p.units), qty(p.unavailableQty, p.units), usd(p.requestedValue), usd(p.unavailableValue), pct(p.availability)],
        }))}
      />
      {s.products.length > 15 ? <p className="mt-2 text-xs text-stone-600">{s.products.length - 15} more product(s) in the Excel export.</p> : null}

      <h3 className="mt-6 text-xs font-bold uppercase tracking-wider text-stone-700">Repeat shortages, last {LOOKBACK_DAYS} days</h3>
      <p className="mt-0.5 text-xs text-stone-600">The same product short for the same customer on {MIN_REPEAT_ORDERS} or more different orders.</p>
      <div className="mt-2">
        <DataTable
          columns={["Customer and product", "Orders", "Lines", "Value not supplied"]}
          empty={`No customer was short of the same product on ${MIN_REPEAT_ORDERS} or more orders in the last ${LOOKBACK_DAYS} days.`}
          rows={a.repeatShortages.slice(0, 10).map((r) => ({
            key: `${r.customer}-${r.product}`,
            drill: r.evidence,
            cells: [<span key="c"><span className="font-semibold text-stone-900">{r.customer}</span><span className="block text-xs text-stone-600">{r.product}</span></span>, String(r.orders), String(r.lines), <span key="v">{usd(r.shortUsd)}{r.unpricedLines ? <span className="block text-[11px] text-stone-600">+{r.unpricedLines} line(s) without a USD price</span> : null}</span>],
          }))}
        />
      </div>
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------------------------- trips and routes

function TripStatusStrip({ s }: { s: TripStatusNow }) {
  const items: { label: string; value: number; note: string; alert?: boolean }[] = [
    { label: "Planned", value: s.planned, note: s.lateToLeave ? `${s.lateToLeave} past their planned departure` : "none late to leave", alert: s.lateToLeave > 0 },
    { label: "On the road", value: s.out, note: s.oldestOutHours === null ? "none out" : `longest out ${hoursLabel(s.oldestOutHours)}` },
    // The deadline comes from Settings (trips.settlementDueHours); 0 means a trip is due for settlement on return.
    { label: "Back, not settled", value: s.backNotSettled, note: `${s.settlementOverdue ? `${s.settlementOverdue} overdue · ` : ""}settlement ${s.settlementDueHours === 0 ? "due on return" : `due ${s.settlementDueHours} h after return`}`, alert: s.settlementOverdue > 0 },
  ];
  return (
    <dl className="grid gap-2 sm:grid-cols-3" aria-label="Trips right now">
      {items.map((i) => (
        <div key={i.label} className={`rounded-lg border p-3 ${i.alert ? "border-amber-300 bg-amber-50/60" : "border-stone-200"}`}>
          <dt className="text-xs font-semibold text-stone-600">{i.label} <span className="font-normal">(now)</span></dt>
          <dd className="mt-1 text-lg font-bold tabular-nums text-stone-900">{i.value}</dd>
          <dd className={`flex items-center gap-1 text-[11px] ${i.alert ? "font-semibold text-amber-900" : "text-stone-600"}`}>
            {i.alert ? <AlertTriangle className="h-3 w-3" aria-hidden /> : null}
            {i.note}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function TripsSection({ a, scope }: { a: DirectorAnalysis; scope: string }) {
  const c = a.canSeeCosts;
  const d = a.deliveries;
  return (
    <SectionCard id="b-trips" icon={Truck} title="Trips and delivery" lead={`Trips now; trips that left ${scope} with their Contribution (selling value − buying cost − trip cash cost, overheads not deducted), cost per drop and per km; and how deliveries ${scope} went.`}>
      <TripStatusStrip s={a.tripStatus} />
      {!c ? <p className="mt-3 text-xs text-stone-600">Cost, margin, contribution and cost per drop or km are hidden: they need the prices permission.</p> : null}
      <div className="mt-4">
        <DataTable
          columns={c ? ["Trip", "Drops", "Sales", "Trip cost", "Contribution", "Margin", "Per drop", "Per km", "Basis"] : ["Trip", "Drops", "Sales", "Basis"]}
          empty={`No trip left ${scope}.`}
          rows={a.trips.map((t) => ({
            key: t.tripId,
            drill: t.evidence,
            cells: [
              <span key="t">
                <Link href={`/trips/${t.tripId}`} className="font-semibold text-[#1F5135] hover:underline">{t.reference}</Link>
                <span className="block text-[11px] text-stone-600">{t.date} · {t.corridor} · {t.vehicle} · {t.driver}</span>
                <span className="block text-[11px] text-stone-600">{t.note}</span>
              </span>,
              String(t.drops),
              usd(t.salesUsd),
              ...(c
                ? [
                    usd(t.tripCostUsd),
                    t.contributionUsd === null ? <span key="c" className="text-stone-600">not computed</span> : <span key="c" className={t.contributionUsd < 0 ? "font-semibold text-red-700" : "font-semibold"}>{usd(t.contributionUsd)}</span>,
                    pct(t.marginPct),
                    usd(t.costPerDropUsd),
                    t.costPerKmUsd === null ? <span key="k" className="text-stone-600">{t.km === null ? "no distance" : "—"}</span> : <span key="k">{usd(t.costPerKmUsd)}<span className="block text-[11px] text-stone-600">{t.km} km {t.kmBasis === "ACTUAL" ? "(odometer)" : "(routed estimate)"}</span></span>,
                  ]
                : []),
              <BasisChip key="b" basis={t.basis} />,
            ],
          }))}
        />
      </div>
      <h3 className="mt-5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-stone-700"><Route className="h-3.5 w-3.5" aria-hidden />By corridor</h3>
      <div className="mt-2">
        <DataTable
          columns={c ? ["Corridor", "Trips", "Fully costed", "Sales", "Contribution (costed)", "Median margin"] : ["Corridor", "Trips", "Sales"]}
          empty="No trips."
          rows={a.routes.map((r) => ({
            key: r.corridor,
            cells: c ? [r.corridor, String(r.trips), String(r.completeTrips), usd(r.salesUsd), usd(r.contributionUsd), r.enough ? `${r.medianMarginPct}%` : <span key="m" className="text-stone-600">too few (under {MIN_ROUTE_TRIPS})</span>] : [r.corridor, String(r.trips), usd(r.salesUsd)],
          }))}
        />
      </div>

      <h3 className="mt-6 text-xs font-bold uppercase tracking-wider text-stone-700">Deliveries {scope}</h3>
      {d.deliveries === 0 ? (
        <p className="mt-2 text-sm text-stone-600">No delivery was recorded {scope}.</p>
      ) : (
        <>
          <dl className="mt-2 grid gap-2 sm:grid-cols-3">
            <Stat label="Deliveries recorded" value={String(d.deliveries)} basis="ACTUAL" />
            <Stat label="Accepted share of value" value={d.acceptedPct === null ? "—" : `${d.acceptedPct}%`} note={`${usd(d.acceptedUsd)} of ${usd(d.dispatchedUsd)} dispatched`} basis={d.acceptedPct === null ? "MISSING" : d.unpricedLines ? "ESTIMATED" : "ACTUAL"} />
            <Stat label="Rejected at delivery" value={usd(d.rejectedUsd)} note={d.unpricedLines ? `${d.unpricedLines} line(s) without a USD price not valued` : "at order prices"} basis={d.unpricedLines ? "ESTIMATED" : "ACTUAL"} />
          </dl>
          <div className="mt-3">
            <DataTable
              columns={["Rejection reason (as recorded)", "Lines", "Value rejected"]}
              empty={`Nothing was rejected ${scope}.`}
              rows={d.reasons.map((r) => ({ key: r.reason, drill: r.evidence, cells: [<span key="r" className={r.reason === "No reason recorded" ? "italic text-stone-600" : "font-semibold text-stone-900"}>{r.reason}</span>, String(r.lines), <span key="v">{usd(r.valueUsd)}{r.unpricedLines ? <span className="block text-[11px] text-stone-600">+{r.unpricedLines} unpriced</span> : null}</span>] }))}
            />
          </div>
        </>
      )}
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------------------- customers and products

export function CustomersSection({ a, scope }: { a: DirectorAnalysis; scope: string }) {
  const pd = a.productDeclines;
  return (
    <SectionCard id="b-customers" icon={Users} title="Customers and products" lead={`Who was invoiced and delivered to ${scope}, what they rejected and what we could not supply them, with how recently each last bought (Customer intelligence). Products buying less come from Product intelligence.`}>
      <DataTable
        columns={["Customer", "Invoices", "Invoiced (USD)", "Deliveries", "Rejected", "Rejected share", "Not supplied", "Last invoice", "Open claims"]}
        empty={`No invoices, deliveries or shortages ${scope}.`}
        rows={a.customers.slice(0, 20).map((r) => ({
          key: r.customer,
          drill: r.evidence,
          cells: [
            <span key="c" className="font-semibold text-stone-900">{r.customer}{r.otherCurrencyInvoices ? <span className="block text-[11px] font-normal text-stone-600">+{r.otherCurrencyInvoices} invoice(s) in other currencies, not added</span> : null}</span>,
            String(r.invoices),
            usd(r.invoicedUsd),
            String(r.deliveries),
            usd(r.rejectedUsd),
            pct(r.rejectionPct),
            usd(r.shortUsd),
            r.daysSinceLastInvoice === null || r.daysSinceLastInvoice === undefined ? "—" : r.daysSinceLastInvoice === 0 ? "today" : `${r.daysSinceLastInvoice} d ago`,
            r.openClaims === null || r.openClaims === undefined ? "—" : String(r.openClaims),
          ],
        }))}
      />
      {a.customers.length > 20 ? <p className="mt-2 text-xs text-stone-600">{a.customers.length - 20} more customer(s) in Customer intelligence.</p> : null}

      <h3 className="mt-6 text-xs font-bold uppercase tracking-wider text-stone-700">Products invoiced for less than before (USD)</h3>
      <p className="mt-0.5 text-xs text-stone-600">
        {pd.previousFrom ? `Product intelligence rule: invoiced value ${scope} below the ${pd.previousFrom} to ${pd.previousTo} period of the same length.` : "The period before could not be worked out, so nothing is compared."}{" "}
        <Link href="/reports/product-intelligence" className="font-semibold text-[#1F5135] underline underline-offset-2">Product intelligence</Link>
      </p>
      <div className="mt-2">
        <DataTable
          columns={["Product", "Before", "Now", "Drop"]}
          empty="No product was invoiced for less than in the period before."
          rows={pd.rows.map((r) => ({ key: r.sapItemCode, cells: [<span key="p" className="font-semibold text-stone-900">{r.product}<span className="block text-[11px] font-normal text-stone-600">{r.sapItemCode}</span></span>, usd(r.previousUsd), usd(r.currentUsd), <span key="d" className="font-semibold text-red-700">−{usd(r.declineUsd)}</span>] }))}
        />
      </div>
    </SectionCard>
  );
}

// -------------------------------------------------------------------------------------------------------------- insights

export function InsightCard({ i }: { i: Insight }) {
  return (
    <li className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="flex items-start gap-2 text-sm font-semibold text-stone-900">
          <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden />
          <span>{i.title}</span>
        </p>
        <div className="text-right">
          {i.impactUsd !== null ? <span className="text-sm font-bold tabular-nums text-stone-900">{usd(i.impactUsd)}</span> : null} <BasisChip basis={i.impactBasis} />
          <p className="text-[11px] text-stone-600">{i.impactLabel}</p>
        </div>
      </div>
      <p className="mt-1 text-sm text-stone-800"><span className="font-semibold">What happened: </span>{i.finding}</p>
      <p className="mt-1 text-sm text-stone-800"><span className="font-semibold">Why it matters: </span>{i.whyItMatters}</p>
      <p className="mt-1 text-sm text-stone-800"><span className="font-semibold">What management could consider: </span>{i.consider}</p>
      <dl className="mt-2 grid gap-1 text-[11px] text-stone-600 sm:grid-cols-[auto_1fr] sm:gap-x-3">
        <dt className="font-semibold">Rule</dt>
        <dd>{i.rule}</dd>
        <dt className="font-semibold">Minimum sample</dt>
        <dd>{i.minSample} This one: {i.sample}.</dd>
        <dt className="font-semibold">Evidence query</dt>
        <dd>{i.evidenceQuery}</dd>
      </dl>
      <ShowLines evidence={i.evidence} label="Show the evidence" />
    </li>
  );
}

export function InsightsSection({ a }: { a: DirectorAnalysis }) {
  return (
    <SectionCard id="b-insights" icon={Lightbulb} title="Insights" lead={`Patterns over the ${LOOKBACK_DAYS} days ending with this period. Each appears only when its written rule and minimum sample hold.`}>
      {a.insights.length === 0 ? <p className="text-sm text-stone-600">No rule was met with enough evidence. Nothing is shown rather than a guess.</p> : <ul className="space-y-3">{a.insights.map((i, n) => <InsightCard key={`${i.ruleId}-${n}`} i={i} />)}</ul>}
    </SectionCard>
  );
}

// ----------------------------------------------------------------------------------------------------------- methodology

/** Milestone 44: collapsed by default -- the definitions are there when wanted, not in the way. */
export function MethodologySection({ canSeeCosts }: { canSeeCosts: boolean }) {
  return (
    <details id="b-method" className="group/method scroll-mt-28 rounded-xl border border-stone-200 bg-white p-4 sm:p-5">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] [&::-webkit-details-marker]:hidden">
        <span>
          <span className="flex items-center gap-2 text-base font-bold text-[#17251E]"><ScrollText className="h-4 w-4 text-[#1F5135]" aria-hidden />How these figures are made</span>
          <span className="mt-0.5 block text-xs text-stone-600">Definitions, bases and the rules behind every insight.</span>
        </span>
        <span className="text-xs font-semibold text-stone-600 group-open/method:hidden">Show</span>
        <span className="hidden text-xs font-semibold text-stone-600 group-open/method:inline">Hide</span>
      </summary>
      <dl className="mt-4 grid gap-x-6 gap-y-2 text-sm md:grid-cols-[180px_1fr]">
        {METHODOLOGY.map((m) => (
          <div key={m.term} className="contents">
            <dt className="font-semibold text-stone-900">{m.term}</dt>
            <dd className="text-stone-700">{m.meaning}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-4 text-xs font-bold uppercase tracking-wider text-stone-700">Insight rules</h3>
      <ul className="mt-2 space-y-2 text-sm">
        {INSIGHT_RULES.filter((r) => canSeeCosts || !r.needsCosts).map((r) => (
          <li key={r.id} className="rounded-lg border border-stone-200 p-2.5">
            <span className="font-semibold text-stone-900">{r.title}.</span> <span className="text-stone-700">{r.rule}</span> <span className="text-stone-600">{r.minSample}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function DirectorAnalysisView({ a }: { a: DirectorAnalysis }) {
  const scope = a.scope;
  return (
    <div className="space-y-5">
      <FlowSection flow={a.flow} scope={scope} />
      <SupplySection a={a} scope={scope} />
      <TripsSection a={a} scope={scope} />
      <CustomersSection a={a} scope={scope} />
      <InsightsSection a={a} />
      <MethodologySection canSeeCosts={a.canSeeCosts} />
    </div>
  );
}

/** Milestone 44: what shows while the evidence sections stream in -- same shapes, no numbers, no layout jump. */
export function DirectorAnalysisSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading the evidence sections">
      {["Flow", "Supply reliability", "Trips and delivery", "Customers and products", "Insights"].map((t) => (
        <div key={t} className="rounded-xl border border-stone-200 bg-white p-4 sm:p-5">
          <p className="text-base font-bold text-[#17251E]">{t}</p>
          <div className="mt-3 h-4 w-2/3 rounded bg-stone-100 motion-safe:animate-pulse" />
          <div className="mt-2 h-24 rounded bg-stone-100 motion-safe:animate-pulse" />
        </div>
      ))}
    </div>
  );
}
