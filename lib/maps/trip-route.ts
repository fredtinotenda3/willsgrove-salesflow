import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { MutationResult } from "@/lib/reporting/management-mutation";
import { getSettingValues } from "@/lib/admin/settings-store";
import { cheapestInsertion, estimatedDistanceFn, round2, suggestStopOrder, tourLength, type LatLng } from "@/lib/maps/geo";
import { routePath } from "@/lib/maps/provider";
import { odometerDistance } from "@/lib/trips/rules";

/**
 * Milestone 17B -- a trip on the map: route distance per leg, a stop-order
 * suggestion and consolidation suggestions.
 *
 * Rules that keep this honest:
 *  - only ACTUAL_PIN locations are routed or optimised; a stop without a
 *    confirmed pin blocks the calculation and is named, it is never placed
 *    at a guessed point;
 *  - the trip is a round trip from its depot (the trip's own, else the
 *    default depot); no depot = nothing is computed;
 *  - a stop-order suggestion compares the CURRENT and SUGGESTED order on the
 *    same (estimated) basis, and is only a suggestion until a person applies
 *    it on a PLANNED trip;
 *  - consolidation lists the extra km of adding each ready-to-dispatch order
 *    to this trip, sorted; there is no invented "worth it" threshold.
 */

const fail = (status: number, message: string) => ({ ok: false as const, status, message });
const num = (d: Prisma.Decimal | null | undefined) => (d === null || d === undefined ? null : Number(d));

export type RouteStopPoint = { stopId: string; sequence: number; label: string; locationId: string | null; point: LatLng | null; pinBasis: "ACTUAL_PIN" | "GEOCODED" | null; legDistanceKm: number | null; legDurationMin: number | null; legBasis: string | null };

export async function loadTripRoute(tripId: string) {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    select: {
      id: true,
      status: true,
      depotId: true,
      corridorId: true,
      routedDistanceKm: true,
      routedDurationMin: true,
      routedBasis: true,
      routedProvider: true,
      routedAt: true,
      odometerStartKm: true,
      odometerEndKm: true,
      stops: {
        orderBy: { sequence: "asc" },
        select: {
          id: true,
          sequence: true,
          label: true,
          legDistanceKm: true,
          legDurationMin: true,
          legBasis: true,
          customerLocation: { select: { id: true, latitude: true, longitude: true, geoBasis: true } },
          dispatchRecords: { select: { status: true } },
        },
      },
    },
  });
  if (!trip) return null;
  const depot = trip.depotId
    ? await prisma.depot.findUnique({ where: { id: trip.depotId } })
    : await prisma.depot.findFirst({ where: { isDefault: true, isActive: true } });
  const stops: RouteStopPoint[] = trip.stops
    .filter((s) => s.dispatchRecords.some((d) => d.status !== "CANCELLED"))
    .map((s) => {
      const loc = s.customerLocation;
      const has = loc && loc.latitude !== null && loc.longitude !== null;
      return {
        stopId: s.id,
        sequence: s.sequence,
        label: s.label,
        locationId: loc?.id ?? null,
        point: has ? { lat: Number(loc.latitude), lng: Number(loc.longitude) } : null,
        pinBasis: (loc?.geoBasis ?? null) as RouteStopPoint["pinBasis"],
        legDistanceKm: num(s.legDistanceKm),
        legDurationMin: num(s.legDurationMin),
        legBasis: s.legBasis,
      };
    });
  const unpinned = stops.filter((s) => !s.point || s.pinBasis !== "ACTUAL_PIN");
  const odo = odometerDistance(trip.odometerStartKm, trip.odometerEndKm);
  const stale = trip.routedAt !== null && stops.some((s) => s.legDistanceKm === null);
  return {
    tripId: trip.id,
    status: trip.status,
    depot: depot ? { id: depot.id, name: depot.name, point: { lat: Number(depot.latitude), lng: Number(depot.longitude) } } : null,
    stops,
    unpinned: unpinned.map((s) => ({ stopId: s.stopId, label: s.label, locationId: s.locationId, reason: !s.locationId ? "No delivery location on the order" : !s.point ? "Location not pinned" : "Pin is a geocoded guess, not confirmed" })),
    routed: trip.routedAt
      ? { distanceKm: num(trip.routedDistanceKm), durationMin: num(trip.routedDurationMin), basis: trip.routedBasis, provider: trip.routedProvider, at: trip.routedAt.toISOString(), stale }
      : null,
    actualKm: odo.ok && odo.km !== null ? Number(odo.km) : null,
  };
}

