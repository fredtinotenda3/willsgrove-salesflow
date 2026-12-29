import { producePicture } from "@/lib/insights/produce";

/**
 * Milestone 74 -- the soft row colour that goes with a product, by its family (leafy green, orange root, red fruit...).
 * One hue per family at one lightness, so no row shouts and dark text stays readable on all of them. It only helps the
 * eye group products: the name is always written. Strong amber and red backgrounds stay reserved for warnings.
 */
export type ProductTint = { family: string; row: string; edge: string };

const TINTS = {
  green: { family: "Green vegetables", row: "#EDF8EE", edge: "#4CA866" },
  red: { family: "Red produce", row: "#FDEFF1", edge: "#D9667A" },
  orange: { family: "Orange produce", row: "#FFF2E6", edge: "#E8934A" },
  yellow: { family: "Yellow produce", row: "#FCF8DF", edge: "#CDAE2B" },
  purple: { family: "Purple produce", row: "#F6EFFB", edge: "#9A6CC4" },
  earth: { family: "Roots and earth tones", row: "#F7F1E8", edge: "#AD8A5B" },
  blue: { family: "Groceries and other goods", row: "#EDF4FB", edge: "#5E94C6" },
} as const satisfies Record<string, ProductTint>;

export type TintKey = keyof typeof TINTS;

const BY_PICTURE: Record<string, TintKey> = {
  ...Object.fromEntries(["butternut", "pumpkin", "orange", "carrot", "sweet-potato", "peach", "pawpaw", "melon"].map((k) => [k, "orange"])),
  ...Object.fromEntries(["beetroot", "grapes", "eggplant", "berries", "onion"].map((k) => [k, "purple"])),
  ...Object.fromEntries(["tomato", "apple", "strawberry", "chilli", "pepper", "cherries", "watermelon", "litchi", "meat"].map((k) => [k, "red"])),
  ...Object.fromEntries(["banana", "lemon", "pineapple", "corn", "mango", "honey", "butter", "cheese"].map((k) => [k, "yellow"])),
  ...Object.fromEntries(["potato", "ginger", "garlic", "mushroom", "nuts", "coconut", "bread", "beans", "coffee", "chocolate"].map((k) => [k, "earth"])),
  ...Object.fromEntries(["green-beans", "peas", "okra", "olive", "herb", "green-apple", "kiwi", "avocado", "broccoli", "greens", "cucumber", "pear", "salad", "pan"].map((k) => [k, "green"])),
};

export function productTintKey(product: string): TintKey {
  const picture = /\/([a-z-]+)\.webp$/.exec(producePicture(product))?.[1] ?? "";
  return BY_PICTURE[picture] ?? "blue";
}

export function productTint(product: string): ProductTint {
  return TINTS[productTintKey(product)];
}

/** Inline style for a table row: the soft fill, and a coloured edge on its first cell through --row-edge (globals.css). */
export function productRowStyle(product: string | null | undefined): Record<string, string> | undefined {
  if (!product?.trim()) return undefined;
  const t = productTint(product);
  return { backgroundColor: t.row, "--row-edge": t.edge };
}
