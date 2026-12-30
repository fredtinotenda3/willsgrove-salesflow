import { toCsv } from "@/lib/admin/csv";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { normalizePrice, pricesEqual, validateUnitPrice } from "@/lib/pricing/price-core";
import { quantityIsInUnit, type LineMatch } from "./line-match";
import { packSizesEqual, parsePackSize, sellingUnitFromName } from "@/lib/po-parse/units";

/**
 * Milestone 63 -- the product list and selling prices exactly as SAP invoices print them. Pure functions, no I/O.
 *
 * A product is its SAP item code; its description, unit and price come from the newest invoice line for that code.
 * "ALL" prices come from TM invoices (every TM branch pays one price); any other customer's price is that customer's
 * own and is only listed for them, so a hotel's price never becomes the shops' price.
 */
export type InvoiceEvidence = {
  invoice: string;
  /** YYYY-MM-DD */
  date: string;
  customerCode: string;
  customerName: string;
  currency: string;
  code: string;
  description: string;
  unit: string | null;
  quantity: string;
  unitPrice: string | null;
  discount: string | null;
  vat: string | null;
  /** Printed line total, VAT included. */
  gross: string | null;
};

/** The company's own product list columns. Which invoice proves a product is on its price row. */
export type CatalogueProduct = { code: string; description: string; barcode: string; group: string; unit: string };
export type CataloguePrice = { priceFor: string; customer: string; code: string; description: string; unit: string; price: string; invoice: string; date: string; note: string };
export type Catalogue = { products: CatalogueProduct[]; prices: CataloguePrice[] };

export const ALL = "ALL";
export const isStandardCustomer = (name: string) => /^\s*TM\b/i.test(name);

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
export const sameDescription = (a: string, b: string) => squash(a).toUpperCase() === squash(b).toUpperCase();
/** Excel drops the leading zeros of a code such as 0003. */
export const sapCode = (raw: string) => { const c = raw.trim(); return /^\d{1,3}$/.test(c) ? c.padStart(4, "0") : c; };

const isPerKg = (description: string) => sellingUnitFromName(description) === "KG";

/**
 * The unit to sell in. SAP's printed unit, except that SAP prints EA for some items named "... Per Kg": their quantity
 * and price are per kilogram, so they stay KG (an order for "5 EA" of them would read as five apples).
 */
export function soldUnit(description: string, printed: string | null): string | null {
  const unit = printed?.trim().toUpperCase() || null;
  return unit === "EA" && isPerKg(description) ? "KG" : unit;
}

/** The unit to compare an order line with: a per-kg item printed EA is the same unit as an order in KG or EA. */
export function unitForComparison(description: string | null, printed: string, orderUnit: string | null): string {
  const order = (orderUnit ?? "").trim().toUpperCase();
  return printed.trim().toUpperCase() === "EA" && order === "KG" && isPerKg(description ?? "") ? order : printed;
}

/** What the customer pays for one: the printed price, or total / quantity when the line carries VAT or a discount. */
export function pricePaid(e: Pick<InvoiceEvidence, "unitPrice" | "vat" | "discount" | "gross" | "quantity">): string | null {
  const q = Number(e.quantity);
  if (!(q > 0)) return null;
  const adjusted = Number(e.vat ?? 0) !== 0 || Number(e.discount ?? 0) !== 0;
  const raw = adjusted ? (e.gross === null ? null : String(Number((Number(e.gross) / q).toFixed(4)))) : e.unitPrice;
  if (raw === null || Number(raw) <= 0) return null;
  const v = validateUnitPrice(raw);
  return v.ok ? normalizePrice(v.value) : null;
}

const newer = (a: { date: string; invoice: string }, b: { date: string; invoice: string }) =>
  a.date !== b.date ? a.date > b.date : a.invoice.replace(/\D/g, "").padStart(12, "0") > b.invoice.replace(/\D/g, "").padStart(12, "0");
