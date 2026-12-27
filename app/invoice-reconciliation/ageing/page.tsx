import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, CircleAlert, Clock, OctagonAlert } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { REMINDER_HORIZON_DAYS, latestAgeingRun, listWaitingOrders, type AgeingRow } from "@/lib/invoice-ageing/service";
import { ACTIVITY_INTERVAL_MINUTES, STATUS_LABELS, formatHarare, formatWait, type AgeingStatus } from "@/lib/invoice-ageing/core";
import Sidebar from "../../components/sidebar";
import { CheckNow } from "./check-now";

/**
 * Milestone 52 -- orders waiting for their SAP invoice, longest first. The clock starts when picking is authorised
 * and stops when every picked line is invoiced or has a reason that closes it (recorded on the order page).
 */
export const instant = false;

const ICON: Record<AgeingStatus, typeof Clock> = { ON_TIME: Clock, APPROACHING: AlertTriangle, OVERDUE: CircleAlert, SIGNIFICANTLY_OVERDUE: OctagonAlert };
const TONE: Record<AgeingStatus, string> = {
  ON_TIME: "text-[#5E6B63]",
  APPROACHING: "text-amber-800",
  OVERDUE: "text-orange-800",
  SIGNIFICANTLY_OVERDUE: "text-red-800",
};
const FILTERS: { id: string; label: string; match: (s: AgeingStatus) => boolean }[] = [
  { id: "all", label: "All waiting", match: () => true },
  { id: "late", label: "Overdue or worse", match: (s) => s === "OVERDUE" || s === "SIGNIFICANTLY_OVERDUE" },
  { id: "approaching", label: "Approaching", match: (s) => s === "APPROACHING" },
  { id: "on-time", label: "Within time", match: (s) => s === "ON_TIME" },
];
const ORDERED: AgeingStatus[] = ["SIGNIFICANTLY_OVERDUE", "OVERDUE", "APPROACHING", "ON_TIME"];

function StatusText({ status }: { status: AgeingStatus }) {
  const Icon = ICON[status];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-semibold ${TONE[status]}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {STATUS_LABELS[status]}
    </span>
  );
}

function Reminders({ row }: { row: AgeingRow }) {
  if (!row.remindable) return <span className="text-[#5E6B63]">Not reminded (waiting more than {REMINDER_HORIZON_DAYS} days)</span>;
  if (row.alerts.length === 0) return <span className="text-[#5E6B63]">None yet</span>;
  return (
    <ul className="space-y-0.5">
      {row.alerts.map((a) => (
        <li key={a.level}>
          {STATUS_LABELS[a.level]} · {formatHarare(new Date(a.at))}
          {a.inDigest ? " (in a summary)" : ""}
        </li>
      ))}
    </ul>
  );
}

