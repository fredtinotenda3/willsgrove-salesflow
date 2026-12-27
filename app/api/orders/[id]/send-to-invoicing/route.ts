import { NextRequest } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { invoicingPreview, sendToInvoicing } from "@/lib/invoice-first/send";

type RouteContext = { params: Promise<{ id: string }> };

const schema = z.object({
  /** Add the Unit Cost column to the handover. Default: no -- the handover is printed for the invoicing team. */
  includeCost: z.boolean().optional(),
  /** M67: the total of the file the person agreed to, before VAT. */
  agreedTotal: z.string().regex(/^\d{1,14}\.\d{2}$/),
});

/**
 * POST /api/orders/[id]/send-to-invoicing (M57). Sends the order to invoicing (or, once sent, reprints: a fresh
 * handover, the order unchanged). Any signed-in staff user, like starting picking was. The response carries the
 * handover download link; the page opens it with the Warehouse Assembly Form for printing.
 */
/** GET: M67 -- the file as it would be sent now, with its total, to be agreed first. */
export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });
  try {
    const r = await invoicingPreview(id);
    if (!r.ok) return Response.json({ success: false, message: r.message }, { status: r.status });
    return Response.json({ success: true, preview: r.preview }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Invoicing preview failed:", error);
    return Response.json({ success: false, message: "Unable to prepare the invoicing file." }, { status: 500 });
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });

  const body = await readJsonObject(request);
  if (!body.ok) return Response.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return Response.json({ success: false, message: "Agree the total of the file first." }, { status: 400 });

  let includeCost = false;
  if (parsed.data.includeCost === true) {
    const actor = await loadPriceActor(auth.user.id);
    if (!actor || !hasPricePermission(actor)) {
      return Response.json({ success: false, message: "Only a sales manager, an administrator or a user allowed to manage prices can include buying costs." }, { status: 403 });
    }
    includeCost = true;
  }

  try {
    const result = await sendToInvoicing(id, { id: auth.user.id, name: auth.user.name }, { includeCost, agreedTotal: parsed.data.agreedTotal });
    if (!result.ok) return Response.json({ success: false, message: result.message }, { status: result.status });
    return Response.json(
      { success: true, alreadySent: result.alreadySent, handover: result.handover, handoverError: result.handoverError, emailedTo: result.emailedTo, emailError: result.emailError, assemblyFormUrl: `/orders/${id}/assembly-form` },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Send to invoicing failed:", error);
    return Response.json({ success: false, message: "Unable to send this order to invoicing." }, { status: 500 });
  }
}
