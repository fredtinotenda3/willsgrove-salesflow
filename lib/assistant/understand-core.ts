import { normalizeMatchText } from "@/lib/matching/normalize";
import { parseFreeText } from "@/lib/po-parse/text-parser";

/**
 * Milestone 70 -- what a customer's message asks for (pure).
 *
 * The result only ever says WHAT is asked: one intent, the numbers the customer wrote, and the products they named.
 * The answer is then written from the records by lib/assistant/answer.ts. Neither these rules nor the AI model can
 * put a price, a date or a promise into a reply.
 */
export const INTENTS = ["ORDER_STATUS", "INVOICE", "CLAIM", "PRICE", "QUOTE", "AVAILABILITY", "HOW_TO_ORDER", "PERSON", "THANKS", "OTHER"] as const;
export type Intent = (typeof INTENTS)[number];
export type AskedItem = { description: string; quantity: string | null; unit: string | null; raw: string };
export type Understanding = { intent: Intent; references: string[]; items: AskedItem[]; by: "RULES" | "AI" };

export const MAX_ITEMS = 60;

/** Our order numbers, SAP invoice numbers, and what follows "PO", "order" or "invoice". */
export function findReferences(text: string): string[] {
  const out = [
    ...(text.match(/\b(?:ORD|QUO?|CLM)-[A-Z0-9-]{4,40}\b/gi) ?? []),
    ...(text.match(/\bHRE\s?\d{4,10}\b/gi) ?? []).map((v) => v.replace(/\s/g, "")),
    // "order 20 kg" and "order 50 crates" name a quantity, not an order.
    ...[...text.matchAll(/\b(p\.?\s?o\.?|purchase order|order|invoice|inv|ref(?:erence)?)\s*(?:no\.?|number|num|#|:)?\s*#?\s*([A-Z0-9][A-Z0-9/_-]*\d[A-Z0-9/_-]*)(?!\s*(?:kgs?|kilos?|g|x|boxes|box|pkts?|packets?|punnets?|trays?|bunch(?:es)?|bags?|crates?|nets?|each|pockets?)\b)/gi)].filter((m) => !(/^order$/i.test(m[1]!) && /^\d{1,3}[A-Z]{0,3}$/i.test(m[2]!))).map((m) => m[2]!),
  ];
  return [...new Set(out.map((v) => v.toUpperCase()))].slice(0, 5);
}

const RULES: [Intent, RegExp][] = [
  ["PERSON", /\b(speak|talk|chat)\s+(?:to|with)\s+(?:a |an |the |some)?\s?(person|human|someone|somebody|manager|agent|sales)|\bcall me\b|\breal person\b|\bcomplain/i],
  ["CLAIM", /\b(claims?|credit notes?|refund|rotten|damaged|spoil(?:ed|t)|expired|short[- ]?deliver\w*|wrong (?:product|item|price)|overcharged)\b/i],
  ["QUOTE", /\b(quotations?|quotes?|rfq|pro[- ]?forma)\b/i],
  ["HOW_TO_ORDER", /\bhow (?:do|can|to)\b.{0,30}\b(order|buy)\b/i],
  ["INVOICE", /\binvoices?\b|\bstatement\b/i],
  ["ORDER_STATUS", /\b(where|when|status|track(?:ing)?|eta|arriv\w*|deliver(?:y|ed|ing)?|dispatch\w*|on (?:its|the) way|update on|progress|late|delay(?:ed)?)\b/i],
  ["PRICE", /\b(prices?|pricing|cost(?:s|ing)?|how much|rates?)\b/i],
  ["AVAILABILITY", /\b(available|availability|in stock|do you have|have you got|got any|out of stock)\b/i],
  ["THANKS", /^\W*(thanks?|thank you|ok(?:ay)?|great|noted|good (?:morning|afternoon|evening|day)|hi|hello|hey)\b[\s\w!.,]{0,25}$/i],
];

const LEAD = /^.*?\b(?:quotations?|quotes?|rfq|pro[- ]?forma|prices?|pricing|cost(?:s|ing)?|how much|rates?|available|in stock|do you have|have you got|got any)\b(?:\s+(?:me|us|please|kindly|is|are|does|do|you|have|any|the|a|an|for|of|on|your|list|following|these|today|now|with))*\s*[:,-]?\s*/i;
const TAIL = /\s*(?:\b(?:please|pls|thanks?|thank you|today|tomorrow|now|cost|costing|per)\b|[?.!,;:]|\s)+$/i;

/** The products named after "quote me for", "how much is" and the like; each on its own line or separated by commas or "and". */
export function findItems(text: string): AskedItem[] {
  const body = text.replace(/\r/g, "").split("\n").map((l, i, all) => (LEAD.test(l) ? l.replace(LEAD, "") : i === 0 && all.length > 1 ? "" : l).replace(TAIL, "")).filter((l) => l.trim()).join("\n");
  if (!body.trim()) return [];
  const split = body.replace(/\s+(?:and|&|plus)\s+(?=\d)/gi, "\n").replace(/,\s*(?=\d)/g, "\n");
  const parsed = parseFreeText(split);
  const items: AskedItem[] = parsed.lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, raw: l.rawText }));
  // Names without a quantity ("how much are tomatoes and okra"): short word groups only, never a sentence.
  for (const s of parsed.skipped.flatMap((x) => x.split(/,|\band\b|&/i))) {
    const name = s.replace(TAIL, "").trim();
    if (name.length >= 3 && name.split(/\s+/).length <= 5) items.push({ description: name, quantity: null, unit: null, raw: name });
  }
  return items.slice(0, MAX_ITEMS);
}

