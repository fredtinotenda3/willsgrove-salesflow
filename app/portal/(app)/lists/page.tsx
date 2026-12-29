import { requirePortalPage } from "@/lib/portal/guard";
import { getSavedList, listSavedLists } from "@/lib/portal/lists";
import { portalDateTime, portalQuantity } from "@/lib/portal/format";
import { PortalFrame } from "../../_components/frame";
import { ListActions } from "../../_components/list-actions";

/** Milestone 55 -- this login's saved lists. A list holds products and quantities only, never prices or dates. */
export const instant = false;

export default async function PortalListsPage() {
  const principal = await requirePortalPage();
  const summaries = await listSavedLists(principal);
  const lists = (await Promise.all(summaries.map((s) => getSavedList(principal, s.id)))).filter((l): l is NonNullable<typeof l> => l !== null);
  return (
    <PortalFrame principal={principal} active="lists">
      <h1 className="text-lg font-bold text-[#17251E]">Saved lists</h1>
      <p className="text-sm text-[#5E6B63]">Save an order&apos;s products and quantities as a list from the order form, then start a new order from it here.</p>
      {lists.length === 0 ? (
        <p className="mt-3 rounded-lg border border-[#E1E7E2] bg-white px-4 py-3 text-sm text-[#5E6B63]">No lists yet. On the order form, choose &ldquo;Save as a list&rdquo;.</p>
      ) : (
        <ul className="mt-3 space-y-4">
          {lists.map((l) => {
            const s = summaries.find((x) => x.id === l.id)!;
            const gone = l.lines.filter((x) => !x.orderable).length;
            return (
              <li key={l.id} className="rounded-lg border border-[#E1E7E2] bg-white px-4 py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-bold text-[#17251E]">{l.name}</h2>
                    <p className="text-sm text-[#5E6B63]">
                      {l.lines.length} product{l.lines.length === 1 ? "" : "s"} · saved {portalDateTime(s.updatedAt)}
                      {gone ? ` · ${gone} no longer available (left out when you order)` : ""}
                    </p>
                  </div>
                  <ListActions listId={l.id} name={l.name} />
                </div>
                <ul className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                  {l.lines.map((x) => (
                    <li key={x.productId} className={x.orderable ? "text-[#17251E]" : "text-[#5E6B63] line-through"}>
                      {x.name} — {portalQuantity(x.quantity)} {x.unit}
                      {!x.orderable ? <span className="sr-only"> (no longer available)</span> : null}
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </PortalFrame>
  );
}
