import { TruckOwner } from "./truck-owner";
import { StateBlock } from "@/components/system/state-block";
import { Trail } from "@/components/system/trail";
import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import Link from "next/link";
import type { TripExpenseCategoryValue } from "@/lib/trips/constants";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { getTripDetail } from "@/lib/trips/queries";
import { checkDiesel } from "@/lib/trips/despatch-core";
import { loadTripCashActor } from "@/lib/trips/service";
import { hasTripCashPermission } from "@/lib/trips/rules";
import { getSettingValues } from "@/lib/admin/settings-store";
import {
  ADVANCE_STATE_LABELS,
  COST_ALLOCATION_LABELS,
  COST_BASIS_LABELS,
  TRIP_COST_CATEGORY_LABELS,
  TRIP_EXPENSE_LABELS,
  TRIP_PAYMENT_METHOD_LABELS,
  TRIP_STATUS_LABELS,
  TRIP_STATUS_STYLES,
} from "@/lib/trips/constants";
import { DataCompletenessBadge } from "@/components/kpi/data-completeness-badge";
import Sidebar from "../../components/sidebar";
import { loadTripRoute } from "@/lib/maps/trip-route";
import { listCorridors, listDepots } from "@/lib/costs/queries";
import { prisma } from "@/lib/prisma";
import { coordinatesHash } from "@/lib/maps/geo";
import { loadContribution } from "@/lib/contribution/queries";
import { listPlannableOrders } from "@/lib/trips/plan";
import { ContributionPanel } from "./contribution-panel";
import { TripProfitVisual } from "./trip-profit-visual";
import { AddInvoice } from "./add-invoice";
import { TripProducts } from "./trip-products";
import { TripRoutePanel, type RoutePanelData } from "./trip-route-panel";
import { AddAdvance, AddCostLine, AllocationMethodPicker, ChangeCrew, ReceiptUpload, SettlementCorrection, SettleTrip, TripLifecycleActions, VoidButton } from "./trip-actions";

/**
 * Milestone 17A -- one trip: stops and orders, cash advance (per currency,
 * with its approval state), settlement, other costs, and how the trip cost
 * splits across its orders. Every money figure states its basis.
 */
export const instant = false;

type Params = { params: Promise<{ id: string }> };

