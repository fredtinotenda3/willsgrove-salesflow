/**
 * Milestone 2C, reworked in Milestone 3C (SAP Invoice Handover
 * Specification). The one action that actually produces a handover --
 * manually triggered per order, per your approved scope (not automatic
 * on confirm, not a scheduled batch run). Every call is a real, append-
 * only OrderHandover row (never overwritten, never deduplicated -- same
 * convention as ExtractionRun), so regenerating a handover after a
 * correction keeps the history of what was handed over before.
 *
 * Milestone 3C changes: generates the spec's "Handover Reference" fresh
 * per call (generateHandoverReference(), below); the Excel file's header
 * now also carries that reference plus the picking-authorization
 * traceability (who, when) alongside the existing order/customer fields;
 * and the row itself records which PickingSession the quantities came
 * from (OrderHandover.pickingSessionId). The hard gate on
 * OrderStatus.READY_TO_INVOICE lives in buildHandoverRows (called below),
 * not duplicated here.
 */
import "server-only";
import { randomBytes } from "node:crypto";
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getStorageDriver } from "@/lib/storage";
import { isUniqueViolation, TRANSACTION_OPTIONS } from "@/lib/orders";
import { buildHandoverRows, handoverTotal, type HandoverOrderInfo, type HandoverRow } from "@/lib/handover/build-handover-rows";
import { rowsToCsvText, rowsToClipboardText } from "@/lib/handover/format-rows";

export type HandoverFormatValue = "EXCEL" | "CSV" | "CLIPBOARD";

export type GenerateHandoverResult =
  | {
      ok: true;
      handover: {
        id: string;
        reference: string;
        format: HandoverFormatValue;
        lineCount: number;
        matchedLineCount: number;
        unmatchedLineCount: number;
        /** Lines that were 100% unavailable in picking and so never became a row at all -- per your confirmed "omit entirely" decision. Surfaced here so the omission is never *silent*, even though it's never a row. */
        omittedLineCount: number;
        includesCost: boolean;
        createdAt: string;
        totalAmount: string | null;
        originalFileName?: string;
        downloadUrl?: string;
        /** Only set for CLIPBOARD -- nothing is ever stored as a file for that format, so this is the one place its content is returned at all. */
        clipboardText?: string;
      };
    }
  | { ok: false; status: number; message: string };

const EXCEL_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV_MIME_TYPE = "text/csv; charset=utf-8";

/**
 * The spec's "Handover Reference" header field. Mirrors lib/orders.ts's
 * generateOrderReference() exactly -- same date+random shape, same
 * reason (human-scannable, astronomically unlikely to collide) -- just
 * with an "HND-" prefix instead of "ORD-" so the two are never confused
 * at a glance. Exported so tests can assert its shape without needing a
 * real generated handover.
 */
export function generateHandoverReference(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randomPart = randomBytes(4).toString("hex").toUpperCase();
  return `HND-${datePart}-${randomPart}`;
}

// Brand palette (matches the app: deep green header, soft sage accents).
const XL_GREEN = "FF173D2E";
const XL_SAGE = "FFEEF3EF";
const XL_LINE = "FFD9E0DA";
const XL_AMBER = "FFFFF4DB";
const XL_MUTED = "FF5F6B63";

function thinBorder(): Partial<ExcelJS.Borders> {
  const side = { style: "thin" as const, color: { argb: XL_LINE } };
  return { top: side, left: side, bottom: side, right: side };
}

/** "32" -> 32, "1.5" -> 1.5 -- a real number so Excel can sum/filter it; the stored text value is unchanged. */
function quantityCell(value: string): number | string {
  const n = Number(value);
  return Number.isFinite(n) && /^\d+(\.\d+)?$/.test(value.trim()) ? n : value;
}

/**
 * The SAP Invoice Handover workbook. Presentation-only redesign: the rows,
 * quantities, units and "needing attention" list are exactly the ones
 * buildHandoverRows produced (the CSV/clipboard formats are unchanged).
 * Layout: brand title band, two-column order summary, a styled product
 * table (frozen header, filter, zebra rows, flagged rows highlighted),
 * per-unit totals (never adding KG to EA), the attention list, and print
 * setup (A4 portrait, fit to width, header row repeated on every page).
 */
