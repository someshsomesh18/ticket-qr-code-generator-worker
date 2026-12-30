# ENG-139055 — Definitive REST API Contracts (Provisional)

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | [ARCHITECTURE.md](./ARCHITECTURE.md), [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) (v0.3) |
| **Version** | 0.3 (Technology-Neutral REST Contract Specification) |

> **Governance & Scope Notice**
> - **Documentation only:** No controllers, handlers, OpenAPI codegen, or implementation files are included.
> - **v1 Scope:** Covers submitting a QR generation request (`upstreamSourceSystem`, `upstreamTicketId`, `qrVersion = 1`, `SVG` only), listing jobs with opaque cursor pagination, polling job status, and retrieving `SVG` artifact metadata with a short-lived retrieval grant.
> - **Deferred From v1:** Ticket CRUD, QR scanning/verification, cancellation, `qrVersion > 1` regeneration, push outcome callbacks, manual `/requeue`, and `renderingOptions`.
> - **UI-Only Analytics:** The console log `"[Analytics] User interacted with Ticket QR Code Generator Worker"` is emitted purely in the browser UI and is **not** sent through any API endpoint.

---

## 1. Operations Overview

| # | Operation | Method & Path | Purpose |
|---|---|---|---|
| **1** | **Submit QR Generation Job** | `POST /v1/qr-jobs` | Validate input, enforce caller-generated `Idempotency-Key`, enqueue async `SVG` generation (`202` new / `200` replay). |
| **2** | **List QR Generation Jobs** | `GET /v1/qr-jobs` | Opaque cursor-paginated list sorted newest-first (`requestedAt DESC, jobId DESC`) with optional filters; returns `[]` on empty state. |
| **3** | **Get Job Status** | `GET /v1/qr-jobs/{jobId}` | Poll single-job lifecycle status, attempt count, correlation ID, timestamps, and sanitized error summary. |
| **4** | **Get Artifact Metadata & Grant** | `GET /v1/qr-jobs/{jobId}/artifact` | Retrieve `SVG` metadata and a short-lived retrieval grant (`retrievalAccess`) when `status = SUCCEEDED` (internal storage key omitted). |
| **5** | **Health Probes** | `GET /health/live`, `GET /health/ready` | Minimal liveness/readiness status (`UP` / `DEGRADED`) with zero internal details. |

---

## 2. Common Headers

| Header | Required? | Direction | Validation & Behavior |
|---|---|---|---|
| `Authorization` | **Yes** *(except health probes)* | Request | Bearer/service credential (mechanism open under `ADR-P07`). |
| `X-Correlation-Id` | **Recommended** *(generated if omitted)* | Request & Response | `bounded_text`, 1–128 chars, allowlist `[A-Za-z0-9._:-]`. Echoed on all responses. |
| `Idempotency-Key` | **Yes** on `POST /v1/qr-jobs` | Request | Caller-generated per logical request (`8–128` chars, printable ASCII, no whitespace). |
| `Content-Type` | **Yes** on bodies | Request & Response | `application/json; charset=utf-8` (reject others with `415`). |
| `Idempotent-Replayed` | Conditional | Response | `"true"` when `POST /v1/qr-jobs` replays an existing job with **`200 OK`**. |

*Strict Input Hygiene:* Unknown/unexpected JSON properties must be **rejected** (`400`/`422`), never silently ignored.

---

## 3. Endpoint Contracts

### 3.1 Submit QR Generation Job (`POST /v1/qr-jobs`)

#### Request Body
| Field | Type | Required? | Constraints | Notes |
|---|---|---|---|---|
| `upstreamSourceSystem` | `bounded_text` | **Yes** | Length 1–64; allowlist `[a-z0-9_-]` | Originating upstream system identifier. |
| `upstreamTicketId` | `bounded_text` | **Yes** | Length 1–128; allowlist `[A-Za-z0-9._:-]` | Opaque non-PII ticket identifier. |
| `qrVersion` | `integer` | Optional | Defaults to `1`; must equal `1` in v1 | Regeneration (`> 1`) is deferred from v1. |

