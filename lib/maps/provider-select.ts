/**
 * Milestone 17B -- which routing provider is live (pure).
 *
 * Live routing needs THREE things to agree, so a key left in an env file can
 * never switch on paid calls by itself and the business switch can never
 * call a provider that has no key:
 *   1. MAPS_PROVIDER = "openrouteservice" | "google"
 *   2. that provider's server key is present (ORS_API_KEY / GOOGLE_MAPS_SERVER_KEY)
 *   3. the setting routing.liveRoutingEnabled = 1
 * Anything else is "manual": straight-line estimates, labelled ESTIMATED.
 */

export type RoutingMode = "manual" | "openrouteservice" | "google";

export type RoutingSelection = { mode: RoutingMode; reason: string };

export function selectRoutingMode(env: { MAPS_PROVIDER?: string; ORS_API_KEY?: string; GOOGLE_MAPS_SERVER_KEY?: string }, liveRoutingEnabled: number): RoutingSelection {
  const provider = (env.MAPS_PROVIDER ?? "").trim().toLowerCase();
  if (!provider || provider === "manual") return { mode: "manual", reason: "No routing provider is configured on the server; distances are straight-line estimates." };
  if (provider !== "openrouteservice" && provider !== "google") return { mode: "manual", reason: `MAPS_PROVIDER "${provider}" is not supported; distances are straight-line estimates.` };
  const key = provider === "openrouteservice" ? env.ORS_API_KEY : env.GOOGLE_MAPS_SERVER_KEY;
  if (!key || !key.trim()) return { mode: "manual", reason: `MAPS_PROVIDER is ${provider} but its server key is not set; distances are straight-line estimates.` };
  if (liveRoutingEnabled !== 1) return { mode: "manual", reason: "Live routing is switched off in Administration > Configuration; distances are straight-line estimates." };
  return { mode: provider, reason: provider === "google" ? "Road distances from Google Routes." : "Road distances from OpenRouteService." };
}

/** Decodes a Google encoded polyline into [lat, lng] pairs. */
export function decodePolyline(encoded: string): [number, number][] {
  const points: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    for (const which of [0, 1]) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20 && index < encoded.length);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lng += delta;
    }
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

/** Parses a Google duration string ("1234s") to seconds; null when malformed. */
export function parseGoogleDuration(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(value);
  return m ? Math.round(Number(m[1])) : null;
}

/** Tile host for the CSP img-src, from a Leaflet tile URL template. Null when the template is not https. */
export function tileHostFromTemplate(template: string | undefined): string | null {
  if (!template) return null;
  const m = /^https:\/\/([^/]+)\//.exec(template.trim());
  if (!m) return null;
  // {s} subdomain placeholder -> wildcard host for the CSP.
  return m[1].includes("{s}") ? m[1].replace("{s}", "*") : m[1];
}

export const DEFAULT_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const DEFAULT_TILE_ATTRIBUTION = "&copy; OpenStreetMap contributors";
