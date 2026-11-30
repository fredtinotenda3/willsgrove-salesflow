import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

describe("catalogue search", async () => {
  const { searchStem, searchTokens, buildProductSearchWhere, productSearchScore } = await import("@/lib/product-queries");

  it("stems singular and plural to the same root", () => {
    expect(searchStem("strawberry")).toBe("strawberr");
    expect(searchStem("strawberries")).toBe("strawberr");
    expect(searchStem("lemons")).toBe("lemon");
    expect(searchStem("tomatoes")).toBe("tomato");
    expect(searchStem("grass")).toBe("grass");
  });

  it("requires every word, in any order", () => {
    expect(searchTokens("  Red   apple ")).toEqual(["red", "apple"]);
    const where = buildProductSearchWhere("red apple") as { AND: unknown[] };
    expect(where.AND).toHaveLength(2);
    expect(buildProductSearchWhere("   ")).toBeNull();
  });

  it("ranks the fresh item and an exact code first", () => {
    const score = (name: string, code = "9999") => productSearchScore("lemon", { itemName: name, sapItemCode: code, status: "ACTIVE" });
    expect(score("Lemons 1Kg")).toBeGreaterThan(score("Lemon Loaf"));
    expect(score("Lemon per kg")).toBeGreaterThan(score("Switch Dry Lemon Flav Drink 275Ml"));
    expect(productSearchScore("0618", { itemName: "Apples Fuji 1.5Kg", sapItemCode: "0618" })).toBeGreaterThan(
      productSearchScore("0618", { itemName: "Switch Original Drink", sapItemCode: "10618" })
    );
    expect(productSearchScore("lemon", { itemName: "Lemons 1Kg", sapItemCode: "1", status: "INACTIVE" })).toBeLessThan(score("Lemon Loaf"));
  });
});
