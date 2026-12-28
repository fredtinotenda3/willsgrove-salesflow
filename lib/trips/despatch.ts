import "server-only";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import type { TripResult } from "@/lib/trips/service";
import { buildSheetRows, checkDiesel, normaliseInvoiceNumber, type DespatchSheetInput, type DieselCheck, type SheetRow } from "@/lib/trips/despatch-core";

/** Milestone 60 -- reading and saving a trip's Despatch Sheet. */

export type DespatchSheet = {
  tripId: string;
  reference: string;
  cancelled: boolean;
  version: string;
  /** YYYY-MM-DD in Harare: departed, else planned; null = write it on the day. */
  date: string | null;
  loaderChecker: string;
  driver: string;
  assistants: string[];
  vehicle: string;
  plannedDieselLitres: string;
  rows: SheetRow[];
  /** M69: the live hire of a hired truck; null = our truck. settled: its costs are corrected on the trip page. */
  hire: string | null;
  settled: boolean;
  /** Orders on the trip that have no SalesFlow invoice to list. */
  ordersWithoutInvoice: string[];
  diesel: DieselCheck;
};

const harareDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

const invoiceSelect = {
  where: { status: { not: "CANCELLED" as const } },
  orderBy: [{ tripStop: { sequence: "asc" as const } }, { createdAt: "asc" as const }],
  select: {
    order: {
      select: {
        reference: true,
        customer: { select: { name: true } },
        lines: { select: { matchedSapInvoiceLines: { where: { sapInvoice: { isCancelledOrReversed: false } }, select: { sapInvoice: { select: { sapDocNum: true } } } } } },
      },
    },
  },
};

type TripOrders = { order: { reference: string; customer: { name: string }; lines: { matchedSapInvoiceLines: { sapInvoice: { sapDocNum: string } }[] }[] } }[];

function invoicesOnTrip(records: TripOrders) {
  const invoices: { invoiceNumber: string; customerName: string }[] = [];
  const without: string[] = [];
  for (const { order } of records) {
    const numbers = [...new Set(order.lines.flatMap((l) => l.matchedSapInvoiceLines.map((m) => m.sapInvoice.sapDocNum)))].sort();
    if (numbers.length === 0) without.push(order.reference);
    for (const n of numbers) invoices.push({ invoiceNumber: n, customerName: order.customer.name });
  }
  return { invoices, without: [...new Set(without)] };
}

export async function loadDespatchSheet(tripId: string): Promise<DespatchSheet | null> {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    select: {
      id: true,
      reference: true,
      status: true,
      updatedAt: true,
      departedAt: true,
      plannedDepartureAt: true,
      loaderChecker: true,
      plannedDieselLitres: true,
      driver: { select: { name: true } },
      assistant: { select: { name: true } },
      secondAssistant: { select: { name: true } },
      vehicle: { select: { registrationNumber: true } },
      dispatchRecords: invoiceSelect,
      despatchLines: { orderBy: [{ createdAt: "asc" }, { invoiceNumber: "asc" }] },
      costLines: { where: { category: "VEHICLE_HIRE", voidedAt: null }, select: { amount: true } },
      settlement: { select: { lines: { where: { category: "FUEL" }, select: { litres: true } } } },
    },
  });
  if (!trip) return null;
  const { invoices, without } = invoicesOnTrip(trip.dispatchRecords);
  const stored = trip.despatchLines.map((l) => ({ invoiceNumber: l.invoiceNumber, customerName: l.customerName, extra: l.isExtra, returned: l.returned, binsLoaded: l.binsLoaded, binsReturned: l.binsReturned }));
  const budget = trip.plannedDieselLitres?.toFixed(1) ?? null;
  const when = trip.departedAt ?? trip.plannedDepartureAt;
  return {
    tripId: trip.id,
    reference: trip.reference,
    cancelled: trip.status === "CANCELLED",
    version: trip.updatedAt.toISOString(),
    date: when ? harareDay(when) : null,
    loaderChecker: trip.loaderChecker ?? "",
    driver: trip.driver.name,
    assistants: [trip.assistant.name, trip.secondAssistant?.name].filter((n): n is string => !!n),
    vehicle: trip.vehicle.registrationNumber,
    plannedDieselLitres: budget ?? "",
    rows: buildSheetRows(invoices, stored),
    hire: trip.costLines.length > 0 ? trip.costLines.reduce((s, l) => s + Number(l.amount), 0).toFixed(2) : null,
    settled: trip.status === "SETTLED",
    ordersWithoutInvoice: without,
    diesel: checkDiesel(budget, trip.settlement ? trip.settlement.lines.map((l) => ({ litres: l.litres?.toFixed(3) ?? null })) : null),
  };
}

