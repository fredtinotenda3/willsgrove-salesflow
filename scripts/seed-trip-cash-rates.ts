/**
 * Milestone 32 -- loads the cash-book standards as DRAFT trip cash rates.
 *
 *   npm run db:seed-trip-cash-rates                  (dry run: shows what would be added)
 *   npm run db:seed-trip-cash-rates -- --apply       (adds them)
 *   npm run db:seed-trip-cash-rates -- --apply --actor admin@example.com
 *
 * Idempotent: a route is matched by name (any case); a rate is skipped when
 * one with the same cost, route, start date and amount already exists, in
 * any status. Nothing is approved here: an administrator approves each draft
 * on Routes & costs -> Trip cash rates.
 */
import "dotenv/config";
import { Prisma } from "@prisma/client";
import { SEED_RATES, SEED_ROUTES } from "@/lib/trips/rate-seed";
import { parseMatchTerms, rateInputSchema } from "@/lib/trips/rates-core";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const apply = process.argv.includes("--apply");
const fromDay = (s: string) => new Date(`${s}T00:00:00.000Z`);

async function main() {
  const { prisma } = await import("@/lib/prisma");
  try {
    const email = arg("actor");
    const actor = email
      ? await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" }, status: "ACTIVE" }, select: { id: true, name: true, role: true } })
      : await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, role: true } });
    if (!actor) throw new Error(email ? `No active user with email ${email}.` : "No active administrator found. Pass --actor <email>.");
    if (actor.role !== "ADMINISTRATOR" && actor.role !== "SALES_MANAGER") throw new Error("The actor must be a sales manager or an administrator.");

    // Validate every seed row with the same rules as the screen, before touching the database.
    for (const r of SEED_RATES) {
      const check = rateInputSchema.safeParse({ kind: r.kind, routeId: r.route ? "x" : null, amountUsd: r.amountUsd, validFrom: r.validFrom, validTo: r.validTo, note: r.note, evidence: r.evidence });
      if (!check.success) throw new Error(`Seed row ${r.kind} ${r.route ?? "any"} ${r.validFrom} is invalid: ${check.error.issues[0]?.message}`);
    }

    const result = await prisma.$transaction(async (tx) => {
      const routeIds = new Map<string, string>();
      let routesAdded = 0;
      let litresAdded = 0;
      let ratesAdded = 0;
      let ratesSkipped = 0;
      for (const r of SEED_ROUTES) {
        const existing = await tx.tripRoute.findFirst({ where: { name: { equals: r.name, mode: "insensitive" } }, select: { id: true, dieselLitres: true } });
        if (existing) {
          routeIds.set(r.name, existing.id);
          // Only fill an empty diesel budget: a figure already typed on screen is never overwritten.
          if (r.dieselLitres && existing.dieselLitres === null) {
            litresAdded++;
            console.log(`  ${apply ? "set" : "would set"} diesel ${r.name.padEnd(18)} ${r.dieselLitres} L`);
            if (apply) {
              await tx.tripRoute.update({ where: { id: existing.id }, data: { dieselLitres: r.dieselLitres, updatedById: actor.id } });
              await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_ROUTE_UPDATED", entityType: "TripRoute", entityId: existing.id, afterData: { dieselLitres: r.dieselLitres, source: "seed-trip-cash-rates" } } });
            }
          }
          continue;
        }
        routesAdded++;
        if (!apply) { routeIds.set(r.name, `new:${r.name}`); continue; }
        const created = await tx.tripRoute.create({ data: { name: r.name, matchTerms: parseMatchTerms(r.name, r.matchTerms), dieselLitres: r.dieselLitres ?? null, createdById: actor.id, updatedById: actor.id }, select: { id: true } });
        await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_ROUTE_CREATED", entityType: "TripRoute", entityId: created.id, afterData: { name: r.name, source: "seed-trip-cash-rates" } } });
        routeIds.set(r.name, created.id);
      }
      for (const r of SEED_RATES) {
        const routeId = r.route ? (routeIds.get(r.route) ?? null) : null;
        if (r.route && !routeId) throw new Error(`Route ${r.route} missing from the seed routes.`);
        const isNewRoute = routeId?.startsWith("new:") ?? false;
        const duplicate = isNewRoute ? null : await tx.tripCashRate.findFirst({ where: { kind: r.kind, routeId, validFrom: fromDay(r.validFrom), amountUsd: new Prisma.Decimal(r.amountUsd) }, select: { id: true } });
        if (duplicate) { ratesSkipped++; continue; }
        ratesAdded++;
        console.log(`  ${apply ? "add" : "would add"} DRAFT  ${r.kind.padEnd(20)} ${(r.route ?? "any route").padEnd(14)} $${r.amountUsd.padStart(5)}  ${r.validFrom} to ${r.validTo ?? "open"}`);
        if (!apply) continue;
        const created = await tx.tripCashRate.create({ data: { kind: r.kind, routeId, amountUsd: new Prisma.Decimal(r.amountUsd), validFrom: fromDay(r.validFrom), validTo: r.validTo ? fromDay(r.validTo) : null, status: "DRAFT", evidence: r.evidence, note: r.note ?? null, createdById: actor.id, updatedById: actor.id }, select: { id: true } });
        await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_CREATED", entityType: "TripCashRate", entityId: created.id, afterData: { kind: r.kind, route: r.route, amountUsd: r.amountUsd, validFrom: r.validFrom, validTo: r.validTo, status: "DRAFT", source: "seed-trip-cash-rates" } } });
      }
      return { routesAdded, litresAdded, ratesAdded, ratesSkipped };
    }, { timeout: 60_000 });

    console.log(`\n${apply ? "Done" : "Dry run (nothing saved; add --apply)"}: routes ${apply ? "added" : "to add"} ${result.routesAdded}, draft rates ${apply ? "added" : "to add"} ${result.ratesAdded}, already there ${result.ratesSkipped}; diesel budgets ${apply ? "filled" : "to fill"} on existing routes ${result.litresAdded}. Actor: ${actor.name}.`);
    if (apply && result.ratesAdded > 0) console.log("Next: Routes & costs -> Trip cash rates -> Drafts. An administrator checks and approves each one.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