const byCode = (a: { code: string; priceFor?: string }, b: { code: string; priceFor?: string }) =>
  (a.priceFor === b.priceFor ? 0 : a.priceFor === ALL ? -1 : b.priceFor === ALL ? 1 : (a.priceFor ?? "").localeCompare(b.priceFor ?? "")) || a.code.localeCompare(b.code);

/** Builds the catalogue from invoice lines, on top of an earlier one: the newest invoice wins for each entry. */
export function buildCatalogue(lines: readonly InvoiceEvidence[], base: Catalogue = { products: [], prices: [] }): Catalogue {
  const products = new Map(base.products.map((p) => [p.code, p]));
  const prices = new Map(base.prices.map((p) => [`${p.priceFor}|${p.code}`, p]));
  const seenOn = new Map<string, { date: string; invoice: string }>();
  for (const p of base.prices) if (!seenOn.has(p.code) || newer(p, seenOn.get(p.code)!)) seenOn.set(p.code, p);
  for (const l of lines) {
    if (!l.code) continue;
    const description = squash(l.description);
    const known = products.get(l.code);
    const unit = soldUnit(description, l.unit) ?? "";
    const last = seenOn.get(l.code);
    if (!known || !last || newer(l, last)) {
      products.set(l.code, { code: l.code, description, barcode: known?.barcode ?? "", group: known?.group ?? "", unit: unit || (known?.unit ?? "") });
      seenOn.set(l.code, l);
    }
    // M80: a ZWG invoice proves the product, never a USD price.
    const price = l.currency === "USD" ? pricePaid(l) : null;
    if (price === null) continue;
    const priceFor = isStandardCustomer(l.customerName) ? ALL : l.customerCode;
    if (!priceFor) continue;
    const key = `${priceFor}|${l.code}`;
    const had = prices.get(key);
    if (had && !newer(l, had)) continue;
    const notes = [Number(l.vat ?? 0) !== 0 ? `VAT included; SAP prints ${l.unitPrice} before VAT` : "", had && !pricesEqual(had.price, price) ? `was ${had.price} on ${had.date}` : ""].filter(Boolean);
    prices.set(key, { priceFor, customer: priceFor === ALL ? "Everyone (TM price)" : squash(l.customerName), code: l.code, description, unit, price, invoice: l.invoice, date: l.date, note: notes.join("; ") });
  }
  // A customer who pays the price everyone pays needs no price of their own.
  const kept = [...prices.values()].filter((p) => p.priceFor === ALL || !pricesEqual(p.price, prices.get(`${ALL}|${p.code}`)?.price ?? null));
  return { products: [...products.values()].sort(byCode), prices: kept.map((p) => ({ ...p, unit: products.get(p.code)?.unit ?? p.unit })).sort(byCode) };
}

// ---------------------------------------------------------------------------------------------------------------
// The two CSV files

/** 2.3000 -> 2.30; 0.4375 stays. */
export const showPrice = (v: string) => { const n = normalizePrice(v); return n.replace(/(\.\d\d)00$/, "$1"); };

const PRODUCT_HEAD = ["CODE", "ITEM DESCRIPTION", "BARCODE", "ITEM GROUP", "UNIT"];
const PRICE_HEAD = ["PRICE FOR", "CUSTOMER", "CODE", "DESCRIPTION", "UNIT", "PRICE USD", "INVOICE", "INVOICE DATE", "NOTE"];

const plainCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** Same columns and layout as the product list /products/import takes. */
export const productsCsv = (rows: readonly CatalogueProduct[]) => [PRODUCT_HEAD, ...rows.map((p) => [p.code, p.description, p.barcode, p.group, p.unit])].map((r) => `${r.map(plainCell).join(",")}\r\n`).join("");
export const pricesCsv = (rows: readonly CataloguePrice[]) => `${toCsv(PRICE_HEAD, rows.map((p) => [p.priceFor, p.customer, p.code, p.description, p.unit, showPrice(p.price), p.invoice, p.date, p.note]))}\r\n`;