export type TripRoute = NonNullable<Awaited<ReturnType<typeof loadTripRoute>>>;

function readiness(route: TripRoute): string | null {
  if (!route.depot) return "No depot: add one (and mark it default) under Routes & costs before routes can be computed.";
  if (route.stops.length === 0) return "This trip has no active stops.";
  if (route.unpinned.length > 0) return `${route.unpinned.length} stop(s) have no confirmed pin: ${route.unpinned.map((u) => u.label).join("; ")}. Pin them under Routes & costs > Customer locations.`;
  return null;
}

/** Computes the route of the CURRENT stop order (depot -> stops -> depot) and stores per-leg distances with their basis. */
export async function computeTripRoute(tripId: string, actorId: string): Promise<MutationResult<{ basis: string; distanceKm: number; note: string }>> {
  const route = await loadTripRoute(tripId);
  if (!route) return fail(404, "Trip not found.");
  if (route.status === "CANCELLED") return fail(409, "A cancelled trip is not routed.");
  const problem = readiness(route);
  if (problem) return fail(409, problem);
  const path: LatLng[] = [route.depot!.point, ...route.stops.map((s) => s.point!), route.depot!.point];
  const result = await routePath(path);
  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < route.stops.length; i += 1) {
      const leg = result.legs[i];
      await tx.tripStop.update({ where: { id: route.stops[i].stopId }, data: { legDistanceKm: leg.distanceKm, legDurationMin: leg.durationMin, legBasis: result.basis } });
    }
    await tx.trip.update({
      where: { id: tripId },
      data: { routedDistanceKm: result.distanceKm, routedDurationMin: result.durationMin, routedBasis: result.basis, routedProvider: result.provider, routedAt: new Date(), depotId: route.depot!.id },
    });
    await tx.auditEvent.create({ data: { actorId, action: "TRIP_ROUTE_COMPUTED", entityType: "Trip", entityId: tripId, afterData: { basis: result.basis, provider: result.provider, distanceKm: result.distanceKm, fromCache: result.fromCache } } });
  });
  return { ok: true, basis: result.basis, distanceKm: result.distanceKm, note: result.note };
}

export type StopOrderSuggestion =
  | { ok: false; message: string }
  | { ok: true; basis: "ESTIMATED"; roadFactorPercent: number; currentKm: number; suggestedKm: number; differenceKm: number; current: { stopId: string; label: string }[]; suggested: { stopId: string; label: string }[]; sameOrder: boolean };

/**
 * Nearest-neighbour + 2-opt on ESTIMATED distances (the same basis for both
 * orders, so the comparison is like for like). The difference is the
 * computed difference between the two estimated tours, not a promised saving.
 */
export async function suggestTripStopOrder(tripId: string): Promise<StopOrderSuggestion> {
  const route = await loadTripRoute(tripId);
  if (!route) return { ok: false, message: "Trip not found." };
  const problem = readiness(route);
  if (problem) return { ok: false, message: problem };
  if (route.stops.length < 2) return { ok: false, message: "A trip with one stop has only one possible order." };
  const factor = (await getSettingValues())["routing.estimatedRoadFactorPercent"] ?? 100;
  const points = [route.depot!.point, ...route.stops.map((s) => s.point!)];
  const dist = estimatedDistanceFn(points, factor);
  const current = route.stops.map((_, i) => i + 1);
  const suggested = suggestStopOrder(route.stops.length, dist, true);
  const currentKm = round2(tourLength(current, dist, true));
  const suggestedKm = round2(tourLength(suggested, dist, true));
  return {
    ok: true,
    basis: "ESTIMATED",
    roadFactorPercent: factor,
    currentKm,
    suggestedKm,
    differenceKm: round2(currentKm - suggestedKm),
    current: current.map((i) => ({ stopId: route.stops[i - 1].stopId, label: route.stops[i - 1].label })),
    suggested: suggested.map((i) => ({ stopId: route.stops[i - 1].stopId, label: route.stops[i - 1].label })),
    sameOrder: suggested.every((v, i) => v === current[i]),
  };
}

