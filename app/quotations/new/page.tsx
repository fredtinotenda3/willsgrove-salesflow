import { Trail } from "@/components/system/trail";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import Sidebar from "../../components/sidebar";
import NewQuotationForm from "./new-quotation-form";
import { getSettingValues } from "@/lib/admin/settings-store";

/**
 * Milestone 7. /quotations/new -- quotation creation (spec section 3):
 * header + an initial set of lines (catalogued SAP products or clearly-
 * marked unlisted/requested items). A quotation can also be created with
 * zero lines and built up afterwards from the detail page's DRAFT line
 * editor -- this form's own "at least one line" nudge is a UX default,
 * not a hard requirement (lib/quotations/create.ts accepts an empty
 * `lines` array).
 *
 * export const instant = false: this page calls getCurrentUser()
 * (lib/auth/current-user.ts), which reads the request's session cookie
 * via cookies() -- a per-request dynamic API. With Cache Components
 * enabled (next.config.ts), Next.js otherwise tries to prerender this
 * page's static shell and fails the production build with "uncached or
 * runtime data accessed outside of <Suspense>". Every other
 * authenticated page in this app (see e.g. app/deliveries/page.tsx,
 * app/lost-sales/page.tsx) already opts out the same way; this route
 * was simply missing it.
 */
export const instant = false;

export default async function NewQuotationPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const settings = await getSettingValues();

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Quotations", "New"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">New Quotation</h2>
          </div>
        </header>
        <div className="p-8">
          {/* Milestone 12 (Sales Performance Intelligence). No longer
              passes defaultSalespersonId={user.id} -- the form's own
              picker now starts blank, never pre-filled to the preparer,
              so a submission actually reflects a deliberate choice (or
              the deliberate absence of one) rather than an unconfirmed
              default. See new-quotation-form.tsx and
              lib/quotations/create.ts's salespersonAssignment audit
              provenance. */}
          <NewQuotationForm defaultValidityDays={settings["quotation.defaultValidityDays"]} />
        </div>
      </main>
    </div>
  );
}
