import "server-only";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { planRuns, suggestedRunCount, type PlannerDrop } from "@/lib/maps/planner";
import { suggestTripStopOrder } from "@/lib/maps/trip-route";

/**
 * Milestone 18 -- inputs for the route planner: orders invoiced and not yet
 * on any dispatch (the same "ready to dispatch" set the consolidation
 * suggestion uses), the default depot, and the vehicles not already on a
 * planned or departed trip. Management-only callers.
 */
export async function loadRoutePlan(args: { runs: number | null; includeDemo: boolean }) {
  const demo = args.includeDemo ? {} : { isDemo: false };
  const [depot, settings, orders, vehicles, busy, planned] = await Promise.all([
    prisma.depot.findFirst({ where: { isDefault: true, isActive: true } }),
    getSettingValues(),
    prisma.customerOrder.findMany({
      where: { status: "READY_TO_INVOICE", ...demo, matchedSapInvoices: { some: { isCancelledOrReversed: false } }, dispatchRecords: { none: { status: { not: "CANCELLED" } } } },
      orderBy: { receivedAt: "asc" },
      take: 500,
      select: { id: true, reference: true, total: true, currency: true, customer: { select: { name: true } }, customerLocation: { select: { label: true, latitude: true, longitude: true, geoBasis: true } } },
    }),
    prisma.vehicle.findMany({ where: { status: "ACTIVE" }, select: { id: true, registrationNumber: true } }),
    prisma.trip.findMany({ where: { status: { in: ["PLANNED", "DEPARTED"] } }, select: { vehicleId: true } }),
    prisma.trip.findMany({ where: { status: "PLANNED", ...demo }, orderBy: [{ plannedDepartureAt: "asc" }, { createdAt: "asc" }], take: 20, select: { id: true, reference: true, plannedDepartureAt: true, vehicle: { select: { registrationNumber: true } }, driver: { select: { name: true } } } }),
  ]);
  const roadFactor = settings["routing.estimatedRoadFactorPercent"] ?? 100;
  const busyIds = new Set(busy.map((b) => b.vehicleId));
  const free = vehicles.filter((v) => !busyIds.has(v.id));
  const pinned = orders.filter((o) => o.customerLocation?.geoBasis === "ACTUAL_PIN" && o.customerLocation.latitude !== null && o.customerLocation.longitude !== null);
  const drops: PlannerDrop[] = pinned.map((o) => ({ id: o.id, label: `${o.reference} · ${o.customer.name}`, point: { lat: Number(o.customerLocation!.latitude), lng: Number(o.customerLocation!.longitude) }, detail: `${o.customerLocation!.label}${o.total ? ` · ${o.currency} ${o.total.toFixed(2)}` : ""}` }));
  const suggested = suggestedRunCount(free.length, drops.length);
  const runCount = args.runs && args.runs > 0 ? Math.min(args.runs, Math.max(1, drops.length)) : suggested;
  const runs = depot && drops.length ? planRuns({ lat: Number(depot.latitude), lng: Number(depot.longitude) }, drops, runCount, roadFactor) : [];
  const plannedTrips = await Promise.all(
    planned.map(async (t) => {
      const s = await suggestTripStopOrder(t.id);
      return { id: t.id, reference: t.reference, plannedDepartureAt: t.plannedDepartureAt?.toISOString() ?? null, vehicle: t.vehicle.registrationNumber, driver: t.driver.name, suggestion: s.ok ? { currentKm: s.currentKm, suggestedKm: s.suggestedKm, differenceKm: s.differenceKm, sameOrder: s.sameOrder } : null, problem: s.ok ? null : s.message };
    })
  );
  return {
    depot: depot ? { id: depot.id, name: depot.name, lat: Number(depot.latitude), lng: Number(depot.longitude) } : null,
    roadFactorPercent: roadFactor,
    readyOrders: orders.length,
    unpinned: orders.filter((o) => !pinned.includes(o)).map((o) => ({ id: o.id, reference: o.reference, customer: o.customer.name, location: o.customerLocation?.label ?? "no delivery location" })),
    freeVehicles: free.map((v) => v.registrationNumber),
    suggestedRuns: suggested,
    runCount,
    runs,
    plannedTrips,
  };
}

export type RoutePlan = Awaited<ReturnType<typeof loadRoutePlan>>;
