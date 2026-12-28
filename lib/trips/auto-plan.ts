import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { getSettingValues } from "@/lib/admin/settings-store";
import { invalidateApprovalRequest } from "@/lib/approvals/requests";
import { businessDate } from "@/lib/contribution/line-unit-cost";
import { applyTripStopOrder, computeTripRoute, setTripCorridor, suggestTripStopOrder } from "@/lib/maps/trip-route";
import { buildRuns, groupRoutes, NOT_FOR_HIRED, pickCorridor, routesOf, runCash, suggestCrew, type CrewIdea, type PastTrip, type Run } from "@/lib/trips/auto-plan-core";
import { loadPlanDefaults } from "@/lib/trips/defaults";
import { addOrdersToTrip, listPlannableOrders, type PlannableOrder } from "@/lib/trips/plan";
import { loadPlanRates } from "@/lib/trips/rates";
import { rateDateFor } from "@/lib/trips/rates-core";
import { rememberOwnershipTx } from "@/lib/trips/ownership";
import { assertCanRecordAdvances, lockTrip, recordAdvancesTx, TripRuleError, type TripResult } from "@/lib/trips/service";

/** Milestone 69 -- trips made ready on the dispatch page, orders that join an open trip by themselves, routes and truck ownership. */

const PAST_DAYS = 180;
const DAY_MS = 86_400_000;

async function loadPast(isDemo = false): Promise<PastTrip[]> {
  const rows = await prisma.trip.findMany({
    where: { isDemo, status: { in: ["DEPARTED", "COMPLETED", "SETTLED"] }, departedAt: { gte: new Date(Date.now() - PAST_DAYS * DAY_MS) } },
    orderBy: { departedAt: "desc" },
    take: 300,
    select: { id: true, reference: true, departedAt: true, vehicleId: true, driverId: true, assistantId: true, secondAssistantId: true, corridorId: true, stops: { select: { label: true, customerLocationId: true } } },
  });
  return rows.map((t) => ({ id: t.id, reference: t.reference, date: t.departedAt!.toISOString(), vehicleId: t.vehicleId, driverId: t.driverId, assistantId: t.assistantId, secondAssistantId: t.secondAssistantId, corridorId: t.corridorId, places: t.stops.map((s) => s.label), locationIds: t.stops.flatMap((s) => (s.customerLocationId ? [s.customerLocationId] : [])) }));
}

const loadCorridors = () => prisma.corridor.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, description: true } });

/** The diesel price in force on a day (Routes & costs, Fuel prices). */
async function dieselPrice(day: string): Promise<string | null> {
  const p = await prisma.fuelPrice.findFirst({ where: { currency: "USD", effectiveFrom: { lte: new Date(`${day}T00:00:00.000Z`) } }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { pricePerLitre: true } });
  return p ? p.pricePerLitre.toFixed(2) : null;
}

/** Everything an address may say about where it is: "TM CHINHOYI" often names the town when the address does not. */
const placeOf = (o: { customerName: string; locationLabel: string | null }) => `${o.customerName} ${o.locationLabel ?? ""}`;

type OpenTrip = { id: string; reference: string; day: string | null; vehicle: string; vehicleId: string; routeIds: string[] };
async function loadOpenTrips(routes: Parameters<typeof routesOf>[0], isDemo = false): Promise<OpenTrip[]> {
  const rows = await prisma.trip.findMany({ where: { status: "PLANNED", isDemo }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, reference: true, plannedDepartureAt: true, vehicleId: true, vehicle: { select: { registrationNumber: true } }, stops: { select: { label: true } } } });
  return rows.map((t) => ({ id: t.id, reference: t.reference, day: t.plannedDepartureAt ? businessDate(t.plannedDepartureAt) : null, vehicle: t.vehicle.registrationNumber, vehicleId: t.vehicleId, routeIds: routesOf(routes, t.stops.map((s) => s.label)) }));
}

export type BoardOrder = PlannableOrder & { place: string };
export type BoardRun = Run<BoardOrder> & { routeNames: string[]; crew: CrewIdea | null; openTrips: { id: string; reference: string; vehicle: string }[] };
export type DispatchBoard = { runs: BoardRun[]; orders: PlannableOrder[]; truncated: boolean; today: string } & Awaited<ReturnType<typeof loadRunTools>>;