function fmt(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const card = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";
const th = "px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500";
const td = "px-4 py-2.5 text-xs";

const ADVANCE_STATE_STYLE: Record<string, string> = {
  ISSUED: "bg-emerald-50 text-emerald-700",
  PENDING_APPROVAL: "bg-amber-50 text-amber-700",
  NOT_ISSUED: "bg-gray-100 text-gray-500",
  VOIDED: "bg-gray-100 text-gray-500 line-through",
};

export default async function TripPage({ params }: Params) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  if (!isValidId(id)) notFound();

  const [trip, actor, settings] = await Promise.all([getTripDetail(id), loadTripCashActor(user.id), getSettingValues()]);
  if (!trip) notFound();
  const isManager = user.role === "SALES_MANAGER" || user.role === "ADMINISTRATOR";
  const routePanel = isManager ? await buildRoutePanel(trip.id, trip.cost, trip.costLines) : null;
  const canCash = actor ? hasTripCashPermission(actor) : false;
  // Milestone 33: the "lines to fix" list links to Buying costs only for people who may see and edit costs.
  const priceActor = await loadPriceActor(user.id);
  const canSeeCosts = priceActor !== null && hasPricePermission(priceActor);
  const contribution = await loadContribution([trip.id], { withInvoices: true });
  const tripResult = contribution.trips[0] ?? null;
  const addable = trip.status === "PLANNED" ? (await listPlannableOrders(false)).orders : [];
  const truck = await prisma.trip.findUnique({ where: { id }, select: { vehicle: { select: { isHired: true } } } }).then((t) => t?.vehicle ?? null);
  const hireLine = trip.costLines.find((l) => l.category === "VEHICLE_HIRE" && l.voidedAt === null) ?? null;
  const usualHire = (settings["trips.hiredTruckRateUsd"] ?? 0) > 0 ? String(settings["trips.hiredTruckRateUsd"]) : "";
  const requireOdometer = settings["trips.requireOdometer"] === 1;
  const requireReceipts = settings["trips.requireReceipts"] === 1;

  const allDispatches = trip.stops.flatMap((s) => s.dispatches);
  const planned = allDispatches.filter((d) => d.status === "PLANNED").length;
  const openOnRoad = allDispatches.filter((d) => d.status === "DEPARTED").map((d) => d.orderReference);
  const issuers = new Set(trip.advances.filter((a) => a.state === "ISSUED").map((a) => a.issuedById));
  const needsOverride = actor !== null && actor.role === "ADMINISTRATOR" && issuers.has(actor.id);
  const settlerBlocked = actor !== null && actor.role !== "ADMINISTRATOR" && issuers.has(actor.id);
  const cashCurrencies = [...new Set(trip.advances.filter((a) => a.state === "ISSUED").map((a) => a.currency))].sort();
  const defaultCurrency = cashCurrencies[0] ?? trip.orderValues[0]?.currency ?? "";
  const crew = [
    { id: trip.driver.id, label: `${trip.driver.name} (driver)` },
    { id: trip.assistant.id, label: `${trip.assistant.name} (assistant)` },
    ...(trip.secondAssistant ? [{ id: trip.secondAssistant.id, label: `${trip.secondAssistant.name} (assistant)` }] : []),
  ];
  const settled = trip.status === "SETTLED";
  const diesel = checkDiesel(trip.plannedDieselLitres, trip.settlement ? trip.settlement.lines.filter((l) => l.category === "FUEL") : null);
  const orderValueCount = trip.orderValues.length;
  const actualValues = trip.orderValues.filter((o) => o.valueBasis === "actual" && o.salesValue !== null).length;
  const missingValues = trip.orderValues.filter((o) => o.salesValue === null).length;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Deliver", "Trips", trip.reference]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">{trip.reference}</h2>
          </div>
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${TRIP_STATUS_STYLES[trip.status]}`}>{TRIP_STATUS_LABELS[trip.status]}</span>
        </header>

        <div className="space-y-6 p-8">
          {/* Summary */}
          <section className={`${card} p-6`}>
            <dl className="grid grid-cols-2 gap-4 text-xs md:grid-cols-4">
              <div>
                <dt className="text-gray-500">Vehicle</dt>
                <dd className="mt-1 font-semibold text-[#17251E]">{trip.vehicle.registrationNumber}</dd>
                {trip.vehicle.description && <dd className="text-[11px] text-gray-500">{trip.vehicle.description}</dd>}
                {canCash && trip.status !== "SETTLED" && trip.status !== "CANCELLED" ? (
                  <dd className="mt-1.5">
                    <TruckOwner key={hireLine?.amount ?? "ours"} tripId={trip.id} hired={hireLine !== null} amount={hireLine?.amount ?? ""} usual={usualHire} />
                  </dd>
                ) : null}
                {(() => {
                  // Milestone 40: a hired truck carries a live "Vehicle hire" cost line.
                  const hire = trip.costLines.filter((l) => l.category === "VEHICLE_HIRE" && l.voidedAt === null);
                  if (hire.length === 0) return truck?.isHired
                      ? <dd className="mt-1 rounded-md bg-red-50 px-2 py-1 text-[11px] font-semibold text-red-800">This truck is marked as hired, but no hire is recorded: the trip cost is too low.</dd>
                      : <dd className="mt-1 text-[11px] text-gray-500">Our truck</dd>;
                  return (
                    <dd className="mt-1 rounded-md border border-amber-400 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
                      <span className="font-bold">Hired truck</span>
                      {hire.map((l) => (
                        <span key={l.id} className="block">
                          {l.currency} {l.amount}
                          {l.description ? ` · ${l.description}` : ""}
                        </span>
                      ))}
                    </dd>
                  );
                })()}
              </div>
              <div>
                <dt className="text-gray-500">Crew</dt>
                <dd className="mt-1 font-semibold text-[#17251E]">{trip.driver.name}</dd>
                <dd className="text-[11px] text-gray-500">{trip.secondAssistant ? "Assistants" : "Assistant"}: {[trip.assistant.name, trip.secondAssistant?.name].filter(Boolean).join(" & ")}</dd>
              </div>
              <div>
                <dt className="text-gray-500">Departed · returned</dt>
                <dd className="mt-1">{fmt(trip.departedAt)}{trip.departedBy ? ` by ${trip.departedBy}` : ""}</dd>
                <dd className="text-[11px] text-gray-500">{fmt(trip.returnedAt)}{trip.returnedBy ? ` by ${trip.returnedBy}` : ""}</dd>
              </div>
              <div>
                <dt className="text-gray-500">Distance</dt>
                <dd className="mt-1 font-semibold text-[#17251E]">{trip.distanceKm ? `${trip.distanceKm} km` : "missing"}</dd>
                <dd className="text-[11px] text-gray-500">
                  Basis: {trip.distanceKm ? "actual (odometer)" : "no odometer pair"} · {trip.odometerStartKm ?? "—"} → {trip.odometerEndKm ?? "—"}
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
              <Link href={`/trips/${trip.id}/despatch-sheet`} className="rounded-lg bg-[#173D2E] px-3 py-1.5 font-semibold text-white hover:brightness-110">Despatch sheet</Link>
              <span className="text-gray-600">
                Diesel: budget {diesel.budget === null ? "not set" : `${diesel.budget} L`} · used {diesel.recorded === null ? "not recorded" : `${diesel.recorded} L`}
                {diesel.difference !== null ? ` (${Number(diesel.difference) > 0 ? "+" : ""}${diesel.difference} L)` : ""}
                {diesel.note ? <span className="text-gray-500"> · {diesel.note}</span> : null}
              </span>
            </div>
            {trip.vehicleOnAnotherTrip && <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">This vehicle is also on trip {trip.vehicleOnAnotherTrip}, which has no return recorded. Check both trips.</p>}
            {trip.status === "CANCELLED" && (
              <p className="mt-4 rounded-md bg-gray-100 px-3 py-2 text-xs text-gray-600">
                Cancelled {fmt(trip.cancelledAt)} by {trip.cancelledBy ?? "—"}: {trip.cancellationReason}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-3">
              {(trip.status === "PLANNED" || trip.status === "DEPARTED") && <ChangeCrew tripId={trip.id} current={{ vehicleId: trip.vehicle.id, driverId: trip.driver.id, assistantId: trip.assistant.id, secondAssistantId: trip.secondAssistant?.id ?? null }} />}
            </div>
            <div className="mt-4">
              <TripLifecycleActions tripId={trip.id} status={trip.status} requireOdometer={requireOdometer} plannedDispatches={planned} openDispatches={openOnRoad} />
            </div>
          </section>

          {/* Trip profit graphs: waterfall, cost pot, result and one row per invoice */}
          {/* Milestone 49 (Stage 5): cost, goods cost and contribution only for users who hold the prices or
              management-report permission -- the same rule as the order page and the Director page. */}
          <TripProducts tripId={trip.id} />

          {canSeeCosts ? (
            <>
              <TripProfitVisual trip={tripResult} orders={contribution.orders.filter((o) => o.tripId === trip.id)} invoices={contribution.invoices.get(trip.id)} canSeeCosts={canSeeCosts} />

              {/* Trip result (Milestone 19B) */}
              <ContributionPanel trip={tripResult} orders={contribution.orders.filter((o) => o.tripId === trip.id)} invoices={contribution.invoices.get(trip.id)} />
            </>
          ) : (
            <StateBlock kind="unavailable" title="Trip result not shown" cause="Trip cost, goods cost and contribution are shown only to managers and to users allowed to manage prices." />
          )}

          {/* Stops */}
          <section className={card}>
            <div className="px-6 py-4">
              <h3 className="text-sm font-bold text-[#17251E]">Drops and orders</h3>
              <p className="mt-1 text-xs text-gray-500">In the order they were added. Route order and distances per leg come with maps (Stage 17B).</p>
            </div>
            {trip.status === "PLANNED" && (
              <div className="px-6 pb-4">
                <AddInvoice tripId={trip.id} orders={addable} />
              </div>
            )}
            <table className="w-full text-left">
              <thead className="border-y border-gray-100 bg-gray-50/70">
                <tr>
                  <th className={th}>#</th>
                  <th className={th}>Drop</th>
                  <th className={th}>Orders on this trip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {trip.stops.map((s) => (
                  <tr key={s.id} className={s.active ? "" : "text-gray-500"}>
                    <td className={`${td} tabular-nums`}>{s.sequence}</td>
                    <td className={td}>{s.label}{!s.active && <span className="ml-2 text-[10px]">(all dispatches cancelled)</span>}</td>
                    <td className={td}>
                      {s.dispatches.map((d) => (
                        <span key={d.id} className="mr-3 inline-block">
                          <Link href={`/fulfilment/${d.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{d.orderReference}</Link>
                          <span className="ml-1 text-[10px] text-gray-500">{d.status.toLowerCase()}</span>
                        </span>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Cash advance */}
          <section className={card}>
            <div className="flex flex-wrap items-start justify-between gap-3 px-6 py-4">
              <div>
                <h3 className="text-sm font-bold text-[#17251E]">Cash advance</h3>
                <p className="mt-1 text-xs text-gray-500">Basis: {COST_BASIS_LABELS.ADVANCE}. Only issued lines count as cash out.</p>
              </div>
            </div>
            {trip.advances.length === 0 ? (
              <p className="px-6 pb-5 text-xs text-gray-500">No cash advance recorded for this trip.</p>
            ) : (
              <table className="w-full text-left">
                <thead className="border-y border-gray-100 bg-gray-50/70">
                  <tr>
                    <th className={th}>Amount</th>
                    <th className={th}>For</th>
                    <th className={th}>Handed to</th>
                    <th className={th}>Recorded</th>
                    <th className={th}>State</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {trip.advances.map((a) => (
                    <tr key={a.id}>
                      <td className={`${td} font-semibold tabular-nums`}>{a.currency} {a.amount}</td>
                      <td className={td}>{TRIP_EXPENSE_LABELS[a.purpose]}</td>
                      <td className={td}>{a.receivedBy}</td>
                      <td className={td}>{fmt(a.issuedAt)} · {a.issuedBy}</td>
                      <td className={td}>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${ADVANCE_STATE_STYLE[a.state]}`}>{ADVANCE_STATE_LABELS[a.state]}</span>
                        {a.approvalRequestId && (
                          <Link href={`/approvals/${a.approvalRequestId}`} className="ml-2 text-[10px] font-semibold text-[#173D2E] hover:underline">approval</Link>
                        )}
                        {a.voidReason && <p className="mt-1 text-[10px] text-gray-500">Voided by {a.voidedBy}: {a.voidReason}</p>}
                      </td>
                      <td className={`${td} text-right`}>
                        {canCash && !a.voidedAt && ["PLANNED", "DEPARTED", "COMPLETED"].includes(trip.status) && <VoidButton url={`/api/trips/${trip.id}/advances/${a.id}/void`} what="advance line" />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {trip.standards.length > 0 && (
              <div className="border-t border-gray-100 px-6 py-4">
                <h4 className="text-xs font-semibold text-[#17251E]">Against the standard (USD){trip.nightsAway ? ` · ${trip.nightsAway} night(s) away` : ""}</h4>
                <table className="mt-2 w-full text-left text-xs">
                  <thead className="text-[10px] uppercase tracking-wider text-gray-500">
                    <tr><th className="py-1.5 pr-3 font-semibold">For</th><th className="py-1.5 pr-3 font-semibold">Standard</th><th className="py-1.5 pr-3 font-semibold">Given</th><th className="py-1.5 pr-3 font-semibold">Spent</th><th className="py-1.5 font-semibold">Spent vs standard</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {trip.standards.map((v) => {
                      const off = v.actualVsStandard !== null && Number(v.actualVsStandard) !== 0;
                      return (
                        <tr key={v.category} className="align-top">
                          <td className="py-1.5 pr-3">{TRIP_EXPENSE_LABELS[v.category]}</td>
                          <td className="py-1.5 pr-3 tabular-nums">{v.standard}</td>
                          <td className="py-1.5 pr-3 tabular-nums">
                            {v.given}
                            {Number(v.givenVsStandard) !== 0 ? <span className="ml-1 text-amber-800">({Number(v.givenVsStandard) > 0 ? "+" : ""}{v.givenVsStandard})</span> : null}
                            {v.reasons.length > 0 ? <span className="block text-[10px] text-gray-500">{v.reasons.join("; ")}</span> : null}
                          </td>
                          <td className="py-1.5 pr-3 tabular-nums">{v.actual ?? <span className="text-gray-500">after settlement</span>}</td>
                          <td className={`py-1.5 tabular-nums ${off ? "font-semibold text-amber-800" : "text-gray-500"}`}>{v.actualVsStandard === null ? "—" : `${Number(v.actualVsStandard) > 0 ? "+" : ""}${v.actualVsStandard}${off ? (Number(v.actualVsStandard) > 0 ? " over" : " under") : " on standard"}`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="mt-1 text-[10px] text-gray-500">Standards come from approved rates at the time the cash was given. Only issued cash counts; spend is every settlement line of that purpose, whoever paid.</p>
              </div>
            )}
            {canCash && (trip.status === "PLANNED" || trip.status === "DEPARTED") && (
              <div className="border-t border-gray-100 p-6">
                <AddAdvance tripId={trip.id} crew={crew} defaultCurrency={defaultCurrency} />
              </div>
            )}
          </section>

          {/* Settlement */}
          <section className={card}>
            <div className="px-6 py-4">
              <h3 className="text-sm font-bold text-[#17251E]">Settlement</h3>
              <p className="mt-1 text-xs text-gray-500">After the return: actual spend, cash brought back, and what is still unaccounted for. Per currency.</p>
            </div>
            {trip.cash.length > 0 && (
              <table className="w-full text-left">
                <thead className="border-y border-gray-100 bg-gray-50/70">
                  <tr>
                    <th className={th}>Currency</th>
                    <th className={th}>Advance issued</th>
                    <th className={th}>Awaiting approval</th>
                    <th className={th}>Cash spent</th>
                    <th className={th}>Company fuel account</th>
                    <th className={th}>Cash returned</th>
                    <th className={th}>Unaccounted</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {trip.cash.map((c) => (
                    <tr key={c.currency}>
                      <td className={`${td} font-semibold`}>{c.currency}</td>
                      <td className={`${td} tabular-nums`}>{c.advanceIssued}</td>
                      <td className={`${td} tabular-nums text-gray-500`}>{c.advancePending}</td>
                      <td className={`${td} tabular-nums`}>{settled ? c.cashSpent : <span className="text-gray-500">not settled</span>}</td>
                      <td className={`${td} tabular-nums`}>{settled ? c.fuelCardSpent : <span className="text-gray-500">—</span>}</td>
                      <td className={`${td} tabular-nums`}>{settled ? c.cashReturned : <span className="text-gray-500">—</span>}</td>
                      <td className={`${td} tabular-nums font-semibold`}>
                        {settled ? (
                          c.outcome === "BALANCED" ? (
                            <span className="text-emerald-700">0.00 · balanced</span>
                          ) : c.outcome === "SHORTFALL" ? (
                            <span className="text-red-700">{c.unaccounted} · shortfall (owed by crew)</span>
                          ) : (
                            <span className="text-amber-700">{c.unaccounted.replace("-", "")} · overage (owed to crew)</span>
                          )
                        ) : (
                          <span className="text-gray-500">after settlement</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {trip.settlement && (
              <div className="border-t border-gray-100 px-6 py-4">
                <p className="text-xs text-gray-500">
                  Settled {fmt(trip.settlement.settledAt)} by {trip.settlement.settledBy}
                  {trip.settlement.overrideReason ? ` · administrator override: ${trip.settlement.overrideReason}` : ""}
                  {trip.settlement.notes ? ` · ${trip.settlement.notes}` : ""}
                </p>
                <table className="mt-3 w-full text-left">
                  <thead className="border-y border-gray-100 bg-gray-50/70">
                    <tr>
                      <th className={th}>Spend</th>
                      <th className={th}>Paid by</th>
                      <th className={th}>Amount</th>
                      <th className={th}>Fuel</th>
                      <th className={th}>Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {trip.settlement.lines.map((l) => (
                      <tr key={l.id}>
                        <td className={td}>
                          {TRIP_EXPENSE_LABELS[l.category]}
                          {l.correctionReason && <p className="text-[10px] text-amber-700">Correction: {l.correctionReason}</p>}
                        </td>
                        <td className={td}>{TRIP_PAYMENT_METHOD_LABELS[l.paymentMethod]}</td>
                        <td className={`${td} tabular-nums font-semibold`}>{l.currency} {l.amount}</td>
                        <td className={`${td} tabular-nums`}>{l.litres ? `${l.litres} L × ${l.pricePerLitre ?? "—"}` : "—"}</td>
                        <td className={td}>
                          {l.receiptReference && <span className="mr-2">No. {l.receiptReference}</span>}
                          {l.receipts.map((r) => (
                            <a key={r.id} href={`/api/trips/attachments/${r.id}`} className="mr-2 font-semibold text-[#173D2E] hover:underline">{r.originalFileName}</a>
                          ))}
                          {l.noReceipt && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">No receipt</span>}
                          {canCash && <span className="ml-2"><ReceiptUpload tripId={trip.id} settlementLineId={l.id} /></span>}
                        </td>
                      </tr>
                    ))}
                    {trip.settlement.cashReturns.map((r) => (
                      <tr key={r.id}>
                        <td className={td}>
                          Cash returned
                          {r.correctionReason && <p className="text-[10px] text-amber-700">Correction: {r.correctionReason}</p>}
                        </td>
                        <td className={td}>—</td>
                        <td className={`${td} tabular-nums font-semibold`}>{r.currency} {r.amount}</td>
                        <td className={td}>—</td>
                        <td className={td}>—</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {canCash && <div className="mt-3"><SettlementCorrection tripId={trip.id} defaultCurrency={defaultCurrency} /></div>}
              </div>
            )}
            {trip.status === "COMPLETED" && (
              <div className="border-t border-gray-100 p-6">
                {!canCash ? (
                  <p className="text-xs text-gray-500">A manager, an administrator or a user allowed to handle trip cash settles this trip.</p>
                ) : settlerBlocked ? (
                  <p className="text-xs text-amber-800">You issued cash on this trip, so another user must settle it.</p>
                ) : (
                  <SettleTrip tripId={trip.id} currencies={cashCurrencies} needsOverride={needsOverride} requireReceipts={requireReceipts} cashGiven={trip.advances.filter((a) => a.state === "ISSUED").map((a) => ({ purpose: a.purpose as TripExpenseCategoryValue, currency: a.currency, amount: a.amount }))} />
                )}
              </div>
            )}
            {(trip.status === "PLANNED" || trip.status === "DEPARTED") && <p className="border-t border-gray-100 px-6 py-4 text-xs text-gray-500">Settlement opens once the return is recorded.</p>}
          </section>

          {/* Other costs */}
          <section className={card}>
            <div className="px-6 py-4">
              <h3 className="text-sm font-bold text-[#17251E]">Other trip costs</h3>
              <p className="mt-1 text-xs text-gray-500">Costs not paid from the cash advance -- vehicle hire (a hired truck), vehicle running, maintenance allocation, loading labour, refrigeration. Each line is Actual or Standard (quantity × rate). Vehicle hire is part of the trip cost in the contribution; to change it, void the line and add the right amount.</p>
            </div>
            {trip.costLines.length > 0 && (
              <table className="w-full text-left">
                <thead className="border-y border-gray-100 bg-gray-50/70">
                  <tr>
                    <th className={th}>Cost</th>
                    <th className={th}>Basis</th>
                    <th className={th}>Amount</th>
                    <th className={th}>Entered</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {trip.costLines.map((l) => (
                    <tr key={l.id} className={l.voidedAt ? "text-gray-500 line-through" : ""}>
                      <td className={td}>{TRIP_COST_CATEGORY_LABELS[l.category]}{l.description ? ` · ${l.description}` : ""}</td>
                      <td className={td}>{l.basis === "STANDARD" ? `Standard: ${l.quantity} ${l.unit} × ${l.rate}` : "Actual"}</td>
                      <td className={`${td} tabular-nums font-semibold`}>{l.currency} {l.amount}</td>
                      <td className={td}>{fmt(l.enteredAt)} · {l.enteredBy}{l.voidReason ? ` · voided: ${l.voidReason}` : ""}</td>
                      <td className={`${td} text-right`}>{canCash && !l.voidedAt && trip.status !== "CANCELLED" && <VoidButton url={`/api/trips/${trip.id}/costs/${l.id}/void`} what="cost line" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {canCash && trip.status !== "CANCELLED" && (
              <div className="border-t border-gray-100 p-6">
                <AddCostLine tripId={trip.id} defaultCurrency={defaultCurrency} distanceKm={trip.distanceKm} />
              </div>
            )}
          </section>

          {routePanel ? (
            <section className={card}>
              <div className="px-6 pt-4">
                <h3 className="text-sm font-bold text-[#17251E]">Route, map and suggestions</h3>
                <p className="mt-1 text-xs text-gray-500">Management only. Distances say whether they are actual (odometer), routed (road engine) or estimated (straight line). Suggestions change nothing until applied.</p>
              </div>
              <TripRoutePanel data={routePanel.data} corridors={routePanel.corridors} depots={routePanel.depots} />
            </section>
          ) : null}

          {/* Cost and allocation */}
          <section className={card}>
            <div className="flex flex-wrap items-start justify-between gap-4 px-6 py-4">
              <div>
                <h3 className="text-sm font-bold text-[#17251E]">What this trip cost, and how it splits across the orders</h3>
                <p className="mt-1 text-xs text-gray-500">
                  Per currency. Trip cash is Actual once settled, otherwise the Advance (provisional). Trip cash includes fuel drawn on the company fuel account (a cost, not drawn from the advance). Sales value = accepted quantity × approved price (prices as entered, USD) once delivered, else dispatched quantity × price (provisional).
                </p>
              </div>
              <DataCompletenessBadge
                subject="orders on this trip"
                total={orderValueCount}
                parts={[
                  { label: "delivered (actual value)", count: actualValues, tone: "good" },
                  { label: "not yet delivered (provisional)", count: orderValueCount - actualValues - missingValues, tone: "warn" },
                  { label: "with no approved price", count: missingValues, tone: "missing" },
                ]}
              />
            </div>
            <div className="px-6 pb-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Allocation method</p>
              {canCash && trip.status !== "CANCELLED" ? (
                <div className="mt-1"><AllocationMethodPicker tripId={trip.id} current={trip.allocationMethod} /></div>
              ) : (
                <p className="mt-1 text-xs text-[#17251E]">{COST_ALLOCATION_LABELS[trip.allocationMethod]}</p>
              )}
            </div>
            {trip.cost.length === 0 ? (
              <p className="border-t border-gray-100 px-6 py-5 text-xs text-gray-500">{COST_BASIS_LABELS.MISSING}.</p>
            ) : (
              trip.cost.map((c) => {
                const block = trip.allocation.find((a) => a.currency === c.currency);
                return (
                  <div key={c.currency} className="border-t border-gray-100 px-6 py-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-bold text-[#17251E]">
                        {c.currency} {c.total}
                        {c.provisional && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">provisional</span>}
                        {c.settledWithoutSpend && <span className="ml-2 text-[10px] font-semibold text-amber-800">settled without recording what was spent: the cash given (less any returned) is used until the spend is added as a settlement correction</span>}
                      </p>
                      <p className="text-[11px] text-gray-500">
                        Trip cash {c.tripCash.amount} ({c.tripCash.basis.toLowerCase()}) · other actual {c.costLinesActual} · standard {c.costLinesStandard}
                      </p>
                    </div>
                    {block && !block.result.ok && <p className="mt-2 text-xs text-amber-800">Not allocated: {block.result.reason}</p>}
                    {block && block.result.ok && (
                      <>
                        <p className="mt-1 text-[11px] text-gray-500">{block.result.explanation}</p>
                        <table className="mt-2 w-full text-left">
                          <thead className="border-y border-gray-100 bg-gray-50/70">
                            <tr>
                              <th className={th}>Order</th>
                              <th className={th}>Sales value</th>
                              <th className={th}>Delivery cost allocated</th>
                              <th className={th}>Delivery-adjusted sales</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-50">
                            {block.rows.map((r) => (
                              <tr key={r.orderId}>
                                <td className={td}>
                                  <span className="font-semibold">{r.orderReference}</span>
                                  <span className="ml-1 text-gray-500">{r.customerName}</span>
                                </td>
                                <td className={`${td} tabular-nums`}>{r.salesValue ?? "missing"} <span className="text-[10px] text-gray-500">{r.valueBasis}</span></td>
                                <td className={`${td} tabular-nums`}>{r.allocated ?? "—"}</td>
                                <td className={`${td} tabular-nums font-semibold`}>
                                  {r.deliveryAdjusted !== null ? <span className={r.deliveryAdjusted.startsWith("-") ? "text-red-700" : ""}>{r.deliveryAdjusted}</span> : <span className="text-[11px] font-normal text-gray-500">{r.note ?? "—"}</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

async function buildRoutePanel(tripId: string, cost: { currency: string; total: string; bases: string[]; provisional: boolean }[], costLines: { category: string; basis: string; voidedAt: string | null }[]) {
  const [route, corridors, depots] = await Promise.all([loadTripRoute(tripId), listCorridors(), listDepots()]);
  if (!route) return null;
  let geometry: [number, number][] | null = null;
  if (route.routed?.basis === "ROUTED" && route.routed.provider && route.depot && route.stops.every((s) => s.point)) {
    const path = [route.depot.point, ...route.stops.map((s) => s.point!), route.depot.point];
    const cached = await prisma.routeCache.findUnique({ where: { provider_coordinatesHash: { provider: route.routed.provider, coordinatesHash: coordinatesHash(path) } }, select: { geometry: true } });
    geometry = Array.isArray(cached?.geometry) ? (cached.geometry as [number, number][]) : null;
  }
  const usd = cost.find((c) => c.currency === "USD" && Number(c.total) > 0) ?? null;
  const data: RoutePanelData = {
    tripId,
    status: route.status,
    corridorId: (await prisma.trip.findUnique({ where: { id: tripId }, select: { corridorId: true } }))?.corridorId ?? null,
    depot: route.depot,
    stops: route.stops,
    unpinned: route.unpinned,
    routed: route.routed,
    actualKm: route.actualKm,
    geometry,
    usdCost: usd ? { total: usd.total, bases: usd.bases, provisional: usd.provisional } : null,
    hasStandardRunningLine: costLines.some((l) => l.category === "VEHICLE_RUNNING" && l.basis === "STANDARD" && l.voidedAt === null),
  };
  return { data, corridors: corridors.filter((c) => c.isActive).map((c) => ({ id: c.id, name: c.name })), depots: depots.filter((d) => d.isActive).map((d) => ({ id: d.id, name: d.name })) };
}
