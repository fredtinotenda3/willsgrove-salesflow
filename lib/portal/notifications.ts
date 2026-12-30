import "server-only";
import { NOT_A_REMOVED_COPY } from "@/lib/order-demand";
import type { PortalNotificationKind, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { invoiceOrders, invoicesFor, tracking, TRACKING_SELECT } from "./ordering";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 55 -- customer notifications, in the portal (decision 9: email waits for an email provider).
 *
 * Notices are not pushed from each staff workflow. They are worked out from the same recorded events the tracking
 * steps use (acceptance, verified SAP invoice, departure, delivery record, rejection, cancellation), so a notice can
 * never run ahead of what actually happened, and no staff workflow had to change. One notice per order and kind
 * (a unique key), so working them out again never repeats one. Only orders taken or submitted after the login was
 * created are covered: a new login is not flooded with its customer's history.
 */

export const NOTICE_TEXT: Record<PortalNotificationKind, { title: string; tone: "good" | "info" | "bad" }> = {
  ACCEPTED: { title: "accepted by Willsgrove", tone: "good" },
  REJECTED: { title: "not accepted", tone: "bad" },
  INVOICED: { title: "invoiced", tone: "info" },
  DISPATCHED: { title: "on its way", tone: "info" },
  DELIVERED: { title: "delivered", tone: "good" },
  CANCELLED: { title: "cancelled", tone: "bad" },
};

const SYNC_EVERY_MS = 60_000;
const SYNC_ORDERS = 100;

type Event = { orderId: string; kind: PortalNotificationKind; eventAt: Date };

/** The events of one order, as notices. Pure, so the rules are tested without a database. */
export function noticesFor(o: { id: string; status: string; fromPortal: boolean; stopAt: Date | null; steps: { key: string; at: Date | null; done: boolean }[] }): Event[] {
  const out: Event[] = [];
  const step = (key: string) => o.steps.find((s) => s.key === key && s.done && s.at);
  const add = (kind: PortalNotificationKind, at: Date | null | undefined) => at && out.push({ orderId: o.id, kind, eventAt: at });
  if (o.fromPortal) add("ACCEPTED", step("ACCEPTED")?.at);
  add("INVOICED", step("INVOICED")?.at);
  add("DISPATCHED", step("DISPATCHED")?.at);
  add("DELIVERED", step("DELIVERED")?.at);
  if (o.status === "REJECTED") add("REJECTED", o.stopAt);
  if (o.status === "CANCELLED") add("CANCELLED", o.stopAt);
  return out;
}

/** Brings this login's notices up to date. Cheap to call on every page: it runs at most once a minute per login. */
export async function syncPortalNotifications(p: PortalPrincipal, opts: { force?: boolean } = {}): Promise<number> {
  const now = new Date();
  const account = await prisma.portalAccount.findUnique({ where: { id: p.accountId }, select: { createdAt: true, notificationsSyncedAt: true } });
  if (!account) return 0;
  if (!opts.force && account.notificationsSyncedAt && now.getTime() - account.notificationsSyncedAt.getTime() < SYNC_EVERY_MS) return 0;
  // Claim the run first, so two tabs loading at once do not both do the work (the unique key would stop doubles anyway).
  const claimed = await prisma.portalAccount.updateMany({
    where: { id: p.accountId, notificationsSyncedAt: account.notificationsSyncedAt },
    data: { notificationsSyncedAt: now },
  });
  if (claimed.count !== 1 && !opts.force) return 0;

  const orders = await prisma.customerOrder.findMany({
    where: { customerId: p.customerId, isDemo: false, ...NOT_A_REMOVED_COPY, status: { not: "DRAFT" }, createdAt: { gte: account.createdAt } },
    orderBy: { updatedAt: "desc" },
    take: SYNC_ORDERS,
    select: { id: true, ...TRACKING_SELECT, statusHistory: { where: { toStatus: { in: ["REJECTED", "CANCELLED"] } }, orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } } },
  });
  if (orders.length === 0) return 0;
  const invoices = await invoicesFor(orders.map((o) => o.id));
  const events = orders.flatMap((o) => {
    const first = invoices.find((i) => invoiceOrders(i).has(o.id));
    const t = tracking(o, first ? (first.invoiceDate ?? first.createdAt) : null);
    // For a stopped order the steps already list only what happened (a rejected order was never accepted).
    return noticesFor({ id: o.id, status: o.status, fromPortal: o.source === "CUSTOMER_PORTAL", stopAt: o.statusHistory[0]?.createdAt ?? null, steps: t.steps });
  });
  if (events.length === 0) return 0;
  const r = await prisma.portalNotification.createMany({ data: events.map((e) => ({ accountId: p.accountId, ...e })), skipDuplicates: true });
  return r.count;
}

export type PortalNotice = { id: string; orderId: string; reference: string; kind: PortalNotificationKind; title: string; tone: "good" | "info" | "bad"; eventAt: string; read: boolean; poReference: string | null; lines: number; products: string[]; /** M67: why an order was not accepted, for the correction link. */ reason: string | null };

export async function unreadNoticeCount(p: PortalPrincipal): Promise<number> {
  await syncPortalNotifications(p);
  return prisma.portalNotification.count({ where: { accountId: p.accountId, readAt: null } });
}

export async function listNotices(p: PortalPrincipal, take = 50): Promise<PortalNotice[]> {
  await syncPortalNotifications(p);
  const rows = await prisma.portalNotification.findMany({
    where: { accountId: p.accountId },
    orderBy: [{ eventAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(1, take), 200),
    select: { id: true, orderId: true, kind: true, eventAt: true, readAt: true, order: { select: { reference: true, customerPoReference: true, statusHistory: { where: { toStatus: "REJECTED" }, orderBy: { createdAt: "desc" }, take: 1, select: { notes: true } }, _count: { select: { lines: true } }, lines: { orderBy: { lineNumber: "asc" }, take: 4, select: { originalProductDescription: true, product: { select: { itemName: true } } } } } } },
  });
  return rows.map((r) => ({ id: r.id, orderId: r.orderId, reference: r.order.reference, kind: r.kind, ...NOTICE_TEXT[r.kind], eventAt: r.eventAt.toISOString(), read: r.readAt !== null, poReference: r.order.customerPoReference, lines: r.order._count.lines, products: r.order.lines.map((l) => l.product?.itemName ?? l.originalProductDescription), reason: r.kind === "REJECTED" ? (r.order.statusHistory[0]?.notes?.replace(/^Not accepted: /, "") ?? null) : null }));
}

/** Marks this login's notices read: all of them, or the ones given (ids of other logins are ignored). */
export async function markNoticesRead(p: PortalPrincipal, ids?: string[]): Promise<number> {
  const where: Prisma.PortalNotificationWhereInput = { accountId: p.accountId, readAt: null, ...(ids ? { id: { in: ids.slice(0, 200) } } : {}) };
  const r = await prisma.portalNotification.updateMany({ where, data: { readAt: new Date() } });
  return r.count;
}

const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" });

/** Milestone 66: notices by Harare day, newest first. label is null for days before yesterday (the page writes the date). */
export function groupNoticesByDay(notices: PortalNotice[], today: string): { day: string; label: "Today" | "Yesterday" | null; notices: PortalNotice[] }[] {
  const yesterday = new Date(new Date(`${today}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  const days = new Map<string, PortalNotice[]>();
  for (const n of notices) {
    const day = DAY_KEY.format(new Date(n.eventAt));
    days.set(day, [...(days.get(day) ?? []), n]);
  }
  return [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => ({ day, label: day === today ? "Today" : day === yesterday ? "Yesterday" : null, notices: list }));
}
