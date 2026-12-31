/**
 * Milestone 91 -- compares the totals on the report pages with the same totals added up from your records. Reads only.
 *
 *   npm run db:check-reports                                  (the last 30 days)
 *   npm run db:check-reports -- --from 2026-12-01 --to 2026-12-31
 *
 * SAME means two separate calculations agree. It does not prove that what was typed in is right.
 */
import "dotenv/config";
import { isValidDateOnlyString } from "@/lib/dates";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const { defaultDateRange } = await import("@/lib/reporting/filters");
  const { checkReportTotals } = await import("@/lib/reporting/check-totals");
  const { prisma } = await import("@/lib/prisma");
  const usual = defaultDateRange();
  const from = arg("from") ?? usual.dateFrom;
  const to = arg("to") ?? usual.dateTo;
  if (!isValidDateOnlyString(from) || !isValidDateOnlyString(to) || from > to) throw new Error("Give the dates as --from 2026-12-01 --to 2026-12-31.");
  try {
    const r = await checkReportTotals(from, to);
    console.log(`\nReports against your records, ${r.from} to ${r.to}\n`);
    for (const c of r.checks) console.log(`${c.same ? "SAME     " : "DIFFERENT"}  ${c.figure}\n             report ${c.report.toFixed(2)}   records ${c.records.toFixed(2)}`);
    console.log(`\n${r.enteredLater} order(s) in these dates were entered on another day than their order date. Reports now show them on the order date.`);
    if (r.futureDated.length > 0) console.log(`\nOrder date in the future, so not in any report yet. Correct the date if it is a mistake:\n${r.futureDated.map((o) => `  ${o.reference}  ${o.orderDate}`).join("\n")}`);
    const wrong = r.checks.filter((c) => !c.same).length;
    console.log(wrong === 0 ? "\nEvery total agrees. Nothing was changed." : `\n${wrong} total(s) do not agree. Send this output back. Nothing was changed.`);
    if (wrong > 0) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
