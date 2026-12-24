"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";

/**
 * Milestone 49 (redesign Stage 5) -- the error boundary for every page. Says plainly that the page failed, offers a
 * retry and a way back, and shows only the error reference Next.js gives (the `digest`, which matches the server
 * log) -- never the error message, which can hold internal details.
 */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("Page error:", error.digest ?? "(no reference)");
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F7F8F6] p-6">
      <div role="alert" className="w-full max-w-md rounded-xl border border-red-200 bg-white p-6 shadow-sm">
        <p className="flex items-center gap-2 text-base font-bold text-[#17251E]">
          <AlertTriangle className="h-5 w-5 text-red-700" aria-hidden />
          This page could not be loaded
        </p>
        <p className="mt-2 text-sm text-[#5E6B63]">
          Something went wrong while loading it. Nothing you entered was saved by this error. Try again; if it keeps happening, tell your administrator
          {error.digest ? (
            <>
              {" "}
              and give them this reference: <code className="rounded bg-[#F1F5EE] px-1 py-0.5 text-xs text-[#17251E]">{error.digest}</code>
            </>
          ) : null}
          .
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="button" onClick={() => reset()} className="rounded-lg bg-[#173D2E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#28583F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] focus-visible:ring-offset-2">
            Try again
          </button>
          <Link href="/" className="rounded-lg border border-[#E8EBE6] px-4 py-2 text-sm font-semibold text-[#17251E] hover:bg-[#F7F8F6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
            Go to the dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