/** What a run card needs to work out its costs: the same rates Plan trip uses. */
async function loadRunTools() {
  const [planRates, defaults, settings, vehicles, people] = await Promise.all([
    loadPlanRates(),
    loadPlanDefaults(),
    getSettingValues(),
    prisma.vehicle.findMany({ where: { status: "ACTIVE", isDemo: false }, orderBy: { registrationNumber: "asc" }, select: { id: true, registrationNumber: true, isHired: true, hiredFrom: true, hireRateUsd: true } }),
    prisma.personnel.findMany({ where: { status: "ACTIVE", role: { in: ["DRIVER", "DRIVER_ASSISTANT"] }, isDemo: false }, orderBy: { name: "asc" }, select: { id: true, name: true, role: true } }),
  ]);
  return {
    routes: planRates.routes,
    rates: planRates.rates,
    allowances: defaults.allowances,
    fuelPrice: await dieselPrice(planRates.today),
    vehicles: vehicles.map((v) => ({ id: v.id, label: v.registrationNumber, isHired: v.isHired, hiredFrom: v.hiredFrom, hireRate: v.hireRateUsd ? v.hireRateUsd.toFixed(2) : (settings["trips.hiredTruckRateUsd"] ?? 0) > 0 ? Number(settings["trips.hiredTruckRateUsd"]).toFixed(2) : "" })),
    drivers: people.filter((p) => p.role === "DRIVER").map((p) => ({ id: p.id, label: p.name })),
    assistants: people.filter((p) => p.role === "DRIVER_ASSISTANT").map((p) => ({ id: p.id, label: p.name })),
  };
}

export async function loadDispatchBoard(): Promise<DispatchBoard> {
  const [plannable, tools, past, corridors] = await Promise.all([listPlannableOrders(false, false), loadRunTools(), loadPast(), loadCorridors()]);
  const open = await loadOpenTrips(tools.routes);
  const today = businessDate(new Date());
  const groups = groupRoutes(tools.routes, corridors, past);
  const runs = buildRuns(plannable.orders.map((o) => ({ ...o, place: placeOf(o) })), tools.routes, groups, today);
  const routeName = new Map(tools.routes.map((r) => [r.id, r.name]));
  const vehicles = new Set(tools.vehicles.map((v) => v.id));
  const drivers = new Set(tools.drivers.map((v) => v.id));
  const assistants = new Set(tools.assistants.map((v) => v.id));
  const usable = past.filter((t) => vehicles.has(t.vehicleId) && drivers.has(t.driverId) && assistants.has(t.assistantId)).map((t) => ({ ...t, secondAssistantId: t.secondAssistantId && assistants.has(t.secondAssistantId) ? t.secondAssistantId : null }));
  const taken = new Map<string, Set<string>>();
  return {
    ...tools,
    orders: plannable.orders,
    truncated: plannable.truncated,
    today,
    runs: runs.map((r) => {
      const busy = taken.get(r.date) ?? new Set(open.map((t) => t.vehicleId));
      const crew = suggestCrew(r.routeIds, tools.routes, usable, busy);
      if (crew) busy.add(crew.vehicleId);
      taken.set(r.date, busy);
      const mine = new Set(r.routeIds.map((id) => groups.get(id)));
      return { ...r, routeNames: r.routeIds.map((id) => routeName.get(id) ?? ""), crew, openTrips: open.filter((t) => (t.day === null || t.day === r.date) && t.routeIds.some((id) => mine.has(groups.get(id)))).map(({ id, reference, vehicle }) => ({ id, reference, vehicle })) };
    }),
  };
}

/**
 * After an order is compared: when exactly one trip that has not left goes the same way on the order's delivery date,
 * the order joins it. Anything less certain is left for the dispatch page. Never throws: the comparison stands.
 */
export async function joinOpenTrip(orderId: string, actorId: string): Promise<{ tripId: string; reference: string } | null> {
  try {
    if ((await getSettingValues())["trips.addComparedOrders"] === 0) return null;
    const o = await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { isDemo: true, requestedDeliveryDate: true, deliveryAddress: true, customer: { select: { name: true } }, customerLocation: { select: { label: true, addressLine1: true, city: true } } } });
    if (!o?.requestedDeliveryDate) return null;
    const { routes } = await loadPlanRates();
    const mine = routesOf(routes, [`${o.customer.name} ${o.customerLocation ? [o.customerLocation.label, o.customerLocation.addressLine1, o.customerLocation.city].filter(Boolean).join(", ") : (o.deliveryAddress ?? "")}`]);
    if (mine.length === 0) return null;
    const [open, past, corridors] = await Promise.all([loadOpenTrips(routes, o.isDemo), loadPast(o.isDemo), loadCorridors()]);
    const groups = groupRoutes(routes, corridors, past);
    const groupIds = new Set(mine.map((id) => groups.get(id)));
    const day = o.requestedDeliveryDate.toISOString().slice(0, 10);
    const same = open.filter((t) => t.day === day && t.routeIds.some((id) => groupIds.has(groups.get(id))));
    if (same.length !== 1) return null;
    const r = await addOrdersToTrip(same[0]!.id, [orderId], actorId);
    if (!r.ok) return null;
    await autoRouteTrip(same[0]!.id, actorId);
    return { tripId: same[0]!.id, reference: same[0]!.reference };
  } catch (error) {
    console.error(`Adding order ${orderId} to an open trip failed:`, error);
    return null;
  }
}

