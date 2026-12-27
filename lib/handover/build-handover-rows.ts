/**
 * Milestone 2C, reworked in Milestone 3C (SAP Invoice Handover
 * Specification). Builds the one set of rows every handover format
 * (Excel, CSV, clipboard) renders from -- the single source of truth for
 * "what goes in a handover," so the three formats can never show
 * different content for the same order.
 *
 * Milestone 3C changes, both per the spec:
 *
 * 1. **Hard-blocked** unless the order is OrderStatus.READY_TO_INVOICE --
 *    the spec requires generation to be refused "if an order has not
 *    completed picking verification, or the quantities have not been
 *    authorized." READY_TO_INVOICE is set by exactly one place
 *    (lib/picking/authorize-picking.ts, when a COMPLETED PickingSession
 *    is authorized) and nowhere else, so this one status check is an
 *    exact proxy for both halves of that requirement.
 * 2. **Quantity is now the authorized PICKED quantity**
 *    (PickingLine.foundQuantity), never OrderLine.requestedQuantity --
 *    sourced from the order's most recently AUTHORIZED PickingSession, not
 *    live OrderLine/Product data for the quantity itself (though the SAP
 *    item code/description resolution below is still always current, for
 *    the same "reflect the catalogue as it actually stands today" reason
 *    as before). A line whose foundQuantity is exactly zero (100%
 *    unavailable) is omitted entirely -- per your confirmed Milestone 3A
 *    decision ("omit entirely" for a fully-unavailable line) -- counted
 *    in `omittedLineCount` so it's never a *silent* omission even though
 *    it never becomes a row.
 *
 * M67: each row carries the order's selling price and line total, before
 * VAT, because staff agree the file's total before it is sent. SAP still
 * makes the invoice. The order line's BUYING cost appears only when the caller asks for it and holds the prices
 * permission (checked in the route); `unitCost` is null otherwise.
 */
import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type HandoverRow = {
  lineNumber: number;
  originalDescription: string;
  sapItemCode: string | null;
  officialDescription: string | null;
  quantity: string;
  unit: string;
  /** The order line's buying cost per unit (management data). Null unless the caller asked for costs AND the line has one; never read otherwise. */
  unitCost: string | null;
  /** M67: the order line's selling price before VAT, and quantity x price to the cent. Null when the line has no price. */
  unitPrice?: string | null;
  lineTotal?: string | null;
  /** True whenever there's at least a SAP item code to act on (a live product match, or a snapshot from a since-removed product) -- false only when there is nothing at all to look up in SAP. Never used to silently drop a row; see `note` below. */
  matched: boolean;
  /** Non-null whenever this line needs a human's attention before (or instead of) being processed as-is in SAP -- no match, a stale snapshot with no official description, or a product that's since been deactivated. Carried into every rendered format so an unresolved line is never silently invisible to the invoice team. */
  note: string | null;
};

export type HandoverOrderInfo = {
  orderId: string;
  /** The ORDER's own reference (e.g. "ORD-..."). Distinct from the handover's own "Handover Reference", which generate-handover.ts generates separately per handover. */
  reference: string;
  customerName: string;
  customerSapCode: string | null;
  customerPoReference: string | null;
  /** Currency of the order, which is the currency of its line costs. */
  currency: string;
  orderDate: string | null;
  requestedDeliveryDate: string | null;
  /** The AUTHORIZED PickingSession these rows' quantities were sourced from -- recorded on the created OrderHandover row so the traceability chain (spec section 6) is never ambiguous even after a later re-pick. */
  /** Null for an invoice-first order (M57): its quantities are the ordered ones, nothing was picked in SalesFlow. */
  pickingSessionId: string | null;
  /** M57: where the quantities come from -- the authorised picking (before M57) or the order itself. */
  quantitiesFrom?: "PICKING" | "ORDER";
  /** Who authorised the picking, or (invoice-first) who sent the order to invoicing. */
  authorizedByName: string;
  authorizedAt: string;
};

export type BuildHandoverRowsResult =
  | { ok: true; order: HandoverOrderInfo; rows: HandoverRow[]; omittedLineCount: number }
  | { ok: false; status: number; message: string };

