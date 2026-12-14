import type { NextRequest } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { planSheet } from "@/lib/pricing/price-admin";
import { readPriceSheet } from "@/lib/pricing/sheet-file";
import { sheetTargetSchema } from "@/lib/pricing/validation";
import { json } from "@/lib/pricing/route-helpers";

/**
 * Step 1 of a sheet import: read the file, match every row to a product and
 * return the plan. Nothing is saved. The file is re-read on the apply step
 * only through the rows the person confirmed; nothing is kept on the server.
 */
export async function POST(request: NextRequest) {
  const guard = await guardPrices(request, "edit");
  if (!guard.ok) return guard.response;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return json({ success: false, message: "Choose a .csv or .xlsx file." }, 400);
    const target = sheetTargetSchema.safeParse(JSON.parse(String(form.get("target") ?? "null")));
    if (!target.success) return json({ success: false, message: "Choose where the prices go." }, 400);
    const sheet = await readPriceSheet(new Uint8Array(await file.arrayBuffer()), file.name);
    if (!sheet.ok) return json({ success: false, message: sheet.message }, sheet.status);
    const plan = await planSheet(sheet.rows, target.data);
    return json({ success: true, fileName: sheet.fileName, ...plan, problems: sheet.problems });
  } catch (error) {
    console.error("[prices] sheet plan failed", error instanceof Error ? error.message : "unknown error");
    return json({ success: false, message: "The sheet could not be read. Nothing was changed." }, 500);
  }
}
