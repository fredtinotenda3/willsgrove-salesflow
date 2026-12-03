import "server-only";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { coordinatesHash, estimateLegs, round2, type LatLng } from "@/lib/maps/geo";
import { decodePolyline, parseGoogleDuration, selectRoutingMode, type RoutingMode } from "@/lib/maps/provider-select";

/**
 * Milestone 17B -- routing adapter. Server-only: provider keys are read from
 * the environment here and never reach the browser, a page, a log line or an
 * error message. Every result says which basis it is on (ROUTED/ESTIMATED);
 * a provider failure falls back to ESTIMATED and says so -- it never returns
 * a road distance it did not get.
 */

export type RouteResult = {
  basis: "ROUTED" | "ESTIMATED";
  provider: RoutingMode;
  legs: { distanceKm: number; durationMin: number | null }[];
  distanceKm: number;
  durationMin: number | null;
  geometry: [number, number][] | null;
  note: string;
  fromCache: boolean;
};

const TIMEOUT_MS = 10000;

async function routingContext() {
  const settings = await getSettingValues();
  const selection = selectRoutingMode({ MAPS_PROVIDER: process.env.MAPS_PROVIDER, ORS_API_KEY: process.env.ORS_API_KEY, GOOGLE_MAPS_SERVER_KEY: process.env.GOOGLE_MAPS_SERVER_KEY }, settings["routing.liveRoutingEnabled"] ?? 0);
  return { selection, roadFactor: settings["routing.estimatedRoadFactorPercent"] ?? 100, cacheDays: settings["routing.cacheDays"] ?? 30 };
}

export async function getRoutingStatus() {
  const { selection, roadFactor } = await routingContext();
  return { mode: selection.mode, reason: selection.reason, roadFactorPercent: roadFactor };
}

function estimated(path: LatLng[], roadFactor: number, note: string): RouteResult {
  const legs = estimateLegs(path, roadFactor);
  return { basis: "ESTIMATED", provider: "manual", legs, distanceKm: round2(legs.reduce((s, l) => s + l.distanceKm, 0)), durationMin: null, geometry: null, note, fromCache: false };
}

/** Road route through `path` (first point = depot). Cached by coordinate sequence. */
export async function routePath(path: LatLng[]): Promise<RouteResult> {
  const { selection, roadFactor, cacheDays } = await routingContext();
  if (path.length < 2) return estimated(path, roadFactor, "Fewer than two points: nothing to route.");
  if (selection.mode === "manual") return estimated(path, roadFactor, `${selection.reason} Road factor ${roadFactor}%.`);

  const hash = coordinatesHash(path);
  const cached = await prisma.routeCache.findUnique({ where: { provider_coordinatesHash: { provider: selection.mode, coordinatesHash: hash } } });
  if (cached && cached.expiresAt > new Date()) return fromStored(cached, selection.mode, true);

  try {
    const fetched = selection.mode === "openrouteservice" ? await fetchOrs(path) : await fetchGoogle(path);
    if (fetched.legs.length !== path.length - 1) throw new Error("leg count mismatch");
    const expiresAt = new Date(Date.now() + cacheDays * 86400000);
    const data = { distanceMeters: fetched.distanceMeters, durationSeconds: fetched.durationSeconds, legs: fetched.legs, geometry: fetched.geometry ?? undefined, fetchedAt: new Date(), expiresAt };
    const stored = await prisma.routeCache.upsert({
      where: { provider_coordinatesHash: { provider: selection.mode, coordinatesHash: hash } },
      create: { provider: selection.mode, coordinatesHash: hash, ...data },
      update: data,
    });
    return fromStored(stored, selection.mode, false);
  } catch (error) {
    // The provider's message can contain the request URL; log only a class of failure.
    console.error("[maps] routing provider failed", selection.mode, error instanceof Error ? error.name : "unknown");
    return estimated(path, roadFactor, `The routing provider did not answer, so this is a straight-line estimate (road factor ${roadFactor}%). Try again later.`);
  }
}

function fromStored(row: { distanceMeters: number; durationSeconds: number; legs: unknown; geometry: unknown }, mode: RoutingMode, fromCache: boolean): RouteResult {
  const legs = (Array.isArray(row.legs) ? row.legs : []) as { distanceMeters: number; durationSeconds: number }[];
  return {
    basis: "ROUTED",
    provider: mode,
    legs: legs.map((l) => ({ distanceKm: round2(l.distanceMeters / 1000), durationMin: Math.round(l.durationSeconds / 6) / 10 })),
    distanceKm: round2(row.distanceMeters / 1000),
    durationMin: Math.round(row.durationSeconds / 6) / 10,
    geometry: Array.isArray(row.geometry) ? (row.geometry as [number, number][]) : null,
    note: mode === "google" ? "Road distance from Google Routes." : "Road distance from OpenRouteService.",
    fromCache,
  };
}

type Fetched = { distanceMeters: number; durationSeconds: number; legs: { distanceMeters: number; durationSeconds: number }[]; geometry: [number, number][] | null };