const AUTO_ORDER = "Automatic: shortest order of the drops";
const AUTO_NEAREST = "Automatic: nearest drop first";

/**
 * Corridor, order of the drops and distance of a trip that has not left. A corridor or an order a person chose is
 * kept. Drops without a confirmed pin cannot be measured: they are ordered by the usual distance from the depot when
 * every drop has one, and the trip page keeps naming what is not pinned. Best effort: the trip stands without it.
 */
export async function autoRouteTrip(tripId: string, actorId: string): Promise<void> {
  try {
    const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { status: true, isDemo: true, corridorId: true, stops: { orderBy: { sequence: "asc" }, select: { id: true, label: true, customerLocationId: true, customerLocation: { select: { tripDefault: { select: { distanceFromDepotKm: true } } } }, dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { id: true } } } } } });
    if (!trip || trip.status !== "PLANNED") return;
    const stops = trip.stops.filter((s) => s.dispatchRecords.length > 0);
    if (!trip.corridorId) {
      const [{ routes }, corridors, past] = await Promise.all([loadPlanRates(), loadCorridors(), loadPast(trip.isDemo)]);
      const pick = pickCorridor({ places: stops.map((s) => s.label), locationIds: stops.flatMap((s) => (s.customerLocationId ? [s.customerLocationId] : [])), routes, corridors, past });
      if (pick) await setTripCorridor(tripId, pick.corridorId, undefined, actorId);
    }
    const byHand = await prisma.auditEvent.findFirst({ where: { action: "TRIP_STOPS_REORDERED", entityType: "Trip", entityId: tripId }, orderBy: { createdAt: "desc" }, select: { afterData: true } });
    const reason = (byHand?.afterData as { reason?: string | null } | null)?.reason ?? null;
    if ((!byHand || (reason ?? "").startsWith("Automatic:")) && stops.length > 1) {
      const s = await suggestTripStopOrder(tripId);
      if (s.ok) {
        if (!s.sameOrder && s.differenceKm > 0) await applyTripStopOrder(tripId, s.suggested.map((x) => x.stopId), AUTO_ORDER, actorId);
      } else {
        const km = stops.map((x) => ({ id: x.id, km: x.customerLocation?.tripDefault?.distanceFromDepotKm ?? null }));
        const sorted = km.every((x) => x.km !== null) ? [...km].sort((a, b) => a.km!.comparedTo(b.km!)) : km;
        if (sorted.some((x, i) => x.id !== km[i]!.id)) await applyTripStopOrder(tripId, sorted.map((x) => x.id), AUTO_NEAREST, actorId);
      }
    }
    await computeTripRoute(tripId, actorId); // answers with a reason when a drop is not pinned; nothing is stored then
  } catch (error) {
    console.error(`Routing trip ${tripId} automatically failed:`, error);
  }
}

/**
 * Marks a trip's truck as hired or ours and corrects the costs that follow from it. Before the trip leaves, the crew's
 * cash is corrected too (a hired driver gets no allowance, tolls or meals from us; our own crew gets the standard
 * ones). Once it has left, that cash is in people's hands: only the hire changes, and a driver allowance stops it.
 */
