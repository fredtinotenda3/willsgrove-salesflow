import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/prisma";
import { isValidId } from "@/lib/http";
import { Trail } from "@/components/system/trail";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { startingReading } from "@/lib/invoice-documents/service";
import Sidebar from "../../../components/sidebar";
import { VerifyForm } from "./verify-form";

/** Milestone 50 -- one uploaded SAP invoice: verify it (or see how it was closed). */
export const instant = false;

export default async function InvoiceDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  if (!isValidId(id)) notFound();
  const doc = await prisma.invoiceDocument.findUnique({
    where: { id },
    include: { uploadedBy: { select: { name: true } }, reviewedBy: { select: { name: true } }, sapInvoice: { select: { id: true, sapDocNum: true } } },
  });
  if (!doc) notFound();
  const canVerify = await mayVerifyInvoices(user);
  const closed = doc.status === "VERIFIED" || doc.status === "REJECTED";
  const when = (d: Date | null) => (d ? d.toLocaleString("en-GB", { timeZone: "Africa/Harare" }) : "");

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Invoice and compare", "Invoice reconciliation", "Uploaded SAP invoices", doc.originalFileName]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">{closed ? "Uploaded SAP invoice" : "Verify SAP invoice"}</h2>
          </div>
        </header>
        <div className="space-y-4 p-4 sm:p-8">
          <p className="text-xs text-[#5E6B63]">
            {doc.originalFileName} · uploaded by {doc.uploadedBy.name}, {when(doc.createdAt)} (Harare)
          </p>
          {doc.status === "VERIFIED" ? (
            <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              Verified by {doc.reviewedBy?.name ?? "—"} on {when(doc.reviewedAt)}.{" "}
              {doc.sapInvoice ? (
                <Link href={`/invoice-reconciliation/${doc.sapInvoice.id}`} className="font-semibold underline">
                  Open SAP invoice {doc.sapInvoice.sapDocNum}
                </Link>
              ) : null}
            </p>
          ) : doc.status === "REJECTED" ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
              Rejected by {doc.reviewedBy?.name ?? "—"} on {when(doc.reviewedAt)}: {doc.rejectionReason}
            </p>
          ) : (
            <VerifyForm
              docId={doc.id}
              fileUrl={`/api/invoice-documents/${doc.id}/file`}
              mimeType={doc.mimeType}
              initial={startingReading(doc.extraction)}
              readError={doc.status === "READ_FAILED" ? `${doc.extractionError ?? "The document could not be read."} Type the invoice in from the document.` : null}
              canVerify={canVerify}
            />
          )}
          {closed ? (
            <a href={`/api/invoice-documents/${doc.id}/file`} target="_blank" rel="noreferrer" className="inline-block text-sm font-semibold text-[#28583F] underline">
              Open the original document
            </a>
          ) : null}
        </div>
      </main>
    </div>
  );
}
