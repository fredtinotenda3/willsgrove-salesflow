import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { respondToQuotation } from "@/lib/quotations/respond";
import { harareToday, portalSystemUserId } from "./ordering";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 70 -- a customer's own quotations. Only issued ones, and only the version in force: a draft, a cancelled
 * one or an earlier revision is not shown. A quotation is an offer made to this customer, so its prices are shown
 * even where catalogue prices are switched off.
 */
type Fail = { ok: false; status: number; message: string };
const mine = (p: PortalPrincipal): Prisma.QuotationWhereInput => ({ customerId: p.customerId, isDemo: false, supersededAt: null, status: { in: ["ISSUED", "ACCEPTED", "REJECTED", "EXPIRED"] } });
const iso = (d: Date) => d.toISOString().slice(0, 10);

export type PortalQuotationState = "OPEN" | "ACCEPTED" | "DECLINED" | "EXPIRED";
const stateOf = (q: { status: string; validUntil: Date }): PortalQuotationState => (q.status === "ACCEPTED" ? "ACCEPTED" : q.status === "REJECTED" ? "DECLINED" : q.status === "EXPIRED" || iso(q.validUntil) < harareToday() ? "EXPIRED" : "OPEN");

export async function listPortalQuotations(p: PortalPrincipal) {
  const rows = await prisma.quotation.findMany({ where: mine(p), orderBy: { quotationDate: "desc" }, take: 100, select: { id: true, quotationNumber: true, quotationDate: true, validUntil: true, status: true, currency: true, total: true, _count: { select: { lines: true } } } });
  return rows.map((q) => ({ id: q.id, number: q.quotationNumber, date: iso(q.quotationDate), validUntil: iso(q.validUntil), state: stateOf(q), currency: q.currency, total: q.total.toFixed(2), lines: q._count.lines }));
}

export async function getPortalQuotation(p: PortalPrincipal, id: string) {
  const q = await prisma.quotation.findFirst({ where: { ...mine(p), id }, select: { id: true, quotationNumber: true, quotationDate: true, validUntil: true, status: true, currency: true, subtotal: true, discountTotal: true, vatTotal: true, total: true, customerNotes: true, convertedOrder: { select: { id: true, reference: true } }, lines: { orderBy: { lineNumber: "asc" }, select: { lineNumber: true, sapItemDescriptionSnapshot: true, unlistedItemDescription: true, quantity: true, unitOfMeasure: true, unitPrice: true, discountAmount: true, vatRatePercentSnapshot: true, vatAmount: true, lineTotal: true } } } });
  if (!q) return null;
  return {
    id: q.id, number: q.quotationNumber, date: iso(q.quotationDate), validUntil: iso(q.validUntil), state: stateOf(q), currency: q.currency, notes: q.customerNotes, order: q.convertedOrder,
    subtotal: q.subtotal.toFixed(2), discount: q.discountTotal.toFixed(2), vat: q.vatTotal.toFixed(2), total: q.total.toFixed(2),
    /** A product whose VAT rate is not set: its VAT is not in the total. */
    vatUnknown: q.lines.some((l) => l.vatRatePercentSnapshot === null),
    lines: q.lines.map((l) => ({ number: l.lineNumber, name: l.sapItemDescriptionSnapshot ?? l.unlistedItemDescription ?? "", quantity: l.quantity.toString(), unit: l.unitOfMeasure ?? "", price: l.unitPrice.toString(), total: l.lineTotal.toFixed(2) })),
  };
}

export async function answerQuotation(p: PortalPrincipal, id: string, input: { accept: boolean; reason?: string }): Promise<{ ok: true } | Fail> {
  const q = await prisma.quotation.findFirst({ where: { ...mine(p), id }, select: { status: true, validUntil: true, quotationNumber: true, salespersonId: true } });
  if (!q) return { ok: false, status: 404, message: "Quotation not found." };
  const wanted = input.accept ? "ACCEPTED" : "REJECTED";
  if (q.status === wanted) return { ok: true }; // a repeated press
  if (stateOf(q) === "EXPIRED") return { ok: false, status: 409, message: "This quotation has expired. Ask for a new one." };
  const by = `${p.accountName}, in the portal`;
  const r = await respondToQuotation(id, input.accept ? { decision: "ACCEPTED", customerResponseReference: by.slice(0, 200) } : { decision: "REJECTED", rejectionReason: input.reason?.trim() || `Declined by ${by}`, responseNotes: by }, await portalSystemUserId());
  if (!r.ok) return { ok: false, status: r.status, message: "This quotation was already answered. Reload the page." };
  const staff = await prisma.user.findMany({ where: { status: "ACTIVE", OR: [{ role: { in: ["SALES_MANAGER", "ADMINISTRATOR"] } }, { id: q.salespersonId }] }, select: { id: true } });
  await prisma.notification.createMany({ data: staff.map((s) => ({ userId: s.id, type: "PORTAL_QUOTATION_ANSWERED" as const, title: `${p.customerName} ${input.accept ? "accepted" : "declined"} ${q.quotationNumber}`, message: input.accept ? "Make it an order." : (input.reason?.trim() || "No reason given."), link: `/quotations/${id}` })) });
  return { ok: true };
}
