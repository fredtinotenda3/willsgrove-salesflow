import { NextRequest, NextResponse } from "next/server";
import { readJsonObject, MAX_LINE_ITEMS_JSON_BODY_CHARS } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { listOrders, parseOrderListQuery } from "@/lib/order-queries";
import { createOrderSchema } from "@/lib/order-validation";
import { createOrderAndReturn } from "@/lib/orders";
import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import { costForLine, resolveProductCosts } from "@/lib/order-cost-resolution";
import { lookupLineCosts } from "@/lib/costs/line-cost-lookup";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { prisma } from "@/lib/prisma";
import { linkInvoicesOfOrder } from "@/lib/invoice-reconciliation/po-link";
import { saveTypedCostsToBook } from "@/lib/costs/save-typed-cost";

export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  try {
    const parsed = parseOrderListQuery(request.nextUrl.searchParams);
    if (!parsed.ok) {
      return NextResponse.json({ success: false, message: parsed.message }, { status: 400 });
    }

    const result = await listOrders(parsed.query);
    return NextResponse.json({ success: true, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Order list failed:", error);
    return NextResponse.json({ success: false, message: "Unable to load orders." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  }

  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { user } = auth;

  try {
    const body = await readJsonObject(request, MAX_LINE_ITEMS_JSON_BODY_CHARS);
    if (!body.ok) {
      return NextResponse.json({ success: false, message: body.message }, { status: 400 });
    }

    const parsed = createOrderSchema.safeParse(body.body);
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join(".") || "form";
        if (!fieldErrors[key]) fieldErrors[key] = issue.message;
      }
      return NextResponse.json(
        { success: false, message: "Validation failed.", fieldErrors },
        { status: 400 }
      );
    }

    // Milestone 33: the salesperson must be an active salesperson or sales manager (the same people the page offers).
    const salesperson = await prisma.user.findUnique({ where: { id: parsed.data.salespersonId }, select: { status: true, role: true } });
    if (!salesperson || salesperson.status !== "ACTIVE" || (salesperson.role !== "SALESPERSON" && salesperson.role !== "SALES_MANAGER")) {
      return NextResponse.json({ success: false, message: "Validation failed.", fieldErrors: { salespersonId: "Choose an active salesperson." } }, { status: 400 });
    }

    // A unit price is mandatory on every manually entered order line (the
    // form pre-fills it from the customer's price list where one applies).
    const missingPrice: Record<string, string> = {};
    parsed.data.lines.forEach((line, index) => {
      if (line.customerUnitPrice == null || String(line.customerUnitPrice).trim() === "") {
        missingPrice[`lines.${index}.customerUnitPrice`] = "Unit price is required.";
      }
    });
    if (Object.keys(missingPrice).length > 0) {
      return NextResponse.json(
        { success: false, message: "Every order line needs a unit price.", fieldErrors: missingPrice },
        { status: 400 }
      );
    }

    // Buying costs are management data: a cost typed by anyone without the
    // prices permission is dropped here (the server then looks the cost up
    // itself), whatever the browser sent.
    const actor = await loadPriceActor(user.id);
    if (!actor || !hasPricePermission(actor)) {
      for (const line of parsed.data.lines) {
        delete line.unitCost;
        delete line.saveCostToBook;
      }
    } else {
      // For people who can see costs the unit cost is required on every line,
      // like the unit price: typed, or found in Buying costs in the line's unit.
      // A line with no catalogue product is costed from its SAP code or its description, when that finds one product
      // with a cost in the line's own unit (the browser sends the same cost; this is the safety net for other callers).
      const unlinked = parsed.data.lines.map((line, index) => ({ line, index })).filter(({ line }) => !line.unitCost && !line.productId);
      if (unlinked.length > 0) {
        const answers = await lookupLineCosts(
          unlinked.map(({ line, index }) => ({ key: String(index), code: line.sapItemCodeSnapshot, description: line.originalProductDescription })),
          parsed.data.currency ?? "USD",
          parsed.data.customerId
        );
        for (const answer of answers) {
          const line = parsed.data.lines[Number(answer.key)];
          if (answer.cost && line && costUnitMatches(answer.cost.unitOfMeasure, line.requestedUnitCode)) line.unitCost = answer.cost.unitCost;
        }
      }
      const lookups = parsed.data.lines.filter((line) => !line.unitCost && line.productId).map((line) => line.productId as string);
      const costs = await resolveProductCosts(prisma, lookups, parsed.data.currency ?? "USD", new Date());
      const missingCost: Record<string, string> = {};
      parsed.data.lines.forEach((line, index) => {
        if (line.unitCost && String(line.unitCost).trim() !== "") return;
        if (costForLine(costs, line.productId, line.requestedUnitCode) === null) {
          missingCost[`lines.${index}.unitCost`] = "Unit cost is required: none is on file in this unit, so enter it.";
        }
      });
      if (Object.keys(missingCost).length > 0) {
        return NextResponse.json({ success: false, message: "Every order line needs a unit cost.", fieldErrors: missingCost }, { status: 400 });
      }
    }

    const result = await createOrderAndReturn(parsed.data, user.id);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, message: result.message, fieldErrors: result.fieldErrors },
        { status: result.status }
      );
    }

    if (!result.idempotentReplay && result.order) await linkInvoicesOfOrder(result.order.id, user.id);

    // Typed costs the person asked to keep become the products' new Buying costs. This runs after the order is saved and
    // never undoes it: a cost that cannot be saved (another unit, not a valid cost) stays on the order and is reported.
    const costBookUpdates =
      actor && hasPricePermission(actor) && !result.idempotentReplay && result.order
        ? await saveTypedCostsToBook(parsed.data.lines, { orderReference: result.order.reference, actorId: actor.id })
        : [];

    return NextResponse.json(
      { success: true, order: result.order, idempotentReplay: result.idempotentReplay, costBookUpdates },
      { status: result.idempotentReplay ? 200 : 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Order create failed:", error);
    return NextResponse.json({ success: false, message: "Unable to create the order." }, { status: 500 });
  }
}
