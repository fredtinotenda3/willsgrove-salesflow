import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { Window } from "@/lib/director/period";

/**
 * Milestone 41 -- the two facts the briefing needs that the Director report did not load yet:
 *   - order VALUE received and approved in the window (the first two steps of the money ladder);
 *   - the orders waiting for approval now, with their value and age (the "Needs you" queue).
 * Read-only, USD only (other currencies counted), demo data excluded unless asked.
 */

const ZERO = new Prisma.Decimal(0);

type LineForValue = { requestedQuantity: Prisma.Decimal; approvedUnitPrice: Prisma.Decimal | null; customerUnitPrice: Prisma.Decimal | null };

export function valueLines(lines: readonly LineForValue[], preferApproved: boolean): { value: Prisma.Decimal; unpriced: number } {
  let value = ZERO;
  let unpriced = 0;
  for (const l of lines) {
    const price = preferApproved ? (l.approvedUnitPrice ?? l.customerUnitPrice) : (l.customerUnitPrice ?? l.approvedUnitPrice);
    if (price === null) {
      unpriced += 1;
      continue;
    }
    value = value.plus(l.requestedQuantity.times(price));
  }
  return { value, unpriced };
}

const LINE_SELECT = { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true } as const;

async function valueOf(where: Prisma.CustomerOrderWhereInput, preferApproved: boolean) {
  const orders = await prisma.customerOrder.findMany({ where, select: { currency: true, lines: { select: LINE_SELECT } } });
  let value = ZERO;
  let unpriced = 0;
  let other = 0;
  for (const o of orders) {
    if (o.currency.toUpperCase() !== "USD") {
      other += 1;
      continue;
    }
    const v = valueLines(o.lines, preferApproved);
    value = value.plus(v.value);
    unpriced += v.unpriced;
  }
  return { valueUsd: value.toFixed(2), orders: orders.length, unpricedLines: unpriced, otherCurrencyOrders: other };
}

export async function ladderOrderValues(w: Window, includeDemo: boolean) {
  const demo = includeDemo ? {} : { isDemo: false };
  const range = { gte: w.from, lt: w.to };
  const [ordered, approved] = await Promise.all([
    valueOf({ receivedAt: range, status: { notIn: ["CANCELLED", "DRAFT"] }, ...demo }, false),
    valueOf({ approvedAt: range, ...demo }, true),
  ]);
  return { ordered, approved };
}

