import { Prisma } from "@prisma/client";

/**
 * Fails the whole run with one clear message when the Prisma Client has not
 * been generated. Without this, an ungenerated client (only @prisma/client's
 * install-time placeholder) surfaces as dozens of unrelated-looking errors
 * -- "Prisma.Decimal is not a constructor", "Cannot read properties of
 * undefined (reading 'INACTIVE')" -- in every test that touches a Prisma
 * value. Happens when `npm install` skipped its postinstall script (npm 11
 * can skip install scripts) or the schema changed since the last generate.
 */
if (typeof (Prisma as { Decimal?: unknown }).Decimal !== "function") {
  throw new Error("Prisma Client has not been generated. Run `npx prisma generate`, then run the tests again.");
}
