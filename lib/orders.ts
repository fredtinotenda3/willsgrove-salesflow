import { poTaken, poTakenMessage } from "@/lib/invoice-documents/po-search";
import { randomBytes } from "node:crypto";
import { Prisma, OrderStatus } from "@prisma/client";
import type { OrderSource } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import type { CreateOrderInput } from "@/lib/order-validation";
import { getOrderById } from "@/lib/order-queries";
import { dateOnlyStringToUtcDate } from "@/lib/dates";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { costForLine, resolveProductCosts } from "@/lib/order-cost-resolution";

export type MutationFailure = {
  ok: false;
  status: number;
  message: string;
  fieldErrors?: Record<string, string>;
};

export type CreateOrderResult =
  | { ok: true; id: string; idempotentReplay: boolean }
  | MutationFailure;

// Milestone 2B. The same shape as CreateOrderInput, except `source` is the
// FULL OrderSource enum rather than lib/order-validation.ts's deliberately
// narrowed EMAIL/WHATSAPP/MANUAL tuple. createOrderCore (below) is called
// from two places: this file's own createOrder() (HTTP-facing, always a
// CreateOrderInput -- a narrower type than this one, so it's always
// assignable here with no cast) and lib/review/confirm-review.ts (which
// creates an order from a reviewed intake document and legitimately needs
// source values like "EXCEL"/"PDF" that manual entry must never accept --
// see lib/order-validation.ts's comment on why that restriction exists).
// Milestone 11 (Operational BI) introduced this field; Milestone 12
// (Sales Performance Intelligence) removed the `?? createdById` default
// createOrderCore used to apply -- see that function's own comment. Now
// also present on the base CreateOrderInput/createOrderSchema (the
// order-creation and PO-intake-review pickers), so this type's own
// `salespersonId` is kept only for the one caller whose input shape
// genuinely isn't a CreateOrderInput at all: lib/review/confirm-review.ts
// (a ConfirmReviewInput, a different shape entirely). See
// CustomerOrder.salespersonId's own schema comment for the full
// rationale, and lib/reporting/attribution.ts for how reporting
// classifies the confidence of whatever ends up stored here.
export type OrderCreationInput = Omit<CreateOrderInput, "source"> & { source: OrderSource; salespersonId?: string | null };

export type OrderCreationCoreResult = {
  id: string;
  lines: { id: string; lineNumber: number }[];
};

// Exported (not just module-local) so lib/review/confirm-review.ts's own
// transaction/retry loop uses the exact same timeout budget and collision
// handling as this file's, rather than silently drifting from it.
// M75: a command run from an office PC pays a long round trip per query, so it may ask for more time (its script sets
// SALESFLOW_TX_TIMEOUT_MS before this file loads). The app itself never sets it.
export const TRANSACTION_OPTIONS = { maxWait: 15000, timeout: Math.max(15000, Number(process.env.SALESFLOW_TX_TIMEOUT_MS) || 0) };

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export function generateOrderReference(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randomPart = randomBytes(4).toString("hex").toUpperCase();
  return `ORD-${datePart}-${randomPart}`;
}

/**
 * Milestone 2B. The actual CustomerOrder+OrderLine+OrderStatusHistory+
 * AuditEvent creation, extracted out of createOrder()'s transaction
 * callback so lib/review/confirm-review.ts can run the exact same logic
 * inside ITS OWN transaction (which also, atomically, links the
 * originating OrderDocument and records which ExtractedOrderLine became
 * which OrderLine -- see that file) without duplicating this ~30 lines a
 * second time, and without the two separate prisma.$transaction calls
 * that would otherwise be needed not actually nesting (Prisma's
 * interactive transactions don't support that).
 *
 * Takes an already-generated `reference` (the caller owns the
 * reference-collision retry loop -- see createOrder below) and the
 * caller's own `tx`, so this function itself never opens a transaction
 * and is safe to call from inside any already-open one.
 *
 * Deliberately does NOT re-validate `input` with a zod schema: exactly
 * like createOrder() today, that is the caller's responsibility (the
 * HTTP route validates with createOrderSchema; lib/review/confirm-review.ts
 * validates its own request shape with its own schema and constructs this
 * value directly from already-validated/known-good data -- see that
 * file's module comment for why re-running createOrderSchema itself would
 * be the wrong fit there, not an oversight).
 */
