import type { NextRequest } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { planPriceBook } from "@/lib/pricing/price-admin";
import { readPriceBook } from "@/lib/pricing/sheet-file";
import { sheetTargetSchema } from "@/lib/pricing/validation";
import { json } from "@/lib/pricing/route-helpers";

/**
 * Step 1 of a price-book import: read the file, reconcile every row against
 * the catalogue and return the plan. Nothing is saved. Step 2 (apply) sends
 * the same file again and the server reconciles it again, so the prices that
 * are saved always come from the file itself, never from the browser.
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
    const book = await readPriceBook(new Uint8Array(await file.arrayBuffer()), file.name);
    if (!book.ok) return json({ success: false, message: book.message }, book.status);
    const planned = await planPriceBook(book, target.data);
    if (!planned.ok) return json({ success: false, message: planned.message }, planned.status);
    return json({ success: true, ...planned.plan });
  } catch (error) {
    console.error("[prices] book plan failed", error instanceof Error ? error.message : "unknown error");
    return json({ success: false, message: "The file could not be read. Nothing was changed." }, 500);
  }
}
