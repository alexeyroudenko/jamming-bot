## step_data_structure:

```
number: int = step_number
url: str = ""
src: str = ""
ip: str = ""
status_code: int = 0
headers: str = ""
timestamp: str
text: str = ""
```

## do_geo:

```
location = {'ip': ip, 'city': '', 'latitude': 0, 'longitude': 0, 'error': ''}
```

## do_analyze:

```
analyzes = {"tags": tags,"hrases": hrases,"entities": entities}
```

## Canonical field order (STEP_FIELDS)

All storage writes use this fixed column order.
Defined in `jobs.py:STEP_FIELDS` and `storage-service/app/main.py:STEP_FIELDS`.

```
number, url, src, ip, status_code, timestamp, text,
city, latitude, longitude, error,
tags, words, hrases, entities, text_length,
semantic, semantic_words, semantic_hrases,
screenshot_url, s3_key
```

## Aggregated step (Redis hash `step:{number}`)

All job results are merged into a single Redis hash per step.
Base fields are written on arrival; each job appends its keys when it finishes.
TTL = `STEP_HASH_TTL` env var (default 3600s).

After all jobs complete, `do_storage` sends the full ordered payload
to storage-service, which writes it as TSV + individual JSON file.

### API

```
GET /api/steps/                  → crawler SQLite Urls via data-service (id, hostname, url, src_url, visited)
GET /api/step/{number}/          → same Sqlite row by id
GET /api/step/latest/            → Redis latch of last fully collected live step
GET /api/storage_step/{number}/  → from storage-service JSON (persistent)
GET /api/storage_latest/         → last N steps with named fields
GET /api/storage_ids/            → all stored step numbers sorted ascending
```

`GET /api/storage_latest/` query params (proxied to storage-service `/get/latest`):

- `limit` — 1..20000 (default 3000)
- `fields` — comma-separated whitelist (`id`, STEP_FIELDS, `palette`); omits heavy columns like `text` when not listed
- `include_total=1` — force refresh of `total_lines` (otherwise COUNT is cached ~60s)

### Presence PNG (`/steps`, `GET /export/img`)

- Grid: step `number` → pixel `(number % W, number // W)`.
- Size: `W = max(⌈√(max_number+1)⌉, EXPORT_IMG_MIN_SIDE)`, `H = ⌈(max_number+1)/W⌉`. Prod `EXPORT_IMG_MIN_SIDE=3200` (~9M+ capacity).
- `max_number` = SQL `MAX` over numeric `number` (cached ~60s), not latest row by `id`.
- Cache: storage in-memory PNG + SWR; Flask `/api/storage_img/` timeout 90s, forwards `X-Export-Img-Cache`; steps-service snapshot refresh ~60s.
- UI always downloads the full PNG; single-pixel hover does not stream a tile.

