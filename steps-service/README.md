# steps-service

FastAPI service that proxies step PNG snapshots, renders them as a fullscreen background, and overlays metric-aware tooltip / auto-mode UI for `/steps/?type=...`.

## Environment

- `STEPS_IMAGE_URL` — source PNG URL, default `http://localhost:5000/api/storage_img/`
- `STEPS_LATEST_URL` — source latest-steps JSON URL (preferred for refresh), default `http://localhost:5000/api/storage_latest/` (prod: `http://storage-service/get/latest`)
- `STEPS_LATEST_LIMIT` — max rows requested from latest (`?limit=`), default `3000`, capped at `20000`
- `STEPS_CSV_URL` — CSV export used only if latest JSON fails, default `http://storage_service:7781/export/csv`
- `STEPS_REFRESH_SECONDS` — background refresh interval in seconds, default `60`
- `STEPS_OUTPUT_DIR` — directory for cached step PNG snapshots, default `/tmp/steps-service`

Background refresh loads only the **default** presence PNG (`status_code`) plus step rows from **latest JSON** (not full CSV unless latest fails). Other PNG modes are fetched on demand when the UI requests `/api/image`.

## Presence PNG geometry and cache

- Pixel for step `n`: `x = n % W`, `y = n // W`. Canvas size from storage `GET /export/img`: `W = max(ceil(√(max_number+1)), EXPORT_IMG_MIN_SIDE)`, `H = ceil((max_number+1)/W)`.
- Prod sets `EXPORT_IMG_MIN_SIDE=3200` (~10.24M cells, headroom for ~9M steps). `max_number` is true `MAX(number)`, not the latest insert (crawler restarts numbering).
- Storage caches PNG in memory (TTL `EXPORT_IMG_CACHE_TTL_SEC`, stale-while-revalidate). `EXPORT_IMG_PREBUILD_TYPES` should stay empty in prod (full-table prebuild OOMs tags-db).
- steps-service keeps RAM/`STEPS_OUTPUT_DIR` snapshots with TTL `STEPS_SNAPSHOT_TTL_SEC` (default 600). Background loop refreshes `status_code` every `STEPS_REFRESH_SECONDS` and round-robins **one** other type per tick. `?refresh=1` or `?v=…` forces refetch; concurrent fetches of the same type are singleflighted.
- Browser loads the **full** PNG into `<img>` + canvas; hover reads one pixel via `getImageData`. No tiles / range requests.

## Modes

- `status_code`
- `text_length`
- `timestamp_delta`
- `screenshot`
- `latitude_longitude`
- `error`

## Routes

- `GET /` — fullscreen HTML page with support for `?type=...`
- `GET /api/image` — latest proxied PNG snapshot
- `GET /api/latest` — cached full step payload (debug/compat endpoint, not required by `/steps` UI)
- `GET /healthz` — current image cache status (diagnostics)
- `GET /live` — instant liveness (Kubernetes)
- `GET /ready` — readiness when default snapshot is loaded (`503` while warming up)

## Backfill panel

The page includes a collapsible **Backfill** panel that polls `GET /api/backfill/status/` on the **same browser origin** (e.g. main host serves `/steps` via this service and `/api/*` via app-service). If Steps is ever served from another origin, configure CORS or a reverse-proxy for that API.