export async function createOrderCore(
  tx: PrismaTransactionClient,
  reference: string,
  input: OrderCreationInput,
  createdById: string,
  isDemo: boolean,
  // Milestone 54: a customer-portal order starts as AWAITING_ACCEPTANCE and records the portal login that placed it.
  // Every other caller leaves this out and gets exactly the behaviour it always had (RECEIVED).
  options: { initialStatus?: "RECEIVED" | "AWAITING_ACCEPTANCE"; portalAccountId?: string; statusNote?: string } = {}
): Promise<OrderCreationCoreResult> {
  const now = new Date();
  const initialStatus = options.initialStatus === "AWAITING_ACCEPTANCE" ? OrderStatus.AWAITING_ACCEPTANCE : OrderStatus.RECEIVED;

  // Server-side price-list resolution (lib/order-price-resolution.ts). A
  // line that arrives with no customerUnitPrice but a known product gets
  // the price in effect TODAY from the customer's assigned price list, and
  // that value is stored on the line -- which is the historical price
  // snapshot: nothing re-resolves a line that already has a price, so a
  // later price-list change never alters an existing order. A price the
  // caller supplied is never overridden. Currency is never mixed: if the
  // caller named a currency that differs from the price list's, the list
  // price is NOT applied (the line stays unpriced, honestly) rather than
  // being stored under the wrong currency; if the caller named none, the
  // order adopts the price list's currency when a list price was used.
  const productIdsNeedingPrice = input.lines
    .filter((line) => line.customerUnitPrice == null && line.productId)
    .map((line) => line.productId as string);
  const resolvedPrices =
    productIdsNeedingPrice.length > 0
      ? await resolveCustomerPriceListPrices(tx, input.customerId, productIdsNeedingPrice, now)
      : null;
  const priceListCurrency = resolvedPrices?.currencyCode ?? null;
  const canApplyListPrices = priceListCurrency !== null && (!input.currency || input.currency === priceListCurrency);
  const listPriceFor = (productId: string | null | undefined): string | null =>
    canApplyListPrices && productId ? (resolvedPrices?.priceByProductId.get(productId) ?? null) : null;
  const priceListAppliedLineCount = input.lines.filter(
    (line) => line.customerUnitPrice == null && listPriceFor(line.productId) !== null
  ).length;
  const orderCurrency = input.currency ?? (priceListAppliedLineCount > 0 && priceListCurrency ? priceListCurrency : "USD");

  // Buying cost snapshot. A cost typed on the order (only ever accepted from
  // someone allowed to see costs; the route drops it for everyone else) is
  // kept as typed. A line without one gets the buying cost in force today,
  // in the order's currency and the line's own unit, or none: never a guess.
  const productIdsNeedingCost = input.lines.filter((line) => line.unitCost == null && line.productId).map((line) => line.productId as string);
  const resolvedCosts = await resolveProductCosts(tx, productIdsNeedingCost, orderCurrency, now);
  const lineCost = (line: (typeof input.lines)[number]): { unitCost: Prisma.Decimal | null; unitCostSource: string | null } => {
    if (line.unitCost != null && String(line.unitCost).trim() !== "") return { unitCost: new Prisma.Decimal(line.unitCost), unitCostSource: "ENTERED" };
    const found = costForLine(resolvedCosts, line.productId, line.requestedUnitCode);
    return found !== null ? { unitCost: new Prisma.Decimal(found), unitCostSource: "BUYING_COST" } : { unitCost: null, unitCostSource: null };
  };

  const created = await tx.customerOrder.create({
    data: {
      reference,
      customerId: input.customerId,
      customerLocationId: input.customerLocationId ?? null,
      createdById,
      // Milestone 12 (Sales Performance Intelligence). NO LONGER
      // defaults to createdById -- that silent default was identified as
      // a data-integrity concern during M12's architecture review (it
      // conflated "who typed this order in" with "whose deal this is,"
      // and could silently misattribute an order a manager/admin entered
      // on a salesperson's behalf). NULL is preserved whenever the
      // caller supplies no explicit value; see OrderCreationInput's own
      // comment above and docs/milestones/m12-metric-definitions.md.
      salespersonId: input.salespersonId ?? null,
      customerPoReference: input.customerPoReference ?? null,
      source: input.source,
      status: initialStatus,
      portalAccountId: options.portalAccountId ?? null,
      // Milestone 0 fix (round 5): see lib/dates.ts -- Prisma's @db.Date
      // columns need a Date object or a full ISO-8601 datetime string,
      // never a bare "YYYY-MM-DD" string.
      orderDate: dateOnlyStringToUtcDate(input.orderDate),
      requestedDeliveryDate: dateOnlyStringToUtcDate(input.requestedDeliveryDate),
      deliveryAddress: input.deliveryAddress ?? null,
      currency: orderCurrency,
      originalSourceText: input.originalSourceText ?? null,
      internalNotes: input.internalNotes ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      receivedAt: now,
      isDemo,
      lines: {
        create: input.lines.map((line, index) => ({
          lineNumber: index + 1,
          originalProductDescription: line.originalProductDescription,
          productId: line.productId ?? null,
          sapItemCodeSnapshot: line.sapItemCodeSnapshot ?? null,
          requestedQuantity: new Prisma.Decimal(line.requestedQuantity),
          requestedUnitCode: line.requestedUnitCode,
          customerUnitPrice:
            line.customerUnitPrice != null
              ? new Prisma.Decimal(line.customerUnitPrice)
              : listPriceFor(line.productId) !== null
                ? new Prisma.Decimal(listPriceFor(line.productId) as string)
                : null,
          ...lineCost(line),
          salesNotes: line.salesNotes ?? null,
          isDemo,
        })),
      },
    },
    select: { id: true, lines: { select: { id: true, lineNumber: true } } },
  });

  await tx.orderStatusHistory.create({
    data: {
      orderId: created.id,
      changedById: createdById,
      fromStatus: null,
      toStatus: initialStatus,
      notes: options.statusNote ?? "Order received.",
    },
  });

  await tx.auditEvent.create({
    data: {
      actorId: createdById,
      action: "ORDER_CREATE",
      entityType: "CustomerOrder",
      entityId: created.id,
      afterData: {
        reference,
        customerId: input.customerId,
        source: input.source,
        lineCount: input.lines.length,
        hasOriginalSourceText: Boolean(input.originalSourceText),
        // Provenance of server-resolved prices (see the comment above the
        // create call): how many lines were priced from the customer's
        // price list at creation, and from which list/currency.
        priceListResolution: {
          priceListCode: resolvedPrices?.priceListCode ?? null,
          currency: orderCurrency,
          linesPricedFromPriceList: priceListAppliedLineCount,
        },
        idempotencyKey: input.idempotencyKey ?? null,
        salespersonId: input.salespersonId ?? null,
        // Milestone 12 (Sales Performance Intelligence). Provenance for
        // lib/reporting/attribution.ts's confidence classification.
        // Distinguishes a caller that explicitly supplied a value from
        // one that didn't -- the resolved salespersonId value ALONE can
        // never do this (a salesperson who deliberately picks themselves
        // in the new picker produces the identical value a pre-fix
        // default would have). The ABSENCE of this whole sub-object on
        // an older row (every row created before this fix shipped) IS
        // the signal attribution.ts relies on to identify a pre-fix
        // row -- never backfilled onto historical AuditEvent rows, and
        // never re-derived from them after the fact.
        salespersonAssignment: {
          salespersonId: input.salespersonId ?? null,
          source: input.salespersonId ? "explicit" : "unassigned",
          assignedById: createdById,
        },
      },
    },
  });

  return created;
}

