/**
 * Milestone 73 -- delete every order except the ones in a list. See lib/reset/keep-orders.ts for what goes and stays.
 *
 *   npm run db:keep-only-orders -- --keep-file <file>        (preview: changes nothing)
 *   ... --apply --confirm <db-host> --expect <number>        (does it; the preview prints this line in full)
 *   ... --include-newer                                      (also delete orders received after the newest kept one)
 *   ... --actor admin@example.com                            (default: the first administrator)
 *
 * Before deleting, every row to be removed is written to backups/orders-<time>.json. That file holds business data:
 * keep it private. It is a record, not a one-click restore -- take a Neon branch first.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyKeepOrders, countsOf, parseKeepList, readKeepOrders } from "@/lib/reset/keep-orders";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const when = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Harare", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

async function main() {
  const file = arg("keep-file");
  if (!file) throw new Error("Give the list of orders to keep: --keep-file <file>");
  const keep = parseKeepList(readFileSync(file, "utf8"));
  const { prisma } = await import("@/lib/prisma");
  try {
    let host = "";
    try { host = new URL(process.env.DATABASE_URL ?? "").hostname; } catch { host = ""; }
    if (!host) throw new Error("DATABASE_URL is missing or not a URL.");
    const apply = process.argv.includes("--apply");
    console.log(`Target database: ${host}`);
    if (apply && arg("confirm") !== host) throw new Error(`Nothing changed. To go ahead add: --confirm ${host}`);

    const email = arg("actor");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE", ...(email ? { email: { equals: email, mode: "insensitive" as const } } : {}) }, orderBy: { createdAt: "asc" }, select: { id: true, name: true } });
    if (!actor) throw new Error(email ? `No active administrator with email ${email}.` : "No active administrator found.");

    await prisma.$transaction(async (tx) => {
      const read = await readKeepOrders(tx, { keep });
      if (read.missing.length > 0) throw new Error(`Nothing changed. Not found, check the list: ${read.missing.join(", ")}`);
      const going = read.rows.customerOrder;
      const show = (o: { reference: string; createdAt: Date; status: string; customer: { name: string } }) => console.log(`  ${o.reference}  ${when(o.createdAt).padEnd(14)}  ${o.status.padEnd(20)}  ${o.customer.name}`);
      console.log(`\nKEPT: ${read.kept.length} orders`);
      read.kept.forEach(show);
      console.log(`\nDELETED: ${going.length} orders`);
      going.forEach(show);
      console.log("\nRemoved with them:");
      for (const [name, n] of Object.entries(countsOf(read.rows))) if (n > 0 && name !== "customerOrder") console.log(`  ${name.padEnd(28)} ${n}`);
      if (read.rows.trip.length > 0) console.log(`Trips deleted: ${read.rows.trip.map((t) => t.reference).join(", ")}`);
      if (read.tripsKept.length > 0) console.log(`Trips kept, because they also carry an order you keep: ${read.tripsKept.join(", ")}`);
      if (read.unlink.length > 0) console.log(`SAP invoices kept without their order: ${read.unlink.length} (${read.unlink.map((i) => i.sapDocNum).join(", ")}). They still count as invoiced sales.`);
      if (going.length === 0) return;

      const includeNewer = process.argv.includes("--include-newer");
      if (read.newer.length > 0) {
        console.log(`\nATTENTION: ${read.newer.length} of these came in AFTER the newest order you keep:`);
        read.newer.forEach(show);
        if (!includeNewer) {
          console.log(`\nNothing changed. To keep one, add its reference to ${file}. To delete them too, add --include-newer.`);
          return;
        }
      }
      if (!apply) {
        console.log(`\nPreview only: nothing changed. To delete, take a Neon branch first, then run:\n  npm run db:keep-only-orders -- --keep-file ${file}${includeNewer ? " --include-newer" : ""} --apply --confirm ${host} --expect ${going.length}`);
        return;
      }
      if (arg("expect") !== String(going.length)) throw new Error(`Nothing changed. ${going.length} orders would be deleted now, not ${arg("expect") ?? "(no --expect given)"}. Run the preview again.`);
      const dir = join(process.cwd(), "backups");
      mkdirSync(dir, { recursive: true });
      const backup = join(dir, `orders-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
      writeFileSync(backup, JSON.stringify(read, (_, v) => (typeof v === "bigint" ? v.toString() : v), 1), { flag: "wx" });
      console.log(`\nBackup written: ${backup}`);
      await applyKeepOrders(tx, read, actor.id);
      console.log(`Deleting ${going.length} orders as ${actor.name} ...`);
    }, { timeout: 300_000, maxWait: 20_000, isolationLevel: "Serializable" });
    if (apply) console.log(`Finished. Orders in the system now: ${await prisma.customerOrder.count()}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
