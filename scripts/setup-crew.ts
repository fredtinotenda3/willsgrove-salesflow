/**
 * Milestone 20 -- loads the delivery crew: drivers and their assistants.
 *
 *   DRY RUN (default, changes nothing):
 *     npm run db:setup-crew
 *   SAVE:
 *     npm run db:setup-crew -- --confirm
 *   Optional: --actor you@example.com   (who is recorded as the creator;
 *   default is the first active administrator)
 *
 * Safe to run twice: a person already on file (same name and role, any
 * status) is left as it is. Nothing is deleted or changed. Names are first
 * names only for now; edit them later under Fulfilment -> Personnel.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

const CREW: { name: string; role: "DRIVER" | "DRIVER_ASSISTANT"; note: string }[] = [
  { name: "Anelka", role: "DRIVER", note: "Assistants: Sewell and Trevor" },
  { name: "Spencer", role: "DRIVER", note: "Assistants: Eria and Wilbur" },
  { name: "Patson", role: "DRIVER", note: "Assistant: Ozwell" },
  { name: "Sewell", role: "DRIVER_ASSISTANT", note: "Usually with Anelka" },
  { name: "Trevor", role: "DRIVER_ASSISTANT", note: "Usually with Anelka" },
  { name: "Eria", role: "DRIVER_ASSISTANT", note: "Usually with Spencer" },
  { name: "Wilbur", role: "DRIVER_ASSISTANT", note: "Usually with Spencer" },
  { name: "Ozwell", role: "DRIVER_ASSISTANT", note: "Usually with Patson" },
];

async function main() {
  const confirm = process.argv.includes("--confirm");
  const actorFlag = process.argv.indexOf("--actor");
  const actorEmail = actorFlag >= 0 ? process.argv[actorFlag + 1]?.trim().toLowerCase() : undefined;
  const actor = await prisma.user.findFirst({
    where: actorEmail ? { email: actorEmail, status: "ACTIVE" } : { role: "ADMINISTRATOR", status: "ACTIVE" },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true },
  });
  if (!actor) throw new Error(actorEmail ? `No active user with email ${actorEmail}.` : "No active administrator found to record as the creator.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is saved; add --confirm to save)"} - recorded as ${actor.email}`);
  let created = 0;
  for (const person of CREW) {
    const existing = await prisma.personnel.findFirst({ where: { name: { equals: person.name, mode: "insensitive" }, role: person.role, isDemo: false }, select: { id: true, status: true } });
    if (existing) {
      console.log(`  already on file : ${person.name} (${person.role}${existing.status === "ACTIVE" ? "" : ", inactive"})`);
      continue;
    }
    console.log(`  ${confirm ? "adding" : "would add"}      : ${person.name} (${person.role})`);
    if (!confirm) continue;
    await prisma.$transaction(async (tx) => {
      const row = await tx.personnel.create({ data: { name: person.name, role: person.role, notes: person.note, createdById: actor.id, isDemo: false }, select: { id: true } });
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "PERSONNEL_CREATE", entityType: "Personnel", entityId: row.id, afterData: { name: person.name, role: person.role, source: "setup-crew script" } } });
    });
    created += 1;
  }
  console.log(confirm ? `Done: ${created} added.` : "Dry run finished. Run again with --confirm to save.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
