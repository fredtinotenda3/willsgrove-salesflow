import { createHash } from "node:crypto";

/**
 * Milestone 17B -- distances, stop ordering and insertion cost (pure).
 *
 * Every distance here carries a basis:
 *   ESTIMATED  straight line (haversine) x the configured road factor
 *   ROUTED     a routing engine's road distance (lib/maps/provider.ts)
 *   ACTUAL     odometer -- never produced here, only read from a trip
 * Nothing in this file invents a saving: optimisation returns the distance
 * of the current order AND of the suggested order, on the SAME basis, and
 * the caller shows both.
 */

export type LatLng = { lat: number; lng: number };
export type DistanceBasis = "ACTUAL" | "ROUTED" | "ESTIMATED";
export type Leg = { distanceKm: number; durationMin: number | null };

const EARTH_RADIUS_KM = 6371.0088;

export function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && !(lat === 0 && lng === 0);
}

/** Great-circle distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Straight-line legs for a path, multiplied by `roadFactorPercent / 100`
 * (setting routing.estimatedRoadFactorPercent; 100 = pure straight line).
 * Duration is unknown on this basis and returned as null, never guessed.
 */
export function estimateLegs(path: readonly LatLng[], roadFactorPercent: number): Leg[] {
  const factor = roadFactorPercent / 100;
  const legs: Leg[] = [];
  for (let i = 1; i < path.length; i += 1) legs.push({ distanceKm: round2(haversineKm(path[i - 1], path[i]) * factor), durationMin: null });
  return legs;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Stable cache key for a coordinate sequence (6 dp, order-sensitive). */
export function coordinatesHash(path: readonly LatLng[]): string {
  const text = path.map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join(";");
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Distance matrix lookup; `dist(i, j)` with index 0 = depot and 1..n = stops.
 * Kept abstract so the same optimiser runs on estimated or routed distances.
 */
export type DistanceFn = (i: number, j: number) => number;

/** Total length of depot -> order... (-> depot when `returnToDepot`). `order` holds stop indices 1..n. */
export function tourLength(order: readonly number[], dist: DistanceFn, returnToDepot: boolean): number {
  let total = 0;
  let prev = 0;
  for (const idx of order) {
    total += dist(prev, idx);
    prev = idx;
  }
  if (returnToDepot && order.length > 0) total += dist(prev, 0);
  return total;
}

/**
 * Deterministic stop-order suggestion: nearest neighbour from the depot,
 * improved by 2-opt until no reversal shortens the tour. Ties break on the
 * lower stop index, so the same input always gives the same answer.
 * Returns the suggested order of stop indices (1..n).
 */
export function suggestStopOrder(stopCount: number, dist: DistanceFn, returnToDepot: boolean): number[] {
  if (stopCount <= 1) return stopCount === 1 ? [1] : [];
  const remaining = new Set<number>();
  for (let i = 1; i <= stopCount; i += 1) remaining.add(i);
  const order: number[] = [];
  let current = 0;
  while (remaining.size > 0) {
    let best = -1;
    let bestD = Infinity;
    for (const candidate of [...remaining].sort((a, b) => a - b)) {
      const d = dist(current, candidate);
      if (d < bestD - 1e-9) {
        best = candidate;
        bestD = d;
      }
    }
    order.push(best);
    remaining.delete(best);
    current = best;
  }
  return twoOpt(order, dist, returnToDepot);
}

export function twoOpt(initial: readonly number[], dist: DistanceFn, returnToDepot: boolean): number[] {
  let order = [...initial];
  let bestLen = tourLength(order, dist, returnToDepot);
  let improved = true;
  let guard = 0;
  while (improved && guard < 1000) {
    improved = false;
    guard += 1;
    for (let i = 0; i < order.length - 1; i += 1) {
      for (let k = i + 1; k < order.length; k += 1) {
        const candidate = [...order.slice(0, i), ...order.slice(i, k + 1).reverse(), ...order.slice(k + 1)];
        const len = tourLength(candidate, dist, returnToDepot);
        if (len < bestLen - 1e-9) {
          order = candidate;
          bestLen = len;
          improved = true;
        }
      }
    }
  }
  return order;
}

/**
 * Cheapest place to insert one extra drop into an existing ordered tour and
 * the extra distance it adds (same basis as `dist`). Index `extra` is the
 * new point's index in the matrix. Used for consolidation suggestions.
 */
export function cheapestInsertion(order: readonly number[], extra: number, dist: DistanceFn, returnToDepot: boolean): { position: number; addedKm: number } {
  const base = tourLength(order, dist, returnToDepot);
  let best = { position: order.length, addedKm: Infinity };
  for (let pos = 0; pos <= order.length; pos += 1) {
    const candidate = [...order.slice(0, pos), extra, ...order.slice(pos)];
    const added = tourLength(candidate, dist, returnToDepot) - base;
    if (added < best.addedKm - 1e-9) best = { position: pos, addedKm: added };
  }
  return { position: best.position, addedKm: round2(best.addedKm) };
}

/** Builds a DistanceFn over [depot, ...stops] using haversine x road factor. */
export function estimatedDistanceFn(points: readonly LatLng[], roadFactorPercent: number): DistanceFn {
  const factor = roadFactorPercent / 100;
  const cache = new Map<string, number>();
  return (i, j) => {
    if (i === j) return 0;
    const key = i < j ? `${i}:${j}` : `${j}:${i}`;
    let d = cache.get(key);
    if (d === undefined) {
      d = haversineKm(points[i], points[j]) * factor;
      cache.set(key, d);
    }
    return d;
  };
}
