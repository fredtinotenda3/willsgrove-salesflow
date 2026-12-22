import Link from "next/link";
import type { DirectorBrief } from "@/lib/director/brief";
import { CompletenessMeter, MoneyLadder, MoneyPanel, NeedsYouList } from "@/components/briefing/primitives";

/**
 * Milestone 41 -- the top of the Director page: a two-minute brief written from fixed templates (each sentence links
 * to its evidence), the money ladder, "Needs you" and the completeness meter, then the Money panel. Cost and
 * contribution only arrive here when the server decided the viewer may see them.
 */
export function DirectorBriefView({ brief, title }: { brief: DirectorBrief; title: string }) {
  return (
    <div className="space-y-5 rounded-2xl bg-[#F6F4EF] p-3 sm:p-5 print:bg-white print:p-0">
      <section id="b-brief" aria-labelledby="brief-h" className="scroll-mt-28 rounded-xl border border-stone-200 bg-white p-4 sm:p-5">
        <h2 id="brief-h" className="text-base font-bold text-[#17251E] sm:text-lg">Two-minute brief · {title}</h2>
        <ul className="mt-3 space-y-2">
          {brief.sentences.map((s, i) => (
            <li key={i} className="flex gap-2 text-sm leading-6 text-stone-800">
              <span aria-hidden className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1F5135]" />
              <span>
                {s.text}{" "}
                {s.href ? (
                  <Link href={s.href} className="whitespace-nowrap font-semibold text-[#1F5135] underline decoration-[#1F5135]/30 underline-offset-2 hover:decoration-[#1F5135] print:hidden">
                    Show the lines
                  </Link>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        {!brief.canSeeCosts ? <p className="mt-3 text-xs text-stone-500">Cost, margin and contribution are hidden: they need the prices permission.</p> : null}
      </section>

      <MoneyLadder steps={brief.ladder} />

      <div className="grid gap-4 xl:grid-cols-12">
        <div className="xl:col-span-8">
          <NeedsYouList rows={brief.needsYou} />
        </div>
        <div className="xl:col-span-4">
          <CompletenessMeter c={brief.completeness} />
        </div>
      </div>

      <MoneyPanel figures={brief.money} />
    </div>
  );
}
