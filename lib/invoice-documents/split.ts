import "server-only";
import { PDFDocument } from "pdf-lib";

/** Milestone 59 -- one PDF per invoice, holding exactly that invoice's original pages. */
export async function splitPdf(source: Buffer, pageGroups: readonly (readonly number[])[]): Promise<Buffer[]> {
  const src = await PDFDocument.load(source);
  const out: Buffer[] = [];
  for (const pages of pageGroups) {
    const doc = await PDFDocument.create();
    for (const page of await doc.copyPages(src, [...pages])) doc.addPage(page);
    out.push(Buffer.from(await doc.save()));
  }
  return out;
}
