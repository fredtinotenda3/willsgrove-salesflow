import type { ReactNode } from "react";
import { Leaf } from "lucide-react";

/** Milestone 54 -- the frame of the portal's public pages (sign in, set password). */
export function PublicShell({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F4F7F4] px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-2 text-[#173D2E]">
          <Leaf className="h-6 w-6" aria-hidden />
          <span className="text-lg font-bold">Willsgrove</span>
          <span className="text-sm text-[#5E6B63]">· Customer orders</span>
        </div>
        <div className="rounded-2xl border border-[#E1E7E2] bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-[#17251E]">{title}</h1>
          {intro ? <p className="mt-1 text-sm text-[#5E6B63]">{intro}</p> : null}
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </main>
  );
}
