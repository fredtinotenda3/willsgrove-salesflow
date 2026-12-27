import "server-only";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { loadOrderComparison } from "@/lib/invoice-differences/service";
import {
  DIGEST_LIMIT,
  ageingStatus,
  digestText,
  isLineWaiting,
  mayStartRun,
  nextThreshold,
  reminderText,
  thresholdHours,
  thresholdsFromSettings,
  type AgeingLevel,
  type AgeingStatus,
  type AgeingThresholds,
  type RunTrigger,
} from "./core";

/**
 * Milestone 52 -- which orders are waiting for their SAP invoice, for how long, and the reminders about them.
 *
 * Candidates come from one SQL query (an authorised picking, a picked line not covered by live invoice lines nor
 * closed by a reason for those exact quantities); each candidate is then checked line by line with the M51
 * comparison, so this page, the order page and the reminders always agree. Demo orders are excluded.
 */

const HOUR_MS = 3_600_000;
/** Reminders are sent only for clocks that started within this many days; older ones are listed, not pushed. */
export const REMINDER_HORIZON_DAYS = 30;
/** At most this many waiting orders are checked in one pass (oldest first); the page says when it is cut off. */
const MAX_CANDIDATES = 500;
const BATCH = 8;
const LOCK_KEY = "invoice-ageing";

export type AgeingAlertSummary = { level: AgeingLevel; at: string; inDigest: boolean };

export type AgeingRow = {
  orderId: string;
  reference: string;
  customerName: string;
  customerPoReference: string | null;
  receivedAt: string | null;
  clockStartedAt: string;
  /** M57: the clock started when the order was sent to invoicing (invoice-first), not at picking. */
  clockFrom: "PICKING" | "SENT_TO_INVOICING";
  waitedMs: number;
  status: AgeingStatus;
  next: { level: AgeingLevel; at: string } | null;
  partiallyInvoiced: boolean;
  waitingLines: number;
  totalLines: number;
  capturedBy: { id: string; name: string } | null;
  salesperson: { id: string; name: string } | null;
  /** Reminders raised for the current clock, oldest first. */
  alerts: AgeingAlertSummary[];
  /** Whether reminders are sent for this order at all (clock started within the reminder horizon). */
  remindable: boolean;
};

export type AgeingList = { rows: AgeingRow[]; thresholds: AgeingThresholds; truncated: boolean };

type Candidate = { orderId: string; clockStartedAt: Date };

async function findCandidates(): Promise<{ candidates: Candidate[]; truncated: boolean }> {
  const rows = await prisma.$queryRaw<{ orderId: string; clockStartedAt: Date }[]>`
    WITH latest_session AS (
      SELECT DISTINCT ON (ps."orderId") ps."orderId", ps."id" AS "sessionId", ps."authorizedAt"
      FROM "PickingSession" ps
      WHERE ps."status" = 'AUTHORIZED' AND ps."authorizedAt" IS NOT NULL
      ORDER BY ps."orderId", ps."createdAt" DESC
    ),
    picked AS (
      SELECT pl."orderLineId", COALESCE(pl."foundQuantity", 0) AS q, ls."orderId", ls."authorizedAt", COALESCE(pl."foundQuantity", 0) AS rq
      FROM latest_session ls
      JOIN "PickingLine" pl ON pl."pickingSessionId" = ls."sessionId"
      UNION ALL
      -- M57: an invoice-first order waits from the moment it was sent to invoicing, for what was ORDERED; its
      -- reasons carry no picked quantity (rq NULL).
      SELECT ol."id", ol."requestedQuantity", o2."id", o2."sentToInvoicingAt", NULL::decimal
      FROM "CustomerOrder" o2
      JOIN "OrderLine" ol ON ol."orderId" = o2."id"
      WHERE o2."sentToInvoicingAt" IS NOT NULL
    ),
    inv AS (
      SELECT il."matchedOrderLineId" AS lid, SUM(il."quantityInvoiced") AS q
      FROM "SapInvoiceLine" il
      JOIN "SapInvoice" si ON si."id" = il."sapInvoiceId"
      WHERE si."isCancelledOrReversed" = false AND il."matchedOrderLineId" IS NOT NULL
      GROUP BY il."matchedOrderLineId"
    ),
    reason AS (
      SELECT DISTINCT ON (d."orderLineId") d."orderLineId", d."reason"::text AS reason, d."pickedQuantity", d."invoicedQuantity"
      FROM "OrderLineInvoiceDifference" d
      ORDER BY d."orderLineId", d."createdAt" DESC
    )
    SELECT p."orderId" AS "orderId", MAX(p."authorizedAt") AS "clockStartedAt"
    FROM picked p
    JOIN "CustomerOrder" o ON o."id" = p."orderId"
    LEFT JOIN inv ON inv.lid = p."orderLineId"
    LEFT JOIN reason r ON r."orderLineId" = p."orderLineId"
    WHERE o."status" = 'READY_TO_INVOICE'
      AND o."isDemo" = false
      AND p.q > COALESCE(inv.q, 0)
      AND NOT (
        r.reason IS NOT NULL
        AND r.reason <> 'AWAITING_FURTHER_INVOICE'
        AND r."pickedQuantity" IS NOT DISTINCT FROM p.rq
        AND r."invoicedQuantity" IS NOT DISTINCT FROM COALESCE(inv.q, 0)
      )
    GROUP BY p."orderId"
    ORDER BY MAX(p."authorizedAt") ASC
    LIMIT ${MAX_CANDIDATES + 1}
  `;
  return { candidates: rows.slice(0, MAX_CANDIDATES).map((r) => ({ orderId: r.orderId, clockStartedAt: new Date(r.clockStartedAt) })), truncated: rows.length > MAX_CANDIDATES };
}

