import Link from "next/link";

/** Milestone 49 (redesign Stage 5) -- a missing page or record: say so, and offer search and the dashboard. */
export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F7F8F6] p-6">
      <div className="w-full max-w-md rounded-xl border border-[#E8EBE6] bg-white p-6 shadow-sm">
        <h1 className="text-base font-bold text-[#17251E]">Not found</h1>
        <p className="mt-2 text-sm text-[#5E6B63]">This page or record does not exist, or it was removed. Check the link, or search for what you need.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href="/search" className="rounded-lg bg-[#173D2E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#28583F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">
            Search
          </Link>
          <Link href="/" className="rounded-lg border border-[#E8EBE6] px-4 py-2 text-sm font-semibold text-[#17251E] hover:bg-[#F7F8F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
            Go to the dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
