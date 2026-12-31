import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { ordersOfDates, DATED_LIMIT } from "@/lib/director/orders-of-dates";
import { addDays, dayLabel, isValidDate, localDate } from "@/lib/director/period";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { ListPage, cell, number } from "../_components/list-page";

/** Milestone 92 -- the orders behind a bar of "What became of the orders". Managers only. */
export const instant = false;

export default async function DatedOrdersPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/orders");
  const sp = await searchParams;
  const to = isValidDate(sp.to) ? sp.to : localDate(new Date());
  const asked = isValidDate(sp.from) ? sp.from : addDays(to, -6);
  const from = asked > to ? to : asked;
  const { orders, truncated } = await ordersOfDates(from, to);
  const usd = (v: number) => formatCurrencyAmount("USD", v);
  const sum = (of: (o: (typeof orders)[number]) => number) => usd(orders.reduce((s, o) => s + of(o), 0));
  return (
    <ListPage
      title={from === to ? `Orders of ${dayLabel(from)}` : `Orders of ${dayLabel(from)} to ${dayLabel(to)}`}
      sub={`${orders.length} order${orders.length === 1 ? "" : "s"} in USD, by order date: ordered ${sum((o) => o.ordered)}, invoiced ${sum((o) => o.invoiced)}, not supplied ${sum((o) => o.lost)}.${truncated ? ` Only the first ${DATED_LIMIT} are listed.` : ""}`}
      head={["Order", "Customer", "Order date", "Ordered", "Invoiced", "Not supplied", "Invoice"]}
      right={[3, 4, 5]}
      empty="No orders on these dates."
    >
      {orders.map((o) => (
        <tr key={o.id}>
          <td className={cell}><Link href={`/orders/${o.id}`} className="font-semibold text-[#173D2E] hover:underline">{o.reference}</Link></td>
          <td className={cell}>{o.customer}</td>
          <td className={`${cell} whitespace-nowrap`}>{dayLabel(o.day)}</td>
          <td className={number}>{usd(o.ordered)}{o.unpriced > 0 ? <span className="block text-[11px] text-amber-900">{o.unpriced} without a price</span> : null}</td>
          <td className={number}>{usd(o.invoiced)}</td>
          <td className={`${number} ${o.lost > 0 ? "font-semibold text-red-800" : ""}`}>{usd(o.lost)}</td>
          <td className={cell}>{o.compared ? "Compared" : "Waiting"}</td>
        </tr>
      ))}
    </ListPage>
  );
}
