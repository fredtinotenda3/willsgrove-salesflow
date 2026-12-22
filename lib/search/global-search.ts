import "server-only";
import { prisma } from "@/lib/prisma";
import { ORDER_STATUS_LABELS } from "@/lib/order-display";
import { TRIP_STATUS_LABELS } from "@/lib/trips/constants";
import { PER_KIND, capped, emptyResult, normaliseTerm, type SearchResult } from "./terms";

/**
 * Milestone 45 (redesign Stage 3) -- global search for any signed-in user: orders, customers, products and trips.
 *
 * Scope is exactly what the Orders, Customers, Products and Trips pages already show every role: no amounts, no
 * cost or margin, no prices. Demo records are excluded. Matching is case-insensitive "contains" on identifiers and
 * names only; there is no separate index to drift from the tables.
 */
export async function globalSearch(raw: string | null | undefined): Promise<SearchResult | null> {
  const term = normaliseTerm(raw);
  if (!term) return null;
  const ci = { contains: term, mode: "insensitive" as const };
  const take = PER_KIND + 1;

  const [orders, customers, products, trips] = await Promise.all([
    prisma.customerOrder.findMany({
      where: { isDemo: false, OR: [{ reference: ci }, { customerPoReference: ci }, { customer: { name: ci } }] },
      orderBy: { createdAt: "desc" },
      take,
      select: { id: true, reference: true, status: true, customerPoReference: true, createdAt: true, customer: { select: { name: true } } },
    }),
    prisma.customer.findMany({
      where: { isDemo: false, OR: [{ name: ci }, { sapCustomerCode: ci }] },
      orderBy: { name: "asc" },
      take,
      select: { id: true, name: true, sapCustomerCode: true, status: true },
    }),
    prisma.product.findMany({
      where: { isDemo: false, OR: [{ sapItemCode: ci }, { itemName: ci }, { barcode: ci }] },
      orderBy: { sapItemCode: "asc" },
      take,
      select: { id: true, sapItemCode: true, itemName: true, status: true },
    }),
    prisma.trip.findMany({
      where: { isDemo: false, OR: [{ reference: ci }, { vehicle: { registrationNumber: ci } }] },
      orderBy: { createdAt: "desc" },
      take,
      select: { id: true, reference: true, status: true, plannedDepartureAt: true, departedAt: true, vehicle: { select: { registrationNumber: true } } },
    }),
  ]);

  const out = emptyResult(term);
  const day = (d: Date) => (d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "Africa/Harare" }));

  const o = capped(orders);
  out.truncated.order = o.truncated;
  out.hits.order = o.rows.map((r) => ({
    kind: "order",
    id: r.id,
    label: r.reference,
    detail: [r.customer.name, (ORDER_STATUS_LABELS as Record<string, string>)[r.status] ?? r.status, r.customerPoReference ? `PO ${r.customerPoReference}` : null, `received ${day(r.createdAt)}`].filter(Boolean).join(" · "),
    href: `/orders/${r.id}`,
  }));

  const c = capped(customers);
  out.truncated.customer = c.truncated;
  out.hits.customer = c.rows.map((r) => ({
    kind: "customer",
    id: r.id,
    label: r.name,
    detail: [r.sapCustomerCode ?? "No SAP code", r.status === "ACTIVE" ? null : "Inactive"].filter(Boolean).join(" · "),
    href: `/customers/${r.id}`,
  }));

  const p = capped(products);
  out.truncated.product = p.truncated;
  out.hits.product = p.rows.map((r) => ({
    kind: "product",
    id: r.id,
    label: r.sapItemCode,
    detail: [r.itemName, r.status === "ACTIVE" ? null : "Inactive"].filter(Boolean).join(" · "),
    href: `/products/${r.id}`,
  }));

  const t = capped(trips);
  out.truncated.trip = t.truncated;
  out.hits.trip = t.rows.map((r) => ({
    kind: "trip",
    id: r.id,
    label: r.reference,
    detail: [r.vehicle.registrationNumber, (TRIP_STATUS_LABELS as Record<string, string>)[r.status] ?? r.status, r.departedAt ? `left ${day(r.departedAt)}` : r.plannedDepartureAt ? `planned ${day(r.plannedDepartureAt)}` : "no departure date"].join(" · "),
    href: `/trips/${r.id}`,
  }));

  return out;
}