/**
 * Creates a new customer order (the "order intake" step).
 *
 * Deliberately does NOT write subtotal/taxTotal/total/lineTotal: those
 * columns represent Willsgrove's APPROVED / SAP-invoiced amounts, and
 * lineTotal in particular is owned by SAP invoice reconciliation.
 * Auto-filling them here would let an entry-time price masquerade as an
 * approved or invoiced one. What a person SEES for an order's line totals,
 * subtotal, tax and total is instead derived at read time from the line's
 * stored unit-price snapshot (customerUnitPrice, resolved from the
 * customer's price list above when the caller supplied none) by the single
 * calculation in lib/order-pricing.ts -- see lib/order-queries.ts.
 *
 * Idempotency: if idempotencyKey is provided and an order with that key
 * already exists, that existing order's id is returned instead of creating
 * a duplicate (idempotentReplay: true) -- safe for a client to retry a
 * submission after a dropped response.
 */
export async function createOrder(
  input: CreateOrderInput,
  createdById: string,
  // Same rationale as lib/customers.ts createCustomer: isDemo is not part
  // of CreateOrderInput, so it can never arrive via the public
  // /api/orders route body -- only prisma/seed.ts passes { isDemo: true }.
  options?: { isDemo?: boolean }
): Promise<CreateOrderResult> {
  const isDemo = options?.isDemo ?? false;
  if (input.idempotencyKey) {
    const existing = await prisma.customerOrder.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true },
    });
    if (existing) {
      return { ok: true, id: existing.id, idempotentReplay: true };
    }
  }

  const customer = await prisma.customer.findUnique({
    where: { id: input.customerId },
    select: { id: true },
  });
  if (!customer) {
    return { ok: false, status: 404, message: "Customer not found." };
  }

  if (input.customerLocationId) {
    const location = await prisma.customerLocation.findFirst({
      where: { id: input.customerLocationId, customerId: input.customerId },
      select: { id: true },
    });
    if (!location) {
      return {
        ok: false,
        status: 400,
        message: "The selected location does not belong to this customer.",
        fieldErrors: { customerLocationId: "Location does not belong to this customer." },
      };
    }
  }

  // Best-effort link to known SAP products -- validated here rather than
  // trusted blindly from the client, since a wrong productId would attach
  // the order line to the wrong SAP item.
  const productIds = [...new Set(input.lines.map((line) => line.productId).filter((id): id is string => Boolean(id)))];
  if (productIds.length > 0) {
    const foundProducts = await prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true },
    });
    const foundIds = new Set(foundProducts.map((p) => p.id));
    const missing = productIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      return {
        ok: false,
        status: 400,
        message: `One or more referenced products do not exist: ${missing.join(", ")}`,
      };
    }
  }

  const MAX_REFERENCE_ATTEMPTS = 5;

  for (let attempt = 0; attempt < MAX_REFERENCE_ATTEMPTS; attempt++) {
    const reference = generateOrderReference();

    try {
      const order = await prisma.$transaction(
        async (tx) => {
          // M82: one order per customer PO, because the PO is what ties the order to its SAP invoice.
          const taken = isDemo ? null : await poTaken(tx, input.customerId, input.customerPoReference);
          return taken ? { taken } : createOrderCore(tx, reference, input, createdById, isDemo);
        },
        TRANSACTION_OPTIONS
      );
      if ("taken" in order) {
        // A retry of the very same submission is that order, not a second one.
        const replay = input.idempotencyKey ? await prisma.customerOrder.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true } }) : null;
        if (replay) return { ok: true, id: replay.id, idempotentReplay: true };
        return { ok: false, status: 409, message: poTakenMessage(order.taken), fieldErrors: { customerPoReference: poTakenMessage(order.taken) } };
      }

      return { ok: true, id: order.id, idempotentReplay: false };
    } catch (error) {
      if (isUniqueViolation(error)) {
        const target = (error as Prisma.PrismaClientKnownRequestError).meta?.target;
        const targetsIdempotencyKey =
          Array.isArray(target) && target.includes("idempotencyKey");

        if (targetsIdempotencyKey && input.idempotencyKey) {
          // Lost a race with a concurrent identical retry -- return the
          // row the other request just created rather than erroring.
          const raceWinner = await prisma.customerOrder.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
            select: { id: true },
          });
          if (raceWinner) {
            return { ok: true, id: raceWinner.id, idempotentReplay: true };
          }
        }

        // Otherwise this was a reference collision (astronomically
        // unlikely given the random component) -- retry with a new one.
        continue;
      }

      throw error;
    }
  }

  return {
    ok: false,
    status: 500,
    message: "Could not generate a unique order reference. Please try again.",
  };
}

export async function createOrderAndReturn(input: CreateOrderInput, createdById: string) {
  const result = await createOrder(input, createdById);
  if (!result.ok) return result;

  const order = await getOrderById(result.id);
  return { ok: true as const, order, idempotentReplay: result.idempotentReplay };
}
