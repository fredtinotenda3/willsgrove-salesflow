/**
 * Milestone 61 -- put every order back on Orders to Compare. See lib/reset/recompare.ts for what goes.
 *
 *   npm run db:reset-for-recompare                                 (preview: changes nothing)
 *   npm run db:reset-for-recompare -- --apply --confirm <db-host>  (does it)
 *   ... --actor admin@example.com                                  (default: the first administrator)
 *
 * Milestone 65 -- put every order back to Received, the first step:
 *   npm run db:reset-to-received                                   (preview: changes nothing)
 *   npm run db:reset-to-received -- --apply --confirm <db-host>    (does it)
 *
 * Before deleting, every row to be removed is written to backups/recompare-<time>.json. That file holds
 * business data: keep it private. It is a record, not a one-click restore -- take a Neon branch first.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyRecompare, countsOf, readRecompare } from "@/lib/reset/recompare";
import { businessDate } from "@/lib/contribution/line-unit-cost";

const DIESEL_USD = "2.01";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const { prisma } = await import("@/lib/prisma");
  try {
    let host = "";
    try { host = new URL(process.env.DATABASE_URL ?? "").hostname; } catch { host = ""; }
    if (!host) throw new Error("DATABASE_URL is missing or not a URL.");
    const apply = process.argv.includes("--apply");
    const to = process.argv.includes("--to-received") ? "RECEIVED" as const : "COMPARE" as const;
    console.log(`Target database: ${host}`);
    if (apply && arg("confirm") !== host) throw new Error(`Nothing changed. To go ahead add: --confirm ${host}`);

    const email = arg("actor");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE", ...(email ? { email: { equals: email, mode: "insensitive" as const } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
    if (!actor) throw new Error(email ? `No active administrator with email ${email}.` : "No active administrator found.");

    await prisma.$transaction(async (tx) => {
      const read = await readRecompare(tx, to);
      console.log("\nWill be removed:");
      for (const [name, n] of Object.entries(countsOf(read.rows))) if (n > 0) console.log(`  ${name.padEnd(26)} ${n}`);
      const onPage = read.orders.filter((o) => o.comparable);
      const notSent = to === "RECEIVED" ? [] : onPage.filter((o) => !o.markSent);
      if (to === "RECEIVED") {
        const was = new Map<string, number>();
        for (const o of onPage) was.set(o.status, (was.get(o.status) ?? 0) + 1);
        console.log(`\nOrders that will be Received: ${onPage.length} (now: ${[...was].map(([s, n]) => `${n} ${s}`).join(", ") || "none"}). Lines, customers and prices stay as they are.`);
      } else console.log(`\nOrders that will be on Orders to Compare: ${onPage.length} (${onPage.length - notSent.length} waiting for their SAP invoice, ${notSent.length} not sent to invoicing).`);
      for (const o of notSent) console.log(`  not sent: ${o.reference}: ${o.blockers.join(" ")}`);

      // Diesel price for Plan trip. Recorded only when there is none: an existing price is never replaced.
      const fuel = await tx.fuelPrice.findFirst({ where: { currency: "USD" }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { pricePerLitre: true } });
      console.log(fuel ? `\nDiesel price on record: USD ${fuel.pricePerLitre.toFixed(2)} a litre (unchanged; change it under Routes & costs -> Fuel prices).` : `\nDiesel price: none on record, USD ${DIESEL_USD} a litre will be added.`);

      if (!apply) {
        console.log("\nPreview only: nothing changed.");
        return;
      }
      const dir = join(process.cwd(), "backups");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${to === "RECEIVED" ? "to-received" : "recompare"}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(file, JSON.stringify(read, null, 1), { flag: "wx" });
      console.log(`\nBackup written: ${file}`);
      await applyRecompare(tx, read, actor.id, to);
      if (!fuel) await tx.fuelPrice.create({ data: { currency: "USD", pricePerLitre: DIESEL_USD, effectiveFrom: new Date(`${businessDate(new Date())}T00:00:00.000Z`), note: "Diesel price given at the Milestone 61 restart", enteredById: actor.id } });
      console.log(`Done by ${actor.name}.`);
    }, { timeout: 180_000, maxWait: 20_000, isolationLevel: "Serializable" });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
