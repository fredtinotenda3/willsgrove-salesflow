import { diffAuditEntry } from "@/lib/ui/audit-diff";

/** Milestone 43 -- an audit entry as a before / after table (no raw JSON). Server component. */
export function AuditDiff({ before, after }: { before: unknown; after: unknown }) {
  const rows = diffAuditEntry(before, after);
  if (rows.length === 0) return <p className="text-xs text-stone-600">No field changed.</p>;
  return (
    <table className="w-full text-left text-xs">
      <caption className="sr-only">Changes recorded in this audit entry</caption>
      <thead className="text-stone-600">
        <tr>
          <th scope="col" className="py-1 pr-2 font-semibold">Field</th>
          <th scope="col" className="py-1 pr-2 font-semibold">Before</th>
          <th scope="col" className="py-1 font-semibold">After</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-stone-100 align-top">
        {rows.map((r, i) => (
          <tr key={i}>
            <th scope="row" className="py-1 pr-2 font-semibold text-stone-800">{r.field}{r.kind === "note" ? <span className="ml-1 font-normal text-stone-600">(note)</span> : null}</th>
            <td className="break-all py-1 pr-2 text-stone-700">{r.kind === "note" ? "" : r.kind === "added" ? <span className="text-stone-600">— (new)</span> : <del className="decoration-red-400">{r.before}</del>}</td>
            <td className="break-all py-1 text-stone-900">{r.kind === "removed" ? <span className="text-stone-600">— (removed)</span> : <ins className="no-underline font-semibold">{r.after}</ins>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
