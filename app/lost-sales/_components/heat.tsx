import type { ShortageHeat } from "@/lib/lost-sales/shortage-report";

/** One hue, light to dark, with the money written in every cell. */
const SHADES = [["#FCE9E6", "#17251E"], ["#F5C1B9", "#17251E"], ["#E58A7D", "#17251E"], ["#C8412F", "#FFFFFF"], ["#8E1B12", "#FFFFFF"]] as const;

export function Heat({ heat, money }: { heat: ShortageHeat; money: (v: number) => string }) {
  const shade = (v: number) => SHADES[Math.min(SHADES.length - 1, Math.floor(Math.sqrt(v / heat.max) * SHADES.length))]!;
  return (
    <div className="relative overflow-x-auto">
      <div role="table" aria-label="Loss by product and order date" className="grid min-w-max gap-0.5 text-[11px] tabular-nums" style={{ gridTemplateColumns: `minmax(170px, 230px) repeat(${heat.columns.length}, minmax(56px, 1fr))` }}>
        <div role="row" className="contents">
          <span role="columnheader" className="sr-only">Product</span><span aria-hidden />
          {heat.columns.map((c) => <span role="columnheader" key={c.bucket} className="px-1 pb-1 text-center font-semibold text-[#5E6B63]">{c.label.replace(/^(\d\d \w{3}) \d{4}$/, "$1")}</span>)}
        </div>
        {heat.rows.map((r) => (
          <div role="row" key={r.key} className="contents">
            <span role="rowheader" className="sticky left-0 truncate bg-white py-2 pr-3 text-xs font-semibold text-[#17251E]" title={r.product}>{r.product}</span>
            {r.cells.map((c, i) => {
              const [bg, ink] = c.lost > 0 ? shade(c.lost) : ["#FFFFFF", "#5E6B63"];
              return <span role="cell" key={heat.columns[i]!.bucket} title={`${r.product}, ${heat.columns[i]!.label}: ${c.lost > 0 ? money(c.lost) : c.ordered ? "supplied" : "not ordered"}`} className={`grid place-items-center rounded px-1 py-2 ${c.lost > 0 ? "" : "border border-[#EEF1EE]"}`} style={{ background: bg, color: ink }}>{c.lost > 0 ? Math.round(c.lost).toLocaleString("en-GB") : c.ordered ? <span className="sr-only">supplied</span> : <>·<span className="sr-only">not ordered</span></>}</span>;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
