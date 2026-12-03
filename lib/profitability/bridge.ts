/** Milestone 17D -- waterfall (bridge) geometry (pure, no runtime dependencies; safe in client components). */

export type WaterfallStep = { label: string; value: number; kind: "total" | "decrease" };

/** Floating-bar geometry for a bridge: a total resets the level, a decrease floats down from it. */
export function bridgeBars(steps: readonly WaterfallStep[]) {
  const out: { label: string; base: number; bar: number; value: number; kind: WaterfallStep["kind"] }[] = [];
  let level = 0;
  for (const s of steps) {
    if (s.kind === "total") {
      level = s.value;
      out.push({ label: s.label, base: 0, bar: s.value, value: s.value, kind: s.kind });
    } else {
      const top = level;
      level -= s.value;
      out.push({ label: s.label, base: Math.min(top, level), bar: Math.abs(s.value), value: -s.value, kind: s.kind });
    }
  }
  return out;
}
