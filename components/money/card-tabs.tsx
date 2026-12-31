"use client";

import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Milestone 89 -- one card, several views of the same question, one shown at a time. */
export function CardTabs({ title, tabs, action }: { title: string; tabs: { key: string; label: string; content: ReactNode }[]; action?: ReactNode }) {
  if (tabs.length === 0) return null;
  return (
    <Tabs defaultValue={tabs[0]!.key} className="gap-4 rounded-xl border border-[#E8EBE6] bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-bold text-[#17251E]">{title}</h2>
        <div className="flex flex-wrap items-center gap-3">
          {action}
          {tabs.length > 1 ? (
            <TabsList aria-label={title} className="h-8! max-w-full justify-start overflow-x-auto bg-[#F1F4F1]">
              {tabs.map((t) => <TabsTrigger key={t.key} value={t.key} className="px-2 text-xs font-semibold focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-[#173D2E]/40 sm:px-3">{t.label}</TabsTrigger>)}
            </TabsList>
          ) : null}
        </div>
      </div>
      {tabs.map((t) => <TabsContent key={t.key} value={t.key}>{t.content}</TabsContent>)}
    </Tabs>
  );
}