function read(text: string, head: readonly string[], name: string) {
  const records = parseCsvRecords(stripBom(text)).filter((r) => r.some((c) => c.trim() !== ""));
  const at = new Map((records[0] ?? []).map((h, i) => [h.trim().toUpperCase(), i]));
  const missing = head.filter((h) => !at.has(h));
  if (missing.length) throw new Error(`${name}: missing column(s) ${missing.join(", ")}.`);
  return records.slice(1).map((r, i) => ({ row: i + 2, get: (h: string) => (r[at.get(h)!] ?? "").trim() }));
}

export function parseCatalogue(productsText: string, pricesText: string): Catalogue {
  const errors: string[] = [];
  const seen = new Set<string>();
  const products = read(productsText, PRODUCT_HEAD, "products file").map(({ row, get }) => {
    const p = { code: sapCode(get("CODE")), description: squash(get("ITEM DESCRIPTION")), barcode: get("BARCODE"), group: get("ITEM GROUP"), unit: get("UNIT").toUpperCase() };
    if (!p.code || !p.description) errors.push(`products row ${row}: needs a code and a description`);
    if (p.unit && !/^[A-Z]{1,8}$/.test(p.unit)) errors.push(`products row ${row}: "${p.unit}" is not a unit`);
    if (/^\d(\.\d+)?E\+?\d+$/i.test(p.barcode)) errors.push(`products row ${row}: Excel changed the barcode to ${p.barcode}; format that column as text`);
    if (seen.has(p.code)) errors.push(`products row ${row}: code ${p.code} appears twice`);
    seen.add(p.code);
    return p;
  });
  const seenPrice = new Set<string>();
  const prices = read(pricesText, PRICE_HEAD, "prices file").map(({ row, get }) => {
    const v = validateUnitPrice(get("PRICE USD"));
    const p = { priceFor: get("PRICE FOR"), customer: get("CUSTOMER"), code: sapCode(get("CODE")), description: squash(get("DESCRIPTION")), unit: get("UNIT").toUpperCase(), price: v.ok ? normalizePrice(v.value) : "", invoice: get("INVOICE"), date: get("INVOICE DATE"), note: get("NOTE") };
    if (!v.ok || Number(v.value) <= 0) errors.push(`prices row ${row}: "${get("PRICE USD")}" is not a price`);
    if (!p.priceFor) errors.push(`prices row ${row}: PRICE FOR is empty (ALL or a SAP customer code)`);
    if (!seen.has(p.code)) errors.push(`prices row ${row}: code ${p.code} is not in the products file`);
    const key = `${p.priceFor}|${p.code}`;
    if (seenPrice.has(key)) errors.push(`prices row ${row}: ${p.code} for ${p.priceFor} appears twice`);
    seenPrice.add(key);
    return p;
  });
  if (errors.length) throw new Error(`Nothing was changed. Fix these rows:\n  ${errors.slice(0, 30).join("\n  ")}`);
  return { products, prices };
}

// ---------------------------------------------------------------------------------------------------------------
// Order lines

export type FixLine = { id: string; lineNumber: number; wording: string; code: string | null; quantity: string; unit: string; price: string | null; customerPrice: string | null; /** What the PO wording says about the product (M65). */ match?: LineMatch; /** The code is on the line but the product itself is not linked. */ unlinked?: boolean; /** Staff agreed this price with the customer (M66): it stays. */ agreed?: boolean };
export type FixInvoiceLine = { id: string; invoice: string; orderLineId: string | null; settled: boolean; code: string; description: string; quantity: string; unit: string | null; price: string | null };
export type FixOrder = {
  /** Compared, dispatched or delivered: the product on a line is no longer changed. */
  locked: boolean;
  /** Dispatched without an invoice on file: nothing proves another value, so nothing changes. */
  dispatched: boolean;
  customerCode: string | null;
  customerName: string;
  lines: FixLine[];
  invoiceLines: FixInvoiceLine[];
};
export type LineFix = { lineId: string; lineNumber: number; wording: string; code: string; relinkFrom: string | null; unit: string | null; price: string | null; oldUnit: string; oldPrice: string | null; proof: string; invoiceLineId: string | null };
/** kept: lines of a customer with their own prices, where the order's price differs from the shared list and stays. */
export type OrderFix = { fixes: LineFix[]; kept: number; ask: { lineNumber: number; wording: string; why: string }[] };

