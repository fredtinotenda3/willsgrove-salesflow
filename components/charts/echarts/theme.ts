/** Milestone 92 -- one look for every chart. A colour means one thing everywhere: green came in, red was lost, grey is not known yet, blue is what these three do not explain. */
export const COLOURS = { invoiced: "#1F7A4D", lost: "#C2410C", waiting: "#A9B4AC", other: "#2F74AE" } as const;
/** Age of a waiting order, light to dark: one hue, because it is one thing getting worse. */
export const AGE_COLOURS = ["#BFD4E6", "#7FA9CC", "#3E78A8", "#1B4568"] as const;
export const INK = "#17251E";
export const MUTED = "#5E6B63";
export const AXIS_LABEL = { color: MUTED, fontSize: 11 } as const;
export const GRID_LINE = { lineStyle: { color: "#E8EBE6" } } as const;

export const money = (currency: string, v: number) => `${v < 0 ? "-" : ""}${currency === "USD" ? "$" : `${currency} `}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const compact = (v: number) => (Math.abs(v) >= 1_000_000 ? `${Math.round(v / 100_000) / 10}m` : Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v));

/** Customers differ in their branch, at the end of the name, so a long name loses its middle, not its end. */
export function shortName(name: string, max = 27): string {
  if (name.length <= max) return name;
  const cut = name.lastIndexOf(" - ");
  const end = cut > 0 ? name.slice(cut + 3) : "";
  if (!end || end.length > max - 8) return `${name.slice(0, max - 1).trimEnd()}…`;
  return `${name.slice(0, max - end.length - 2).trimEnd()}… ${end}`;
}

/** An empty part is not drawn at all, so that its white edge does not cut the axis. */
export const bar = (v: number) => (v === 0 ? null : v);

/** Names come from customers and products, so they are escaped before they are put in a tooltip. */
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export function tooltip(title: string, rows: { name: string; value: string; colour?: string }[], note?: string): string {
  const row = (r: { name: string; value: string; colour?: string }) => `<div style="display:flex;justify-content:space-between;gap:24px;line-height:1.7"><span style="color:${MUTED}">${r.colour ? `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${r.colour}"></span>` : ""}${escape(r.name)}</span><b style="font-variant-numeric:tabular-nums">${escape(r.value)}</b></div>`;
  return `<div style="font-size:12px;color:${INK};min-width:190px"><b>${escape(title)}</b>${rows.map(row).join("")}${note ? `<div style="margin-top:4px;color:${MUTED}">${escape(note)}</div>` : ""}</div>`;
}
export const TOOLTIP_BOX = { backgroundColor: "#FFFFFF", borderColor: "#DDE3DD", borderWidth: 1, padding: 12, confine: true, transitionDuration: 0 } as const;
