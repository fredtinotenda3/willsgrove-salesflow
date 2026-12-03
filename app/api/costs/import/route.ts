import type { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { toResponse } from "@/lib/reporting/management-mutation";
import { readCostFile } from "@/lib/costs/import-file";
import { importProductCosts } from "@/lib/costs/service";
import { suggestCostColumnMapping, COST_IMPORT_FIELDS, type CostColumnMapping } from "@/lib/costs/product-cost";
import { costImportConfirmSchema } from "@/lib/costs/validation";

/**
 * Milestone 17B -- product cost import, two steps on the same file:
 *   step=inspect  -> headers, a suggested column mapping, the first rows
 *   step=preview  -> validation of every row against the OPERATOR'S mapping (nothing written)
 *   step=confirm  -> the same validation, then the valid rows are written in one transaction
 * SALES_MANAGER/ADMINISTRATOR; CSRF-checked; the file is re-read on each
 * step (nothing is kept on the server between steps).
 */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  try {
    const form = await request.formData();
    const file = await readCostFile(form);
    if (!file.ok) return Response.json({ success: false, message: file.message }, { status: file.status });
    const step = String(form.get("step") ?? "inspect");
    if (step === "inspect") {
      return Response.json({ success: true, fileName: file.fileName, headers: file.headers, rowCount: file.rows.length, firstRows: file.rows.slice(0, 5), suggestedMapping: suggestCostColumnMapping(file.headers), fields: COST_IMPORT_FIELDS });
    }
    if (step !== "preview" && step !== "confirm") return Response.json({ success: false, message: "Unknown step." }, { status: 400 });
    let options: unknown;
    try {
      options = JSON.parse(String(form.get("options") ?? "{}"));
    } catch {
      return Response.json({ success: false, message: "Invalid options." }, { status: 400 });
    }
    const parsed = costImportConfirmSchema.safeParse(options);
    if (!parsed.success) return Response.json({ success: false, message: parsed.error.issues[0]?.message ?? "Invalid options." }, { status: 400 });
    const mapping: CostColumnMapping = {};
    for (const [field, index] of Object.entries(parsed.data.mapping)) if ((COST_IMPORT_FIELDS as readonly string[]).includes(field)) mapping[field as keyof CostColumnMapping] = index;
    return toResponse(
      await importProductCosts({ fileName: file.fileName, headers: file.headers, rows: file.rows, mapping, defaults: { currency: parsed.data.defaultCurrency, effectiveFrom: parsed.data.defaultEffectiveFrom }, actorId: auth.user.id, dryRun: step === "preview" })
    );
  } catch (error) {
    console.error("[costs] import failed", error instanceof Error ? error.message : "unknown error");
    return Response.json({ success: false, message: "The import failed. Nothing was changed." }, { status: 500 });
  }
}