export async function setTripOwnership(tripId: string, input: { hired: boolean; hireAmount?: string; hiredFrom?: string }, userId: string): Promise<TripResult<{ changes: string[] }>> {
  const allowed = await assertCanRecordAdvances(userId);
  if (!allowed.ok) return allowed;
  const [trip, tools] = await Promise.all([
    prisma.trip.findUnique({ where: { id: tripId }, select: { plannedDepartureAt: true, vehicle: { select: { id: true, registrationNumber: true, hiredFrom: true } }, stops: { select: { label: true } } } }),
    loadRunTools(),
  ]);
  if (!trip) return { ok: false, status: 404, message: "Trip not found." };
  const day = rateDateFor(trip.plannedDepartureAt ?? new Date());
  try {
    const changes = await prisma.$transaction(async (tx) => {
      const t = await lockTrip(tx, tripId, "ADD_COST");
      if (t.status === "SETTLED") throw new TripRuleError(409, "This trip is settled. Correct its costs on the trip page.");
      const out: string[] = [];
      const hires = await tx.tripCostLine.findMany({ where: { tripId, category: "VEHICLE_HIRE", voidedAt: null }, select: { id: true, amount: true, currency: true, description: true } });
      const live = await tx.tripCashAdvance.findMany({ where: { tripId, voidedAt: null }, select: { id: true, purpose: true, currency: true, amount: true, approvalRequestId: true } });
      const hiredFrom = input.hiredFrom?.trim() || trip.vehicle.hiredFrom || `Owner of ${trip.vehicle.registrationNumber}`;
      const reason = input.hired ? "The truck is hired" : "The truck is ours";

      if (input.hired) {
        const rate = input.hireAmount || tools.vehicles.find((v) => v.id === trip.vehicle.id)?.hireRate || "";
        if (!(Number(rate) > 0)) throw new TripRuleError(400, "Enter the hire cost: no usual hire is set.");
        if (t.status !== "PLANNED" && live.some((a) => a.purpose === "DRIVER_ALLOWANCE")) throw new TripRuleError(409, "The driver was already given an allowance on this trip. Void it first: a hired truck's driver gets none.");
        const same = hires.length === 1 && hires[0]!.currency === "USD" && hires[0]!.amount.equals(rate);
        if (!same) {
          await voidHires(tx, tripId, hires, "Hire changed", userId);
          const line = await tx.tripCostLine.create({ data: { tripId, category: "VEHICLE_HIRE", basis: "ACTUAL", currency: "USD", amount: new Prisma.Decimal(rate), description: `Hired from ${hiredFrom}`.slice(0, 500), enteredById: userId, isDemo: t.isDemo }, select: { id: true } });
          await tx.auditEvent.create({ data: { actorId: userId, action: "TRIP_COST_LINE_ADDED", entityType: "Trip", entityId: tripId, afterData: { costLineId: line.id, category: "VEHICLE_HIRE", basis: "ACTUAL", currency: "USD", amount: new Prisma.Decimal(rate).toFixed(4) } } });
          out.push(`Hire USD ${new Prisma.Decimal(rate).toFixed(2)} added`);
        }
        if (t.status === "PLANNED") {
          for (const a of live.filter((x) => NOT_FOR_HIRED.has(x.purpose))) {
            await tx.tripCashAdvance.update({ where: { id: a.id }, data: { voidedAt: new Date(), voidedById: userId, voidReason: reason } });
            if (a.approvalRequestId && (await tx.tripCashAdvance.count({ where: { approvalRequestId: a.approvalRequestId, voidedAt: null } })) === 0) await invalidateApprovalRequest(tx, a.approvalRequestId, "Every advance line on this request was voided.");
            await tx.auditEvent.create({ data: { actorId: userId, action: "TRIP_ADVANCE_VOIDED", entityType: "Trip", entityId: tripId, beforeData: { advanceId: a.id, currency: a.currency, amount: a.amount.toFixed(2) }, afterData: { reason } } });
            out.push(`${a.purpose.replace(/_/g, " ").toLowerCase()} ${a.currency} ${a.amount.toFixed(2)} taken off`);
          }
        }
      } else {
        if (hires.length > 0) {
          await voidHires(tx, tripId, hires, reason, userId);
          out.push("Hire taken off");
        }
        if (t.status === "PLANNED" && hires.length > 0) {
          const cash = runCash({ routeIds: routesOf(tools.routes, trip.stops.map((s) => s.label)), routes: tools.routes, rates: tools.rates, day, hired: false, fuelPrice: tools.fuelPrice, allowances: new Map(tools.allowances.map((a) => [a.purpose, a.amount])), driverId: t.driverId, assistantIds: [] });
          const have = new Set(live.map((a) => a.purpose));
          const add = cash.lines.filter((l) => NOT_FOR_HIRED.has(l.purpose) && !have.has(l.purpose));
          if (add.length > 0) {
            await recordAdvancesTx(tx, t, { lines: add.map((l) => ({ currency: "USD", amount: l.amount, purpose: l.purpose, receivedById: t.driverId, standardRateId: l.standardRateId, standardQuantity: l.standardQuantity })) }, userId, { standardsOn: trip.plannedDepartureAt ?? new Date() });
            out.push(...add.map((l) => `${l.label} USD ${l.amount} added`));
          }
        }
      }
      await rememberOwnershipTx(tx, trip.vehicle.id, input.hired, input.hired ? hiredFrom : null, userId);
      return out;
    }, TRANSACTION_OPTIONS);
    return { ok: true, changes };
  } catch (error) {
    if (error instanceof TripRuleError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}

async function voidHires(tx: PrismaTransactionClient, tripId: string, hires: { id: string; amount: Prisma.Decimal; currency: string }[], reason: string, userId: string) {
  for (const h of hires) {
    await tx.tripCostLine.update({ where: { id: h.id }, data: { voidedAt: new Date(), voidedById: userId, voidReason: reason } });
    await tx.auditEvent.create({ data: { actorId: userId, action: "TRIP_COST_LINE_VOIDED", entityType: "Trip", entityId: tripId, beforeData: { costLineId: h.id, currency: h.currency, amount: h.amount.toFixed(4) }, afterData: { reason } } });
  }
}