export async function buildHandoverRows(orderId: string, options?: { includeCost?: boolean; /** M67: the same rows before the order is sent, to be agreed first. */ preview?: boolean }): Promise<BuildHandoverRowsResult> {
  const includeCost = options?.includeCost === true;
  const order = await prisma.customerOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      reference: true,
      status: true,
      customerPoReference: true,
      currency: true,
      orderDate: true,
      requestedDeliveryDate: true,
      sentToInvoicingAt: true,
      sentToInvoicingBy: { select: { name: true } },
      customer: { select: { name: true, sapCustomerCode: true } },
    },
  });

  if (!order) {
    return { ok: false, status: 404, message: "Order not found." };
  }

  // The spec's hard gate. READY_TO_INVOICE is set in exactly one place
  // (authorize-picking.ts) and nowhere else, so this single check stands
  // in for both halves of the spec's requirement ("has not completed
  // picking verification, or the quantities have not been authorized").
  if (order.status !== "READY_TO_INVOICE" && !options?.preview) {
    return {
      ok: false,
      status: 409,
      message:
        "This order has not been sent to invoicing yet. Use \"Send to invoicing\" on the order: it prints the warehouse form and this handover together.",
    };
  }

  // M57: an invoice-first order hands over what was ORDERED -- the warehouse records what it actually had on the
  // paper form, and the invoicing team invoices from both documents. Every line is a row.
  if (order.sentToInvoicingAt || options?.preview) {
    const orderLines = await prisma.orderLine.findMany({
      where: { orderId },
      orderBy: { lineNumber: "asc" },
      select: {
        lineNumber: true,
        originalProductDescription: true,
        sapItemCodeSnapshot: true,
        requestedUnitCode: true,
        requestedQuantity: true,
        customerUnitPrice: true,
        approvedUnitPrice: true,
        unitCost: includeCost,
        product: { select: { sapItemCode: true, itemName: true, status: true } },
      },
    });
    if (orderLines.length === 0) return { ok: false, status: 400, message: "This order has no lines to hand over." };
    return {
      ok: true,
      order: {
        orderId: order.id,
        reference: order.reference,
        customerName: order.customer.name,
        customerSapCode: order.customer.sapCustomerCode,
        customerPoReference: order.customerPoReference,
        currency: order.currency,
        orderDate: order.orderDate ? order.orderDate.toISOString().slice(0, 10) : null,
        requestedDeliveryDate: order.requestedDeliveryDate ? order.requestedDeliveryDate.toISOString().slice(0, 10) : null,
        pickingSessionId: null,
        quantitiesFrom: "ORDER",
        authorizedByName: order.sentToInvoicingBy?.name ?? "Unknown",
        authorizedAt: order.sentToInvoicingAt?.toISOString() ?? "",
      },
      rows: orderLines.map((orderLine) => handoverRow(orderLine, orderLine.requestedQuantity.toString(), includeCost)),
      omittedLineCount: 0,
    };
  }

  const session = await prisma.pickingSession.findFirst({
    where: { orderId, status: "AUTHORIZED" },
    orderBy: { authorizedAt: "desc" },
    select: {
      id: true,
      authorizedAt: true,
      authorizedBy: { select: { name: true } },
      lines: {
        select: {
          foundQuantity: true,
          orderLine: {
            select: {
              lineNumber: true,
              originalProductDescription: true,
              sapItemCodeSnapshot: true,
              requestedUnitCode: true,
              customerUnitPrice: true,
              approvedUnitPrice: true,
              unitCost: includeCost,
              product: { select: { sapItemCode: true, itemName: true, status: true } },
            },
          },
        },
      },
    },
  });

  // Should never happen given the status check above -- READY_TO_INVOICE
  // is only ever set in the same transaction that authorizes a session
  // (see lib/picking/authorize-picking.ts) -- but defended explicitly
  // rather than trusting that invariant blindly from here.
  if (!session) {
    return {
      ok: false,
      status: 409,
      message: "No authorized picking session was found for this order.",
    };
  }

  const includedLines = session.lines.filter((line) => line.foundQuantity !== null && !line.foundQuantity.isZero());
  const omittedLineCount = session.lines.length - includedLines.length;

  if (includedLines.length === 0) {
    return {
      ok: false,
      status: 400,
      message: "Every line was fully unavailable in picking -- there is nothing to hand over for this order.",
    };
  }

  const rows: HandoverRow[] = includedLines
    .slice()
    .sort((a, b) => a.orderLine.lineNumber - b.orderLine.lineNumber)
    .map((line) => handoverRow(line.orderLine, line.foundQuantity!.toString(), includeCost));

  return {
    ok: true,
    order: {
      orderId: order.id,
      reference: order.reference,
      customerName: order.customer.name,
      customerSapCode: order.customer.sapCustomerCode,
      customerPoReference: order.customerPoReference,
      currency: order.currency,
      orderDate: order.orderDate ? order.orderDate.toISOString().slice(0, 10) : null,
      requestedDeliveryDate: order.requestedDeliveryDate ? order.requestedDeliveryDate.toISOString().slice(0, 10) : null,
      pickingSessionId: session.id,
      quantitiesFrom: "PICKING",
      authorizedByName: session.authorizedBy?.name ?? "Unknown",
      authorizedAt: session.authorizedAt ? session.authorizedAt.toISOString() : "",
    },
    rows,
    omittedLineCount,
  };
}

