/**
 * Milestone 17C -- the Director report shape shared by the page, the print
 * layout and the Excel export, so all three show identical figures. Pure
 * types. Every figure states its basis; a figure that cannot be known is
 * null / "not available", never a guess.
 */
import type { DirectorView } from "@/lib/director/period";

export type Polarity = "up-good" | "down-good" | "neutral";

export type DKpi = { label: string; value: string; previous: string | null; change: number | null; polarity: Polarity; basis: string };

export type DTable = { columns: string[]; rows: string[][]; emptyText: string; note?: string };

export type DBarChart = { title: string; howToRead: string; currentLabel: string; previousLabel: string; bars: { label: string; current: number; previous: number | null }[] };

export type DCompleteness = { subject: string; total: number; parts: { label: string; count: number; tone: "good" | "warn" | "missing" }[] };

export type DSection = { id: string; title: string; howToRead: string; kpis?: DKpi[]; table?: DTable; chart?: DBarChart; notes?: string[]; completeness?: DCompleteness };

export type DItem = { severity: "critical" | "high" | "attention" | "info"; text: string; href?: string };

export type DirectorReport = {
  view: DirectorView;
  title: string;
  generatedAt: string;
  currentLabel: string;
  priorLabel: string;
  partial: boolean;
  anchorDate: string;
  completeness: DCompleteness;
  changes: DItem[];
  decisions: DItem[];
  sections: DSection[];
  notes: string[];
};
