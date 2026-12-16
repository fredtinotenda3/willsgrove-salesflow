/**
 * Read-only: which price lists exist, how many prices and customers each has, and which list the customers
 * whose name contains a word (default "TM") use. Changes nothing.
 *   npx tsx --conditions=react-server scripts/show-price-lists.ts
 *   npx tsx --conditions=react-server scripts/show-price-lists.ts --name "TM" --name "Pnp"
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main() {
  const names: string[] = [];
  process.argv.forEach((a, i) => { if (a === "--name" && process.argv[i + 1]) names.push(process.argv[i + 1]); });
  if (names.length === 0) names.push("TM");
  const lists = await prisma.priceList.findMany({ where: { isDemo: false }, orderBy: { code: "asc" }, select: { code: true, name: true, status: true, currencyCode: true, _count: { select: { entries: true, customers: true } } } });
  console.log("PRICE LISTS (code | name | status | prices | customers)");
  lists.forEach((l) => console.log(`  ${l.code} | ${l.name} | ${l.status} ${l.currencyCode} | ${l._count.entries} prices | ${l._count.customers} customers`));
  for (const n of names) {
    const rows = await prisma.customer.groupBy({ by: ["priceListId"], where: { isDemo: false, name: { contains: n, mode: "insensitive" } }, _count: { _all: true } });
    const byId = new Map((await prisma.priceList.findMany({ select: { id: true, code: true } })).map((l) => [l.id, l.code]));
    console.log(`\nCustomers with "${n}" in the name, by price list:`);
    rows.forEach((r) => console.log(`  ${r.priceListId ? (byId.get(r.priceListId) ?? "?") : "(no price list)"}: ${r._count._all}`));
  }
}

main()
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