export function understandByRules(text: string): Understanding {
  const clean = text.slice(0, 4000);
  const references = findReferences(clean);
  let intent = RULES.find(([, r]) => r.test(clean))?.[0] ?? (references.length > 0 ? "ORDER_STATUS" : "OTHER");
  const asksProducts = intent === "QUOTE" || intent === "PRICE" || intent === "AVAILABILITY";
  const items = asksProducts ? findItems(clean) : [];
  // "price of my order PO 123" is about the order, not about a product.
  if (intent === "PRICE" && references.length > 0 && items.every((i) => /\b(?:order|invoice|po)\b/i.test(i.description))) intent = "ORDER_STATUS";
  return { intent, references, items: asksProducts ? items : [], by: "RULES" };
}

/**
 * Keeps only what the customer really wrote: a number, quantity or product the model returned that is not in the
 * message is dropped. A message that tries to instruct the model can therefore change nothing but the intent.
 */
export function groundUnderstanding(text: string, raw: { intent: Intent; references: string[]; items: { description: string; quantity: string | null; unit: string | null }[] }): Understanding {
  const flat = text.toUpperCase().replace(/\s+/g, "");
  const words = new Set(normalizeMatchText(text).split(" "));
  const numbers = new Set((text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => Number(n.replace(/,/g, ""))));
  return {
    intent: raw.intent,
    references: [...new Set(raw.references.map((r) => r.trim().toUpperCase()).filter((r) => r.length >= 2 && flat.includes(r.replace(/\s+/g, ""))))].slice(0, 5),
    items: raw.items
      .filter((i) => { const w = normalizeMatchText(i.description).split(" ").filter(Boolean); return w.length > 0 && w.every((x) => words.has(x)); })
      .slice(0, MAX_ITEMS)
      .map((i) => { const ok = i.quantity !== null && /^\d{1,9}(\.\d{1,4})?$/.test(i.quantity) && Number(i.quantity) > 0 && numbers.has(Number(i.quantity)); return { description: i.description.trim(), quantity: ok ? i.quantity : null, unit: i.unit?.trim() || null, raw: i.description.trim() }; }),
    by: "AI",
  };
}

/** The words of a product name without their plural ending, so "tomatoes" finds "Tomato Per Kg". */
export function productStems(description: string): string[] {
  return [...new Set(normalizeMatchText(description).split(" ").filter((w) => w.length >= 2 && !/^(?:per|the|of|a|an|and)$/.test(w)).map((w) => (w.length <= 3 ? w : w.replace(/ies$/, "").replace(/oes$/, "o").replace(/((?:ch|sh|x))es$/, "$1").replace(/([^s])s$/, "$1"))))];
}