const NOISE = new Set(["PUNNET", "PACK", "PACKET", "POCKET", "LOOSE", "LOCAL", "FRESH", "GENERIC", "LARGE", "SMALL", "MEDIUM", "BABY", "GREEN", "YELLOW", "WHITE", "BLACK", "BROWN", "WASHED", "MIXED", "ECONO", "EACH", "SATCHET", "SACHET", "HEAD", "HEADS", "BUNCH", "TRAY", "IMPORTED", "SWEET", "BUTTON", "ENGLISH"]);
const stems = (s: string) => new Set(s.toUpperCase().split(/[^A-Z]+/).filter((w) => w.length >= 4 && !NOISE.has(w)).map((w) => w.replace(/IES$/, "Y").replace(/(OES|ES|S)$/, "").slice(0, 6)));
function couldBeSame(wording: string, description: string): boolean {
  const a = stems(wording);
  if (![...stems(description)].some((w) => a.has(w))) return false;
  const [x, y] = [parsePackSize(wording), parsePackSize(description)];
  return !x || !y || packSizesEqual(x, y);
}

const eq = (a: string, b: string) => Number(a) === Number(b);

/** The product list and this customer's price for every other product, as SalesFlow holds them now (M65). */
export type SystemCatalogue = { product: (code: string) => { description: string; unit: string } | undefined; price: (code: string) => { price: string; own: boolean } | undefined };

/**
 * What to correct on one order. An invoice line of this order is proof. Without one, only the unit's name and the
 * customer's SAP price are brought into line, and a price that is far off is listed: it usually means the line points
 * at the wrong product. The customer's own wording and quantity never change.
 */