*(No `renderingOptions` and no human-readable fallback label are accepted in v1; output format is fixed to `SVG`.)*

```json
{
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837"
}
```

#### Responses & Idempotency Rules (Aligned With `DATABASE_SCHEMA.md` v0.3)
- **`202 Accepted` (New Job Created):**
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "artifactFormat": "SVG",
  "status": "PENDING",
  "attemptCount": 0,
  "maxAttempts": 5,
  "nextAttemptAt": "2026-12-30T05:30:00.000Z",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-30T05:30:00.000Z",
  "statusUrl": "/v1/qr-jobs/job_0194abc12345"
}
```
- **`200 OK` (Idempotent Replay Within Retention Window — `Idempotent-Replayed: true`):** Same `Idempotency-Key` and matching request payload digest within the retention window (`OQ-034`) returns **`200 OK`** with the current state of the existing job and emits `IDEMPOTENT_REPLAY` (no duplicate job created).
- **`409 Conflict`:** Returned in any of these cases:
  - `IDEMPOTENCY_KEY_CONFLICT`: Same `Idempotency-Key` reused within the retention window with a different payload digest.
  - `ACTIVE_JOB_ALREADY_EXISTS`: An active job (`PENDING`, `IN_PROGRESS`, or `RETRY_WAIT`) already exists for `(upstreamSourceSystem, upstreamTicketId, qrVersion = 1)` per `uq_jobs_active_ticket_version`.
  - `ASSET_ALREADY_EXISTS`: Any retained `qr_asset_metadata` row (including `ACTIVE` or `PURGED`) already exists for `(upstreamSourceSystem, upstreamTicketId, qrVersion = 1)` per `uq_assets_ticket_version` (including when a request arrives after `Idempotency-Key` retention expiry).

---

### 3.2 List QR Generation Jobs (`GET /v1/qr-jobs`)

Supports the UI job list and friendly empty states. Sorted strictly newest-first (`requestedAt DESC, jobId DESC`) per `idx_jobs_list_newest` and `idx_jobs_status_newest`.

#### Query Parameters
| Parameter | Type | Required? | Default / Constraints | Description |
|---|---|---|---|---|
| `limit` | `integer` | Optional | Default `20`; min `1`, max `100` | Page size (`422` if out of range). |
| `cursor` | `opaque_text` | Optional | Length 1–256 | Opaque pagination cursor from `pagination.nextCursor`. Callers must not parse or construct cursors; reject malformed cursors with `400`. |
| `status` | `enum_text` | Optional | Allowlist: `PENDING`, `IN_PROGRESS`, `RETRY_WAIT`, `SUCCEEDED`, `FAILED_DLQ` | Filter by job status (`422` if invalid). |
| `upstreamSourceSystem` | `bounded_text` | Optional | Length 1–64; `[a-z0-9_-]` | Filter by upstream source. |
| `upstreamTicketId` | `bounded_text` | Optional | Length 1–128; `[A-Za-z0-9._:-]` | Filter by upstream ticket ID. |

#### Response (`200 OK` — Populated)
`artifactAvailable` is `true` **only** when the job has a matching `qr_asset_metadata` row with `asset_status = 'ACTIVE'`. If `status = SUCCEEDED` but the backing asset is `PURGED` (or no `ACTIVE` asset row exists), `artifactAvailable` **must be `false`**.

```json
{
  "items": [
    {
      "jobId": "job_0194abc12345",
      "upstreamSourceSystem": "ticket-core",
      "upstreamTicketId": "tkt_ext_00192837",
      "qrVersion": 1,
      "artifactFormat": "SVG",
      "status": "SUCCEEDED",
      "attemptCount": 1,
      "maxAttempts": 5,
      "nextAttemptAt": null,
      "artifactAvailable": true,
      "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
      "requestedAt": "2026-12-30T05:30:00.000Z",
      "completedAt": "2026-12-30T05:30:02.150Z",
      "updatedAt": "2026-12-30T05:30:02.150Z"
    }
  ],
  "pagination": {
    "limit": 20,
    "hasMore": false,
    "nextCursor": null
  }
}
```

#### Response (`200 OK` — Empty State)
```json
{
  "items": [],
  "pagination": {
    "limit": 20,
    "hasMore": false,
    "nextCursor": null
  }
}
```

---

### 3.3 Get Job Status (`GET /v1/qr-jobs/{jobId}`)

#### Path Parameter
- `jobId`: `opaque_identifier` (1–128 chars, strict allowlist; `400` if malformed, `404` if not found).

#### Timestamp & Artifact Availability Rules (Aligned With `DATABASE_SCHEMA.md` Section 4.2)
- `nextAttemptAt`: Non-null (`requestedAt`) when `PENDING`; non-null (scheduled backoff UTC) when `RETRY_WAIT`; `null` when `IN_PROGRESS`, `SUCCEEDED`, or `FAILED_DLQ`.
- `completedAt`: `null` when `PENDING`, `IN_PROGRESS`, or `RETRY_WAIT`; non-null (`>= requestedAt`) when `SUCCEEDED` or `FAILED_DLQ`.
- `artifactAvailable`: `true` **only** when a matching `qr_asset_metadata` row exists with `asset_status = 'ACTIVE'`. If `status = SUCCEEDED` but its asset is `PURGED`, return `artifactAvailable: false` and `artifactMetadataUrl: null`.

#### Response (`200 OK` — `SUCCEEDED` With `ACTIVE` Asset)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "artifactFormat": "SVG",
  "status": "SUCCEEDED",
  "attemptCount": 1,
  "maxAttempts": 5,
  "nextAttemptAt": null,
  "artifactAvailable": true,
  "artifactMetadataUrl": "/v1/qr-jobs/job_0194abc12345/artifact",
  "lastError": null,
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-30T05:30:00.000Z",
  "completedAt": "2026-12-30T05:30:02.150Z",
  "updatedAt": "2026-12-30T05:30:02.150Z"
}
```

