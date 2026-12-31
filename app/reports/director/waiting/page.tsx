import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { AGE_BANDS, WAITING_STEPS } from "@/lib/director/overview-core";
import { waitingOrders } from "@/lib/director/waiting";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { ListPage, cell, number } from "../_components/list-page";

/** Milestone 92 -- the orders behind "Where orders are waiting", the longest wait first. Managers only. */
export const instant = false;

const MAX_ROWS = 500;
const at = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default async function WaitingOrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/orders");
  const sp = await searchParams;
  const step = WAITING_STEPS.find((s) => s.key === sp.step);
  const band = AGE_BANDS.find((b) => b.key === sp.age);
  const late = sp.late === "1";
  const { orders, truncated } = await waitingOrders(new Date());
  const inStep = orders.filter((o) => !step || o.step === step.key);
  const shown = inStep.filter((o) => (!band || o.band === band.key) && (!late || o.late));
  const total = shown.reduce((sum, o) => sum + (o.value ?? 0), 0);
  const href = (x: { step?: string; age?: string; late?: boolean }) => { const q = new URLSearchParams(); if (x.step) q.set("step", x.step); if (x.age) q.set("age", x.age); if (x.late) q.set("late", "1"); return `/reports/director/waiting${q.size ? `?${q}` : ""}`; };
  const chip = (label: string, to: string, on: boolean) => <Link key={label} href={to} aria-current={on ? "true" : undefined} className={`rounded-full border px-3 py-1 text-xs font-semibold ${on ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#D5DDD6] bg-white text-[#3D4A42] hover:bg-[#F1F6F2]"}`}>{label}</Link>;
  return (
    <ListPage
      title="Orders waiting now"
      sub={`${shown.length} order${shown.length === 1 ? "" : "s"}, ${formatCurrencyAmount("USD", total)}. The longest wait first. Late means longer than ${WAITING_STEPS.map((s) => `${s.lateAfterDays} day${s.lateAfterDays === 1 ? "" : "s"} at ${s.name}`).join(", ")}.${truncated ? " Too many orders to show them all." : ""}${shown.length > MAX_ROWS ? ` The first ${MAX_ROWS} are listed.` : ""}`}
      filters={
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <nav aria-label="Step" className="flex flex-wrap gap-1.5">{chip("Every step", href({ age: band?.key, late }), !step)}{WAITING_STEPS.map((s) => chip(`${s.name} (${orders.filter((o) => o.step === s.key).length})`, href({ step: s.key, age: band?.key, late }), step?.key === s.key))}</nav>
          <nav aria-label="Age" className="flex flex-wrap gap-1.5">{chip("Any age", href({ step: step?.key }), !band && !late)}{AGE_BANDS.map((b) => chip(`${b.name} (${inStep.filter((o) => o.band === b.key).length})`, href({ step: step?.key, age: b.key }), band?.key === b.key))}{chip(`Late (${inStep.filter((o) => o.late).length})`, href({ step: step?.key, late: true }), late)}</nav>
        </div>
      }
      head={["Order", "Customer", "Waiting at", "Since", "Days", "Value"]}
      right={[4, 5]}
      empty="No order is waiting here."
    >
      {shown.slice(0, MAX_ROWS).map((o) => (
        <tr key={o.id}>
          <td className={cell}><Link href={`/orders/${o.id}`} className="font-semibold text-[#173D2E] hover:underline">{o.reference}</Link></td>
          <td className={cell}>{o.customer}</td>
          <td className={cell}>{WAITING_STEPS.find((s) => s.key === o.step)!.name}</td>
          <td className={`${cell} whitespace-nowrap`}>{at(o.since)}</td>
          <td className={`${number} ${o.late ? "font-bold text-red-800" : ""}`}>{o.days}{o.late ? " late" : ""}</td>
          <td className={number}>{o.value === null ? "Not in USD or no price" : formatCurrencyAmount("USD", o.value)}</td>
        </tr>
      ))}
    </ListPage>
  );
}
