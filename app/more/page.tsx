import Link from "next/link";
import { redirect } from "next/navigation";
import { Trail } from "@/components/system/trail";
import { getCurrentUser } from "@/lib/auth/current-user";
import { OTHER_PAGES, visibleItems } from "@/lib/ui/navigation";
import Sidebar from "../components/sidebar";

/** Milestone 67 -- the pages that are not on the menu. Each page still checks its own permission. */
export const instant = false;

export default async function MorePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="flex h-[76px] flex-col justify-center border-b border-[#E8EBE6] bg-white px-8">
          <Trail parts={["Set up", "Other pages"]} />
          <h1 className="mt-1 text-lg font-bold text-[#17251E]">Other pages</h1>
        </header>
        <div className="grid items-start gap-4 p-4 lg:grid-cols-3 lg:p-6">
          {OTHER_PAGES.map((group) => (
            <section key={group.title} className="rounded-xl border border-[#E8EBE6] bg-white">
              <h2 className="px-4 py-2.5 text-sm font-bold text-[#17251E]">{group.title}</h2>
              <ul className="divide-y divide-[#EEF1ED] border-t border-[#EEF1ED]">
                {visibleItems(group, user.role).map((p) => (
                  <li key={p.href}>
                    <Link href={p.href} className="block px-4 py-2 hover:bg-[#F7FAF4]">
                      <span className="block text-sm font-semibold text-[#28583F]">{p.name}</span>
                      <span className="block text-xs text-[#5E6B63]">{p.note}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}
