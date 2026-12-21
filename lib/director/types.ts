/**
 * Milestone 17C / 18 -- the Director report shape shared by the page, the
 * A4 print and the Excel export, so all three show identical figures. Pure
 * types. Every figure states its basis; a figure that cannot be known is
 * shown as "—" / "not available", never a guess.
 */
import type { DirectorView } from "@/lib/director/period";
import type { DirectorBrief } from "@/lib/director/brief";
import type { DirectorAnalysis } from "@/lib/director/analysis-build";

export type Polarity = "up-good" | "down-good" | "neutral";

export type DKpi = { label: string; value: string; previous: string | null; change: number | null; polarity: Polarity; basis: string; tone?: "money-in" | "money-out" | "neutral" };

/** `rowHrefs[i]` (when set) makes row i's first cell a link, for example to the trip or order the row is about. Screen only; print and Excel ignore it. */
export type DTable = { columns: string[]; rows: string[][]; emptyText: string; note?: string; numbered?: boolean; rowHrefs?: (string | null)[] };

export type ChartFormat = "count" | "usd" | "percent";

/** One series of a chart: a fixed colour token and a legend label. */
export type DSeries = { key: string; label: string; color: string; kind?: "bar" | "line"; stack?: string; axis?: "left" | "right" };

export type DChart = {
  kind: "bars" | "hbars" | "pie";
  title: string;
  howToRead: string;
  format: ChartFormat;
  /** Format of series on the right axis (e.g. a percentage line over money bars). */
  rightFormat?: ChartFormat;
  series: DSeries[];
  rows: { label: string; values: Record<string, number | null>; highlight?: boolean }[];
  emptyText: string;
};

export type DCompleteness = { subject: string; total: number; parts: { label: string; count: number; tone: "good" | "warn" | "missing" }[] };

export type DSection = { id: string; title: string; howToRead: string; kpis?: DKpi[]; charts?: DChart[]; table?: DTable; notes?: string[]; completeness?: DCompleteness; links?: { label: string; href: string }[] };

export type DItem = { severity: "critical" | "high" | "attention" | "info"; text: string; href?: string };

export type DirectorReport = {
  view: DirectorView;
  title: string;
  weekStart: string;
  date: string;
  generatedAt: string;
  currentLabel: string;
  priorLabel: string;
  partial: boolean;
  future: boolean;
  completeness: DCompleteness;
  headline: DKpi[];
  attention: DItem[];
  changes: DItem[];
  sections: DSection[];
  notes: string[];
  /** Milestone 41: the briefing at the top of the page (screen only; the Excel export keeps its own layout). */
  brief?: DirectorBrief;
  /** Milestone 42: Flow, Supply, Trips and routes, Customers and products, Insights (screen only). */
  analysis?: DirectorAnalysis;
};
