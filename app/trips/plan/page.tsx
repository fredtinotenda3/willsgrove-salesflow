import { Trail } from "@/components/system/trail";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { listPlannableOrders } from "@/lib/trips/plan";
import { loadTripCashActor } from "@/lib/trips/service";
import { hasTripCashPermission } from "@/lib/trips/rules";
import { MAX_ORDERS_PER_PLAN } from "@/lib/trips/plan-core";
import Sidebar from "../../components/sidebar";
import { loadPlanDefaults } from "@/lib/trips/defaults";
import { loadPlanRates } from "@/lib/trips/rates";
import { getSettingValues } from "@/lib/admin/settings-store";
import { businessDate } from "@/lib/contribution/line-unit-cost";
import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import { PlanTripForm } from "./plan-trip-form";

/**
 * Milestone 19A -- Plan trip. Trip first: crew, vehicle and cash set once,
 * several invoiced orders ticked, one confirm creates the trip with every
 * order on it. Order-by-order dispatch keeps working unchanged.
 */
export const instant = false;

export default async function PlanTripPage({ searchParams }: { searchParams: Promise<{ orders?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const sp = await searchParams;
  const preselected = (sp.orders ?? "").split(",").map((v) => v.trim()).filter((v) => v && isValidId(v)).slice(0, MAX_ORDERS_PER_PLAN);

  const priceActor = await loadPriceActor(user.id);
  const canSeeCosts = priceActor ? hasPricePermission(priceActor) : false;
  const [plannable, actor, vehicles, drivers, assistants, defaults, planRates, settings, fuel] = await Promise.all([
    listPlannableOrders(false, canSeeCosts),
    loadTripCashActor(user.id),
    prisma.vehicle.findMany({ where: { status: "ACTIVE", isDemo: false }, orderBy: { registrationNumber: "asc" }, select: { id: true, registrationNumber: true, description: true, isHired: true, hiredFrom: true, hireRateUsd: true } }),
    prisma.personnel.findMany({ where: { status: "ACTIVE", role: "DRIVER", isDemo: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.personnel.findMany({ where: { status: "ACTIVE", role: "DRIVER_ASSISTANT", isDemo: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    loadPlanDefaults(),
    loadPlanRates(),
    getSettingValues(),
    // The diesel price in force today (Routes & costs -> Fuel prices).
    prisma.fuelPrice.findFirst({ where: { currency: "USD", effectiveFrom: { lte: new Date(`${businessDate(new Date())}T00:00:00.000Z`) } }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { pricePerLitre: true } }),
  ]);

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Deliver", "Trips", "Plan trip"]} />
            <h1 className="mt-1 text-lg font-bold text-[#17251E]">Plan trip</h1>
          </div>
        </header>
        <div className="space-y-5 p-8">
          <p className="max-w-3xl text-sm text-gray-500">
            Set the crew, vehicle and cash once, tick the invoiced orders that go on this run, and confirm. One confirm creates the trip and a dispatch for every order. To add more invoices to a trip that has not left yet, open the trip and use Add invoice.
          </p>
          <PlanTripForm
            orders={plannable.orders}
            truncated={plannable.truncated}
            vehicles={vehicles.map((v) => ({ id: v.id, label: v.description ? `${v.registrationNumber} · ${v.description}` : v.registrationNumber, isHired: v.isHired, hiredFrom: v.hiredFrom ?? (v.isHired ? `Owner of ${v.registrationNumber}` : ""), hireRate: v.hireRateUsd?.toFixed(2) ?? "" }))}
            drivers={drivers.map((p) => ({ id: p.id, label: p.name }))}
            assistants={assistants.map((p) => ({ id: p.id, label: p.name }))}
            canRecordCash={actor ? hasTripCashPermission(actor) : false}
            canSeeCosts={canSeeCosts}
            initialSelected={preselected}
            placeDefaults={defaults.places}
            allowanceDefaults={defaults.allowances}
            planRates={planRates}
            hiredTruckRate={settings["trips.hiredTruckRateUsd"] ?? 0}
            fuelPrice={fuel ? fuel.pricePerLitre.toFixed(2) : ""}
          />
        </div>
      </main>
    </div>
  );
}