/** Re-sequences a PLANNED trip's stops. Inactive stops keep their relative place at the end. Clears the stored route (it described the old order). */
export async function applyTripStopOrder(tripId: string, stopIds: string[], reason: string | undefined, actorId: string): Promise<MutationResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
    const trip = await tx.trip.findUnique({ where: { id: tripId }, select: { status: true, stops: { orderBy: { sequence: "asc" }, select: { id: true, sequence: true, label: true } } } });
    if (!trip) return fail(404, "Trip not found.");
    if (trip.status !== "PLANNED") return fail(409, "Stops can only be re-ordered before the trip departs.");
    const all = trip.stops.map((s) => s.id);
    const given = new Set(stopIds);
    if (given.size !== stopIds.length || stopIds.some((id) => !all.includes(id))) return fail(400, "The stop list does not match this trip.");
    const finalOrder = [...stopIds, ...all.filter((id) => !given.has(id))];
    // Two passes so the (tripId, sequence) unique index is never violated mid-update.
    for (let i = 0; i < finalOrder.length; i += 1) await tx.tripStop.update({ where: { id: finalOrder[i] }, data: { sequence: -(i + 1) } });
    for (let i = 0; i < finalOrder.length; i += 1) await tx.tripStop.update({ where: { id: finalOrder[i] }, data: { sequence: i + 1, legDistanceKm: null, legDurationMin: null, legBasis: null } });
    await tx.trip.update({ where: { id: tripId }, data: { routedDistanceKm: null, routedDurationMin: null, routedBasis: null, routedProvider: null, routedAt: null } });
    await tx.auditEvent.create({
      data: { actorId, action: "TRIP_STOPS_REORDERED", entityType: "Trip", entityId: tripId, beforeData: { order: trip.stops.map((s) => s.label) }, afterData: { order: finalOrder.map((id) => trip.stops.find((s) => s.id === id)!.label), reason: reason ?? null } },
    });
    return { ok: true as const };
  });
}

export async function setTripCorridor(tripId: string, corridorId: string | null, depotId: string | null | undefined, actorId: string): Promise<MutationResult> {
  const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { corridorId: true, depotId: true, status: true } });
  if (!trip) return fail(404, "Trip not found.");
  if (trip.status === "CANCELLED") return fail(409, "A cancelled trip cannot be changed.");
  if (corridorId && !(await prisma.corridor.findFirst({ where: { id: corridorId, isActive: true }, select: { id: true } }))) return fail(400, "Choose an active corridor.");
  if (depotId && !(await prisma.depot.findFirst({ where: { id: depotId, isActive: true }, select: { id: true } }))) return fail(400, "Choose an active depot.");
  const data: Prisma.TripUncheckedUpdateInput = { corridorId };
  if (depotId !== undefined && depotId !== trip.depotId) Object.assign(data, { depotId, routedDistanceKm: null, routedDurationMin: null, routedBasis: null, routedProvider: null, routedAt: null });
  await prisma.$transaction([
    prisma.trip.update({ where: { id: tripId }, data }),
    prisma.auditEvent.create({ data: { actorId, action: "TRIP_CORRIDOR_SET", entityType: "Trip", entityId: tripId, beforeData: { corridorId: trip.corridorId, depotId: trip.depotId }, afterData: { corridorId, depotId: depotId === undefined ? trip.depotId : depotId } } }),
  ]);
  return { ok: true };
}

export type ConsolidationCandidate = { orderId: string; orderReference: string; customerName: string; locationLabel: string; addedKm: number; insertAfter: string };

/**
 * Orders that are invoiced and not yet dispatched, with a confirmed pin,
 * ranked by the extra ESTIMATED km of adding them to this trip's current
 * order at the cheapest point. Only for PLANNED trips. A suggestion list --
 * nothing is moved.
 */