#### Response (`200 OK` — `SUCCEEDED` With `PURGED` Asset)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "artifactFormat": "SVG",
  "status": "SUCCEEDED",
  "attemptCount": 1,
  "maxAttempts": 5,
  "nextAttemptAt": null,
  "artifactAvailable": false,
  "artifactMetadataUrl": null,
  "lastError": null,
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-30T05:30:00.000Z",
  "completedAt": "2026-12-30T05:30:02.150Z",
  "updatedAt": "2026-12-30T05:30:02.150Z"
}
```

#### Response (`200 OK` — `FAILED_DLQ`)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "artifactFormat": "SVG",
  "status": "FAILED_DLQ",
  "attemptCount": 5,
  "maxAttempts": 5,
  "nextAttemptAt": null,
  "artifactAvailable": false,
  "artifactMetadataUrl": null,
  "lastError": {
    "code": "ARTIFACT_STORAGE_UNAVAILABLE",
    "message": "Artifact persistence failed after maximum retry attempts."
  },
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-30T05:30:00.000Z",
  "completedAt": "2026-12-30T05:37:18.400Z",
  "updatedAt": "2026-12-30T05:37:18.400Z"
}
```

---

### 3.4 Get Artifact Metadata & Short-Lived Grant (`GET /v1/qr-jobs/{jobId}/artifact`)

Returns `404 Not Found` (`ARTIFACT_NOT_READY`) if `status` is not `SUCCEEDED`, `assetStatus` is `PURGED`, or the job does not exist.

