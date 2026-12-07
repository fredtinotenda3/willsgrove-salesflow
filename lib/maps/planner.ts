import { estimatedDistanceFn, round2, suggestStopOrder, tourLength, type LatLng } from "@/lib/maps/geo";

/**
 * Milestone 18 -- route planning for orders waiting to be dispatched (pure).
 *
 * 1. Sweep: every drop gets its bearing from the depot; drops are ordered by
 *    bearing starting after the widest empty gap (so a cluster is never cut
 *    in half by where the circle "starts"), then cut into `runs` consecutive
 *    groups of near-equal drop count. Drops in the same direction travel
 *    together -- the classic sweep heuristic for vehicle routing.
 * 2. Each run's stop order: nearest neighbour + 2-opt (lib/maps/geo.ts).
 *
 * Distances are ESTIMATED (straight line x road factor). Vehicle capacity
 * and product weight are not in the system, so runs are balanced by number
 * of drops only -- the plan says so. Deterministic: same input, same plan.
 */

export type PlannerDrop = { id: string; label: string; point: LatLng; detail?: string };
export type PlannedRun = { run: number; drops: PlannerDrop[]; km: number; legs: number[] };

export function bearing(from: LatLng, to: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(rad(to.lng - from.lng)) * Math.cos(rad(to.lat));
  const x = Math.cos(rad(from.lat)) * Math.sin(rad(to.lat)) - Math.sin(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.cos(rad(to.lng - from.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Drops ordered by bearing, starting just after the widest angular gap. */
export function sweepOrder(depot: LatLng, drops: readonly PlannerDrop[]): PlannerDrop[] {
  const sorted = drops.map((d) => ({ d, a: bearing(depot, d.point) })).sort((x, y) => x.a - y.a || x.d.id.localeCompare(y.d.id));
  if (sorted.length < 2) return sorted.map((s) => s.d);
  let gapAfter = sorted.length - 1;
  let widest = sorted[0].a + 360 - sorted[sorted.length - 1].a;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const gap = sorted[i + 1].a - sorted[i].a;
    if (gap > widest + 1e-9) {
      widest = gap;
      gapAfter = i;
    }
  }
  return [...sorted.slice(gapAfter + 1), ...sorted.slice(0, gapAfter + 1)].map((s) => s.d);
}

/** Splits `items` into `parts` consecutive groups whose sizes differ by at most one. */
export function splitEvenly<T>(items: readonly T[], parts: number): T[][] {
  const k = Math.max(1, Math.min(parts, items.length));
  const out: T[][] = [];
  let start = 0;
  for (let i = 0; i < k; i += 1) {
    const size = Math.floor(items.length / k) + (i < items.length % k ? 1 : 0);
    out.push(items.slice(start, start + size));
    start += size;
  }
  return out.filter((g) => g.length > 0);
}

export function planRuns(depot: LatLng, drops: readonly PlannerDrop[], runs: number, roadFactorPercent: number): PlannedRun[] {
  if (drops.length === 0) return [];
  const groups = splitEvenly(sweepOrder(depot, drops), runs);
  return groups.map((group, i) => {
    const points = [depot, ...group.map((g) => g.point)];
    const dist = estimatedDistanceFn(points, roadFactorPercent);
    const order = suggestStopOrder(group.length, dist, true);
    const ordered = order.map((idx) => group[idx - 1]);
    const legs: number[] = [];
    let prev = 0;
    for (const idx of order) {
      legs.push(round2(dist(prev, idx)));
      prev = idx;
    }
    legs.push(round2(dist(prev, 0)));
    return { run: i + 1, drops: ordered, km: round2(tourLength(order, dist, true)), legs };
  });
}

/** Suggested number of runs: the vehicles free to go out, at least 1, never more than the drops. */
export function suggestedRunCount(freeVehicles: number, drops: number): number {
  if (drops === 0) return 0;
  return Math.max(1, Math.min(freeVehicles || 1, drops));
}
