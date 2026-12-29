import { describe, expect, it } from "vitest";
import { contradicts, editDistance, indexForOrders, matchOrderLine, NO_EVIDENCE, sameItem, wordingKey, type Evidence } from "@/lib/matching/order-match";

/** Rows of the SAP catalogue as they are: code, name, unit, group. Twins and near neighbours are kept on purpose. */
const ROWS: [string, string, string, string][] = [
  ["0718", "Plums Kg", "KG", "Fruits"],
  ["0009", "Plums Per Kg", "KG", "Fruits"],
  ["0714", "Plums 500G Pnt", "PNT", "Fruits"],
  ["0715", "Plums 750G Pnt", "PNT", "Fruits"],
  ["0720", "Plums Tray 500G X 10", "TRAY", "Fruits"],
  ["0717", "Plums Combo 500G X 2", "KG", "Fruits"],
  ["0007", "Apple Top Red Per Kg", "KG", "Fruits"],
  ["0667", "Apples Top Red Lse - Kg", "KG", "Fruits"],
  ["0004", "Apple Top Red Loose Per Kg", "KG", "Fruits"],
  ["0661", "Apples Top Red 500G", "EA", "Fruits"],
  ["0663", "Apples Top Red 6's", "EA", "Fruits"],
  ["0660", "Apples Top Red 1Kg Pkt", "PKT", "Fruits"],
  ["0668", "Apples Top Red Mk4 18Kg Box", "BOX", "Fruits"],
  ["0624", "Apples Fuji Kg", "KG", "Fruits"],
  ["0003", "Apple Fuji Per Kg", "KG", "Fruits"],
  ["0618", "Apples Fuji 1.5Kg", "KG", "Fruits"],
  ["0005", "Apple Royal Gala  Per Kg", "KG", "Fruits"],
  ["0650", "Apples R/Gala 1.5Kg", "KG", "Fruits"],
  ["0006", "Apple G.Smith Per Kg", "KG", "Fruits"],
  ["0643", "Apples G/Smith Per Kg", "KG", "Fruits"],
  ["0638", "Apples G/Smith 1.5Kg Pkt", "PKT", "Fruits"],
  ["0635", "Apples G/Del Lse - Kg", "KG", "Fruits"],
  ["0628", "Apples G/Del 1.5 Kg", "KG", "Fruits"],
  ["0002", "Apple C. Pink Per Kg", "KG", "Fruits"],
  ["0602", "Apples C/Pink Econo (1.5Kg Pack)", "PKT", "Fruits"],
  ["3495", "Apples 6s", "EA", "Fruits"],
  ["0616", "Apples Each", "EA", "Fruits"],
  ["0632", "Apples G/Del 8 X 1.5 Kg Econo", "BOX", "Fruits"],
  ["0020", "Gemsquash Per Kg", "KG", "Veg"],
  ["0325", "Baby Gemsquash Per Kg", "KG", "Veg"],
  ["0336", "Gemsquash 1Kg", "KG", "Veg"],
  ["0148", "Broccoli  Per  Kg", "KG", "Veg"],
  ["0058", "Broccoli Per Kg", "KG", "Veg"],
  ["0150", "Broccoli Pnt 300G", "PNT", "Veg"],
  ["0149", "Broccoli & Cauliflower Pnt", "PNT", "Veg"],
  ["0154", "Cauliflower Pnt 300G", "PNT", "Veg"],
  ["0527", "Naartjies Kg", "KG", "Fruits"],
  ["0014", "Naartjies Per Kg", "KG", "Fruits"],
  ["4061", "Naartjes 6's Pnt", "PNT", "Citrus"],
  ["0532", "Naartjes - Each", "EA", "Fruits"],
  ["0406", "Onion 1Kg Net", "NET", "Veg"],
  ["0412", "Onions 1Kg Punnet", "PNT", "Veg"],
  ["0414", "Onions 2Kg Net", "NET", "Veg"],
  ["0419", "Onions Kg", "KG", "Veg"],
  ["0418", "Onions Bunch", "BUNCH", "Veg"],
  ["0131", "Spring Onion Bunch", "BUNCH", "Veg"],
  ["0086", "Potatoes 1Kg Pnt", "PNT", "Veg"],
  ["0095", "Potatoes Large 10Kg Poc", "POC", "Veg"],
  ["0099", "Potatoes Small 10Kg", "KG", "Veg"],
  ["0193", "Lettuce Pnt", "PNT", "Veg"],
  ["0192", "Lettuce Head", "KG", "Veg"],
  ["0188", "Fancy Lettuce Per Head", "KG", "Veg"],
  ["0344", "Baby Corn 100G", "EA", "Veg"],
  ["0345", "Baby Corn 200G", "EA", "Veg"],
  ["0346", "Baby Corn 250G", "EA", "Veg"],
  ["0347", "Baby Corn 500G", "EA", "Veg"],
  ["0228", "Baby Marrow 250G Punnet", "PNT", "Veg"],
  ["0028", "Baby Marrow Per Kg", "KG", "Veg"],
  ["0571", "Watermelon  Per Kg", "KG", "Fruits"],
  ["0572", "Watermelons -Each", "EA", "Fruits"],
  ["0123", "Tomatoes -1Kg Pnt", "PNT", "Veg"],
  ["0122", "Tomatoes 1Kg", "KG", "Veg"],
  ["0125", "Tomatoes 500G", "EA", "Veg"],
  ["0241", "Fine Beans Lse-Kg", "KG", "Veg"],
  ["0029", "Fine Beans Per Kg", "KG", "Veg"],
  ["0432", "Sugar Beans Perkg", "KG", "Veg"],
  ["0239", "Fine Beans 250G Pnt", "PNT", "Veg"],
  ["0484", "Avocado Pears Local - Kg", "KG", "Fruits"],
  ["0051", "Avocado Pears Import Per Kg", "KG", "Fruits"],
  ["0483", "Avocado Pears - Each", "EA", "Fruits"],
  ["0353", "Corriander", "KG", "Veg"],
  ["1020", "Everyday Mixed Veg 400G", "EA", "Tinned Foods"],
  ["0066", "Mixed Veg  Per Kg", "KG", "Veg"],
  ["0398", "Mixed Veg Pnt 250G", "PNT", "Veg"],
  ["0274", "Chillies Green Per Kg", "KG", "Veg"],
  ["0273", "Chillies Green Kg", "KG", "Veg"],
  ["0287", "Pepper Green 300G Pnt", "PNT", "Veg"],
  ["0061", "Green Pepper Per Kg", "KG", "Veg"],
  ["0288", "Pepper Green Kg", "KG", "Veg"],
  ["0286", "Pepper Green  M/Dwn Kg", "KG", "Veg"],
  ["0144", "Leeks Bunch Large", "BUNCH", "Veg"],
  ["0145", "Leeks Bunch Small", "BUNCH", "Veg"],
  ["0500", "Oranges 2Kg Net", "NET", "Fruits"],
  ["0501", "Oranges 2Kg Pkts", "PKT", "Fruits"],
  ["0499", "Oranges 2Kg Box", "BOX", "Fruits"],
  ["0389", "Sweet Corn-2S", "EA", "Veg"],
  ["0386", "Sweet Corn 4S Pnt", "PNT", "Veg"],
  ["0385", "Sweet Corn - Each", "EA", "Veg"],
  ["0266", "Mushroom - Oyester 200G", "EA", "Veg"],
  ["0207", "Carrots Local Lse - Kg", "KG", "Veg"],
  ["0206", "Carrots Local - 1Kg Pac", "PKT", "Veg"],
  ["1917", "Carrots 1Kg Punnets", "PNT", "Veg"],
  ["0200", "Carrots  Local Pnt 500G", "PNT", "Veg"],
  ["0213", "Peeled Carrots 500G Pnt", "PNT", "Veg"],
  ["4127", "Blueberries per kg", "KG", "Fruits"],
  ["0727", "Blueberries 125G Pnt", "PNT", "Fruits"],
  ["0927", "Liqui-Fruit Red Grape 300Ml", "EA", "Cordials & Drinks"],
  ["9043", "Coffee Beans per kg", "KG", "Deli"],
];
const index = indexForOrders(ROWS.map(([code, name, unit, category]) => ({ id: `p${code}`, code, name, unit, category })));
const evidence = (o: { customer?: string[]; anyone?: string[]; price?: Record<string, string> }): Evidence => ({ customer: (c) => (o.customer?.includes(c) ? 3 : 0), anyone: (c) => (o.anyone?.includes(c) ? 5 : 0), price: (id) => o.price?.[id.slice(1)] ?? null });
const code = (text: string, ev: Evidence = NO_EVIDENCE, more: { unit?: string; price?: string } = {}) => matchOrderLine(index, { text, ...more }, ev).product?.code ?? null;
const listed = (text: string) => matchOrderLine(index, { text }).suggestions.map((s) => s.product.code);

