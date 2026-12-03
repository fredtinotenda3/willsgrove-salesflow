import { describe, expect, it } from "vitest";
import { cheapestInsertion, coordinatesHash, estimateLegs, estimatedDistanceFn, haversineKm, isValidLatLng, suggestStopOrder, tourLength, twoOpt, type DistanceFn } from "@/lib/maps/geo";
import { decodePolyline, parseGoogleDuration, selectRoutingMode, tileHostFromTemplate } from "@/lib/maps/provider-select";

describe("haversine and legs", () => {
  it("is zero for the same point and symmetric", () => {
    const a = { lat: -17.8292, lng: 31.0522 };
    const b = { lat: -20.1325, lng: 28.6265 };
    expect(haversineKm(a, a)).toBe(0);
    expect(haversineKm(a, b)).toBeCloseTo(haversineKm(b, a), 9);
  });
  it("one degree of longitude on the equator is ~111.2 km", () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.19, 1);
  });
  it("applies the road factor and leaves duration unknown (never guessed)", () => {
    const path = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }];
    const [straight] = estimateLegs(path, 100);
    const [road] = estimateLegs(path, 130);
    expect(road.distanceKm).toBeCloseTo(straight.distanceKm * 1.3, 1);
    expect(road.durationMin).toBeNull();
  });
  it("validates coordinates and rejects null island", () => {
    expect(isValidLatLng(-17.8, 31.05)).toBe(true);
    expect(isValidLatLng(91, 0)).toBe(false);
    expect(isValidLatLng(0, 0)).toBe(false);
    expect(isValidLatLng("1", 2)).toBe(false);
  });
  it("hashes coordinates stably and order-sensitively", () => {
    const p = [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }];
    expect(coordinatesHash(p)).toBe(coordinatesHash([...p]));
    expect(coordinatesHash(p)).not.toBe(coordinatesHash([...p].reverse()));
  });
});

describe("stop-order suggestion", () => {
  // Points on a line: depot at 0, stops at 1..4 (index = position).
  const line: DistanceFn = (i, j) => Math.abs(i - j);
  it("orders stops along a line and is deterministic", () => {
    expect(suggestStopOrder(4, line, true)).toEqual([1, 2, 3, 4]);
    expect(suggestStopOrder(4, line, true)).toEqual(suggestStopOrder(4, line, true));
  });
  it("handles 0 and 1 stops", () => {
    expect(suggestStopOrder(0, line, true)).toEqual([]);
    expect(suggestStopOrder(1, line, true)).toEqual([1]);
  });
  it("2-opt removes a crossing and never lengthens the tour", () => {
    const bad = [1, 3, 2, 4];
    const fixed = twoOpt(bad, line, false);
    expect(tourLength(fixed, line, false)).toBeLessThanOrEqual(tourLength(bad, line, false));
    expect(tourLength(fixed, line, false)).toBe(4);
  });
  it("suggestion is never longer than nearest-neighbour alone on real coordinates", () => {
    const pts = [{ lat: -17.83, lng: 31.05 }, { lat: -17.36, lng: 30.19 }, { lat: -16.8, lng: 29.4 }, { lat: -17.6, lng: 30.6 }, { lat: -16.53, lng: 28.8 }];
    const dist = estimatedDistanceFn(pts, 100);
    const current = [1, 2, 3, 4];
    const suggested = suggestStopOrder(4, dist, true);
    expect(tourLength(suggested, dist, true)).toBeLessThanOrEqual(tourLength(current, dist, true) + 1e-9);
    expect([...suggested].sort()).toEqual([1, 2, 3, 4]);
  });
  it("cheapest insertion finds the zero-detour slot on a line", () => {
    // tour 0 -> 1 -> 3 -> 0 with point 2 in the middle: inserting it costs nothing.
    const res = cheapestInsertion([1, 3], 2, line, true);
    expect(res.addedKm).toBe(0);
    expect(res.position).toBe(1);
  });
});

describe("routing provider selection (keys + setting must agree)", () => {
  it("manual when no provider, unknown provider, missing key or switched off", () => {
    expect(selectRoutingMode({}, 1).mode).toBe("manual");
    expect(selectRoutingMode({ MAPS_PROVIDER: "mapbox", ORS_API_KEY: "k" }, 1).mode).toBe("manual");
    expect(selectRoutingMode({ MAPS_PROVIDER: "openrouteservice" }, 1).mode).toBe("manual");
    expect(selectRoutingMode({ MAPS_PROVIDER: "google", ORS_API_KEY: "k" }, 1).mode).toBe("manual");
    expect(selectRoutingMode({ MAPS_PROVIDER: "openrouteservice", ORS_API_KEY: "k" }, 0).mode).toBe("manual");
  });
  it("live only when all three agree", () => {
    expect(selectRoutingMode({ MAPS_PROVIDER: "OpenRouteService", ORS_API_KEY: "k" }, 1).mode).toBe("openrouteservice");
    expect(selectRoutingMode({ MAPS_PROVIDER: "google", GOOGLE_MAPS_SERVER_KEY: "k" }, 1).mode).toBe("google");
  });
  it("never puts the key in the reason text", () => {
    const sel = selectRoutingMode({ MAPS_PROVIDER: "google", GOOGLE_MAPS_SERVER_KEY: "secret-123" }, 0);
    expect(sel.reason).not.toContain("secret-123");
  });
  it("decodes Google's documented polyline example", () => {
    const pts = decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    expect(pts).toEqual([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  });
  it("parses Google durations", () => {
    expect(parseGoogleDuration("165s")).toBe(165);
    expect(parseGoogleDuration("12.6s")).toBe(13);
    expect(parseGoogleDuration("PT3M")).toBeNull();
    expect(parseGoogleDuration(undefined)).toBeNull();
  });
  it("derives the CSP tile host from the tile template", () => {
    expect(tileHostFromTemplate("https://tile.openstreetmap.org/{z}/{x}/{y}.png")).toBe("tile.openstreetmap.org");
    expect(tileHostFromTemplate("https://{s}.tile.example.com/{z}/{x}/{y}.png")).toBe("*.tile.example.com");
    expect(tileHostFromTemplate("http://insecure.example.com/{z}/{x}/{y}.png")).toBeNull();
    expect(tileHostFromTemplate(undefined)).toBeNull();
  });
});
