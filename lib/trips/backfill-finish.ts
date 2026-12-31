import { prisma } from "@/lib/prisma";
import { createOrderFromInvoice, offerOrderFromInvoice } from "@/lib/invoice-first/order-from-invoice";
import { deriveAdvanceState } from "@/lib/trips/cash";
import { TRIP_EXPENSE_CATEGORIES } from "@/lib/trips/constants";
import { settleTrip } from "@/lib/trips/service";
import { customerMatches, decideRows, invoiceDigits, type SheetFile } from "@/lib/trips/backfill-core";
import { isConnectionError, sheetMarker, type SheetPlan } from "@/lib/trips/backfill";

/**
 * Milestone 87 -- the two steps around recording paper despatch sheets (lib/trips/backfill.ts): an order for goods that
 * left with none, and settling the trips once their cash is accounted for. Both use the same functions as the screens.
 */
type Actor = { id: string; role: string };

export type OrderToCreate = { sheetId: string; invoiceId: string; invoice: string; customer: string; po: string | null; total: string; /** Null: it can be created. */ refused: string | null };

/** Verified invoices on the sheets that have no order. Never one whose customer still has an open order waiting: that is probably its order. */
export async function ordersToCreate(file: SheetFile): Promise<OrderToCreate[]> {
  const decisions = decideRows(file.sheets);
  const free = await prisma.sapInvoice.findMany({
    where: { isCancelledOrReversed: false, isDemo: false, assignedOrderId: null, lines: { some: {}, every: { matchedOrderId: null } } },
    select: { id: true, sapDocNum: true, sapOrderReference: true, currencyCode: true, lines: { select: { grossAmount: true } }, matchedCustomer: { select: { name: true, locations: { where: { isActive: true }, select: { label: true, city: true } } } } },
  });
  const out: OrderToCreate[] = [];
  for (const sheet of file.sheets) {
    for (const { row, skip } of decisions.get(sheet.id)!) {
      if (skip) continue;
      const found = free.filter((i) => invoiceDigits(i.sapDocNum) === row.invoice);
      if (found.length !== 1) continue;
      const inv = found[0]!;
      const places = [inv.matchedCustomer?.name, ...(inv.matchedCustomer?.locations.flatMap((l) => [l.label, l.city]) ?? [])].filter(Boolean).join(" ");
      let refused = row.noCopy ?? null;
      if (!refused && inv.matchedCustomer && !customerMatches(row.customer, places)) refused = `the sheet says "${row.customer}" but the invoice is for ${inv.matchedCustomer.name}: check the number`;
      if (!refused) {
        const offer = (await offerOrderFromInvoice(inv.id))!;
        if (offer.state === "BLOCKED") refused = offer.why;
        else if (offer.waiting.length) refused = `its customer has an open order without an invoice (${offer.waiting.map((w) => w.label).join("; ")}): choose that order on the invoice, or create one there by hand`;
      }
      const sums = inv.lines.reduce((s, l) => s + Number(l.grossAmount ?? 0), 0);
      out.push({ sheetId: sheet.id, invoiceId: inv.id, invoice: inv.sapDocNum, customer: row.customer, po: inv.sapOrderReference?.trim() || null, total: `${inv.currencyCode ?? ""} ${sums.toFixed(2)}`.trim(), refused });
    }
  }
  return out;
}

export async function createSheetOrders(list: readonly OrderToCreate[], actor: Actor): Promise<{ invoice: string; ok: boolean; message: string }[]> {
  const out = [];
  for (const o of list) {
    if (o.refused) continue;
    const r = await createOrderFromInvoice(o.invoiceId, `The goods left on despatch sheet ${o.sheetId} and no order had been entered.`, actor);
    out.push({ invoice: o.invoice, ok: r.ok, message: r.ok ? r.reference : r.message });
  }
  return out;
}