export async function getAgeingThresholds(): Promise<{ thresholds: AgeingThresholds; remindCapturer: boolean }> {
  const values = await getSettingValues();
  return { thresholds: thresholdsFromSettings(values), remindCapturer: values["invoicing.ageingRemindCapturer"] === 1 };
}

/** Every order still waiting for its SAP invoice, longest wait first. */
export async function listWaitingOrders(now: Date = new Date(), thresholds?: AgeingThresholds): Promise<AgeingList> {
  const t = thresholds ?? (await getAgeingThresholds()).thresholds;
  const { candidates, truncated } = await findCandidates();
  if (candidates.length === 0) return { rows: [], thresholds: t, truncated: false };

  const ids = candidates.map((c) => c.orderId);
  const [orders, alerts] = await Promise.all([
    prisma.customerOrder.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        customerPoReference: true,
        receivedAt: true,
        customer: { select: { name: true } },
        createdBy: { select: { id: true, name: true } },
        salesperson: { select: { id: true, name: true } },
      },
    }),
    prisma.invoiceAgeingAlert.findMany({
      where: { orderId: { in: ids } },
      orderBy: { createdAt: "asc" },
      select: { orderId: true, level: true, clockStartedAt: true, createdAt: true, inDigest: true },
    }),
  ]);
  const orderBy = new Map(orders.map((o) => [o.id, o]));

  const comparisons = new Map<string, NonNullable<Awaited<ReturnType<typeof loadOrderComparison>>>>();
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const loaded = await Promise.all(chunk.map((id) => loadOrderComparison(id)));
    loaded.forEach((c, j) => {
      if (c) comparisons.set(chunk[j]!, c);
    });
  }

  const horizon = now.getTime() - REMINDER_HORIZON_DAYS * 24 * HOUR_MS;
  const rows: AgeingRow[] = [];
  for (const c of candidates) {
    const cmp = comparisons.get(c.orderId);
    const order = orderBy.get(c.orderId);
    if (!cmp || !order) continue;
    const picked = cmp.lines.filter((l) => l.status !== "NOT_PICKED" && l.status !== "NOTHING_PICKED");
    const waiting = picked.filter(isLineWaiting);
    if (waiting.length === 0) continue; // e.g. invoiced in another unit: an invoice arrived, M51 shows the unit problem
    const waitedMs = Math.max(0, now.getTime() - c.clockStartedAt.getTime());
    const status = ageingStatus(waitedMs, t);
    const next = nextThreshold(c.clockStartedAt, status, t);
    rows.push({
      orderId: c.orderId,
      reference: cmp.reference,
      customerName: order.customer.name,
      customerPoReference: order.customerPoReference,
      receivedAt: order.receivedAt ? order.receivedAt.toISOString() : null,
      clockStartedAt: c.clockStartedAt.toISOString(),
      clockFrom: cmp.sentToInvoicingAt ? "SENT_TO_INVOICING" : "PICKING",
      waitedMs,
      status,
      next: next ? { level: next.level, at: next.at.toISOString() } : null,
      partiallyInvoiced: cmp.hasInvoice,
      waitingLines: waiting.length,
      totalLines: picked.length,
      capturedBy: order.createdBy ? { id: order.createdBy.id, name: order.createdBy.name } : null,
      salesperson: order.salesperson ? { id: order.salesperson.id, name: order.salesperson.name } : null,
      alerts: alerts
        .filter((a) => a.orderId === c.orderId && a.clockStartedAt.getTime() === c.clockStartedAt.getTime())
        .map((a) => ({ level: a.level as AgeingLevel, at: a.createdAt.toISOString(), inDigest: a.inDigest })),
      remindable: c.clockStartedAt.getTime() >= horizon,
    });
  }
  rows.sort((a, b) => b.waitedMs - a.waitedMs);
  return { rows, thresholds: t, truncated };
}