/** Orders waiting for approval now (any receipt date), most valuable first. */
export async function ordersAwaitingApproval(now: Date, includeDemo: boolean, take = 50) {
  const demo = includeDemo ? {} : { isDemo: false };
  const orders = await prisma.customerOrder.findMany({
    where: { status: "READY_FOR_APPROVAL", ...demo },
    select: { id: true, reference: true, currency: true, createdAt: true, receivedAt: true, customer: { select: { name: true } }, lines: { select: LINE_SELECT } },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const rows = orders.map((o) => {
    const v = valueLines(o.lines, false);
    const usd = o.currency.toUpperCase() === "USD";
    return {
      id: o.id,
      reference: o.reference,
      customer: o.customer.name,
      valueUsd: usd && v.unpriced < o.lines.length ? v.value.toFixed(2) : null,
      ageDays: Math.floor((now.getTime() - (o.receivedAt ?? o.createdAt).getTime()) / 86400000),
    };
  });
  rows.sort((a, b) => Number(b.valueUsd ?? -1) - Number(a.valueUsd ?? -1) || b.ageDays - a.ageDays);
  return { total: orders.length, rows: rows.slice(0, take) };
}

/** SAP credit notes dated in the window (USD summed, other currencies counted). */
export async function creditNotesIn(includeDemo: boolean, localFrom: string, localToInclusive: string) {
  const notes = await prisma.creditNote.findMany({
    where: { creditNoteDate: { gte: new Date(`${localFrom}T00:00:00Z`), lte: new Date(`${localToInclusive}T00:00:00Z`) }, ...(includeDemo ? {} : { isDemo: false }) },
    select: { amount: true, currencyCode: true },
  });
  let usd = ZERO;
  let usdCount = 0;
  let other = 0;
  for (const c of notes) {
    if ((c.currencyCode ?? "").toUpperCase() === "USD") {
      usd = usd.plus(c.amount.abs());
      usdCount += 1;
    } else other += 1;
  }
  return { usd: usd.toFixed(2), usdCount, otherCurrency: other };
}

/**
 * Milestone 43 -- whether SalesFlow has ever recorded an order approval. No workflow sets `approvedAt` today (orders go
 * from received to picking), so the "Approved" rung is shown as Unavailable rather than as a zero that looks measured.
 */
export async function approvalIsRecorded(includeDemo: boolean): Promise<boolean> {
  const hit = await prisma.customerOrder.findFirst({ where: { approvedAt: { not: null }, ...(includeDemo ? {} : { isDemo: false }) }, select: { id: true } });
  return hit !== null;
}

/** Milestone 43 -- pending approval requests (quotation price exceptions, order and trip approvals), oldest first. */
export async function pendingApprovalRequests(now: Date, includeDemo: boolean, take = 20) {
  const rows = await prisma.approvalRequest.findMany({
    where: { status: "PENDING", ...(includeDemo ? {} : { isDemo: false }) },
    select: {
      id: true,
      module: true,
      createdAt: true,
      quotation: { select: { quotationNumber: true, currency: true, total: true, customer: { select: { name: true } } } },
      customerOrder: { select: { reference: true, customer: { select: { name: true } } } },
      trip: { select: { reference: true } },
    },
    orderBy: { createdAt: "asc" },
    take,
  });
  return rows.map((r) => ({
    id: r.id,
    module: r.module,
    record: r.quotation ? `${r.quotation.quotationNumber} · ${r.quotation.customer.name}` : r.customerOrder ? `${r.customerOrder.reference} · ${r.customerOrder.customer.name}` : r.trip ? r.trip.reference : "Approval request",
    valueUsd: r.quotation && r.quotation.currency.toUpperCase() === "USD" && r.quotation.total !== null ? r.quotation.total.toFixed(2) : null,
    ageDays: Math.floor((now.getTime() - r.createdAt.getTime()) / 86_400_000),
  }));
}

/**
 * Milestone 43 -- orders past their requested delivery date (Harare calendar date) and not yet delivered: no delivered
 * dispatch, not cancelled, rejected or draft. Valued at the order's prices in USD; most valuable first.
 */
export async function overdueDeliveries(today: string, includeDemo: boolean, take = 50) {
  const orders = await prisma.customerOrder.findMany({
    where: {
      requestedDeliveryDate: { lt: new Date(`${today}T00:00:00Z`) },
      status: { notIn: ["CANCELLED", "REJECTED", "DRAFT"] },
      dispatchRecords: { none: { status: "DELIVERED" } },
      ...(includeDemo ? {} : { isDemo: false }),
    },
    select: { id: true, reference: true, currency: true, requestedDeliveryDate: true, customer: { select: { name: true } }, lines: { select: LINE_SELECT } },
    take: 500,
  });
  const rows = orders.map((o) => {
    const v = valueLines(o.lines, true);
    const due = o.requestedDeliveryDate!.toISOString().slice(0, 10);
    return {
      id: o.id,
      reference: o.reference,
      customer: o.customer.name,
      due,
      daysLate: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000),
      valueUsd: o.currency.toUpperCase() === "USD" && v.unpriced < o.lines.length ? v.value.toFixed(2) : null,
    };
  });
  rows.sort((a, b) => Number(b.valueUsd ?? -1) - Number(a.valueUsd ?? -1) || b.daysLate - a.daysLate);
  return { total: orders.length, rows: rows.slice(0, take) };
}
