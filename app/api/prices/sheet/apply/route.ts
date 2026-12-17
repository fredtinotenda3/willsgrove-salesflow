import type { NextRequest } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { applyPriceBook } from "@/lib/pricing/price-admin";
import { readPriceBook } from "@/lib/pricing/sheet-file";
import { applyBookSchema } from "@/lib/pricing/validation";
import { json, resultResponse } from "@/lib/pricing/route-helpers";

// The whole book is written in one transaction (PRICE_BOOK_TX_TIMEOUT_MS = 55 s); allow it to finish.
// Must be a literal: Next.js reads segment config statically.
export const maxDuration = 60;

/**
 * Step 2: save. The browser sends the file again plus a person's decisions
 * (the product chosen, or "leave out", for rows that needed one). The server
 * re-reads and re-reconciles the file and writes every price in ONE
 * transaction: all rows are saved, or none are.
 */
export async function POST(request: NextRequest) {
  const guard = await guardPrices(request, "edit");
  if (!guard.ok) return guard.response;
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return json({ success: false, message: "Choose the same .csv or .xlsx file again." }, 400);
    let options: unknown;
    try {
      options = JSON.parse(String(form.get("options") ?? "null"));
    } catch {
      return json({ success: false, message: "Invalid request." }, 400);
    }
    const parsed = applyBookSchema.safeParse(options);
    if (!parsed.success) return json({ success: false, message: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);
    const book = await readPriceBook(new Uint8Array(await file.arrayBuffer()), file.name);
    if (!book.ok) return json({ success: false, message: book.message }, book.status);
    if (parsed.data.sha256 && parsed.data.sha256 !== book.sha256) return json({ success: false, message: "This is not the file that was reviewed. Read the sheet again before saving." }, 409);
    return resultResponse(await applyPriceBook({ book, target: parsed.data.target, effectiveFrom: parsed.data.effectiveFrom, decisions: parsed.data.decisions, saveAliases: parsed.data.saveAliases, via: "SCREEN" }, guard.actor.id));
  } catch (error) {
    console.error("[prices] book apply failed", error instanceof Error ? error.message : "unknown error");
    return json({ success: false, message: "Something went wrong. Nothing was saved." }, 500);
  }
}
