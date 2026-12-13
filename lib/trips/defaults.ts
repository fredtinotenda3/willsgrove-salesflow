import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { MutationResult } from "@/lib/reporting/management-mutation";
import { ALLOWANCE_PURPOSES, type AllowanceDefaultsInput, type AllowancePurpose, type LocationDefaultInput, type PlaceDefault } from "@/lib/trips/defaults-core";

/** Milestone 19 -- storage of the trip planning defaults (management-only to change, readable by anyone who plans a trip). */

export async function loadPlanDefaults(): Promise<{ places: PlaceDefault[]; allowances: { purpose: AllowancePurpose; amount: string }[] }> {
  const [places, allowances] = await Promise.all([
    prisma.locationTripDefault.findMany({ select: { customerLocationId: true, distanceFromDepotKm: true, tollsUsd: true, customerLocation: { select: { label: true, customer: { select: { name: true } } } } } }),
    prisma.tripCashDefault.findMany({ where: { purpose: { in: [...ALLOWANCE_PURPOSES] } }, select: { purpose: true, amountUsd: true } }),
  ]);
  return {
    places: places.map((p) => ({ customerLocationId: p.customerLocationId, label: `${p.customerLocation.customer.name} - ${p.customerLocation.label}`, distanceFromDepotKm: p.distanceFromDepotKm?.toFixed(2) ?? null, tollsUsd: p.tollsUsd?.toFixed(2) ?? null })),
    allowances: allowances.map((a) => ({ purpose: a.purpose as AllowancePurpose, amount: a.amountUsd.toFixed(2) })),
  };
}

export const DEFAULTS_PAGE_SIZE = 10;

export async function listLocationDefaults(args: { page: number; search: string; includeDemo: boolean }) {
  const where: Prisma.CustomerLocationWhereInput = {
    isActive: true,
    ...(args.includeDemo ? {} : { isDemo: false }),
    ...(args.search ? { OR: [{ label: { contains: args.search, mode: "insensitive" } }, { city: { contains: args.search, mode: "insensitive" } }, { customer: { name: { contains: args.search, mode: "insensitive" } } }] } : {}),
  };
  const [total, rows, withDefaults] = await Promise.all([
    prisma.customerLocation.count({ where }),
    prisma.customerLocation.findMany({
      where,
      orderBy: [{ customer: { name: "asc" } }, { label: "asc" }, { id: "asc" }],
      skip: (args.page - 1) * DEFAULTS_PAGE_SIZE,
      take: DEFAULTS_PAGE_SIZE,
      select: { id: true, label: true, addressLine1: true, city: true, customer: { select: { name: true } }, tripDefault: { select: { distanceFromDepotKm: true, tollsUsd: true, note: true } } },
    }),
    prisma.locationTripDefault.count({ where: { OR: [{ distanceFromDepotKm: { not: null } }, { tollsUsd: { not: null } }] } }),
  ]);
  return {
    total,
    withDefaults,
    rows: rows.map((l) => ({
      id: l.id,
      customerName: l.customer.name,
      label: l.label,
      address: [l.addressLine1, l.city].filter(Boolean).join(", "),
      distanceKm: l.tripDefault?.distanceFromDepotKm?.toFixed(2) ?? "",
      tollsUsd: l.tripDefault?.tollsUsd?.toFixed(2) ?? "",
      note: l.tripDefault?.note ?? "",
    })),
  };
}

export async function saveLocationDefault(locationId: string, input: LocationDefaultInput, actorId: string): Promise<MutationResult> {
  const location = await prisma.customerLocation.findUnique({ where: { id: locationId }, select: { id: true } });
  if (!location) return { ok: false, status: 404, message: "Delivery place not found." };
  const distance = input.distanceFromDepotKm ? new Prisma.Decimal(input.distanceFromDepotKm) : null;
  const tolls = input.tollsUsd ? new Prisma.Decimal(input.tollsUsd) : null;
  return prisma.$transaction(async (tx) => {
    const before = await tx.locationTripDefault.findUnique({ where: { customerLocationId: locationId }, select: { distanceFromDepotKm: true, tollsUsd: true, note: true } });
    await tx.locationTripDefault.upsert({
      where: { customerLocationId: locationId },
      create: { customerLocationId: locationId, distanceFromDepotKm: distance, tollsUsd: tolls, note: input.note || null, updatedById: actorId },
      update: { distanceFromDepotKm: distance, tollsUsd: tolls, note: input.note || null, updatedById: actorId },
    });
    await tx.auditEvent.create({
      data: {
        actorId,
        action: "LOCATION_TRIP_DEFAULT_SAVED",
        entityType: "CustomerLocation",
        entityId: locationId,
        beforeData: before ? { distanceFromDepotKm: before.distanceFromDepotKm?.toFixed(2) ?? null, tollsUsd: before.tollsUsd?.toFixed(2) ?? null } : Prisma.JsonNull,
        afterData: { distanceFromDepotKm: distance?.toFixed(2) ?? null, tollsUsd: tolls?.toFixed(2) ?? null },
      },
    });
    return { ok: true as const };
  });
}

export async function saveAllowanceDefaults(input: AllowanceDefaultsInput, actorId: string): Promise<MutationResult> {
  return prisma.$transaction(async (tx) => {
    const after: Record<string, string | null> = {};
    for (const purpose of ALLOWANCE_PURPOSES) {
      const v = input[purpose];
      if (v === undefined) continue; // not sent: leave as is
      if (v === "") {
        await tx.tripCashDefault.deleteMany({ where: { purpose } });
        after[purpose] = null;
      } else {
        const amount = new Prisma.Decimal(v);
        await tx.tripCashDefault.upsert({ where: { purpose }, create: { purpose, amountUsd: amount, updatedById: actorId }, update: { amountUsd: amount, updatedById: actorId } });
        after[purpose] = amount.toFixed(2);
      }
    }
    await tx.auditEvent.create({ data: { actorId, action: "TRIP_CASH_DEFAULTS_SAVED", entityType: "TripCashDefault", entityId: "allowances", afterData: after } });
    return { ok: true as const };
  });
}