export function planOrderFix(order: FixOrder, cat: { products: ReadonlyMap<string, CatalogueProduct>; prices: ReadonlyMap<string, CataloguePrice> }, system?: SystemCatalogue): OrderFix {
  const out: OrderFix = { fixes: [], kept: 0, ask: [] };
  const proofBy = new Map<string, FixInvoiceLine[]>();
  for (const i of order.invoiceLines) if (i.orderLineId) proofBy.set(i.orderLineId, [...(proofBy.get(i.orderLineId) ?? []), i]);

  // Pair what is left on both sides: same quantity and price, a name in common, and only one possibility each way.
  const openInvoice = order.invoiceLines.filter((i) => !i.orderLineId && !i.settled);
  const openLines = order.lines.filter((l) => !proofBy.has(l.id));
  const fits = (l: FixLine, i: FixInvoiceLine) => {
    const asked = l.customerPrice ?? l.price;
    return eq(l.quantity, i.quantity) && asked !== null && i.price !== null && eq(asked, i.price) && couldBeSame(l.wording, i.description);
  };
  const paired = new Map<string, FixInvoiceLine>();
  if (!order.locked) for (const l of openLines) {
    const options = openInvoice.filter((i) => fits(l, i));
    if (options.length === 1 && openLines.filter((o) => fits(o, options[0]!)).length === 1) paired.set(l.id, options[0]!);
  }

  for (const l of order.lines) {
    const pair = paired.get(l.id) ?? null;
    const proof = pair ? [pair] : (proofBy.get(l.id) ?? []);
    const ask = (why: string) => void out.ask.push({ lineNumber: l.lineNumber, wording: l.wording, why });
    if (proof.length === 0 && order.invoiceLines.length > 0) {
      const near = order.locked ? [] : openInvoice.filter((i) => ![...paired.values()].includes(i) && couldBeSame(l.wording, i.description));
      if (near.length || order.locked) {
        if (near.length) ask(`not matched to the invoice; it may be ${near.slice(0, 3).map((i) => `${i.code} ${i.description} (${Number(i.quantity)} at ${i.price ?? "?"})`).join(" or ")}: choose the product on the order`);
        continue;
      }
    }
    if (proof.length === 0 && order.dispatched) continue;
    const use = proof.length === 0 && !order.locked && l.match?.kind === "USE" ? l.match : null;
    if (proof.length === 0 && !order.locked && l.match?.kind === "ASK") { ask(l.match.why); continue; }
    const code = pair?.code ?? use?.code ?? l.code;
    if (!code) { ask("no SAP product on this line: choose it on the order"); continue; }
    const relink = pair !== null || code !== l.code || l.unlinked === true;
    if (use && order.lines.some((x) => x.id !== l.id && (x.code === code || (x.match?.kind === "USE" && x.match.code === code)))) { ask(`it looks like ${code}, which is already on another line of this order: merge them or choose the product`); continue; }
    const product = cat.products.get(code) ?? system?.product(code);

    // Unit
    const first = proof[0];
    const target = (first ? soldUnit(first.description, first.unit) : null) ?? (product?.unit || null);
    const oldUnit = l.unit.trim().toUpperCase();
    const invoicedInFull = proof.length === 1 && eq(first!.quantity, l.quantity);
    let unit: string | null = null;
    if (target && target !== oldUnit) {
      const sapPrice = cat.prices.get(`${ALL}|${code}`)?.price ?? system?.price(code)?.price ?? null;
      if (costUnitMatches(oldUnit, target) || invoicedInFull || (proof.length === 0 && quantityIsInUnit(l.wording, target, l.price, sapPrice))) unit = target;
      else { ask(`ordered in ${oldUnit || "no unit"}, SAP sells ${code} in ${target}: check the quantity ${Number(l.quantity)}`); continue; }
    }

    // Price
    const paid = [...new Set(proof.map((i) => i.price))];
    let wanted: string | null = null;
    let from = "";
    if (proof.length > 0) {
      if (paid.length > 1) { ask(`invoiced at more than one price (${paid.join(", ")})`); continue; }
      wanted = paid[0] ?? null;
      from = `invoice ${first!.invoice}`;
    } else {
      const own = order.customerCode ? cat.prices.get(`${order.customerCode}|${code}`) : undefined;
      const standard = isStandardCustomer(order.customerName);
      const invoiced = own ?? (standard ? cat.prices.get(`${ALL}|${code}`) : undefined);
      const list = invoiced ? undefined : system?.price(code);
      const hasPrice = l.price !== null && Number(l.price) > 0;
      // The shared list holds the TM price. Another customer's order keeps its own price; the list only fills a gap.
      if (list && !list.own && !standard && hasPrice && !eq(list.price, l.price!)) out.kept++;
      const p = invoiced ?? (list && (list.own || standard || !hasPrice) ? { price: list.price, description: product?.description ?? "" } : undefined);
      wanted = p?.price ?? null;
      from = use ? use.why : invoiced ? `SAP price, invoice ${invoiced.invoice}` : p ? "price list" : "SAP unit";
      if (p && !l.agreed && l.price !== null && Number(l.price) > 0) {
        const ratio = Number(p.price) / Number(l.price);
        if (ratio > 1.5 || ratio < 1 / 1.5) { ask(`order price ${Number(l.price)}, SAP price of ${code} ${p.description} is ${p.price}: is it the right product?`); continue; }
      }
    }
    const price = wanted !== null && !(l.agreed && proof.length === 0) && (l.price === null || !eq(wanted, l.price)) ? wanted : null;
    if (!relink && unit === null && price === null) continue;
    out.fixes.push({ lineId: l.id, lineNumber: l.lineNumber, wording: l.wording, code, relinkFrom: relink ? (l.code ?? "none") : null, unit, price, oldUnit, oldPrice: l.price, proof: from, invoiceLineId: pair?.id ?? null });
  }
  return out;
}
