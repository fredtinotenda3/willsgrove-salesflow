import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import Sidebar from "../../components/sidebar";

/**
 * Milestone 19 -- what "Contribution per trip" means, what it leaves out, and
 * the five risks of reading it. Static; no figures here, only definitions.
 */
export const instant = false;

const RISKS: { title: string; body: string }[] = [
  { title: "Cost truth", body: "Fresh produce prices change daily and differ by supplier. Goods cost uses the latest dated purchase price on or before the trip date, and the date of that price is shown. An old date means the figure may be off." },
  { title: "Shrinkage", body: "Spoilage, trimming and over-picking in the warehouse are not captured. Only goods rejected at delivery and recorded as thrown away are written off." },
  { title: "Overheads", body: "Depreciation, insurance, driver pay beyond the allowance and warehouse costs are not counted. The figure is a contribution towards those costs, not full profit." },
  { title: "Timing", body: "A trip cost is provisional (the cash advance) until the trip is settled, then actual. Customers also pay later than they are invoiced. Every figure says Provisional or Settled; none is a cash-collected figure." },
  { title: "Cost sharing", body: "By value can flatter a cheap, heavy invoice. The default is per drop, then by value. Weight or quantity stays available as an option on the trip." },
];

export default async function ContributionGuidePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <p className="text-xs text-gray-400">Workspace / Operations / <Link href="/trips" className="hover:underline">Trips</Link> / Contribution</p>
            <h1 className="mt-1 text-lg font-bold text-[#17251E]">What &ldquo;Contribution per trip&rdquo; means</h1>
          </div>
        </header>
        <div className="max-w-3xl space-y-6 p-8 text-sm text-gray-700">
          <section className="rounded-xl border border-[#E8EBE6] bg-white p-6">
            <h2 className="text-sm font-bold text-[#17251E]">The formula</h2>
            <p className="mt-2 font-mono text-xs">Contribution = TSP − TPP − written-off goods − trip cash cost</p>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs">
              <li><b>TSP</b>: what the goods were sold for. Invoice amounts equal order amounts; any invoice whose total differs from its order is flagged.</li>
              <li><b>TPP</b>: what the goods cost to buy, from the latest dated purchase price.</li>
              <li><b>Written-off goods</b>: rejected produce that staff recorded as thrown away, at purchase cost. Rejected produce that is still good goes back to stock or is resold, with no cost.</li>
              <li><b>Trip cash cost</b>: fuel, tolls and allowance. The advance until the trip is settled, then the actual spend. It is shared across the invoices on the trip.</li>
            </ul>
            <p className="mt-3 text-xs">When some lines have no purchase cost, the screen shows <b>contribution on costed lines</b>, labelled partial, with the number of lines missing a cost. The complete figure appears only when every line is costed.</p>
          </section>
          <section className="rounded-xl border border-[#E8EBE6] bg-white p-6">
            <h2 className="text-sm font-bold text-[#17251E]">Risks when reading it</h2>
            <ol className="mt-3 space-y-3">
              {RISKS.map((r, i) => (
                <li key={r.title} className="text-xs"><span className="font-bold text-[#17251E]">{i + 1}. {r.title}.</span> {r.body}</li>
              ))}
            </ol>
          </section>
          <section className="rounded-xl border border-[#E8EBE6] bg-white p-6">
            <h2 className="text-sm font-bold text-[#17251E]">Next phase (not built yet)</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
              <li>Warehouse spoilage and shrinkage tracking.</li>
              <li>Overhead allocation, to reach full profit.</li>
              <li>Cash collected against invoiced.</li>
            </ul>
          </section>
        </div>
      </main>
    </div>
  );
}