async function fetchOrs(path: LatLng[]): Promise<Fetched> {
  const res = await fetch("https://api.openrouteservice.org/v2/directions/driving-car/geojson", {
    method: "POST",
    headers: { Authorization: process.env.ORS_API_KEY ?? "", "Content-Type": "application/json", Accept: "application/geo+json" },
    body: JSON.stringify({ coordinates: path.map((p) => [p.lng, p.lat]) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`ORS ${res.status}`);
  const body = (await res.json()) as { features?: { geometry?: { coordinates?: [number, number][] }; properties?: { summary?: { distance?: number; duration?: number }; segments?: { distance?: number; duration?: number }[] } }[] };
  const f = body.features?.[0];
  const segments = f?.properties?.segments ?? [];
  if (!f || segments.length === 0) throw new Error("ORS empty");
  return {
    distanceMeters: Math.round(f.properties?.summary?.distance ?? segments.reduce((s, x) => s + (x.distance ?? 0), 0)),
    durationSeconds: Math.round(f.properties?.summary?.duration ?? segments.reduce((s, x) => s + (x.duration ?? 0), 0)),
    legs: segments.map((s) => ({ distanceMeters: Math.round(s.distance ?? 0), durationSeconds: Math.round(s.duration ?? 0) })),
    geometry: f.geometry?.coordinates ? f.geometry.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]) : null,
  };
}

async function fetchGoogle(path: LatLng[]): Promise<Fetched> {
  const wp = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
  const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": process.env.GOOGLE_MAPS_SERVER_KEY ?? "",
      "X-Goog-FieldMask": "routes.distanceMeters,routes.duration,routes.legs.distanceMeters,routes.legs.duration,routes.polyline.encodedPolyline",
    },
    body: JSON.stringify({ origin: wp(path[0]), destination: wp(path[path.length - 1]), intermediates: path.slice(1, -1).map(wp), travelMode: "DRIVE" }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Google ${res.status}`);
  const body = (await res.json()) as { routes?: { distanceMeters?: number; duration?: string; legs?: { distanceMeters?: number; duration?: string }[]; polyline?: { encodedPolyline?: string } }[] };
  const r = body.routes?.[0];
  if (!r || !r.legs?.length) throw new Error("Google empty");
  return {
    distanceMeters: r.distanceMeters ?? r.legs.reduce((s, l) => s + (l.distanceMeters ?? 0), 0),
    durationSeconds: parseGoogleDuration(r.duration) ?? r.legs.reduce((s, l) => s + (parseGoogleDuration(l.duration) ?? 0), 0),
    legs: r.legs.map((l) => ({ distanceMeters: l.distanceMeters ?? 0, durationSeconds: parseGoogleDuration(l.duration) ?? 0 })),
    geometry: r.polyline?.encodedPolyline ? decodePolyline(r.polyline.encodedPolyline) : null,
  };
}

export type GeocodeCandidate = { label: string; lat: number; lng: number; confidence: number | null; provider: RoutingMode };

/**
 * Address search, only when live routing is on. Results are SUGGESTIONS:
 * saving one stores it as GEOCODED (unverified) unless a person confirms
 * the pin on the map, which stores ACTUAL_PIN.
 */
export async function geocodeAddress(text: string): Promise<{ ok: true; candidates: GeocodeCandidate[] } | { ok: false; message: string }> {
  const { selection } = await routingContext();
  if (selection.mode === "manual") return { ok: false, message: `${selection.reason} Place the pin on the map instead.` };
  try {
    if (selection.mode === "openrouteservice") {
      const url = new URL("https://api.openrouteservice.org/geocode/search");
      url.searchParams.set("text", text);
      url.searchParams.set("size", "5");
      const res = await fetch(url, { headers: { Authorization: process.env.ORS_API_KEY ?? "" }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
      if (!res.ok) throw new Error(`ORS ${res.status}`);
      const body = (await res.json()) as { features?: { geometry?: { coordinates?: [number, number] }; properties?: { label?: string; confidence?: number } }[] };
      return {
        ok: true,
        candidates: (body.features ?? []).filter((f) => f.geometry?.coordinates).map((f) => ({ label: f.properties?.label ?? text, lng: f.geometry!.coordinates![0], lat: f.geometry!.coordinates![1], confidence: f.properties?.confidence ?? null, provider: "openrouteservice" as const })),
      };
    }
    const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": process.env.GOOGLE_MAPS_SERVER_KEY ?? "", "X-Goog-FieldMask": "places.formattedAddress,places.location" },
      body: JSON.stringify({ textQuery: text, maxResultCount: 5 }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Google ${res.status}`);
    const body = (await res.json()) as { places?: { formattedAddress?: string; location?: { latitude?: number; longitude?: number } }[] };
    return {
      ok: true,
      candidates: (body.places ?? []).filter((p) => typeof p.location?.latitude === "number").map((p) => ({ label: p.formattedAddress ?? text, lat: p.location!.latitude!, lng: p.location!.longitude!, confidence: null, provider: "google" as const })),
    };
  } catch (error) {
    console.error("[maps] geocoding failed", selection.mode, error instanceof Error ? error.name : "unknown");
    return { ok: false, message: "The address search did not answer. Place the pin on the map instead." };
  }
}
