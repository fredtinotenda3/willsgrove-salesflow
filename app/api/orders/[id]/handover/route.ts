import { orderPriceBlockers } from "@/lib/invoice-first/send";
import { NextRequest } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { generateHandover } from "@/lib/handover/generate-handover";
import { listOrderHandovers } from "@/lib/handover/queries";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";

type RouteContext = { params: Promise<{ id: string }> };

const generateHandoverSchema = z.object({
  format: z.enum(["EXCEL", "CSV", "CLIPBOARD"]),
  /** Add the Unit Cost column. Default: yes for a user with the prices permission, never for anyone else. */
  includeCost: z.boolean().optional(),
});

/**
 * Milestone 2C. GET lists every handover generated for this order so
 * far (append-only history); POST generates a new one, manually
 * triggered, in the requested format.
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isValidId(id)) {
    return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });
  }

  try {
    const handovers = await listOrderHandovers(id);
    return Response.json({ success: true, handovers }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Handover list failed:", error);
    return Response.json({ success: false, message: "Unable to load this order's handovers." }, { status: 500 });
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return Response.json({ success: false, message: csrf.message }, { status: 403 });
  }

  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const { id } = await context.params;
  if (!isValidId(id)) {
    return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });
  }

  try {
    const body = await readJsonObject(request);
    if (!body.ok) {
      return Response.json({ success: false, message: body.message }, { status: 400 });
    }

    const parsed = generateHandoverSchema.safeParse(body.body);
    if (!parsed.success) {
      return Response.json({ success: false, message: "format must be EXCEL, CSV, or CLIPBOARD." }, { status: 400 });
    }

    // Buying costs are management data: the permission is read from the database on every request.
    const actor = await loadPriceActor(user.id);
    const maySeeCosts = actor !== null && hasPricePermission(actor);
    if (parsed.data.includeCost === true && !maySeeCosts) {
      return Response.json({ success: false, message: "Only a sales manager, an administrator or a user allowed to manage prices can include buying costs." }, { status: 403 });
    }
    const includeCost = maySeeCosts && parsed.data.includeCost !== false;

    // M58: nothing is printed or handed to invoicing while a line has no price or unit.
    const blockers = await orderPriceBlockers(id);
    if (blockers && blockers.length > 0) {
      return Response.json({ success: false, message: blockers.join(" ") }, { status: 409 });
    }

    const result = await generateHandover(id, user.id, parsed.data.format, { includeCost });
    if (!result.ok) {
      return Response.json({ success: false, message: result.message }, { status: result.status });
    }

    return Response.json({ success: true, handover: result.handover }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Handover generation failed:", error);
    // Storage misconfiguration / outage: the messages from lib/storage never contain secrets, so surface them -- an operator can act on them.
    const message = error instanceof Error ? error.message : "";
    if (/^(R2 |STORAGE_|Unsupported STORAGE_DRIVER)/.test(message)) {
      return Response.json({ success: false, message: `File storage problem: ${message}` }, { status: 503 });
    }
    return Response.json({ success: false, message: "Unable to generate a handover for this order." }, { status: 500 });
  }
}
