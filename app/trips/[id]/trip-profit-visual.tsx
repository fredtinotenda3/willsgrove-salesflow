import Link from "next/link";
import { PagedRowsTable } from "@/app/components/excel-table";
import { XL } from "@/app/components/xl";
import type { OrderContribution, TripContribution } from "@/lib/contribution/core";
import type { InvoiceBundle } from "@/lib/contribution/queries";
import { buildInvoiceRows, buildTripVisual, waterfallBars, type TripVisual } from "@/lib/contribution/trip-visual";
import { SettledWithoutSpendNote, TripFixList } from "./trip-fix-list";

/**
 * The trip's money story in pictures: the waterfall from sales to contribution, the trip cost pot, the trip result,
 * and one row per invoice with its drop, TSP, TPP, goods margin, trip cost share and contribution.
 * Built only from the trip result the page already computed, and drawn only when that result is complete
 * (every line priced and costed): a partial figure is never drawn as if it were final.
 * Contribution here is before overheads (depreciation, insurance, driver pay beyond the allowance, warehouse costs).
 */

const GREEN = "#2F8F5F";
const DEEP = "#173D2E";
const RED = "#C8553D";
const AMBER = "#C98B0B";
const LOSS = "#9B3B3B";
const INK = "#17251E";

const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (v: number) => `${v < 0 ? "-" : ""}${money(Math.abs(v))}`;

