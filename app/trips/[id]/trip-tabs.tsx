"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * Milestone 89 -- the parts of a trip, one at a time. The open tab is in the address (#cash), so a link or a refresh
 * comes back to it. A tab with a form keeps what was typed while another tab is open (keep).
 */
export type TripTab = { key: string; label: string; count?: number; keep?: boolean; content: ReactNode };

export function TripTabs({ tabs, initial }: { tabs: TripTab[]; initial: string }) {
  const [open, setOpen] = useState(initial);
  const keys = tabs.map((t) => t.key).join("|");
  useEffect(() => {
    const read = () => {
      const wanted = window.location.hash.slice(1);
      if (keys.split("|").includes(wanted)) setOpen(wanted);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [keys]);
  const choose = (key: string) => {
    setOpen(key);
    window.history.replaceState(window.history.state, "", `#${key}`);
  };
  return (
    <Tabs value={open} onValueChange={choose} className="gap-4">
      <div className="overflow-x-auto border-b border-[#E3E8E3]">
        <TabsList variant="line" aria-label="Parts of this trip" className="h-10! gap-2 p-0">
          {tabs.map((t) => (
            <TabsTrigger key={t.key} value={t.key} className="flex-none px-3 text-[13px] font-semibold text-[#5E6B63] after:bottom-0! after:bg-[#173D2E] data-[state=active]:text-[#17251E] focus-visible:border-transparent focus-visible:bg-[#E8F0EA] focus-visible:ring-0">
              {t.label}
              {t.count !== undefined ? <span className="rounded-full bg-[#EEF1EE] px-1.5 text-[10px] tabular-nums text-[#26352D]">{t.count}</span> : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tabs.map((t) => (
        <TabsContent key={t.key} value={t.key} forceMount={t.keep ? true : undefined} className="space-y-4 data-[state=inactive]:hidden">{t.content}</TabsContent>
      ))}
    </Tabs>
  );
}
