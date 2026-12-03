import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveEffectiveCost } from "@/lib/costs/product-cost";

/** Milestone 17B -- reads for the Routes & costs pages (management-only callers). */

export const SETUP_PAGE_SIZE = 10;

const today = () => new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");

function paging(page: number, total: number) {
  return { page, pageSize: SETUP_PAGE_SIZE, totalItems: total, totalPages: Math.max(1, Math.ceil(total / SETUP_PAGE_SIZE)) };
}

export type CostFilter = "all" | "missing" | "loaded";

export async function listProductsWithCost(args: { page: number; search: string; filter: CostFilter; includeDemo: boolean }) {
  const now = today();
  const usdNow: Prisma.ProductCostWhereInput = { currency: "USD", effectiveFrom: { lte: now } };
  const where: Prisma.ProductWhereInput = {
    status: "ACTIVE",
    ...(args.includeDemo ? {} : { isDemo: false }),
    ...(args.search ? { OR: [{ sapItemCode: { contains: args.search, mode: "insensitive" } }, { itemName: { contains: args.search, mode: "insensitive" } }] } : {}),
    ...(args.filter === "missing" ? { costs: { none: usdNow } } : args.filter === "loaded" ? { costs: { some: usdNow } } : {}),
  };
  const [total, products] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      orderBy: [{ itemName: "asc" }, { id: "asc" }],
      skip: (args.page - 1) * SETUP_PAGE_SIZE,
      take: SETUP_PAGE_SIZE,
      select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true, costs: { orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], take: 20, select: { id: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true, source: true, note: true, enteredBy: { select: { name: true } } } } },
    }),
  ]);
  return {
    rows: products.map((p) => {
      const current = resolveEffectiveCost(p.costs, "USD", now);
      const future = p.costs.filter((c) => c.currency === "USD" && c.effectiveFrom > now).sort((a, b) => +a.effectiveFrom - +b.effectiveFrom)[0];
      return {
        id: p.id,
        sapItemCode: p.sapItemCode,
        itemName: p.itemName,
        unitOfMeasure: p.unitOfMeasure,
        currentUsd: current ? { unitCost: current.unitCost.toFixed(4), effectiveFrom: current.effectiveFrom.toISOString().slice(0, 10), source: current.source, enteredBy: current.enteredBy.name } : null,
        nextUsd: future ? { unitCost: future.unitCost.toFixed(4), effectiveFrom: future.effectiveFrom.toISOString().slice(0, 10) } : null,
        otherCurrencies: [...new Set(p.costs.filter((c) => c.currency !== "USD").map((c) => c.currency))],
        history: p.costs.slice(0, 5).map((c) => ({ id: c.id, currency: c.currency, unitCost: c.unitCost.toFixed(4), effectiveFrom: c.effectiveFrom.toISOString().slice(0, 10), source: c.source, enteredAt: c.enteredAt.toISOString(), enteredBy: c.enteredBy.name, note: c.note })),
      };
    }),
    pagination: paging(args.page, total),
  };
}

export async function getCostCoverage(includeDemo: boolean) {
  const base: Prisma.ProductWhereInput = { status: "ACTIVE", ...(includeDemo ? {} : { isDemo: false }) };
  const [active, loaded] = await Promise.all([prisma.product.count({ where: base }), prisma.product.count({ where: { ...base, costs: { some: { currency: "USD", effectiveFrom: { lte: today() } } } } })]);
  return { active, loaded, missing: active - loaded };
}

export async function listRecentCostImports() {
  const rows = await prisma.productCostImportBatch.findMany({ orderBy: { importedAt: "desc" }, take: 5, select: { id: true, originalFileName: true, rowCount: true, importedCount: true, skippedCount: true, importedAt: true, importedBy: { select: { name: true } } } });
  return rows.map((r) => ({ ...r, importedAt: r.importedAt.toISOString(), importedBy: r.importedBy.name }));
}

export async function listFuelPrices(page: number) {
  const [total, rows] = await Promise.all([
    prisma.fuelPrice.count(),
    prisma.fuelPrice.findMany({ orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], skip: (page - 1) * SETUP_PAGE_SIZE, take: SETUP_PAGE_SIZE, include: { enteredBy: { select: { name: true } } } }),
  ]);
  return {
    rows: rows.map((r) => ({ id: r.id, currency: r.currency, pricePerLitre: r.pricePerLitre.toFixed(4), effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10), note: r.note, enteredBy: r.enteredBy.name, enteredAt: r.enteredAt.toISOString() })),
    pagination: paging(page, total),
  };
}