function Waterfall({ v }: { v: TripVisual }) {
  const bars = waterfallBars(v.steps);
  // bottom leaves room under the baseline for a negative result bar, its value label, and the category names (which sit at the very bottom, clear of both).
  const W = 600, H = 420, left = 12, right = 12, top = 40, bottom = 84;
  const plotH = H - top - bottom;
  const hi = Math.max(0, ...bars.flatMap((b) => [b.from, b.to]));
  const lo = Math.min(0, ...bars.flatMap((b) => [b.from, b.to]));
  const span = hi - lo || 1;
  const y = (val: number) => top + ((hi - val) / span) * plotH;
  const slot = (W - left - right) / bars.length;
  const barW = Math.min(58, slot * 0.64);
  const color = (k: string, amount: number) => (k === "tsp" ? GREEN : k === "tpp" || k === "writeoff" ? RED : k === "net" ? (amount < 0 ? LOSS : DEEP) : AMBER);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Waterfall from sales to contribution" className="h-auto w-full">
      <defs>
        {["g", "r", "a", "d", "l"].map((id, i) => {
          const c = [GREEN, RED, AMBER, DEEP, LOSS][i];
          return (
            <linearGradient key={id} id={`wf-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={c} stopOpacity="1" />
              <stop offset="100%" stopColor={c} stopOpacity="0.82" />
            </linearGradient>
          );
        })}
      </defs>
      <line x1={left} x2={W - right} y1={y(0)} y2={y(0)} stroke="#CBD3CB" strokeWidth="1" />
      {bars.map((b, i) => {
        const x = left + i * slot + (slot - barW) / 2;
        const top1 = y(Math.max(b.from, b.to));
        const h = Math.max(5, Math.abs(y(b.from) - y(b.to)));
        const c = color(b.step.key, b.step.amount);
        const grad = c === GREEN ? "g" : c === RED ? "r" : c === AMBER ? "a" : c === LOSS ? "l" : "d";
        const next = bars[i + 1];
        const level = b.step.kind === "result" ? null : b.to;
        const label = b.step.kind === "minus" ? `-${money(b.step.amount)}` : signed(b.step.amount);
        const isLoss = b.step.kind === "result" && b.step.amount < 0;
        const labelY = isLoss ? top1 + h + 16 : top1 - 8;
        return (
          <g key={b.step.key}>
            {next && level !== null && <line x1={x + barW} x2={left + (i + 1) * slot + (slot - barW) / 2} y1={y(level)} y2={y(level)} stroke="#98A79B" strokeWidth="1" strokeDasharray="3 3" />}
            <rect x={x} y={top1} width={barW} height={h} rx="5" fill={`url(#wf-${grad})`} />
            <text x={x + barW / 2} y={labelY} textAnchor="middle" fontSize="12" fontWeight="700" fill={INK}>{label}</text>
            <text x={x + barW / 2} y={H - 40} textAnchor="middle" fontSize="11.5" fontWeight="600" fill="#4B5A50">{b.step.label}</text>
            {isLoss && <text x={x + barW / 2} y={H - 24} textAnchor="middle" fontSize="11" fontWeight="700" fill={LOSS}>loss</text>}
          </g>
        );
      })}
    </svg>
  );
}

function CostPot({ v }: { v: TripVisual }) {
  const max = Math.max(...v.costGroups.map((g) => g.amount), 1);
  return (
    <div className="rounded-2xl border border-[#E7C98A] bg-gradient-to-b from-[#FFF8E7] to-[#FDEFC9] p-5 shadow-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#8A5F00]">Trip cost pot · once per trip</p>
      <div className="mt-4 space-y-3">
        {v.costGroups.length === 0 && <p className="text-xs text-[#8A5F00]">No trip cost recorded.</p>}
        {v.costGroups.map((g) => (
          <div key={g.key}>
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-[#5C4300]">{g.label}</span>
              <span className="font-bold tabular-nums text-[#5C4300]">{money(g.amount)}</span>
            </div>
            <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-[#F5E2B0]">
              <div className="h-full rounded-full" style={{ width: `${Math.max(4, (g.amount / max) * 100)}%`, background: `linear-gradient(90deg, ${AMBER}, #E0A526)` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-baseline justify-between border-t border-[#E7C98A] pt-3">
        <span className="text-xs font-semibold text-[#5C4300]">Total trip cost</span>
        <span className="text-base font-extrabold tabular-nums text-[#5C4300]">{money(v.tripCost)}</span>
      </div>
    </div>
  );
}

function ResultCard({ v, basis }: { v: TripVisual; basis: string }) {
  const neg = v.net < 0;
  return (
    <div className="rounded-2xl p-5 text-white shadow-sm" style={{ background: `linear-gradient(160deg, ${DEEP}, #0F2A20)` }}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#9FD2B6]">Trip result · {basis}</p>
      <dl className="mt-4 space-y-1.5 text-sm">
        <div className="flex justify-between"><dt className="text-[#BFD8C9]">TSP (sales)</dt><dd className="tabular-nums">{money(v.tsp)}</dd></div>
        <div className="flex justify-between"><dt className="text-[#BFD8C9]">− TPP (goods cost)</dt><dd className="tabular-nums">{money(v.tpp)}</dd></div>
        {v.writeOff > 0 && <div className="flex justify-between"><dt className="text-[#BFD8C9]">− Written off</dt><dd className="tabular-nums">{money(v.writeOff)}</dd></div>}
        <div className="flex justify-between"><dt className="text-[#BFD8C9]">− Trip costs</dt><dd className="tabular-nums">{money(v.tripCost)}</dd></div>
      </dl>
      <div className="mt-3 border-t border-white/20 pt-3">
        <p className="text-[11px] text-[#9FD2B6]">Contribution</p>
        <p className={`text-3xl font-extrabold tabular-nums ${neg ? "text-[#FFB4A8]" : "text-white"}`}>USD {signed(v.net)}</p>
      </div>
    </div>
  );
}

function NetBar({ value, max }: { value: number; max: number }) {
  const pct = Math.min(50, (Math.abs(value) / (max || 1)) * 50);
  return (
    <div className="relative mx-auto h-2.5 w-full max-w-24 overflow-hidden rounded-full bg-[#EEF2EE]">
      <div className="absolute inset-y-0 left-1/2 w-px bg-[#B9C4BB]" />
      <div className="absolute inset-y-0 rounded-full" style={value >= 0 ? { left: "50%", width: `${pct}%`, background: GREEN } : { right: "50%", width: `${pct}%`, background: LOSS }} />
    </div>
  );
}

export function TripProfitVisual({ trip, orders, invoices, canSeeCosts = false }: { trip: TripContribution | null; orders: OrderContribution[]; invoices: InvoiceBundle | undefined; canSeeCosts?: boolean }) {
  if (!trip) return null;
  const v = buildTripVisual(trip);
  const card = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";
  if (!v) {
    return (
      <section className={`${card} p-6`}>
        <h3 className="text-sm font-bold text-[#17251E]">Trip profit graphs</h3>
        <p className="mt-2 text-xs text-gray-500">The graphs appear once the trip has a cost and every line on it has a selling price and a buying cost, so a partial figure is never drawn as if it were final. Here is what is still missing:</p>
        <TripFixList trip={trip} canSeeCosts={canSeeCosts} />
      </section>
    );
  }
  const numbers = new Map<string, string[]>();
  for (const r of invoices?.rows ?? []) if (r.orderId) numbers.set(r.orderId, [...(numbers.get(r.orderId) ?? []), r.number]);
  const rows = buildInvoiceRows(orders, numbers);
  const maxNet = Math.max(...rows.map((r) => Math.abs(r.net)), 1);
  const basis = trip.basis === "SETTLED" ? "settled" : "provisional";
  const showWriteOff = rows.some((r) => r.writeOff > 0);
  const th = XL.th;
  const td = XL.td;
  const tdLeft = XL.tdLeft;

  return (
    <section className={card}>
      <div className="px-6 py-5" style={{ background: `linear-gradient(135deg, ${DEEP}, #1F5A43)` }}>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9FD2B6]">Trip profit</p>
        <h3 className="mt-1 text-base font-bold text-white">Contribution = TSP − TPP − (fuel + tolls + allowance)</h3>
        <p className="mt-1 text-xs text-[#BFD8C9]">TSP = total selling price · TPP = total purchase price (what the goods cost us) · {basis} · before overheads</p>
      </div>

      <SettledWithoutSpendNote trip={trip} />
      <div className="grid gap-5 px-6 py-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <p className="mb-1 text-xs font-semibold text-[#17251E]">From sales to contribution</p>
          <Waterfall v={v} />
        </div>
        <div className="space-y-4 lg:col-span-2">
          <CostPot v={v} />
          <ResultCard v={v} basis={basis} />
        </div>
      </div>

      {trip.allocationExplanation && (
        <div className="mx-6 mb-5 rounded-xl border border-[#E3E7E3] bg-[#F7F9F7] px-4 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#4B5A50]">Shared out</p>
          <p className="mt-1 text-xs text-[#26352D]">{trip.allocationExplanation}</p>
        </div>
      )}

      <div className="border-t border-gray-100">
        <div className="px-6 py-3">
          <h4 className="text-xs font-bold text-[#17251E]">Each invoice: drop, TSP, TPP, goods margin, trip cost share and contribution</h4>
          <p className="mt-0.5 text-[11px] text-gray-500">Goods margin = TSP − TPP. Contribution = goods margin{showWriteOff ? " − written off" : ""} − its share of the trip cost. Click an invoice to open its order.</p>
        </div>
        <PagedRowsTable
          noun="invoices"
          minWidth={860}
          colgroup={
            <colgroup>
              <col style={{ width: "21%" }} />
              <col style={{ width: "19%" }} />
              <col style={{ width: showWriteOff ? "9%" : "10%" }} />
              <col style={{ width: showWriteOff ? "9%" : "10%" }} />
              <col style={{ width: showWriteOff ? "9%" : "10%" }} />
              {showWriteOff && <col style={{ width: "8%" }} />}
              <col style={{ width: showWriteOff ? "9%" : "10%" }} />
              <col style={{ width: showWriteOff ? "9%" : "10%" }} />
              <col style={{ width: "10%" }} />
            </colgroup>
          }
          head={
            <tr>
              <th scope="col" className={th}>Invoice</th>
              <th scope="col" className={th}>Drop</th>
              <th scope="col" className={th}>TSP</th>
              <th scope="col" className={th}>TPP</th>
              <th scope="col" className={th}>Goods margin</th>
              {showWriteOff && <th scope="col" className={th}>Written off</th>}
              <th scope="col" className={th}>Trip cost share</th>
              <th scope="col" className={th}>Contribution</th>
              <th scope="col" className={th}>Profit bar</th>
            </tr>
          }
          rows={rows.map((r) => (
            <tr key={r.orderId} className={XL.row}>
              <td className={`${tdLeft} font-semibold`}>
                <Link href={`/orders/${r.orderId}`} className="text-[#173D2E] underline decoration-[#173D2E]/30 underline-offset-2 hover:decoration-[#173D2E]">{r.invoice}</Link>
                <span className="block text-[10px] font-normal text-gray-500">{r.reference}</span>
              </td>
              <td className={tdLeft}>
                <span className="font-semibold">Drop {r.drop}</span>
                <span className="block text-[10px] text-gray-500">{r.customer}</span>
              </td>
              <td className={td}>{money(r.tsp)}</td>
              <td className={td}>{money(r.tpp)}</td>
              <td className={td}>{signed(r.margin)}</td>
              {showWriteOff && <td className={td}>{money(r.writeOff)}</td>}
              <td className={td}>{money(r.share)}</td>
              <td className={`${td} font-bold`} style={{ color: r.net < 0 ? LOSS : GREEN }}>{signed(r.net)}</td>
              <td className={td}><NetBar value={r.net} max={maxNet} /></td>
            </tr>
          ))}
          footer={
            <tr className="bg-[#F3F6F3] font-bold">
              <td className={tdLeft} colSpan={2}>Trip total</td>
              <td className={td}>{money(rows.reduce((s, r) => s + r.tsp, 0))}</td>
              <td className={td}>{money(rows.reduce((s, r) => s + r.tpp, 0))}</td>
              <td className={td}>{signed(rows.reduce((s, r) => s + r.margin, 0))}</td>
              {showWriteOff && <td className={td}>{money(rows.reduce((s, r) => s + r.writeOff, 0))}</td>}
              <td className={td}>{money(rows.reduce((s, r) => s + r.share, 0))}</td>
              <td className={td} style={{ color: v.net < 0 ? LOSS : GREEN }}>{signed(rows.reduce((s, r) => s + r.net, 0))}</td>
              <td className={td} />
            </tr>
          }
        />
        {rows.length < orders.length && <p className="border-t border-gray-100 px-6 py-3 text-[11px] text-gray-500">{orders.length - rows.length} order(s) are not in this table because their own result is not complete yet.</p>}
      </div>
    </section>
  );
}