class SheetError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/**
 * Saves the whole sheet. A hand-typed row is only for an invoice SalesFlow does not have an order for:
 * it is refused when SalesFlow holds that invoice (add the order to the trip instead) or when another
 * trip that is not cancelled already lists it. It creates no sale, stock movement or delivery.
 */
export async function saveDespatchSheet(tripId: string, input: DespatchSheetInput, actorId: string): Promise<TripResult> {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
      const trip = await tx.trip.findUnique({
        where: { id: tripId },
        select: { status: true, isDemo: true, updatedAt: true, loaderChecker: true, plannedDieselLitres: true, dispatchRecords: invoiceSelect, despatchLines: true },
      });
      if (!trip) throw new SheetError(404, "Trip not found.");
      if (trip.status === "CANCELLED") throw new SheetError(409, "This trip is cancelled: its sheet cannot change.");
      if (trip.updatedAt.toISOString() !== input.version) throw new SheetError(409, "The trip changed since you opened the sheet. Reload the page and enter your change again.");

      const onTrip = new Set(invoicesOnTrip(trip.dispatchRecords).invoices.map((i) => normaliseInvoiceNumber(i.invoiceNumber)));
      for (const row of input.rows) {
        if (row.extra === onTrip.has(row.invoiceNumber)) {
          throw new SheetError(409, row.extra ? `Invoice ${row.invoiceNumber} is already on this trip.` : `Invoice ${row.invoiceNumber} is no longer on this trip. Reload the page.`);
        }
      }
      // Sorted, so two sheets saved at once take the per-invoice locks in the same order.
      for (const row of input.rows.filter((r) => r.extra).sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber))) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`despatch:${row.invoiceNumber}`}))`;
        const known = await tx.sapInvoice.findFirst({ where: { sapDocNum: { equals: row.invoiceNumber, mode: "insensitive" }, isCancelledOrReversed: false, isDemo: trip.isDemo }, select: { id: true } });
        if (known) throw new SheetError(409, `Invoice ${row.invoiceNumber} is in SalesFlow. Add its order to the trip with "Add invoice" instead of typing it.`);
        const elsewhere = await tx.despatchSheetLine.findFirst({ where: { invoiceNumber: row.invoiceNumber, isExtra: true, tripId: { not: tripId }, trip: { status: { not: "CANCELLED" }, isDemo: trip.isDemo } }, select: { trip: { select: { reference: true } } } });
        if (elsewhere) throw new SheetError(409, `Invoice ${row.invoiceNumber} is already on the sheet of trip ${elsewhere.trip.reference}.`);
      }

      const keep = input.rows.map((r) => r.invoiceNumber);
      await tx.despatchSheetLine.deleteMany({ where: { tripId, invoiceNumber: { notIn: keep } } });
      for (const row of input.rows) {
        const data = { customerName: row.customerName, isExtra: row.extra, returned: row.returned, binsLoaded: row.binsLoaded, binsReturned: row.binsReturned, updatedById: actorId };
        await tx.despatchSheetLine.upsert({ where: { tripId_invoiceNumber: { tripId, invoiceNumber: row.invoiceNumber } }, create: { tripId, invoiceNumber: row.invoiceNumber, ...data }, update: data });
      }
      await tx.trip.update({ where: { id: tripId }, data: { loaderChecker: input.loaderChecker || null, plannedDieselLitres: input.plannedDieselLitres || null, updatedAt: new Date() } });
      await tx.auditEvent.create({
        data: {
          actorId,
          action: "TRIP_DESPATCH_SHEET_SAVED",
          entityType: "Trip",
          entityId: tripId,
          beforeData: { loaderChecker: trip.loaderChecker, plannedDieselLitres: trip.plannedDieselLitres?.toFixed(1) ?? null, rows: trip.despatchLines.map((l) => ({ invoiceNumber: l.invoiceNumber, extra: l.isExtra, returned: l.returned, binsLoaded: l.binsLoaded, binsReturned: l.binsReturned })) },
          afterData: { loaderChecker: input.loaderChecker || null, plannedDieselLitres: input.plannedDieselLitres || null, rows: input.rows },
        },
      });
    }, { ...TRANSACTION_OPTIONS, isolationLevel: "ReadCommitted" });
    return { ok: true };
  } catch (error) {
    if (error instanceof SheetError) return { ok: false, status: error.status, message: error.message };
    throw error;
  }
}