/** Rows that may still belong on the trip, the held ones too. A settled trip takes no more orders, so these are decided first. */
export const missingRows = (plan: SheetPlan) =>
  plan.left.filter((l) => l.invoice !== "(blank)" && !/^(marked reversed|not delivered:|written twice|order \S+ is already dispatched)/.test(l.reason));

export type SettlePlan = { sheetId: string; tripId: string; reference: string; lines: { category: string; currency: string; amount: string }[]; missing: string[]; refused: string | null };

/** What settling would record: the cash given on each trip, as spent. recorded: the sheets were just applied, so an order still ready is one that failed. */
export async function planSettlement(plans: readonly SheetPlan[], leaveMissing: boolean, recorded = false): Promise<SettlePlan[]> {
  const out: SettlePlan[] = [];
  for (const plan of plans) {
    const trip = await prisma.trip.findFirst({
      where: { notes: { contains: sheetMarker(plan.sheet.id) }, status: { not: "CANCELLED" } },
      select: { id: true, reference: true, status: true, cashAdvances: { where: { voidedAt: null }, select: { currency: true, amount: true, purpose: true, approvalRequestId: true, voidedAt: true } } },
    });
    if (!trip || trip.status === "SETTLED") continue;
    const requests = new Map((await prisma.approvalRequest.findMany({ where: { id: { in: trip.cashAdvances.flatMap((a) => a.approvalRequestId ?? []) } }, select: { id: true, status: true } })).map((r) => [r.id, r.status as string]));
    const states = trip.cashAdvances.map((a) => ({ ...a, state: deriveAdvanceState(a, a.approvalRequestId ? (requests.get(a.approvalRequestId) ?? null) : null) }));
    const lines = states
      .filter((a) => a.state === "ISSUED" && a.amount.greaterThan(0))
      .map((a) => ({ category: (TRIP_EXPENSE_CATEGORIES as readonly string[]).includes(a.purpose) ? a.purpose : "OTHER", currency: a.currency, amount: a.amount.toFixed(2) }));
    const missing = missingRows(plan).map((l) => l.invoice);
    const refused =
      trip.status !== "COMPLETED" ? `its trip is ${trip.status.toLowerCase()}: it must be back, with every delivery recorded`
      : states.some((a) => a.state === "PENDING_APPROVAL") ? "a cash advance waits for approval"
      : recorded && plan.orders.length ? `not added to it: ${plan.orders.map((o) => o.reference).join(", ")}`
      : missing.length && !leaveMissing ? `still missing on it: ${missing.join(", ")}`
      : null;
    out.push({ sheetId: plan.sheet.id, tripId: trip.id, reference: trip.reference, lines, missing, refused });
  }
  return out;
}

/**
 * Records the cash given as fully spent with none returned. Only on the word of the person running it (--all-cash-spent):
 * no sheet shows what was spent. A different spend is entered later as a correction on the trip.
 */
export async function settleSheets(list: readonly SettlePlan[], settledById: string, sameUserOverrideReason?: string): Promise<{ sheetId: string; ok: boolean; message: string }[]> {
  const out = [];
  for (const s of list) {
    if (s.refused) continue;
    const r = await settleTrip(
      s.tripId,
      {
        lines: s.lines.map((l) => ({ category: l.category as (typeof TRIP_EXPENSE_CATEGORIES)[number], paymentMethod: "CASH" as const, currency: l.currency as "USD", amount: l.amount, description: "Cash given, taken as fully spent" })),
        cashReturns: [],
        notes: `Settled from the paper despatch sheet: the cash given is taken as fully spent, no receipts entered.${s.missing.length ? ` Not on this trip: invoices ${s.missing.join(", ")}.` : ""}`,
        sameUserOverrideReason,
      },
      settledById,
    ).catch((error: unknown) => {
      if (!isConnectionError(error)) throw error;
      return { ok: false as const, message: "the connection to the database was lost. Run the same command again: a trip already settled is left alone" };
    });
    out.push({ sheetId: s.sheetId, ok: r.ok, message: r.ok ? `${s.reference} settled` : `${s.reference}: ${r.message}` });
  }
  return out;
}
