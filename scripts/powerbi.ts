/**
 * Milestone 98 -- the read-only views for Power BI. See docs/reports/POWER-BI.md.
 *
 *   npm run db:powerbi                                    creates or renews the views, refreshes, and compares with the reports
 *   npm run db:powerbi -- --login managers                a login that may see costs (or a new password for it)
 *   npm run db:powerbi -- --login staff                   a login without any cost
 *   npm run db:powerbi -- --remove-login staff            closes that login
 *   npm run db:powerbi -- --off                           takes the views away; no record is touched
 *   npm run db:powerbi -- --from 2026-12-01 --to 2026-12-31   compares other dates
 *
 * It never changes an order, an invoice or any other record.
 */
import "dotenv/config";
import { isValidDateOnlyString } from "@/lib/dates";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const has = (name: string) => process.argv.includes(`--${name}`);

/** Host and database only: the owner's user name and password never leave the .env file. */
function server(): { host: string; database: string } {
  const url = new URL(process.env.DIRECT_URL || process.env.DATABASE_URL || "");
  return { host: url.hostname.replace("-pooler", ""), database: decodeURIComponent(url.pathname.slice(1)) };
}

async function main() {
  const { ROLES } = await import("@/lib/powerbi/views");
  const { buildPowerBi, dropPowerBi, removeLogin, setLogin } = await import("@/lib/powerbi/setup");
  const { powerBiReady, storeContribution } = await import("@/lib/powerbi/store");
  const { checkPowerBi } = await import("@/lib/powerbi/check");
  const { defaultDateRange } = await import("@/lib/reporting/filters");
  const { prisma } = await import("@/lib/prisma");
  const audience = (name: string) => {
    const v = arg(name);
    if (v !== "staff" && v !== "managers") throw new Error(`Write --${name} managers, or --${name} staff.`);
    return v;
  };
  try {
    if (has("off")) {
      await dropPowerBi();
      console.log("The Power BI views are gone. Your records are untouched. Run npm run db:powerbi to put them back.");
      return;
    }
    if (has("remove-login")) {
      const who = audience("remove-login");
      console.log((await removeLogin(who)) ? `The login ${ROLES[who]} is closed.` : `There is no login ${ROLES[who]}.`);
      return;
    }
    if (has("login")) {
      const who = audience("login");
      if (!(await powerBiReady())) throw new Error("Run npm run db:powerbi first.");
      const login = await setLogin(who);
      const { host, database } = server();
      console.log(`\n${login.created ? "Login created" : "New password set; the old one no longer works"}. It can only read${who === "managers" ? ", and it sees costs" : ", and it sees no cost"}.\n\n  Server     ${host}\n  Database   ${database}\n  User       ${login.user}\n  Password   ${login.password}\n\nThis password is shown once and saved nowhere. Put it in a password manager. Do not send it by chat or e-mail.`);
      return;
    }
    const usual = defaultDateRange();
    const from = arg("from") ?? usual.dateFrom;
    const to = arg("to") ?? usual.dateTo;
    if (!isValidDateOnlyString(from) || !isValidDateOnlyString(to) || from > to) throw new Error("Give the dates as --from 2026-12-01 --to 2026-12-31.");
    const built = await buildPowerBi();
    const stored = await storeContribution();
    console.log(`\n${built.views} views are ready. Contribution stored for ${stored?.trips ?? 0} trip(s), ${stored?.lines ?? 0} line(s).`);
    console.log(built.logins.length > 0 ? `Logins: ${built.logins.map((a) => ROLES[a]).join(", ")}. Each can read its views and nothing else.` : "No login yet: npm run db:powerbi -- --login managers");
    console.log(`\nReports against Power BI, ${from} to ${to}, USD\n`);
    const checks = await checkPowerBi(from, to);
    for (const c of checks) console.log(`${c.same ? "SAME     " : "DIFFERENT"}  ${c.figure}\n             report ${c.report.toFixed(2)}   Power BI ${c.powerBi.toFixed(2)}`);
    const wrong = checks.filter((c) => !c.same).length;
    console.log(wrong === 0 ? "\nEvery total agrees. No record was changed." : `\n${wrong} total(s) do not agree. Send this output back. No record was changed.`);
    if (wrong > 0) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