describe("the same product in other words", () => {
  it.each([
    ["PLUMS 500G PNT", "0714"], ["PLUMS 500G", "0714"], ["500g plums punnet", "0714"], ["Plum 500 grams pnt", "0714"],
    ["APPLES T/R P/KG", "0007"], ["Apples T/r per kg", "0007"], ["TOP RED APPLES PER KILO", "0007"], ["Apples TR /kg", "0007"],
    ["APPLES G/D P/KG", "0635"], ["APPLES G/S 1.5KG", "0638"], ["Granny Smith apples 1.5kg", "0638"], ["APPLES CRISP PINK P/KG", "0002"], ["APPLE FUJI 1.5KG", "0618"], ["APPLE R/G 1.5KG PACK", "0650"],
    ["GEM SQUASH /KG", "0020"], ["CAULIFLOWER & BROCCOLI PNT 300G", "0149"], ["BROCOLI 300G PUNNET", "0150"], ["NAARTJIES 6S", "4061"], ["ONION GREEN BUNCH", "0131"],
    ["COURGETTES 250G", "0228"], ["WATER MELON P/KG", "0571"], ["TOMATOES PNT 1KG", "0123"], ["MUSHROOM OYSTER PNT 200G", "0266"], ["Dhania per kg", "0353"], ["BEANS FINE 250G-PTN", "0239"], ["Red chillies", null], ["GREEN PEPERS 300G", "0287"], ["Naatjies per kg", "0014"], ["TOMATOS 1KG PNT", "0123"],
  ])("%s", (text, want) => expect(code(text)).toBe(want));
});

