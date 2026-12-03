# Windows setup notes — maps and routing (Milestone 17B)

Everything below is optional. With nothing set, SalesFlow works fully: maps
show OpenStreetMap tiles and every distance is a straight-line **estimate**
(labelled ESTIMATED).

## 1. Map tiles (browser)

Set in `.env` (local) or Vercel → Project → Settings → Environment Variables:

```
NEXT_PUBLIC_MAP_TILE_URL="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
NEXT_PUBLIC_MAP_TILE_ATTRIBUTION="&copy; OpenStreetMap contributors"
```

These are the defaults when unset. OpenStreetMap's public tiles are for light
use; for heavy use point `NEXT_PUBLIC_MAP_TILE_URL` at a paid tile provider.

**Content-Security-Policy:** the only CSP change in 17B is `img-src`, which
now also allows the https host of `NEXT_PUBLIC_MAP_TILE_URL` (computed in
`next.config.ts`; a `{s}` subdomain becomes `*.`). `connect-src` stays
`'self'`: routing and address search are called from the server, so no key
reaches the browser. Changing the tile URL needs a rebuild/redeploy.

## 2. Live road distances (server, optional)

Three things must agree, or distances stay ESTIMATED:

1. `MAPS_PROVIDER` = `openrouteservice` or `google`
2. that provider's server key
3. Administration → Configuration → Routes and distances → "Use the live routing engine" = 1

```
MAPS_PROVIDER="openrouteservice"
ORS_API_KEY="..."              # https://openrouteservice.org (server key)
# or
MAPS_PROVIDER="google"
GOOGLE_MAPS_SERVER_KEY="..."   # Routes API + Places API (New); restrict by API, server-side only
```

Keys are environment variables only: never in settings, code, or the
browser. Answers are cached per stop sequence for `routing.cacheDays` days.

## 3. Calibrating estimates

Until a provider is on, set Administration → Configuration →
"Straight-line to road distance factor" from your own trips (odometer km ÷
estimated km on a few settled trips × 100). 100 = straight line.

## 4. Data to load before profitability is meaningful

Routes & Costs (sidebar): a default **depot**, **corridors**, **pins** for
customer locations, **product costs** (or import), **vehicle standards** and
**fuel prices**. Every page shows a completeness badge until these exist.