type HandoverSourceLine = {
  lineNumber: number;
  originalProductDescription: string;
  sapItemCodeSnapshot: string | null;
  requestedUnitCode: string;
  unitCost?: { toFixed(dp: number): string } | null;
  customerUnitPrice: Prisma.Decimal | null;
  approvedUnitPrice: Prisma.Decimal | null;
  product: { sapItemCode: string; itemName: string; status: string } | null;
};

/** Quantity x unit price, to the cent, as an invoice line is. */
export function moneyOf(quantity: string, unitPrice: Prisma.Decimal | string | null): string | null {
  return unitPrice === null ? null : new Prisma.Decimal(quantity).times(unitPrice).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
}

/** The value of the file before VAT; null while any row has no price, so a part is never shown as the whole. */
export function handoverTotal(rows: readonly Pick<HandoverRow, "lineTotal">[]): string | null {
  if (rows.length === 0 || rows.some((r) => r.lineTotal == null)) return null;
  return rows.reduce((sum, r) => sum.plus(r.lineTotal!), new Prisma.Decimal(0)).toFixed(2);
}

/** One handover row for an order line and the quantity being handed over (picked, or ordered for M57 orders). */
function handoverRow(orderLine: HandoverSourceLine, quantity: string, includeCost: boolean): HandoverRow {
  const price = orderLine.approvedUnitPrice ?? orderLine.customerUnitPrice;
  return { ...identifiedRow(orderLine, quantity, includeCost), unitPrice: price?.toFixed(4) ?? null, lineTotal: moneyOf(quantity, price) };
}

function identifiedRow(orderLine: HandoverSourceLine, quantity: string, includeCost: boolean): HandoverRow {

      if (orderLine.product) {
        return {
          lineNumber: orderLine.lineNumber,
          originalDescription: orderLine.originalProductDescription,
          sapItemCode: orderLine.product.sapItemCode,
          officialDescription: orderLine.product.itemName,
          quantity,
          unit: orderLine.requestedUnitCode,
          unitCost: includeCost && orderLine.unitCost ? orderLine.unitCost.toFixed(4) : null,
          matched: true,
          note:
            orderLine.product.status === "INACTIVE"
              ? "Product is marked inactive in the catalogue -- confirm it's still valid in SAP before processing."
              : null,
        };
      }

      if (orderLine.sapItemCodeSnapshot) {
        // The product this line resolved to at order time has since been
        // removed from the catalogue (Product.id -> OrderLine.productId is
        // onDelete: SetNull) -- the SAP code snapshot survives, but there's
        // no live official description to show.
        return {
          lineNumber: orderLine.lineNumber,
          originalDescription: orderLine.originalProductDescription,
          sapItemCode: orderLine.sapItemCodeSnapshot,
          officialDescription: null,
          quantity,
          unit: orderLine.requestedUnitCode,
          unitCost: includeCost && orderLine.unitCost ? orderLine.unitCost.toFixed(4) : null,
          matched: true,
          note: "Product record no longer in the catalogue -- official description unavailable; verify this SAP code is still correct.",
        };
      }

      return {
        lineNumber: orderLine.lineNumber,
        originalDescription: orderLine.originalProductDescription,
        sapItemCode: null,
        officialDescription: null,
        quantity,
        unit: orderLine.requestedUnitCode,
        unitCost: includeCost && orderLine.unitCost ? orderLine.unitCost.toFixed(4) : null,
        matched: false,
        note: "No SAP product match -- resolve manually in SAP before processing this line.",
      };
}
