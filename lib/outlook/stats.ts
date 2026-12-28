/**
 * Milestone 71 -- the statistics behind the business outlook (pure: no I/O, no clock).
 *
 * A forecast here is a small, checkable calculation, never a model nobody can explain. Four simple methods are tried
 * on the business's own past: each earlier week is forecast using only the weeks before it, and the misses are
 * measured. The method that missed least is used, and the range shown is taken from its own past misses. With too few
 * weeks there is no forecast, only the reason.
 */
export const HORIZON = 4;
/** Position of next week in `points`: 0 is the current week, which is not complete and so is itself forecast. */
export const NEXT_WEEK = 1;
/** Complete weeks needed before anything is forecast. */
export const MIN_WEEKS = 8;
/** Weeks a method needs before its first test. */
const WARM_UP = 3;
/** The plain average is kept unless another method missed at least this much less. */
const CLEARLY_BETTER = 0.95;

export type MethodKey = "average4" | "last" | "smoothed" | "trend";
export const METHOD_LABELS: Record<MethodKey, string> = {
  average4: "the average of the last 4 weeks",
  last: "the last week repeated",
  smoothed: "a weighted average, recent weeks counting more",
  trend: "a straight line through the last 8 weeks",
};

export type Confidence = "HIGH" | "MEDIUM" | "LOW";
export const CONFIDENCE_LABELS: Record<Confidence, string> = { HIGH: "High", MEDIUM: "Medium", LOW: "Low" };

export type ForecastPoint = { expected: number; low: number; high: number };
export type Forecast =
  | { ok: false; reason: string; weeks: number }
  | {
      ok: true;
      weeks: number;
      method: MethodKey;
      points: ForecastPoint[];
      /** All the weeks ahead together. Its range is measured on past 4-week totals, or null when there are too few. */
      total: { expected: number; low: number | null; high: number | null };
      /** Mean miss of the one-week-ahead tests, and the same as a share of the average week. */
      averageMiss: number;
      missPercent: number | null;
      tests: number;
      confidence: Confidence;
    };

const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const round = (n: number) => Math.round(n * 100) / 100;

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The value that `share` of future misses should stay within, given these past misses (rounded up, never down). */
export function missWithin(misses: readonly number[], share: number): number {
  const s = [...misses].sort((a, b) => a - b);
  return s[Math.min(s.length, Math.ceil(share * (s.length + 1))) - 1]!;
}

/** Forecast `h` weeks after the end of `past`. A quantity or a sale is never negative. */
export function project(method: MethodKey, past: readonly number[], h: number): number {
  if (method === "last") return past.at(-1)!;
  if (method === "average4") return mean(past.slice(-4));
  if (method === "smoothed") return past.slice(1).reduce((level, x) => 0.3 * x + 0.7 * level, past[0]!);
  const w = past.slice(-8);
  const xMean = (w.length - 1) / 2;
  const yMean = mean(w);
  const sxx = w.reduce((s, _, i) => s + (i - xMean) ** 2, 0);
  const slope = sxx === 0 ? 0 : w.reduce((s, y, i) => s + (i - xMean) * (y - yMean), 0) / sxx;
  return Math.max(0, yMean + slope * (w.length - 1 + h - xMean));
}

function pastMisses(method: MethodKey, series: readonly number[], h: number): number[] {
  const out: number[] = [];
  for (let end = WARM_UP; end + h <= series.length; end++) out.push(Math.abs(series[end + h - 1]! - project(method, series.slice(0, end), h)));
  return out;
}

function pastTotalMisses(method: MethodKey, series: readonly number[]): number[] {
  const out: number[] = [];
  for (let end = WARM_UP; end + HORIZON <= series.length; end++) {
    let guess = 0;
    let real = 0;
    for (let h = 1; h <= HORIZON; h++) {
      guess += project(method, series.slice(0, end), h);
      real += series[end + h - 1]!;
    }
    out.push(Math.abs(real - guess));
  }
  return out;
}

/** `series`: one figure per complete week, oldest first, starting at the first week with a record. */
export function forecastWeeks(series: readonly number[]): Forecast {
  if (series.length < MIN_WEEKS) return { ok: false, weeks: series.length, reason: `${series.length} complete week${series.length === 1 ? "" : "s"} of records; at least ${MIN_WEEKS} are needed.` };
  const average = mean(series);
  if (average <= 0) return { ok: false, weeks: series.length, reason: "Every week is zero." };

  const missOf = (m: MethodKey) => mean(pastMisses(m, series, 1));
  let method: MethodKey = "average4";
  let best = missOf(method);
  for (const m of ["last", "smoothed", "trend"] as const) {
    const miss = missOf(m);
    if (miss < best * CLEARLY_BETTER) {
      method = m;
      best = miss;
    }
  }

  const oneAhead = pastMisses(method, series, 1);
  const points: ForecastPoint[] = [];
  let width = 0;
  for (let h = 1; h <= HORIZON; h++) {
    const misses = pastMisses(method, series, h);
    // Further ahead is never shown as more certain than nearer.
    if (misses.length >= 5) width = Math.max(width, missWithin(misses, 0.8));
    const expected = project(method, series, h);
    points.push({ expected: round(expected), low: round(Math.max(0, expected - width)), high: round(expected + width) });
  }
  const expectedTotal = points.reduce((s, p) => s + p.expected, 0);
  const totals = pastTotalMisses(method, series);
  const spread = totals.length >= 5 ? missWithin(totals, 0.8) : null;
  const missPercent = (mean(oneAhead) / average) * 100;
  return {
    ok: true,
    weeks: series.length,
    method,
    points,
    total: { expected: round(expectedTotal), low: spread === null ? null : round(Math.max(0, expectedTotal - spread)), high: spread === null ? null : round(expectedTotal + spread) },
    averageMiss: round(mean(oneAhead)),
    missPercent: Math.round(missPercent),
    tests: oneAhead.length,
    confidence: series.length >= 26 && missPercent <= 15 ? "HIGH" : series.length >= 12 && missPercent <= 35 ? "MEDIUM" : "LOW",
  };
}
