import { describe, expect, it } from "vitest";
import { MAX_JSON_BODY_CHARS, MAX_LINE_ITEMS_JSON_BODY_CHARS, readJsonObject } from "@/lib/http";
import { createOrderSchema } from "@/lib/order-validation";

function orderBody(lineCount: number) {
  return {
    customerId: "cmwx925fl004do658hrh60lpu",
    customerPoReference: "180506",
    // Milestone 33: required on the New Order page.
    salespersonId: "cmwx925fl004do658hrh60lpu",
    orderDate: "2026-12-18",
    requestedDeliveryDate: "2026-12-19",
    deliveryAddress: "12 Main St, Harare",
    source: "EMAIL",
    idempotencyKey: "a3f1c2d4-1111-4222-8333-944455556666",
    lines: Array.from({ length: lineCount }, (_, i) => ({
      originalProductDescription: `APPLES TOP RED ECONO 1.5KG line ${i + 1}`,
      productId: "cmwx925fl004do658hrh60lpu",
      sapItemCodeSnapshot: "0618",
      requestedQuantity: "32",
      requestedUnitCode: "KG",
      customerUnitPrice: "2.75",
      salesNotes: null,
    })),
  };
}

describe("order request body size", () => {
  it("a 150-line order is over the old 20,000-character cap", () => {
    expect(JSON.stringify(orderBody(150)).length).toBeGreaterThan(MAX_JSON_BODY_CHARS);
  });

  it("accepts a full 200-line order (the schema maximum) under the line-items cap", async () => {
    const text = JSON.stringify(orderBody(200));
    expect(text.length).toBeLessThan(MAX_LINE_ITEMS_JSON_BODY_CHARS);
    const read = await readJsonObject(new Request("http://x", { method: "POST", body: text }), MAX_LINE_ITEMS_JSON_BODY_CHARS);
    expect(read.ok).toBe(true);
    if (read.ok) {
      const parsed = createOrderSchema.safeParse(read.body);
      expect(parsed.success ? "" : JSON.stringify(parsed.error.issues[0])).toBe("");
    }
  });

  it("still rejects absurdly large bodies", async () => {
    const read = await readJsonObject(new Request("http://x", { method: "POST", body: "x".repeat(MAX_LINE_ITEMS_JSON_BODY_CHARS + 1) }), MAX_LINE_ITEMS_JSON_BODY_CHARS);
    expect(read.ok).toBe(false);
  });
});
