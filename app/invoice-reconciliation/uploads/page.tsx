import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/prisma";
import { Trail } from "@/components/system/trail";
import { PageHeader } from "@/components/system/page-header";
import Sidebar from "../../components/sidebar";
import { InvoiceUploadForm } from "./upload-form";
import { BatchVerify } from "./batch-verify";
import { buildBatchRows } from "@/lib/invoice-documents/batch";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";

/**
 * Milestone 50 -- uploaded SAP invoices: upload a new one, and the list of documents waiting for verification,
 * verified and rejected. Any signed-in user can upload and see the list; verifying is restricted on the next page.
 */
export const instant = false;

const STATUS_TEXT: Record<string, { label: string; style: string }> = {
  UPLOADED: { label: "Uploaded", style: "bg-gray-100 text-gray-700" },
  READ: { label: "Read, to verify", style: "bg-amber-50 text-amber-800" },
  READ_FAILED: { label: "Not read, type it in", style: "bg-orange-50 text-orange-800" },
  VERIFIED: { label: "Verified", style: "bg-emerald-50 text-emerald-800" },
  REJECTED: { label: "Rejected", style: "bg-red-50 text-red-700" },
};

type Reading = { invoiceNumber?: string | null; customerName?: string | null; customerCode?: string | null; total?: string | null; currency?: string | null };

export default async function InvoiceUploadsPage({ searchParams }: { searchParams: Promise<{ orderId?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { orderId } = await searchParams;
  const order = orderId ? await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { id: true, reference: true, customerPoReference: true } }).catch(() => null) : null;

  const [open, closed] = await Promise.all([
    prisma.invoiceDocument.findMany({ where: { status: { in: ["UPLOADED", "READ", "READ_FAILED"] } }, orderBy: { createdAt: "asc" }, take: 100, include: { uploadedBy: { select: { name: true } } } }),
    prisma.invoiceDocument.findMany({ where: { status: { in: ["VERIFIED", "REJECTED"] } }, orderBy: { updatedAt: "desc" }, take: 30, include: { uploadedBy: { select: { name: true } }, sapInvoice: { select: { id: true, sapDocNum: true } } } }),
  ]);
  const batch = (await mayVerifyInvoices(user)) ? await buildBatchRows(open.filter((d) => d.status === "READ")) : [];
  const when = (d: Date) => d.toLocaleString("en-GB", { timeZone: "Africa/Harare", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const summary = (x: unknown) => {
    const r = ((x as { reading?: Reading } | null)?.reading ?? {}) as Reading;
    return [r.invoiceNumber, r.customerName ?? r.customerCode, r.total ? `${r.currency ?? ""} ${r.total}`.trim() : null].filter(Boolean).join(" · ") || "—";
  };

  const row = (d: (typeof open)[number] | (typeof closed)[number]) => (
    <li key={d.id}>
      <Link href={`/invoice-reconciliation/uploads/${d.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-[#F7F8F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#173D2E]">
        <span>
          <span className="block text-sm font-semibold text-[#17251E]">{summary(d.extraction)}</span>
          <span className="block text-xs text-[#5E6B63]">
            {d.originalFileName} · uploaded by {d.uploadedBy.name}, {when(d.createdAt)}
          </span>
        </span>
        <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${STATUS_TEXT[d.status]?.style}`}>{STATUS_TEXT[d.status]?.label}</span>
      </Link>
    </li>
  );

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Invoice and compare", "Invoice reconciliation", "Uploaded SAP invoices"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Uploaded SAP invoices</h2>
          </div>
        </header>
        <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
          <PageHeader
            title="Upload an SAP invoice"
            purpose="Save the invoice from SAP as a PDF (a scan works too) and upload it. It is read, checked, and then verified by a person before it counts."
          />
          {order ? (
            <p className="rounded-lg border border-[#D9E2D3] bg-[#F7FAF4] px-4 py-2 text-sm text-[#17251E]">
              Uploading for order <span className="font-semibold">{order.reference}</span>
              {order.customerPoReference ? ` (PO ${order.customerPoReference})` : ""}. The invoice is still matched by its customer code and Reference.
            </p>
          ) : null}
          <InvoiceUploadForm orderId={order?.id ?? null} />
          {batch.length > 1 ? <BatchVerify key={batch.map((b) => b.id).join()} rows={batch} /> : null}

          <section aria-labelledby="open-docs" className="rounded-xl border border-[#E8EBE6] bg-white">
            <h3 id="open-docs" className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
              Waiting for verification ({open.length})
            </h3>
            {open.length === 0 ? <p className="px-4 py-4 text-sm text-[#5E6B63]">Nothing waiting.</p> : <ul className="divide-y divide-[#F0F2EE]">{open.map(row)}</ul>}
          </section>

          <section aria-labelledby="closed-docs" className="rounded-xl border border-[#E8EBE6] bg-white">
            <h3 id="closed-docs" className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
              Recently verified or rejected
            </h3>
            {closed.length === 0 ? <p className="px-4 py-4 text-sm text-[#5E6B63]">None yet.</p> : <ul className="divide-y divide-[#F0F2EE]">{closed.map(row)}</ul>}
          </section>
        </div>
      </main>
    </div>
  );
}
