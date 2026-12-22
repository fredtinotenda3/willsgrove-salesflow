import "server-only";
import { prisma } from "@/lib/prisma";
import type { Window } from "@/lib/director/period";
import type { DeliveryIn, FlowEvent, FlowWip, ShortLine, TripStatusNow } from "@/lib/director/analysis";
import { getSettingValues } from "@/lib/admin/settings-store";
import { isSettlementOverdue } from "@/lib/trips/rules";

/**
 * Milestone 42 -- read-only queries behind Flow, Supply, Customers and Insights. Nothing is written; demo rows are
 * excluded unless asked. Every money value is USD at the order line's approved (else customer) price; lines in other
 * currencies or without a price carry priceUsd = null and are counted, not valued.
 */

const H = 3_600_000;

export async function flowEvents(w: Window, includeDemo: boolean): Promise<FlowEvent[]> {
  // A step belongs to an order: demo exclusion goes by the ORDER's flag (picking and dispatch rows do not always carry their own).
  const demoOrder = includeDemo ? {} : { order: { isDemo: false } };
  const range = { gte: w.from, lt: w.to };
  const orderSel = { id: true, reference: true, customer: { select: { name: true } } } as const;
  const [started, authorized, departed, delivered] = await Promise.all([
    prisma.pickingSession.findMany({ where: { startedAt: range, ...demoOrder }, select: { startedAt: true, order: { select: { ...orderSel, receivedAt: true, createdAt: true } } }, orderBy: { startedAt: "asc" } }),
    prisma.pickingSession.findMany({ where: { authorizedAt: range, ...demoOrder }, select: { startedAt: true, authorizedAt: true, order: { select: orderSel } } }),
    prisma.dispatchRecord.findMany({ where: { departedAt: range, status: { not: "CANCELLED" }, ...demoOrder }, select: { departedAt: true, pickingSession: { select: { authorizedAt: true } }, order: { select: orderSel } } }),
    prisma.deliveryRecord.findMany({ where: { recordedAt: range, ...(includeDemo ? {} : { dispatchRecord: { order: { isDemo: false } } }) }, select: { recordedAt: true, dispatchRecord: { select: { departedAt: true, order: { select: orderSel } } } } }),
  ]);
  const ev = (stage: FlowEvent["stage"], start: Date | null, end: Date | null, o: { id: string; reference: string; customer: { name: string } }): FlowEvent[] =>
    start && end ? [{ stage, start, end, orderId: o.id, reference: o.reference, customer: o.customer.name }] : [];

  const firstStart = new Map<string, (typeof started)[number]>();
  for (const s of started) if (!firstStart.has(s.order.id)) firstStart.set(s.order.id, s);
  return [
    ...[...firstStart.values()].flatMap((s) => ev("to-picking", s.order.receivedAt ?? s.order.createdAt, s.startedAt, s.order)),
    ...authorized.flatMap((s) => ev("picking", s.startedAt, s.authorizedAt, s.order)),
    ...departed.flatMap((d) => ev("to-departure", d.pickingSession?.authorizedAt ?? null, d.departedAt, d.order)),
    ...delivered.flatMap((d) => ev("on-road", d.dispatchRecord.departedAt, d.recordedAt, d.dispatchRecord.order)),
  ];
}

/** Orders sitting in each step right now, and how long the oldest has been there. */
export async function flowWip(now: Date, includeDemo: boolean): Promise<FlowWip> {
  const demo = includeDemo ? {} : { isDemo: false };
  const demoOrder = includeDemo ? {} : { order: { isDemo: false } };
  const notOut = { dispatchRecords: { none: { status: { in: ["DEPARTED", "DELIVERED"] as ("DEPARTED" | "DELIVERED")[] } } } };
  const [toPick, picking, toLeave, onRoad] = await Promise.all([
    prisma.customerOrder.findMany({ where: { status: { in: ["RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED"] }, ...notOut, ...demo }, select: { receivedAt: true, createdAt: true } }),
    prisma.pickingSession.findMany({ where: { status: { in: ["IN_PROGRESS", "COMPLETED"] }, order: { status: "PICKING", ...(includeDemo ? {} : { isDemo: false }) } }, select: { startedAt: true } }),
    prisma.customerOrder.findMany({ where: { status: "READY_TO_INVOICE", ...notOut, ...demo }, select: { pickingSessions: { where: { authorizedAt: { not: null } }, select: { authorizedAt: true }, orderBy: { authorizedAt: "desc" }, take: 1 } } }),
    prisma.dispatchRecord.findMany({ where: { status: "DEPARTED", deliveryRecord: null, ...demoOrder }, select: { departedAt: true } }),
  ]);
  const oldest = (dates: (Date | null | undefined)[]) => {
    const t = dates.filter((d): d is Date => d instanceof Date).map((d) => d.getTime());
    return t.length ? Math.round(((now.getTime() - Math.min(...t)) / H) * 10) / 10 : null;
  };
  return {
    "to-picking": { count: toPick.length, oldestHours: oldest(toPick.map((o) => o.receivedAt ?? o.createdAt)) },
    picking: { count: picking.length, oldestHours: oldest(picking.map((s) => s.startedAt)) },
    "to-departure": { count: toLeave.length, oldestHours: oldest(toLeave.map((o) => o.pickingSessions[0]?.authorizedAt)) },
    "on-road": { count: onRoad.length, oldestHours: oldest(onRoad.map((d) => d.departedAt)) },
  };
}

