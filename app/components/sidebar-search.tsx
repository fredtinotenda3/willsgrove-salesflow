"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { KIND_LABELS, KIND_ORDER, MIN_TERM, normaliseTerm, type SearchHit, type SearchResult } from "@/lib/search/terms";

/**
 * Milestone 45 -- the sidebar search box. Typing shows the first matches (debounced, server-side, no cost data);
 * Enter opens the full results page. Arrow keys move through the matches; Escape closes the list.
 */
export function SidebarSearch() {
  const router = useRouter();
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [active, setActive] = useState(-1);
  const term = normaliseTerm(q);

  useEffect(() => {
    if (!term) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setState("loading");
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctrl.signal, cache: "no-store" });
        const data = (await res.json()) as { success?: boolean; result?: SearchResult };
        if (!res.ok || !data.success || !data.result) throw new Error("search failed");
        setResult(data.result);
        setActive(-1);
        setState("idle");
      } catch (e) {
        if ((e as Error).name !== "AbortError") setState("error");
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [term]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const flat: SearchHit[] = term && result && result.term === term ? KIND_ORDER.flatMap((k) => result.hits[k].slice(0, 3)) : [];
  const go = (href: string) => {
    setOpen(false);
    setQ("");
    router.push(href);
  };

  return (
    <div ref={box} className="relative">
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (active >= 0 && flat[active]) go(flat[active].href);
          else if (term) go(`/search?q=${encodeURIComponent(term)}`);
        }}
      >
        <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.06] px-3 py-2 text-white/70 focus-within:border-[#D7F36B]/60">
          <Search size={15} aria-hidden className="shrink-0" />
          <span className="sr-only">Search orders, customers, products and trips</span>
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              else if (e.key === "ArrowDown" && flat.length) {
                e.preventDefault();
                setOpen(true);
                setActive((i) => (i + 1) % flat.length);
              } else if (e.key === "ArrowUp" && flat.length) {
                e.preventDefault();
                setActive((i) => (i <= 0 ? flat.length - 1 : i - 1));
              }
            }}
            type="search"
            placeholder="Search orders, customers…"
            autoComplete="off"
            role="combobox"
            aria-expanded={open && Boolean(term)}
            aria-controls={listId}
            aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
            className="w-full bg-transparent text-[13px] text-white placeholder:text-white/45 focus:outline-none"
          />
        </label>
      </form>

      {open && q.trim().length > 0 ? (
        <div id={listId} role="listbox" className="absolute left-0 right-0 z-50 mt-1 max-h-96 overflow-y-auto rounded-lg border border-[#E8EBE6] bg-white p-1 text-left text-[#17251E] shadow-lg">
          {!term ? (
            <p className="px-3 py-2 text-xs text-[#5E6B63]">Type at least {MIN_TERM} characters.</p>
          ) : state === "error" ? (
            <p className="px-3 py-2 text-xs text-red-700">Search is unavailable right now. Try again.</p>
          ) : !result || result.term !== term ? (
            <p className="px-3 py-2 text-xs text-[#5E6B63]">Searching…</p>
          ) : flat.length === 0 ? (
            <p className="px-3 py-2 text-xs text-[#5E6B63]">Nothing matches “{term}”.</p>
          ) : (
            <>
              {KIND_ORDER.filter((k) => result.hits[k].length).map((k) => (
                <div key={k} className="py-1">
                  <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wide text-[#5E6B63]">{KIND_LABELS[k]}</p>
                  {result.hits[k].slice(0, 3).map((h) => {
                    const i = flat.indexOf(h);
                    return (
                      <button
                        key={h.id}
                        id={`${listId}-${i}`}
                        role="option"
                        aria-selected={i === active}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => go(h.href)}
                        className={`block w-full rounded-md px-3 py-1.5 text-left ${i === active ? "bg-[#F1F5EE]" : "hover:bg-[#F7F8F6]"}`}
                      >
                        <span className="block truncate text-xs font-semibold">{h.label}</span>
                        <span className="block truncate text-[11px] text-[#5E6B63]">{h.detail}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => go(`/search?q=${encodeURIComponent(term)}`)} className="mt-1 block w-full rounded-md border-t border-[#E8EBE6] px-3 py-2 text-left text-xs font-semibold text-[#28583F] hover:bg-[#F7F8F6]">
                All results for “{term}”
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
