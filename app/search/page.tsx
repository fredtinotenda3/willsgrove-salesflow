import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { globalSearch } from "@/lib/search/global-search";
import { KIND_LABELS, KIND_ORDER, MIN_TERM, PER_KIND, totalHits } from "@/lib/search/terms";
import { PageHeader } from "@/components/system/page-header";
import Sidebar from "../components/sidebar";

/**
 * Milestone 45 (redesign Stage 3) -- full global search results: orders, customers, products and trips, for any
 * signed-in user. Identifiers, names and statuses only; demo records excluded.
 */
export const instant = false;

const LIST_LINK: Record<string, string> = { order: "/orders", customer: "/customers", product: "/products", trip: "/trips" };

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { q = "" } = await searchParams;

  let failed = false;
  let result = null;
  try {
    result = await globalSearch(q);
  } catch (error) {
    console.error("Global search page failed:", error);
    failed = true;
  }

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
          <PageHeader title="Search" purpose="Find an order, customer, product or trip by its reference, name or code." crumbs={[{ label: "Dashboard", href: "/" }, { label: "Search" }]} />

          <form action="/search" role="search" className="flex gap-2">
            <label htmlFor="search-q" className="sr-only">Search term</label>
            <input id="search-q" name="q" type="search" defaultValue={q} placeholder="Order ref, PO, customer, item code, trip or truck" className="w-full rounded-lg border border-[#E8EBE6] bg-white px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]" />
            <button className="rounded-lg bg-[#173D2E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#28583F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">Search</button>
          </form>

          {failed ? (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">Search is unavailable right now. Try again in a moment.</p>
          ) : !result ? (
            <p className="text-sm text-[#5E6B63]">{q.trim() ? `Type at least ${MIN_TERM} characters.` : "Type a reference, name or code above."}</p>
          ) : totalHits(result) === 0 ? (
            <p className="rounded-lg border border-[#E8EBE6] bg-white px-4 py-6 text-center text-sm text-[#5E6B63]">Nothing matches “{result.term}”. Demo records are not searched.</p>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {KIND_ORDER.map((k) => (
                <section key={k} aria-labelledby={`s-${k}`} className="rounded-xl border border-[#E8EBE6] bg-white">
                  <h2 id={`s-${k}`} className="border-b border-[#E8EBE6] px-4 py-2.5 text-sm font-semibold text-[#17251E]">
                    {KIND_LABELS[k]} <span className="font-normal text-[#5E6B63]">({result.hits[k].length}{result.truncated[k] ? "+" : ""})</span>
                  </h2>
                  {result.hits[k].length === 0 ? (
                    <p className="px-4 py-3 text-xs text-[#5E6B63]">No matches.</p>
                  ) : (
                    <ul className="divide-y divide-[#F0F2EE]">
                      {result.hits[k].map((h) => (
                        <li key={h.id}>
                          <Link href={h.href} className="block px-4 py-2.5 hover:bg-[#F7F8F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#173D2E]">
                            <span className="block text-sm font-semibold text-[#17251E]">{h.label}</span>
                            <span className="block text-xs text-[#5E6B63]">{h.detail}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                  {result.truncated[k] ? (
                    <p className="border-t border-[#E8EBE6] px-4 py-2 text-xs text-[#5E6B63]">
                      Showing the first {PER_KIND}. <Link href={LIST_LINK[k]} className="font-semibold text-[#28583F] hover:underline">Narrow the search, or open the full list</Link>
                    </p>
                  ) : null}
                </section>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