export async function shortLines(w: Window, includeDemo: boolean): Promise<ShortLine[]> {
  const demo = includeDemo ? {} : { isDemo: false };
  const lines = await prisma.pickingLine.findMany({
    where: { unavailableQuantity: { gt: 0 }, pickingSession: { startedAt: { gte: w.from, lt: w.to }, ...demo }, ...(includeDemo ? {} : { orderLine: { order: { isDemo: false } } }) },
    select: {
      requestedQuantity: true,
      foundQuantity: true,
      unavailableQuantity: true,
      orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, requestedUnitCode: true, originalProductDescription: true, product: { select: { itemName: true } }, order: { select: { id: true, reference: true, currency: true, customer: { select: { name: true } } } } } },
    },
    take: 5000,
  });
  return lines.map((l) => {
    const price = l.orderLine.approvedUnitPrice ?? l.orderLine.customerUnitPrice;
    return {
      orderId: l.orderLine.order.id,
      reference: l.orderLine.order.reference,
      customer: l.orderLine.order.customer.name,
      // Same naming as the Director's availability-by-product table, so the drill-down joins on it.
      product: l.orderLine.product?.itemName ?? l.orderLine.originalProductDescription,
      unit: l.orderLine.requestedUnitCode,
      requested: Number(l.requestedQuantity),
      found: Number(l.foundQuantity ?? 0),
      unavailable: Number(l.unavailableQuantity ?? 0),
      priceUsd: price !== null && l.orderLine.order.currency.toUpperCase() === "USD" ? Number(price) : null,
    };
  });
}

export async function deliveriesIn(w: Window, includeDemo: boolean): Promise<DeliveryIn[]> {
  const demo = includeDemo ? {} : { isDemo: false };
  const rows = await prisma.deliveryRecord.findMany({
    where: { recordedAt: { gte: w.from, lt: w.to }, ...demo, ...(includeDemo ? {} : { dispatchRecord: { order: { isDemo: false } } }) },
    select: {
      id: true,
      outcome: true,
      dispatchRecord: { select: { order: { select: { id: true, reference: true, currency: true, customer: { select: { name: true } } } } } },
      lines: {
        select: {
          acceptedQuantity: true,
          rejectedQuantity: true,
          rejectionReason: true,
          dispatchLine: { select: { dispatchedQuantity: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true, requestedUnitCode: true, originalProductDescription: true, product: { select: { itemName: true } } } } } },
        },
      },
    },
    take: 5000,
  });
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return rows.map((d) => {
    const o = d.dispatchRecord.order;
    const isUsd = o.currency.toUpperCase() === "USD";
    let dispatched = 0;
    let accepted = 0;
    let rejected = 0;
    let unpriced = 0;
    const rejections: NonNullable<DeliveryIn["rejections"]> = [];
    for (const l of d.lines) {
      const ol = l.dispatchLine.orderLine;
      const p = ol.approvedUnitPrice ?? ol.customerUnitPrice;
      const price = p !== null && isUsd ? Number(p) : null;
      const rq = Number(l.rejectedQuantity);
      // Milestone 44: every rejected line keeps its recorded reason, priced or not.
      if (rq > 0) rejections.push({ reason: l.rejectionReason, quantity: rq, unit: ol.requestedUnitCode, valueUsd: price === null ? null : r2(rq * price), product: ol.product?.itemName ?? ol.originalProductDescription });
      if (price === null) {
        unpriced += 1;
        continue;
      }
      dispatched += Number(l.dispatchLine.dispatchedQuantity) * price;
      accepted += Number(l.acceptedQuantity) * price;
      rejected += rq * price;
    }
    return { deliveryId: d.id, orderId: o.id, reference: o.reference, customer: o.customer.name, outcome: d.outcome, dispatchedUsd: r2(dispatched), acceptedUsd: r2(accepted), rejectedUsd: r2(rejected), unpricedLines: unpriced, rejections };
  });
}

/**
 * Milestone 44 -- trips right now: planned (and how many are past their planned departure), on the road (and the
 * longest out), back but not settled (and how many are past the settlement deadline from Settings). Live, read-only.
 */
export async function tripStatusNow(now: Date, includeDemo: boolean): Promise<TripStatusNow> {
  const settings = await getSettingValues();
  const dueHours = settings["trips.settlementDueHours"];
  const trips = await prisma.trip.findMany({
    where: { status: { in: ["PLANNED", "DEPARTED", "COMPLETED"] }, ...(includeDemo ? {} : { isDemo: false }) },
    select: { status: true, plannedDepartureAt: true, departedAt: true, returnedAt: true },
    take: 2000,
  });
  const out = trips.filter((t) => t.status === "DEPARTED");
  const departed = out.map((t) => t.departedAt?.getTime()).filter((x): x is number => typeof x === "number");
  return {
    planned: trips.filter((t) => t.status === "PLANNED").length,
    lateToLeave: trips.filter((t) => t.status === "PLANNED" && t.plannedDepartureAt !== null && t.plannedDepartureAt.getTime() < now.getTime()).length,
    out: out.length,
    oldestOutHours: departed.length ? Math.round(((now.getTime() - Math.min(...departed)) / H) * 10) / 10 : null,
    backNotSettled: trips.filter((t) => t.status === "COMPLETED").length,
    settlementOverdue: trips.filter((t) => isSettlementOverdue({ status: t.status, returnedAt: t.returnedAt, departedAt: t.departedAt }, dueHours, now)).length,
    settlementDueHours: dueHours,
  };
}