export async function consolidationCandidates(tripId: string, includeDemo: boolean): Promise<{ ok: true; basis: "ESTIMATED"; candidates: ConsolidationCandidate[]; withoutPin: number } | { ok: false; message: string }> {
  const route = await loadTripRoute(tripId);
  if (!route) return { ok: false, message: "Trip not found." };
  if (route.status !== "PLANNED") return { ok: false, message: "Consolidation is suggested only before departure." };
  const problem = readiness(route);
  if (problem) return { ok: false, message: problem };
  const factor = (await getSettingValues())["routing.estimatedRoadFactorPercent"] ?? 100;
  const orders = await prisma.customerOrder.findMany({
    where: {
      status: "READY_TO_INVOICE",
      ...(includeDemo ? {} : { isDemo: false }),
      matchedSapInvoices: { some: { isCancelledOrReversed: false } },
      dispatchRecords: { none: { status: { not: "CANCELLED" } } },
    },
    take: 500,
    orderBy: { createdAt: "asc" },
    select: { id: true, reference: true, customer: { select: { name: true } }, customerLocation: { select: { label: true, latitude: true, longitude: true, geoBasis: true } } },
  });
  const pinned = orders.filter((o) => o.customerLocation?.geoBasis === "ACTUAL_PIN" && o.customerLocation.latitude !== null && o.customerLocation.longitude !== null);
  const basePoints: LatLng[] = [route.depot!.point, ...route.stops.map((s) => s.point!)];
  const current = route.stops.map((_, i) => i + 1);
  const candidates = pinned.map((o) => {
    const points = [...basePoints, { lat: Number(o.customerLocation!.latitude), lng: Number(o.customerLocation!.longitude) }];
    const dist = estimatedDistanceFn(points, factor);
    const ins = cheapestInsertion(current, points.length - 1, dist, true);
    return { orderId: o.id, orderReference: o.reference, customerName: o.customer.name, locationLabel: o.customerLocation!.label, addedKm: ins.addedKm, insertAfter: ins.position === 0 ? "the depot" : route.stops[ins.position - 1].label };
  });
  candidates.sort((a, b) => a.addedKm - b.addedKm || a.orderReference.localeCompare(b.orderReference));
  return { ok: true, basis: "ESTIMATED", candidates, withoutPin: orders.length - pinned.length };
}

/**
 * Adds a STANDARD running-cost line: km x the vehicle's running cost per km
 * effective on the departure date (or today if not departed), on the chosen
 * distance basis. Refuses when that distance or the rate is missing --
 * nothing is assumed.
 */
export async function applyStandardRunningCost(tripId: string, distanceBasis: "ACTUAL" | "ROUTED" | "ESTIMATED", actorId: string): Promise<MutationResult<{ amount: string; currency: string }>> {
  const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { id: true, status: true, isDemo: true, vehicleId: true, departedAt: true, odometerStartKm: true, odometerEndKm: true, routedDistanceKm: true, routedBasis: true } });
  if (!trip) return fail(404, "Trip not found.");
  if (trip.status === "CANCELLED") return fail(409, "A cancelled trip carries no cost.");
  let km: Prisma.Decimal | null = null;
  if (distanceBasis === "ACTUAL") {
    const odo = odometerDistance(trip.odometerStartKm, trip.odometerEndKm);
    km = odo.ok && odo.km !== null ? new Prisma.Decimal(odo.km) : null;
    if (!km) return fail(409, "No odometer distance yet: record the start and return readings first.");
  } else {
    if (!trip.routedDistanceKm || trip.routedBasis !== distanceBasis) return fail(409, `No ${distanceBasis.toLowerCase()} distance stored for this trip. Compute the route first.`);
    km = trip.routedDistanceKm;
  }
  const onDate = trip.departedAt ?? new Date();
  const rate = await prisma.vehicleCostRate.findFirst({ where: { vehicleId: trip.vehicleId, runningCostPerKm: { not: null }, effectiveFrom: { lte: onDate } }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }] });
  if (!rate || !rate.runningCostPerKm) return fail(409, "This vehicle has no running cost per km effective on the trip date. Add one under Routes & costs > Vehicle rates.");
  const existing = await prisma.tripCostLine.findFirst({ where: { tripId, category: "VEHICLE_RUNNING", basis: "STANDARD", voidedAt: null }, select: { id: true } });
  if (existing) return fail(409, "A standard running-cost line already exists on this trip. Void it first to replace it.");
  const amount = km.times(rate.runningCostPerKm).toDecimalPlaces(2);
  await prisma.$transaction(async (tx) => {
    const line = await tx.tripCostLine.create({
      data: { tripId, category: "VEHICLE_RUNNING", basis: "STANDARD", currency: rate.currency, amount, quantity: km!, unit: "km", rate: rate.runningCostPerKm!, isDemo: trip.isDemo, description: `${km!.toFixed(2)} km (${distanceBasis.toLowerCase()}) x ${rate.runningCostPerKm!.toFixed(4)} ${rate.currency}/km, rate effective ${rate.effectiveFrom.toISOString().slice(0, 10)}`, enteredById: actorId },
    });
    await tx.auditEvent.create({ data: { actorId, action: "TRIP_STANDARD_RUNNING_COST_ADDED", entityType: "Trip", entityId: tripId, afterData: { costLineId: line.id, km: km!.toFixed(2), distanceBasis, rate: rate.runningCostPerKm!.toFixed(4), currency: rate.currency, amount: amount.toFixed(2) } } });
  });
  return { ok: true, amount: amount.toFixed(2), currency: rate.currency };
}
