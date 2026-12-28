import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, Truck } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import { loadDispatchBoard, type DispatchBoard } from "@/lib/trips/auto-plan";
import { hasTripCashPermission } from "@/lib/trips/rules";
import { loadTripCashActor } from "@/lib/trips/service";
import { DeliverWithoutTripButton } from "@/components/invoice-first/deliver-without-trip";
import Sidebar from "../components/sidebar";
import { RunCard } from "./run-card";

/**
 * Milestone 57 -- Ready to dispatch: every order whose goods may leave (compared with its SAP invoice, or picked and
 * invoiced before M57) and are not yet dispatched, by the delivery date the customer asked for. Each one goes on a
 * trip (the trip planner, or the order's own dispatch screen) or is marked delivered without a trip.
 * Milestone 69: the trips are ready made, by delivery date and route; the table below lists every order.
 * Only selling values are shown; buying costs stay on the trip planner for people with the prices permission.
 */
export const instant = false;

const day = (d: string | null) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" }) : "No date given");

export default async function DispatchListPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  let data: DispatchBoard | null = null;
  const actor = await loadTripCashActor(user.id);
  const canRecordCash = actor !== null && hasTripCashPermission(actor);
  try {
    data = await loadDispatchBoard();
  } catch (error) {
    console.error("Dispatch list failed:", error);
  }
  const today = data?.today ?? "";
  // Only what a card shows reaches the browser.
  const tools = data && { routes: data.routes, rates: canRecordCash ? data.rates : [], allowances: canRecordCash ? data.allowances : [], fuelPrice: canRecordCash ? data.fuelPrice : null, vehicles: data.vehicles, drivers: data.drivers, assistants: data.assistants };
  const secondary = "inline-flex items-center gap-1.5 rounded-lg border border-[#D9E2D3] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#173D2E] hover:bg-[#F7FAF4]";

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Deliver", "Ready to dispatch"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Ready to dispatch</h2>
          </div>
          <Link href="/trips/plan" className="inline-flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white hover:brightness-110">
            <Truck size={14} aria-hidden /> Plan a trip
          </Link>
        </header>
        <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
          <PageHeader
            title="Invoiced and compared, waiting to leave"
            purpose="The trips below are ready made from the delivery date and the address. Check the truck and crew, then create the trip. An order collected by the customer is marked delivered in the list underneath."
          />
          {!data ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This list could not be loaded. Try again.</p>
          ) : data.orders.length === 0 ? (
            <p className="rounded-xl border border-[#E8EBE6] bg-white px-4 py-6 text-sm text-[#5E6B63]">Nothing is waiting to be dispatched.</p>
          ) : (
            <>
            {tools ? data.runs.map((r) => <RunCard key={`${r.key}:${r.orders.map((o) => o.orderId).join()}`} run={r} tools={tools} canRecordCash={canRecordCash} />) : null}
            <h3 className="text-sm font-bold text-[#17251E]">Every order waiting to leave</h3>
            <section aria-label="Orders ready to dispatch" className="overflow-x-auto rounded-xl border border-[#E8EBE6] bg-white">
              <table className="w-full min-w-[860px] text-left text-xs">
                <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
                  <tr>
                    <th className="px-4 py-2">Delivery date</th>
                    <th className="px-3 py-2">Order</th>
                    <th className="px-3 py-2">Deliver to</th>
                    <th className="px-3 py-2">SAP invoice</th>
                    <th className="px-3 py-2 text-right">Lines</th>
                    <th className="px-3 py-2 text-right">Value</th>
                    <th className="px-4 py-2"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.orders.map((o) => {
                    const overdue = o.requestedDeliveryDate !== null && o.requestedDeliveryDate < today;
                    return (
                      <tr key={o.orderId} className="border-t border-[#F0F2EE] align-top">
                        <td className="px-4 py-2">
                          {day(o.requestedDeliveryDate)}
                          {overdue ? <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-red-800"><AlertTriangle size={11} aria-hidden /> Past the date</span> : null}
                          {o.requestedDeliveryDate === today ? <span className="mt-0.5 block text-[11px] font-semibold text-[#173D2E]">Today</span> : null}
                        </td>
                        <td className="px-3 py-2">
                          <Link href={`/orders/${o.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{o.reference}</Link>
                          <span className="block text-[11px] text-[#5E6B63]">{o.customerName}</span>
                        </td>
                        <td className="px-3 py-2">{o.locationLabel ?? "No address recorded"}</td>
                        <td className="px-3 py-2 font-mono">{o.invoiceNumbers.join(", ") || "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{o.lines}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{o.value === null ? "Not priced" : `${o.currency} ${Number(o.value).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap justify-end gap-2">
                            <Link href={`/fulfilment/${o.orderId}`} className={secondary}><Truck size={13} aria-hidden /> On a trip</Link>
                            <DeliverWithoutTripButton orderId={o.orderId} reference={o.reference} className={secondary} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {data.truncated ? <p className="px-4 py-2 text-xs text-[#5E6B63]">Only the first 300 orders are listed.</p> : null}
            </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