export default async function InvoiceAgeingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const params = await searchParams;
  const filterId = typeof params.show === "string" && FILTERS.some((f) => f.id === params.show) ? params.show : "all";
  const filter = FILTERS.find((f) => f.id === filterId)!;

  let data: Awaited<ReturnType<typeof listWaitingOrders>> | null = null;
  let lastRun: Awaited<ReturnType<typeof latestAgeingRun>> = null;
  let canRun = false;
  try {
    [data, lastRun, canRun] = await Promise.all([listWaitingOrders(), latestAgeingRun(), mayVerifyInvoices(user)]);
  } catch (error) {
    console.error("Invoice ageing failed:", error);
  }
  const counts = new Map<AgeingStatus, number>();
  for (const r of data?.rows ?? []) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const rows = (data?.rows ?? []).filter((r) => filter.match(r.status));

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Invoice reconciliation", "Invoice ageing"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Invoice ageing</h2>
          </div>
        </header>
        <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
          <PageHeader
            title="Orders waiting for their SAP invoice"
            purpose="Counted from the moment the order is sent to invoicing (or, for orders picked earlier, from when picking was authorised). An order leaves this list once every line is invoiced, or has a reason recorded for why it will not be."
          />
          {!data ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">This list could not be loaded. Try again.</p>
          ) : (
            <>
              <section aria-label="Summary" className="grid gap-3 sm:grid-cols-4">
                {ORDERED.map((s) => (
                  <div key={s} className="rounded-xl border border-[#E8EBE6] bg-white px-4 py-3">
                    <StatusText status={s} />
                    <p className="mt-1 text-2xl font-bold tabular-nums text-[#17251E]">{counts.get(s) ?? 0}</p>
                  </div>
                ))}
              </section>

              <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-[#E8EBE6] bg-white px-4 py-3 text-xs text-[#5E6B63]">
                <div className="space-y-1">
                  <p>
                    Approaching after {data.thresholds.approachingHours} h, overdue after {data.thresholds.overdueHours} h, significantly overdue after {data.thresholds.significantlyOverdueHours} h
                    (elapsed hours, nights and weekends included; times in Harare).{" "}
                    {user.role === "ADMINISTRATOR" ? (
                      <Link href="/admin/configuration" className="font-semibold text-[#1F7A4D] hover:underline">
                        Change
                      </Link>
                    ) : null}
                  </p>
                  <p>
                    Reminders go to the notification bell, once per order at each line: checked every {ACTIVITY_INTERVAL_MINUTES} minutes while anyone is using SalesFlow, and each morning at 06:30.
                  </p>
                  <p>
                    {lastRun
                      ? `Last checked ${formatHarare(new Date(lastRun.startedAt))}${lastRun.error ? " — that check failed; the next one will try again" : ""}.`
                      : "Not checked yet."}
                  </p>
                </div>
                {canRun ? <CheckNow /> : null}
              </div>

              <nav aria-label="Filter" className="flex flex-wrap gap-2">
                {FILTERS.map((f) => (
                  <Link
                    key={f.id}
                    href={f.id === "all" ? "/invoice-reconciliation/ageing" : `/invoice-reconciliation/ageing?show=${f.id}`}
                    aria-current={f.id === filterId ? "page" : undefined}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${f.id === filterId ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#D9DED7] bg-white text-[#17251E] hover:bg-[#F7F8F6]"}`}
                  >
                    {f.label}
                  </Link>
                ))}
              </nav>

              <section aria-labelledby="ageing-h" className="rounded-xl border border-[#E8EBE6] bg-white">
                <h3 id="ageing-h" className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
                  {filter.label} ({rows.length})
                </h3>
                {rows.length === 0 ? (
                  <p className="px-4 py-4 text-sm text-[#5E6B63]">{data.rows.length === 0 ? "No order is waiting for its SAP invoice." : "No order in this group."}</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[980px] text-left text-xs">
                      <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
                        <tr>
                          <th className="px-4 py-2">Order</th>
                          <th className="px-3 py-2">Waiting since</th>
                          <th className="px-3 py-2">Waiting</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Invoicing</th>
                          <th className="px-3 py-2">Responsible</th>
                          <th className="px-4 py-2">Reminders sent</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr key={r.orderId} className="border-t border-[#F0F2EE] align-top">
                            <td className="px-4 py-2">
                              <Link href={`/orders/${r.orderId}`} className="font-semibold text-[#173D2E] hover:underline">
                                {r.reference}
                              </Link>
                              <span className="block text-[11px] text-[#5E6B63]">
                                {r.customerName}
                                {r.customerPoReference ? ` · PO ${r.customerPoReference}` : ""}
                              </span>
                              {r.receivedAt ? <span className="block text-[11px] text-[#5E6B63]">Received {formatHarare(new Date(r.receivedAt))}</span> : null}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                              {formatHarare(new Date(r.clockStartedAt))}
                              <span className="block text-[10px] text-[#5E6B63]">{r.clockFrom === "SENT_TO_INVOICING" ? "sent to invoicing" : "picking authorised"}</span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-semibold tabular-nums text-[#17251E]">{formatWait(r.waitedMs)}</td>
                            <td className="px-3 py-2">
                              <StatusText status={r.status} />
                              {r.next ? (
                                <span className="block text-[11px] text-[#5E6B63]">
                                  {STATUS_LABELS[r.next.level]} at {formatHarare(new Date(r.next.at))}
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2">
                              {r.partiallyInvoiced ? `Partly invoiced: ${r.waitingLines} of ${r.totalLines} lines still waiting` : "No SAP invoice yet"}
                            </td>
                            <td className="px-3 py-2">
                              {r.capturedBy ? <span className="block">Captured by {r.capturedBy.name}</span> : null}
                              {r.salesperson && r.salesperson.id !== r.capturedBy?.id ? <span className="block text-[#5E6B63]">Salesperson {r.salesperson.name}</span> : null}
                            </td>
                            <td className="px-4 py-2 text-[11px]">
                              <Reminders row={r} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              {data.truncated ? <p className="text-xs text-[#5E6B63]">Only the 500 longest-waiting orders are checked; clear these first.</p> : null}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