#### Response (`200 OK`)
```json
{
  "qrAssetId": "ast_0194def67890",
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "artifactStatus": "ACTIVE",
  "artifactFormat": "SVG",
  "contentChecksum": "sha256:0123456789abcdef_placeholder",
  "contentSizeBytes": 2480,
  "signingKeyId": null,
  "retrievalAccess": {
    "grantType": "SHORT_LIVED_GRANT_OPEN_ADR",
    "accessUrl": "<short-lived-authorized-grant-issued-at-runtime>",
    "expiresAt": "2026-12-30T05:35:05.000Z"
  },
  "generatedAt": "2026-12-30T05:30:02.100Z",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042"
}
```
*Field & Security Rules:*
- **`storageArtifactKey` is kept internal** and is **never** exposed in API responses.
- **`signingKeyId`** is `string | null` (`null` while `ADR-P04` is undecided or if unkeyed signing is selected; non-secret `kid` string when keyed signing is active).
- **Never** return raw signing keys, raw signed QR payloads, or permanent public URLs; **never** log `retrievalAccess.accessUrl`. The exact grant mechanism (e.g., presigned object storage URL vs. short-lived signed API proxy token) remains an **Open ADR** (`ADR-P07` / `OQ-035`).

---

### 3.5 Health Probes (`GET /health/live`, `GET /health/ready`)

- **`GET /health/live`:** Returns `200 OK` `{ "status": "UP" }` when the process is alive.
- **`GET /health/ready`:** Returns `200 OK` `{ "status": "UP" }` when required dependencies are reachable, or `503 Service Unavailable` `{ "status": "DEGRADED" }` otherwise.
- **Security Rule:** Never expose internal hostnames, versions, config, or dependency diagnostics.

---

## 4. HTTP Status Codes & Error Envelope

| Status | Meaning | Retryable? |
|---|---|---|
| `200 OK` | `GET` success, or `POST /v1/qr-jobs` idempotent replay within retention window | N/A |
| `202 Accepted` | New `POST /v1/qr-jobs` job durably queued | N/A |
| `400 Bad Request` | Malformed JSON, missing `Idempotency-Key`, malformed `cursor`, unexpected extra fields | No |
| `401` / `403` | Authentication or authorization failure | No *(refresh credential once on `401`)* |
| `404 Not Found` | Unknown `jobId` or artifact not yet ready / purged | No |
| `409 Conflict` | `IDEMPOTENCY_KEY_CONFLICT`, `ACTIVE_JOB_ALREADY_EXISTS`, or `ASSET_ALREADY_EXISTS` | No |
| `415 Unsupported Media Type` | `Content-Type` is not `application/json` | No |
| `422 Unprocessable Content` | Semantic validation failure (e.g., disallowed chars, `qrVersion != 1`, `limit` out of range, invalid `status` filter) | No |
| `429 Too Many Requests` | Rate limit exceeded (`OQ-038`) | Yes *(honor `Retry-After`)* |
| `500` / `503` / `504` | Transient server/dependency outage or timeout | Yes *(exponential backoff + jitter with same `Idempotency-Key`)* |

#### Provisional Error Envelope (`ADR-P10` Open: Custom JSON vs. RFC 9457)
```json
{
  "errorCode": "VALIDATION_FAILED",
  "message": "One or more request fields failed validation.",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000099",
  "retryable": false,
  "timestamp": "2026-12-30T05:31:00.000Z",
  "details": [
    {
      "field": "upstreamTicketId",
      "code": "INVALID_CHARACTERS",
      "message": "upstreamTicketId contains disallowed characters."
    }
  ]
}
```

---

## 5. Open API Decisions

- **`ADR-P04`:** QR payload signing choice (determines whether `signingKeyId` is populated or `null`).
- **`ADR-P07` / `OQ-035`:** Authentication scheme (OIDC/JWT vs. service token) and short-lived retrieval grant mechanism (presigned URL vs. signed proxy token) + grant TTL.
- **`ADR-P10`:** Final error envelope standard (custom JSON above vs. RFC 9457 `application/problem+json`).
- **`OQ-034`:** `Idempotency-Key` retention window duration before archival/purge.
- **`OQ-038`:** Per-caller rate limits (`429`) and maximum JSON request body size.