export async function listVehicleRates(page: number) {
  const where: Prisma.VehicleWhereInput = {};
  const [total, vehicles] = await Promise.all([
    prisma.vehicle.count({ where }),
    prisma.vehicle.findMany({
      where,
      orderBy: { registrationNumber: "asc" },
      skip: (page - 1) * SETUP_PAGE_SIZE,
      take: SETUP_PAGE_SIZE,
      select: { id: true, registrationNumber: true, description: true, status: true, costRates: { orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], take: 3, include: { enteredBy: { select: { name: true } } } } },
    }),
  ]);
  return {
    rows: vehicles.map((v) => ({
      id: v.id,
      registrationNumber: v.registrationNumber,
      description: v.description,
      status: v.status,
      rates: v.costRates.map((r) => ({ id: r.id, currency: r.currency, fuelLitresPer100Km: r.fuelLitresPer100Km?.toFixed(2) ?? null, runningCostPerKm: r.runningCostPerKm?.toFixed(4) ?? null, effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10), enteredBy: r.enteredBy.name, note: r.note })),
    })),
    pagination: paging(page, total),
  };
}

export async function listVehicleOptions() {
  return prisma.vehicle.findMany({ orderBy: { registrationNumber: "asc" }, select: { id: true, registrationNumber: true } });
}

export async function listDepots() {
  const rows = await prisma.depot.findMany({ orderBy: [{ isDefault: "desc" }, { name: "asc" }] });
  return rows.map((d) => ({ id: d.id, name: d.name, latitude: Number(d.latitude), longitude: Number(d.longitude), isDefault: d.isDefault, isActive: d.isActive }));
}

export async function listCorridors() {
  const rows = await prisma.corridor.findMany({ orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { _count: { select: { trips: true } } } });
  return rows.map((c) => ({ id: c.id, name: c.name, description: c.description, isActive: c.isActive, tripCount: c._count.trips }));
}

export type PinFilter = "all" | "unpinned" | "geocoded" | "pinned";

export async function listLocationsForPinning(args: { page: number; search: string; filter: PinFilter; includeDemo: boolean }) {
  const where: Prisma.CustomerLocationWhereInput = {
    isActive: true,
    ...(args.includeDemo ? {} : { isDemo: false }),
    ...(args.filter === "unpinned" ? { latitude: null } : args.filter === "geocoded" ? { geoBasis: "GEOCODED" } : args.filter === "pinned" ? { geoBasis: "ACTUAL_PIN" } : {}),
    ...(args.search
      ? { OR: [{ label: { contains: args.search, mode: "insensitive" } }, { city: { contains: args.search, mode: "insensitive" } }, { customer: { name: { contains: args.search, mode: "insensitive" } } }] }
      : {}),
  };
  const [total, rows, counts] = await Promise.all([
    prisma.customerLocation.count({ where }),
    prisma.customerLocation.findMany({
      where,
      orderBy: [{ customer: { name: "asc" } }, { label: "asc" }, { id: "asc" }],
      skip: (args.page - 1) * SETUP_PAGE_SIZE,
      take: SETUP_PAGE_SIZE,
      select: { id: true, label: true, addressLine1: true, addressLine2: true, city: true, province: true, latitude: true, longitude: true, geoBasis: true, geoConfidence: true, pinnedAt: true, pinnedBy: { select: { name: true } }, customer: { select: { name: true } }, _count: { select: { orders: true } } },
    }),
    prisma.customerLocation.groupBy({ by: ["geoBasis"], where: { isActive: true, ...(args.includeDemo ? {} : { isDemo: false }) }, _count: { _all: true } }),
  ]);
  const count = (basis: string | null) => counts.find((c) => c.geoBasis === basis)?._count._all ?? 0;
  return {
    rows: rows.map((l) => ({
      id: l.id,
      customerName: l.customer.name,
      label: l.label,
      address: [l.addressLine1, l.addressLine2, l.city, l.province].filter(Boolean).join(", "),
      latitude: l.latitude === null ? null : Number(l.latitude),
      longitude: l.longitude === null ? null : Number(l.longitude),
      geoBasis: l.geoBasis,
      geoConfidence: l.geoConfidence === null ? null : Number(l.geoConfidence),
      pinnedAt: l.pinnedAt?.toISOString() ?? null,
      pinnedBy: l.pinnedBy?.name ?? null,
      orderCount: l._count.orders,
    })),
    pagination: paging(args.page, total),
    completeness: { total: counts.reduce((s, c) => s + c._count._all, 0), pinned: count("ACTUAL_PIN"), geocoded: count("GEOCODED"), unpinned: count(null) },
  };
}