export type RunResult =
  | { ran: false; reason: string }
  | { ran: true; runId: string; ordersWaiting: number; alertsRaised: number; notificationsSent: number };

/** Starts a run if none is in progress (and, for activity, the last one is old enough). Null when it may not start. */
async function claimRun(trigger: RunTrigger): Promise<string | null> {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY}))`;
    const latest = await tx.invoiceAgeingRun.findFirst({ orderBy: { startedAt: "desc" }, select: { startedAt: true, finishedAt: true } });
    if (!mayStartRun(trigger, latest, now)) return null;
    const run = await tx.invoiceAgeingRun.create({ data: { trigger, startedAt: now }, select: { id: true } });
    return run.id;
  });
}

/**
 * Checks every waiting order and raises the reminders that are due: one per order, level and clock start, only for
 * the highest level reached (an order first seen when already overdue gets one reminder, not two). Recipients:
 * active sales managers, administrators and users allowed to verify invoices; also the order's capturer and
 * salesperson when the setting says so. Above DIGEST_LIMIT new reminders, a person gets one summary instead.
 * Alerts, notifications and the audit record commit together, under the same lock, so a reminder can never be
 * sent twice or recorded without being sent. `asOf` is the moment waits are measured at (tests pass a later one);
 * the run itself is always stamped with the real time.
 */
export async function runAgeingCheck(trigger: RunTrigger, asOf: Date = new Date()): Promise<RunResult> {
  const runId = await claimRun(trigger);
  if (!runId) return { ran: false, reason: trigger === "ACTIVITY" ? "Checked recently." : "A check is already running." };

  try {
    const { thresholds, remindCapturer } = await getAgeingThresholds();
    const { rows } = await listWaitingOrders(asOf, thresholds);

    const due = rows.filter((r) => r.remindable && r.status !== "ON_TIME" && !r.alerts.some((a) => a.level === r.status));

    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK_KEY + ":alerts"}))`;
        // Re-read under the lock: anything raised meanwhile by another process is not raised again.
        const existing = due.length
          ? await tx.invoiceAgeingAlert.findMany({
              where: { OR: due.map((r) => ({ orderId: r.orderId, clockStartedAt: new Date(r.clockStartedAt), level: r.status as AgeingLevel })) },
              select: { orderId: true },
            })
          : [];
        const already = new Set(existing.map((e) => e.orderId));
        const raise = due.filter((r) => !already.has(r.orderId));
        if (raise.length === 0) return { alertsRaised: 0, notificationsSent: 0 };

        const verifiers = await tx.user.findMany({
          where: { status: "ACTIVE", OR: [{ role: { in: ["SALES_MANAGER", "ADMINISTRATOR"] } }, { canReconcileInvoices: true }] },
          select: { id: true },
        });
        const activeOwners = remindCapturer
          ? new Set(
              (
                await tx.user.findMany({
                  where: { status: "ACTIVE", id: { in: raise.flatMap((r) => [r.capturedBy?.id, r.salesperson?.id]).filter((x): x is string => Boolean(x)) } },
                  select: { id: true },
                })
              ).map((u) => u.id)
            )
          : new Set<string>();

        // Who gets which order.
        const perUser = new Map<string, typeof raise>();
        const add = (userId: string, row: (typeof raise)[number]) => {
          const list = perUser.get(userId) ?? [];
          if (!list.includes(row)) list.push(row);
          perUser.set(userId, list);
        };
        for (const row of raise) {
          for (const v of verifiers) add(v.id, row);
          for (const owner of [row.capturedBy?.id, row.salesperson?.id]) if (owner && activeOwners.has(owner)) add(owner, row);
        }

        const notifications: { userId: string; type: "INVOICE_AGEING"; title: string; message: string; link: string }[] = [];
        const recipients = new Map<string, number>();
        const inDigest = new Set<string>();
        for (const [userId, list] of perUser) {
          if (list.length > DIGEST_LIMIT) {
            const counts: Partial<Record<AgeingLevel, number>> = {};
            for (const r of list) counts[r.status as AgeingLevel] = (counts[r.status as AgeingLevel] ?? 0) + 1;
            notifications.push({ userId, type: "INVOICE_AGEING", ...digestText(counts), link: "/invoice-reconciliation/ageing" });
            for (const r of list) inDigest.add(r.orderId);
          } else {
            for (const r of list) {
              const text = reminderText(
                { reference: r.reference, customerName: r.customerName, customerPoReference: r.customerPoReference, waitingLines: r.waitingLines, totalLines: r.totalLines, partiallyInvoiced: r.partiallyInvoiced, clockFrom: r.clockFrom },
                r.status as AgeingLevel,
                r.waitedMs,
                new Date(r.clockStartedAt)
              );
              notifications.push({ userId, type: "INVOICE_AGEING", ...text, link: `/orders/${r.orderId}#next-step` });
            }
          }
          for (const r of list) recipients.set(r.orderId, (recipients.get(r.orderId) ?? 0) + 1);
        }

        await tx.invoiceAgeingAlert.createMany({
          data: raise.map((r) => ({
            orderId: r.orderId,
            level: r.status as AgeingLevel,
            clockStartedAt: new Date(r.clockStartedAt),
            hoursWaiting: Math.floor(r.waitedMs / HOUR_MS),
            thresholdHours: thresholdHours(r.status as AgeingLevel, thresholds),
            recipientCount: recipients.get(r.orderId) ?? 0,
            inDigest: inDigest.has(r.orderId),
            runId,
          })),
          skipDuplicates: true,
        });
        if (notifications.length) await tx.notification.createMany({ data: notifications });
        await tx.auditEvent.create({
          data: {
            action: "INVOICE_AGEING_REMINDERS_SENT",
            entityType: "InvoiceAgeingRun",
            entityId: runId,
            afterData: {
              trigger,
              orders: raise.map((r) => ({ orderId: r.orderId, reference: r.reference, level: r.status, hoursWaiting: Math.floor(r.waitedMs / HOUR_MS) })),
              notifications: notifications.length,
              thresholds,
            },
          },
        });
        return { alertsRaised: raise.length, notificationsSent: notifications.length };
      },
      { timeout: 30_000 }
    );

    await prisma.invoiceAgeingRun.update({
      where: { id: runId },
      data: { finishedAt: new Date(), ordersWaiting: rows.length, alertsRaised: result.alertsRaised, notificationsSent: result.notificationsSent },
    });
    return { ran: true, runId, ordersWaiting: rows.length, ...result };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Unknown error";
    await prisma.invoiceAgeingRun.update({ where: { id: runId }, data: { finishedAt: new Date(), error: message } }).catch(() => undefined);
    throw error;
  }
}

let lastActivityProbe = 0;

/**
 * Called after a response is sent (the notification bell polls every 30 seconds for every signed-in user). Each
 * server instance looks at most once a minute; the database decides whether a check is due (every 15 minutes).
 * Never throws: a failed check is recorded on its run and logged, and the next one tries again.
 */
export async function runAgeingCheckFromActivity(): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastActivityProbe < 60_000) return;
  lastActivityProbe = nowMs;
  try {
    await runAgeingCheck("ACTIVITY");
  } catch (error) {
    console.error("Invoice ageing check failed:", error);
  }
}

export async function latestAgeingRun(): Promise<{ startedAt: string; finishedAt: string | null; trigger: string; error: string | null; alertsRaised: number | null } | null> {
  const run = await prisma.invoiceAgeingRun.findFirst({
    where: { finishedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true, finishedAt: true, trigger: true, error: true, alertsRaised: true },
  });
  return run ? { startedAt: run.startedAt.toISOString(), finishedAt: run.finishedAt?.toISOString() ?? null, trigger: run.trigger, error: run.error, alertsRaised: run.alertsRaised } : null;
}

