"use client";

import type { EChartsCoreOption, EChartsType } from "echarts/core";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Milestone 92 -- the one place that talks to ECharts: loads it, draws, follows the width of its box, scales on
 * paper, and cleans up. `label` is what a screen reader hears; `table` holds the same numbers, one click away for everyone
 * and shown by itself when the chart cannot be drawn, so no figure exists only as a picture.
 */
export function EChart({ option, height, label, table, onPick }: { option: EChartsCoreOption; height: number; label: string; table: ReactNode; onPick?: (index: number, series: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const pick = useRef(onPick);
  const latest = useRef(option);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    pick.current = onPick;
    latest.current = option;
    chart.current?.setOption(option, { notMerge: true });
  }, [option, onPick]);

  useEffect(() => {
    let gone = false;
    let stop = () => {};
    import("./engine")
      .then(({ init }) => {
        const element = box.current;
        if (gone || !element) return;
        // ECharts measures its labels itself and needs the real font: "inherit" is measured wrong and cuts them off.
        const made = init(element, { textStyle: { fontFamily: getComputedStyle(element).fontFamily } }, { renderer: "svg" });
        chart.current = made;
        made.on("click", (e) => pick.current?.(e.dataIndex, e.seriesIndex ?? 0));
        // Paper is narrower than the screen and nothing redraws in time for it. With a view box the drawing scales instead.
        made.on("rendered", () => { element.querySelector("svg")?.setAttribute("viewBox", `0 0 ${made.getWidth()} ${made.getHeight()}`); });
        const watch = new ResizeObserver(() => made.resize());
        watch.observe(element);
        made.setOption(latest.current);
        stop = () => { watch.disconnect(); made.dispose(); chart.current = null; };
        setState("ready");
      })
      .catch((error: unknown) => { console.error("The chart could not be loaded:", error); if (!gone) setState("failed"); });
    return () => { gone = true; stop(); };
  }, []);

  return (
    <figure className="min-w-0">
      {state === "failed" ? <p role="alert" className="mb-2 text-xs font-semibold text-red-800">The chart could not be drawn. The numbers are below.</p> : (
        <div className="relative print:h-auto!" style={{ height }}>
          {state === "loading" ? <div aria-hidden className="absolute inset-0 animate-pulse rounded-lg bg-[#F1F4F1] motion-reduce:animate-none" /> : null}
          <div ref={box} role="img" aria-label={label} className="h-full w-full overflow-hidden print:h-auto! print:[&_svg]:static! print:[&_svg]:h-auto! print:[&_svg]:w-full! print:[&>div]:h-auto! print:[&>div]:w-full!" />
        </div>
      )}
      <details open={state === "failed" ? true : undefined} className="mt-1 text-xs" data-print-hide>
        <summary className="w-fit cursor-pointer rounded font-semibold text-[#28583F] hover:underline">See the numbers</summary>
        <div className="mt-2 max-h-72 overflow-auto">{table}</div>
      </details>
    </figure>
  );
}