export async function buildExcelBuffer(order: HandoverOrderInfo, rows: HandoverRow[], handoverReference: string, options?: { includeCost?: boolean }): Promise<Buffer> {
  const includeCost = options?.includeCost === true;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Willsgrove SalesFlow";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("Handover", {
    views: [{ showGridLines: false }],
    pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.6, header: 0.3, footer: 0.3 } },
    headerFooter: { oddFooter: `&L${handoverReference}&RPage &P of &N` },
  });
  sheet.columns = [{ width: 6 }, { width: 16 }, { width: 46 }, { width: 12 }, { width: 9 }, { width: 13 }, { width: 15 }, { width: 16 }, ...(includeCost ? [{ width: 14 }] : [])];
  const lastCol = includeCost ? "I" : "H";
  const tableCols = includeCost ? 9 : 8;

  // Title band
  sheet.mergeCells(`A1:${lastCol}1`);
  const title = sheet.getCell("A1");
  title.value = "WILLSGROVE FARM ENTERPRISES";
  title.font = { name: "Calibri", size: 16, bold: true, color: { argb: "FFFFFFFF" } };
  title.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL_GREEN } };
  title.alignment = { vertical: "middle", indent: 1 };
  sheet.getRow(1).height = 30;
  sheet.mergeCells(`A2:${lastCol}2`);
  const subtitle = sheet.getCell("A2");
  subtitle.value = "For invoicing in SAP";
  subtitle.font = { size: 12, bold: true, color: { argb: XL_GREEN } };
  subtitle.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL_SAGE } };
  subtitle.alignment = { vertical: "middle", indent: 1 };
  sheet.getRow(2).height = 22;
  sheet.addRow([]);

  // Order summary: label/value pairs in two columns (A-B-C | D-E-F).
  const pairs: Array<[string, string, string, string]> = [
    ["File Reference", handoverReference, "Order Reference", order.reference],
    ["Customer", order.customerName, "Customer SAP Code", order.customerSapCode ?? "-"],
    ["Customer PO Reference", order.customerPoReference ?? "-", "Order Date", order.orderDate ?? "-"],
    // M57: an invoice-first order hands over the ORDERED quantities; say so, and who sent it, instead of picking.
    ["Requested Delivery", order.requestedDeliveryDate ?? "-", order.quantitiesFrom === "ORDER" ? "Sent To Invoicing By" : "Picking Authorized By", order.authorizedByName],
    [order.quantitiesFrom === "ORDER" ? "Sent To Invoicing At" : "Picking Authorized At", order.authorizedAt ? new Date(order.authorizedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" }) : "-", "Lines", String(rows.length)],
    ...(order.quantitiesFrom === "ORDER" ? ([["Quantities", "As ordered -- the warehouse form shows what was supplied", "", ""]] as Array<[string, string, string, string]>) : []),
  ];
  for (const [l1, v1, l2, v2] of pairs) {
    const r = sheet.addRow([l1, "", v1, l2, "", v2]);
    sheet.mergeCells(`A${r.number}:B${r.number}`);
    sheet.mergeCells(`D${r.number}:E${r.number}`);
    sheet.mergeCells(`F${r.number}:H${r.number}`);
    for (const c of ["A", "D"]) {
      const cell = sheet.getCell(`${c}${r.number}`);
      cell.font = { size: 9, bold: true, color: { argb: XL_MUTED } };
    }
    for (const c of ["C", "F"]) sheet.getCell(`${c}${r.number}`).font = { size: 10, bold: true };
    r.height = 18;
  }
  sheet.addRow([]);

  // Product table
  const header = sheet.addRow(["#", "SAP Item Code", "Description", "Quantity", "Unit", `Unit Price (${order.currency})`, `Line Total (${order.currency})`, "Status", ...(includeCost ? [`Unit Cost (${order.currency})`] : [])]);
  const headerRowNumber = header.number;
  header.height = 20;
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL_GREEN } };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = thinBorder();
  });

  rows.forEach((row, index) => {
    const r = sheet.addRow([
      index + 1,
      row.sapItemCode ?? "",
      row.officialDescription ?? row.originalDescription,
      quantityCell(row.quantity),
      row.unit,
      row.unitPrice == null ? "" : Number(row.unitPrice),
      row.lineTotal == null ? "" : Number(row.lineTotal),
      row.note ? "Needs attention" : "Ready",
      ...(includeCost ? [row.unitCost === null ? "" : Number(row.unitCost)] : []),
    ]);
    const fill = row.note ? XL_AMBER : index % 2 === 1 ? XL_SAGE : "FFFFFFFF";
    r.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = thinBorder();
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
      cell.font = { size: 10, color: col === 8 && row.note ? { argb: "FF9A5B00" } : undefined, bold: col === 8 && Boolean(row.note) };
      if (col === 6) cell.numFmt = "#,##0.00##";
      if (col === 7) cell.numFmt = "#,##0.00";
      if (col === 9) cell.numFmt = "#,##0.0000";
      cell.alignment = { vertical: "middle", horizontal: col === 1 || col === 5 || col === 8 ? "center" : col === 4 || col === 6 || col === 7 || col === 9 ? "right" : "left", wrapText: col === 3 };
    });
  });
  const lastDataRow = sheet.lastRow?.number ?? headerRowNumber;
  sheet.autoFilter = { from: { row: headerRowNumber, column: 1 }, to: { row: lastDataRow, column: tableCols } };
  sheet.views = [{ state: "frozen", ySplit: headerRowNumber, showGridLines: false }];
  sheet.pageSetup.printTitlesRow = `${headerRowNumber}:${headerRowNumber}`;

  // Totals per unit -- quantities in different units are never added together.
  const perUnit = new Map<string, number>();
  for (const row of rows) {
    const n = Number(row.quantity);
    if (Number.isFinite(n)) perUnit.set(row.unit, (perUnit.get(row.unit) ?? 0) + n);
  }
  sheet.addRow([]);
  const value = handoverTotal(rows);
  if (value !== null) {
    const r = sheet.addRow(["", "", `Total before VAT (${order.currency})`, "", "", "", Number(value), ""]);
    r.getCell(3).font = { bold: true, size: 11 };
    r.getCell(3).alignment = { horizontal: "right" };
    r.getCell(7).font = { bold: true, size: 11 };
    r.getCell(7).numFmt = "#,##0.00";
    r.getCell(7).border = { top: { style: "thin", color: { argb: XL_GREEN } }, bottom: { style: "double", color: { argb: XL_GREEN } } };
  }
  for (const [unit, total] of [...perUnit.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const r = sheet.addRow(["", "", `Total quantity (${unit})`, Number(total.toFixed(4)), unit, ""]);
    r.getCell(3).font = { bold: true, size: 10 };
    r.getCell(3).alignment = { horizontal: "right" };
    r.getCell(4).font = { bold: true, size: 10 };
    r.getCell(4).border = { top: { style: "thin", color: { argb: XL_GREEN } }, bottom: { style: "double", color: { argb: XL_GREEN } } };
    r.getCell(5).alignment = { horizontal: "center" };
  }

  const flagged = rows.filter((row) => row.note !== null);
  if (flagged.length > 0) {
    sheet.addRow([]);
    const t = sheet.addRow(["Lines needing attention before processing"]);
    sheet.mergeCells(`A${t.number}:${lastCol}${t.number}`);
    t.getCell(1).font = { bold: true, color: { argb: "FF9A5B00" }, size: 11 };
    t.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: XL_AMBER } };
    const h = sheet.addRow(["", "SAP Item Code", "Description", "Reason"]);
    sheet.mergeCells(`D${h.number}:${lastCol}${h.number}`);
    h.eachCell((cell) => {
      cell.font = { bold: true, size: 9, color: { argb: XL_MUTED } };
      cell.border = { bottom: { style: "thin", color: { argb: XL_LINE } } };
    });
    for (const row of flagged) {
      const r = sheet.addRow(["", row.sapItemCode ?? "", row.officialDescription ?? row.originalDescription, row.note ?? ""]);
      sheet.mergeCells(`D${r.number}:${lastCol}${r.number}`);
      r.eachCell((cell) => {
        cell.font = { size: 10 };
        cell.alignment = { vertical: "top", wrapText: true };
      });
    }
  }

  const footer = sheet.addRow([]);
  const note = sheet.addRow([`Generated ${new Date().toLocaleString("en-GB", { timeZone: "Africa/Harare" })} by Willsgrove SalesFlow. ${order.quantitiesFrom === "ORDER" ? "Quantities are as ordered." : ""}`.trim()]);
  sheet.mergeCells(`A${note.number}:${lastCol}${note.number}`);
  note.getCell(1).font = { italic: true, size: 8, color: { argb: XL_MUTED } };
  void footer;

  // Same root cause as lib/extraction/deterministic/excel.ts's read-side
  // cast (Milestone 2A): exceljs's own `index.d.ts` declares a bogus
  // ambient global `interface Buffer extends ArrayBuffer {}` that merges
  // with @types/node's real, generic `Buffer<TArrayBuffer>` global
  // interface. `writeBuffer()`'s declared return type is that broken
  // merged type, not a real Buffer -- `skipLibCheck` doesn't help here
  // either, for the same reason it didn't on the read side. Narrowly
  // scoped to this one call site; the value really is a Buffer at
  // runtime.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const written = (await workbook.xlsx.writeBuffer()) as any;
  return Buffer.from(written);
}

