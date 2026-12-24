import { describe, expect, it } from "vitest";
import { HRE666661 } from "./fixtures/sap-invoice-hre666661";
import { checkReading, computeMoney, fromScaled, parseInvoiceDate, toScaled } from "@/lib/invoice-documents/checks";
import { cleanAmount, invoiceReadingSchema, normaliseModelReading, type InvoiceReading } from "@/lib/invoice-documents/reading";
import { mayVerifyInvoicesRule } from "@/lib/invoice-documents/access-rule";

const clone = (r: InvoiceReading): InvoiceReading => JSON.parse(JSON.stringify(r));

describe("M50 the real invoice HRE666661", () => {
  it("is a valid reading and every number agrees", () => {
    expect(invoiceReadingSchema.safeParse(HRE666661).success).toBe(true);
    const c = checkReading(HRE666661);
    expect(c.blocking).toEqual([]);
    expect(c.mismatches).toEqual([]);
  });

  it("stores net = total - VAT, never quantity x price", () => {
    const m = computeMoney(HRE666661);
    expect(fromScaled(toScaled(m.gross)!)).toBe("1634.70");
    expect(fromScaled(toScaled(m.tax)!)).toBe("2.82");
    expect(fromScaled(toScaled(m.net)!)).toBe("1631.88");
    // Ginger: 20 x 0.91 = 18.20, but SAP's net is 21.00 - 2.82 = 18.18.
    expect(m.lines[7]).toEqual({ net: "18.1800", tax: "2.8200", gross: "21.0000" });
    const qtyTimesPrice = HRE666661.lines.reduce((s, l) => s + (toScaled(l.quantity)! * toScaled(l.unitPrice)!) / BigInt(10000), BigInt(0));
    expect(fromScaled(qtyTimesPrice)).toBe("1631.90");
  });
});

describe("M50 checks catch misreadings", () => {
  it("a dropped line", () => {
    const r = clone(HRE666661);
    r.lines.pop();
    expect(checkReading(r).mismatches.map((m) => m.code)).toContain("sum-total");
  });
  it("a page read twice (repeated lines)", () => {
    const r = clone(HRE666661);
    r.lines = [...r.lines, ...r.lines.slice(0, 2)];
    const codes = checkReading(r).mismatches.map((m) => m.code);
    expect(codes).toContain("dup-lines");
    expect(codes).toContain("sum-total");
  });
  it("a misread digit on one line", () => {
    const r = clone(HRE666661);
    r.lines[2]!.quantity = "8.00"; // 8 x 41.40 is not 124.20
    const c = checkReading(r);
    expect(c.mismatches.find((m) => m.code === "line-arith")?.line).toBe(3);
  });
  it("totals that do not add up", () => {
    const r = clone(HRE666661);
    r.subTotal = "1613.88";
    expect(checkReading(r).mismatches.map((m) => m.code)).toContain("sum-header");
  });
  it("any discount needs a look", () => {
    const r = clone(HRE666661);
    r.lines[0]!.discount = "5.00";
    expect(checkReading(r).mismatches.map((m) => m.code)).toContain("line-discount");
  });
  it("blocks what cannot be saved", () => {
    const r = clone(HRE666661);
    r.customerCode = null;
    r.invoiceDate = "31/02/2026";
    r.currency = "ZAR";
    r.lines[0]!.itemCode = null;
    r.lines[1]!.quantity = "0";
    const codes = checkReading(r).blocking.map((b) => b.code);
    expect(codes).toEqual(expect.arrayContaining(["customer-code", "date", "currency", "line-item", "line-qty"]));
  });
  it("refuses credit notes and other documents as invoices", () => {
    expect(checkReading({ ...clone(HRE666661), documentType: "CREDIT_NOTE" }).blocking.map((b) => b.code)).toContain("credit-note");
    expect(checkReading({ ...clone(HRE666661), documentType: "OTHER" }).blocking.map((b) => b.code)).toContain("not-invoice");
  });
  it("flags low-confidence lines without blocking", () => {
    const r = clone(HRE666661);
    r.lines[4]!.confidence = 0.4;
    const c = checkReading(r);
    expect(c.blocking).toEqual([]);
    expect(c.notes.find((n) => n.code === "low-confidence")?.line).toBe(5);
  });
});

describe("M50 reading helpers", () => {
  it("parses SAP dates and refuses impossible ones", () => {
    expect(parseInvoiceDate("22/12/2026")).toBe("2026-12-22");
    expect(parseInvoiceDate("2026-12-22")).toBe("2026-12-22");
    expect(parseInvoiceDate("31/02/2026")).toBeNull();
    expect(parseInvoiceDate("12/22/2026")).toBeNull();
    expect(parseInvoiceDate(null)).toBeNull();
  });
  it("cleans amounts but never guesses", () => {
    const w: string[] = [];
    expect(cleanAmount("1,634.70", (m) => w.push(m), "Total")).toBe("1634.70");
    expect(cleanAmount("USD 2.82", (m) => w.push(m), "VAT")).toBe("2.82");
    expect(cleanAmount("1.6?4", (m) => w.push(m), "Total")).toBeNull();
    expect(w).toHaveLength(1);
  });
  it("normalises the model's answer, keeping leading zeros on item codes", () => {
    const r = normaliseModelReading({
      ...HRE666661,
      total: "1,634.70",
      currency: "usd",
      pageCount: 2,
      lines: [{ ...HRE666661.lines[0]!, quantity: "80", unit: "pkt", confidence: 1.7 }],
      warnings: ["faint print on line 1"],
    });
    expect(r.total).toBe("1634.70");
    expect(r.currency).toBe("USD");
    expect(r.lines[0]).toMatchObject({ itemCode: "0618", unit: "PKT", confidence: null });
    expect(r.warnings).toEqual(["faint print on line 1"]);
  });
  it("lets managers, admins and flagged active users verify", () => {
    expect(mayVerifyInvoicesRule({ role: "SALES_MANAGER", status: "ACTIVE", canReconcileInvoices: false })).toBe(true);
    expect(mayVerifyInvoicesRule({ role: "ADMINISTRATOR", status: "ACTIVE", canReconcileInvoices: false })).toBe(true);
    expect(mayVerifyInvoicesRule({ role: "SALESPERSON", status: "ACTIVE", canReconcileInvoices: true })).toBe(true);
    expect(mayVerifyInvoicesRule({ role: "SALESPERSON", status: "ACTIVE", canReconcileInvoices: false })).toBe(false);
    expect(mayVerifyInvoicesRule({ role: "ADMINISTRATOR", status: "INACTIVE", canReconcileInvoices: true })).toBe(false);
  });
});