describe("SAP twins: one item under several codes", () => {
  it("takes the code this customer is invoiced on, then the one SAP invoices", () => {
    expect(["0009", "0718"]).toContain(code("PLUMS /KG"));
    expect(code("PLUMS /KG", evidence({ anyone: ["0718"] }))).toBe("0718");
    expect(code("PLUMS /KG", evidence({ anyone: ["0718"], customer: ["0009"] }))).toBe("0009");
    expect(sameItem(index, "p0009", "p0718")).toBe(true);
    expect(sameItem(index, "p0714", "p0715")).toBe(false);
  });
});

describe("never a wrong size, variety or way of selling", () => {
  it.each([["PLUMS 250G PNT", "0714"], ["BLUE BERRIES 500g", "0727"], ["APPLES T/R 18KG", "0668"], ["APPLES TOP RED 1.5KG", "0660"], ["APPLES PINEAPPLE FLAVOUR 6S", "3495"]])("%s is asked, and %s is offered", (text, near) => {
    expect(code(text)).toBeNull();
    expect(listed(text)).toContain(near);
  });
  it("asks when the order leaves the choice open", () => {
    for (const text of ["BABY CORN PNT", "LETTUCE", "BEANS P/KG", "LEEKS BUNCH", "POTATOES 10KG UNWASHED POCKET", "APPLES 6S GREEN"]) expect(code(text), text).toBeNull();
    expect(listed("BABY CORN PNT").slice(0, 4).sort()).toEqual(["0344", "0345", "0346", "0347"]);
    // Local and imported are two products.
    expect(code("AVOCADO PER KG")).toBeNull();
  });
  it("lets the invoices or the price on the order settle an open choice, never a contradiction", () => {
    expect(code("BABY CORN PNT", evidence({ customer: ["0344"] }))).toBe("0344");
    expect(code("BABY CORN PNT", evidence({ price: { "0344": "1.10", "0345": "1.90" } }), { price: "1.90" })).toBe("0345");
    expect(code("PLUMS 250G PNT", evidence({ customer: ["0714"], price: { "0714": "2.00" } }), { price: "2.00" })).toBeNull();
  });
  it("reads the unit column when the words say nothing", () => {
    expect(code("Plums", NO_EVIDENCE, { unit: "KG" })).toMatch(/^(0009|0718)$/);
    expect(code("Plums")).toBeNull();
  });
  it("says how a suggestion differs", () => {
    expect(matchOrderLine(index, { text: "PLUMS 250G PNT" }).suggestions.find((s) => s.product.code === "0714")?.why).toBe("500 g, not 250 g");
  });
});

describe("what learning remembers", () => {
  const key = (text: string) => wordingKey(index, { text });
  it("one key for the same item in other words, another for another item", () => {
    expect(key("PLUMS /KG")).toBe(key("Plums per kg"));
    expect(key("APPLES T/R P/KG")).toBe(key("top red apple per kilo"));
    expect(key("PLUMS 500G")).not.toBe(key("PLUMS 750G"));
    expect(key("5")).toBeNull();
  });
  it("a remembered product against the words is seen as such; other words alone are not a contradiction", () => {
    expect(contradicts(index, { text: "PLUMS 750G PNT" }, "p0714")).toBe("500 g, not 750 g");
    expect(contradicts(index, { text: "ORGANIC VEGGIES PNT" }, "p0398")).toBeNull();
    expect(contradicts(index, { text: "PLUMS" }, "gone")).toContain("no longer active");
  });
});

it("every catalogue name finds its own item, however it is written", () => {
  const ways: ((s: string) => string)[] = [(s) => s, (s) => s.toUpperCase(), (s) => s.replace(/per\s+kg/i, "/KG"), (s) => s.replace(/\bpnt\b/i, "punnet"), (s) => s.replace(/\s+/g, "  ")];
  for (const [c, name] of ROWS) for (const way of ways) {
    const got = matchOrderLine(index, { text: way(name) }, NO_EVIDENCE).product;
    expect(got && sameItem(index, got.id, `p${c}`), `${way(name)} -> ${got?.name}`).toBe(true);
  }
});

it("counts edits, a swap as one", () => {
  expect(editDistance("BROCCOLI", "BROCOLI")).toBe(1);
  expect(editDistance("PLUMS", "PLUSM")).toBe(1);
  expect(editDistance("PLUM", "CARROT")).toBeGreaterThan(2);
});
