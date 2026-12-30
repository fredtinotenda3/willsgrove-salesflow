import "server-only";
import { checkReading } from "./checks";
import { invoiceReadingSchema } from "./reading";
import { proposeMatch, type StoredExtraction } from "./service";

/** Milestone 59 -- what the "verify together" table needs for each read, unverified document. */
export async function buildBatchRows(docs: readonly { id: string; extraction: unknown }[]) {
  const rows = [];
  for (const doc of docs.slice(0, 60)) {
    const parsed = invoiceReadingSchema.safeParse((doc.extraction as StoredExtraction | null)?.reading);
    if (!parsed.success) continue;
    const reading = parsed.data;
    const checks = checkReading(reading);
    const { customer, orders } = await proposeMatch(reading);
    const currencyClash = customer.found && customer.currencyCode !== null && customer.currencyCode !== reading.currency;
    rows.push({
      id: doc.id,
      reading,
      customerFound: customer.found,
      problem:
        checks.blocking[0]?.message ??
        (checks.mismatches.length > 0 ? "The numbers do not all agree." : null) ??
        (!customer.found ? "Customer code is not in SalesFlow." : null) ??
        (currencyClash ? "Currency differs from the customer's." : null),
      orders: orders.options.map((o) => ({
        id: o.id,
        label: `${o.reference} · PO ${o.customerPoReference ?? "none"} · ${new Date(o.createdAt).toLocaleDateString("en-GB", { timeZone: "Africa/Harare", day: "2-digit", month: "short" })}`,
        matches: o.matchesReference,
      })),
      proposedOrderId: orders.proposedOrderId,
      notice: orders.notice,
    });
  }
  return rows;
}
