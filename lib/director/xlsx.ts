import ExcelJS from "exceljs";
import type { DirectorReport } from "@/lib/director/types";

/**
 * Milestone 17C -- Excel export of a Director view, built from the already
 * assembled report (no database access, unit-testable, cannot show anything
 * the page does not). One "Summary" sheet (what changed / decisions /
 * notes) and one sheet per section. Money cells stay as the exact text the
 * page shows (currency included), so nothing is re-rounded or summed across
 * currencies in Excel.
 */

const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF17251E" } };

function header(sheet: ExcelJS.Worksheet, titles: string[]) {
  const row = sheet.addRow(titles);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = HEADER_FILL;
  row.alignment = { vertical: "middle", wrapText: true };
}

/** Excel sheet names: max 31 chars, no []:*?/\ and unique. */
export function sheetName(title: string, used: Set<string>): string {
  const base = title.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 28) || "Sheet";
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) name = `${base.slice(0, 26)} ${i++}`;
  used.add(name.toLowerCase());
  return name;
}

export async function buildDirectorWorkbook(report: DirectorReport): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Willsgrove SalesFlow";
  wb.created = new Date(report.generatedAt);
  const used = new Set<string>();

  const summary = wb.addWorksheet(sheetName("Summary", used));
  summary.addRow([`Director's Command Centre - ${report.title}`]).font = { bold: true, size: 14 };
  summary.addRow([`Period: ${report.currentLabel}`]);
  summary.addRow([`Compared with: ${report.priorLabel}`]);
  summary.addRow([`Generated: ${report.generatedAt}`]);
  summary.addRow([`Data completeness: ${report.completeness.total} ${report.completeness.subject} -- ${report.completeness.parts.map((p) => `${p.count} ${p.label}`).join(", ")}`]);
  summary.addRow([]);
  header(summary, ["Headline", report.currentLabel, report.priorLabel, "Change", "Basis"]);
  for (const k of report.headline) summary.addRow([k.label, k.value, k.previous ?? "", k.change === null ? "" : `${k.change >= 0 ? "+" : ""}${k.change}%`, k.basis]);
  summary.addRow([]);
  header(summary, ["Needs attention"]);
  if (report.attention.length === 0) summary.addRow(["Nothing from this period needs attention."]);
  for (const d of report.attention) summary.addRow([`[${d.severity.toUpperCase()}] ${d.text}`]);
  summary.addRow([]);
  header(summary, ["What changed"]);
  if (report.changes.length === 0) summary.addRow(["No change against the comparison period."]);
  for (const c of report.changes) summary.addRow([c.text]);
  summary.addRow([]);
  header(summary, ["Notes"]);
  for (const note of report.notes) summary.addRow([note]);
  summary.getColumn(1).width = 60;
  for (let i = 2; i <= 5; i += 1) summary.getColumn(i).width = 28;
  summary.getColumn(1).alignment = { wrapText: true, vertical: "top" };
  summary.getColumn(5).alignment = { wrapText: true, vertical: "top" };

  for (const section of report.sections) {
    const sheet = wb.addWorksheet(sheetName(section.title, used));
    sheet.addRow([section.title]).font = { bold: true, size: 12 };
    sheet.addRow([section.howToRead]);
    if (section.completeness) sheet.addRow([`Data completeness: ${section.completeness.total} ${section.completeness.subject} -- ${section.completeness.parts.map((p) => `${p.count} ${p.label}`).join(", ")}`]);
    sheet.addRow([]);
    if (section.kpis?.length) {
      header(sheet, ["Measure", report.currentLabel, report.priorLabel, "Change", "Basis"]);
      for (const k of section.kpis) sheet.addRow([k.label, k.value, k.previous ?? "", k.change === null ? "" : `${k.change >= 0 ? "+" : ""}${k.change}%`, k.basis]);
      sheet.addRow([]);
    }
    for (const chart of section.charts ?? []) {
      header(sheet, [chart.title, ...chart.series.map((s) => s.label)]);
      for (const r of chart.rows) sheet.addRow([r.label, ...chart.series.map((s) => r.values[s.key] ?? "")]);
      sheet.addRow([]);
    }
    if (section.table) {
      header(sheet, section.table.columns);
      if (section.table.rows.length === 0) sheet.addRow([section.table.emptyText]);
      for (const r of section.table.rows) sheet.addRow(r);
      if (section.table.note) sheet.addRow([section.table.note]);
    }
    for (const note of section.notes ?? []) sheet.addRow([note]);
    sheet.getColumn(1).width = 40;
    for (let i = 2; i <= 7; i += 1) sheet.getColumn(i).width = 24;
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