const MAX_REFERENCE_ATTEMPTS = 5;

export async function generateHandover(
  orderId: string,
  actorId: string,
  format: HandoverFormatValue,
  options?: { isDemo?: boolean; includeCost?: boolean }
): Promise<GenerateHandoverResult> {
  // The caller (the route) has already checked the prices permission; this module never decides who may see costs.
  const includeCost = options?.includeCost === true;
  const built = await buildHandoverRows(orderId, { includeCost });
  if (!built.ok) {
    return built;
  }
  const { order: orderInfo, rows, omittedLineCount } = built;

  const matchedLineCount = rows.filter((row) => row.matched).length;
  const unmatchedLineCount = rows.length - matchedLineCount;
  const isDemo = options?.isDemo ?? false;
  const storage = getStorageDriver();

  for (let attempt = 0; attempt < MAX_REFERENCE_ATTEMPTS; attempt++) {
    const reference = generateHandoverReference();

    let storageKey: string | null = null;
    let originalFileName: string | null = null;
    let mimeType: string | null = null;
    let fileSize: number | null = null;
    let clipboardText: string | undefined;

    if (format === "EXCEL") {
      const buffer = await buildExcelBuffer(orderInfo, rows, reference, { includeCost });
      const stored = await storage.put(buffer, "xlsx");
      storageKey = stored.storageKey;
      originalFileName = `${orderInfo.reference}-invoicing${includeCost ? "-with-cost" : ""}.xlsx`;
      mimeType = EXCEL_MIME_TYPE;
      fileSize = stored.fileSize;
    } else if (format === "CSV") {
      const buffer = Buffer.from(rowsToCsvText(rows, { includeCost }), "utf-8");
      const stored = await storage.put(buffer, "csv");
      storageKey = stored.storageKey;
      originalFileName = `${orderInfo.reference}-handover${includeCost ? "-with-cost" : ""}.csv`;
      mimeType = CSV_MIME_TYPE;
      fileSize = stored.fileSize;
    } else {
      clipboardText = rowsToClipboardText(rows, { includeCost });
    }

    try {
      const handover = await prisma.$transaction(async (tx) => {
        const created = await tx.orderHandover.create({
          data: {
            orderId,
            pickingSessionId: orderInfo.pickingSessionId,
            reference,
            format,
            generatedById: actorId,
            lineCount: rows.length,
            matchedLineCount,
            unmatchedLineCount,
            storageKey,
            originalFileName,
            mimeType,
            fileSize: fileSize != null ? BigInt(fileSize) : null,
            isDemo,
            totalAmount: handoverTotal(rows),
            currencyCode: orderInfo.currency,
            includesCost: includeCost,
          },
          select: { id: true, reference: true, createdAt: true },
        });

        // Once-only marker: the FIRST handover of any format is "when this
        // order was first handed to SAP" -- a later regeneration (a
        // correction, a different format) never bumps it forward.
        await tx.customerOrder.updateMany({
          where: { id: orderId, handedToSapAt: null },
          data: { handedToSapAt: new Date() },
        });

        await tx.auditEvent.create({
          data: {
            actorId,
            action: "ORDER_HANDOVER_GENERATED",
            entityType: "OrderHandover",
            entityId: created.id,
            afterData: {
              orderId,
              format,
              reference,
              pickingSessionId: orderInfo.pickingSessionId,
              lineCount: rows.length,
              matchedLineCount,
              unmatchedLineCount,
              omittedLineCount,
              includesCost: includeCost,
            },
          },
        });

        return created;
      }, TRANSACTION_OPTIONS);

      return {
        ok: true,
        handover: {
          id: handover.id,
          reference: handover.reference ?? reference,
          format,
          lineCount: rows.length,
          matchedLineCount,
          unmatchedLineCount,
          omittedLineCount,
          includesCost: includeCost,
          createdAt: handover.createdAt.toISOString(),
          totalAmount: handoverTotal(rows),
          originalFileName: originalFileName ?? undefined,
          downloadUrl: storageKey ? `/api/orders/${orderId}/handover/${handover.id}/download` : undefined,
          clipboardText,
        },
      };
    } catch (error) {
      // The bytes (if any) are already on disk at this point -- same
      // orphan-avoidance pattern as app/api/orders/[id]/documents/route.ts.
      if (storageKey) {
        await storage.delete(storageKey).catch(() => {});
      }

      const target = isUniqueViolation(error) ? (error as Prisma.PrismaClientKnownRequestError).meta?.target : undefined;
      const targetsReference = Array.isArray(target) && target.includes("reference");
      if (targetsReference) {
        // Astronomically unlikely collision on the generated Handover
        // Reference (same odds as lib/orders.ts's own reference retry) --
        // retry with a freshly generated one rather than failing the
        // whole generation.
        continue;
      }

      throw error;
    }
  }

  return {
    ok: false,
    status: 500,
    message: "Could not generate a unique Handover Reference after several attempts. Please try again.",
  };
}
