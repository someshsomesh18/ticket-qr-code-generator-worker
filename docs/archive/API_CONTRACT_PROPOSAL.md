# ENG-139055 — Provisional REST API Contract Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | Consolidated TRS, [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md), [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md), [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md) |
| **Version** | 0.1 (Technology-Neutral REST Contract Proposal) |

> **Governance & Restrictions Notice**
> - **Documentation only:** No controllers, handlers, frontend components, executable API specs/implementations, SQL, or migrations are included.
> - **No existing documents were modified.** All four prior documents remain untouched.
> - **No framework, database, queue, storage platform, signing algorithm, or authentication product is selected.**
> - **Backend-only worker scope remains a proposed option (`OQ-028`), not an approved decision.** All API boundaries are provisional until stakeholders confirm `OQ-028` and the open questions in Section 7.
> - **Zero sensitive data:** Representative JSON payloads never contain PII, raw signing keys, raw signed QR payloads, or permanent public artifact URLs.

---

## 1. Scope and Ownership

### 1.1 Worker-Owned API Boundary *(Proposed Option A — Dependent on `OQ-028`)*
Consistent with [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md) and [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md), this proposal defines **only service-to-service API operations** belonging to the QR Code Generator Worker subsystem:

- Submitting an asynchronous QR generation job (non-PII payload).
- Checking job lifecycle status and sanitized execution diagnostics.
- Retrieving generated QR artifact metadata (and optional short-lived private retrieval reference).
- Reporting generation outcomes to upstream (polling baseline + optional push callback proposal).
- Optional operational hooks directly tied to worker reliability (best-effort cancellation signal, dead-letter manual requeue, and liveness/readiness checks).

### 1.2 Explicitly Upstream-Owned Operations *(Excluded From This Contract)*
To prevent dual source-of-truth (`RISK-012`), the following operations **must remain with the Upstream Ticket Management System** (unless `OQ-028` formally re-scopes ENG-139055):

- Ticket CRUD (create, read, edit, list, search, detail views).
- User authentication, human sessions, and human RBAC (`FLOOR_STAFF`, `SUPERVISOR`, `ADMIN`).
- QR scanning / verification workflows and consumption state transitions (`OQ-004`).
- Business-level ticket voiding, cancellation workflows, and exceptional scan reversals.
- Business-level duplicate detection rules (e.g., order/reference/shift uniqueness — `OQ-019`).
- Print UI, empty/loading UI states, monochromatic design tokens, Lighthouse accessibility, and offline client queues.

### 1.3 Operations Dependent on Unresolved Scope Decision `OQ-028`
| Operation Area | Impact If `OQ-028` Changes From Option A (Worker-Only) to Option B (Full-Stack) |
|---|---|
| All endpoints in Section 2 | Remain **internal worker boundaries** under Option A; if Option B is chosen, separate **user-facing ticket/UI APIs** must be designed in a new, re-estimated proposal. |
| Ticket cancellation signal *(Optional)* | Under Option A, upstream calls the worker to flag cancellation. Under Option B, ticket voiding happens atomically in the same domain boundary. |
| Artifact retrieval grant *(Section 3.3)* | Under Option A, only the upstream service calls this endpoint and proxies/presents artifacts safely to floor staff. Under Option B, user authorization checks must be added. |

---

## 2. API Operations Overview

### 2.1 Minimum Required Operations *(Core Worker Proposal)*

| # | Operation | Method & Path *(Provisional)* | Owner / Direction | Status Tag | Purpose |
|---|---|---|---|---|---|
| **1** | **Submit QR Generation Job** | `POST /v1/qr-jobs` | Upstream → Worker | **Proposed Core** (`OQ-028`) | Validate request, enforce idempotency, durably enqueue job asynchronously. |
| **2** | **Get Job Status** | `GET /v1/qr-jobs/{jobId}` | Upstream → Worker | **Proposed Core** (`OQ-028`) | Poll job status, attempt count, correlation ID, and summary outcome. |
| **3** | **Get Artifact Metadata** | `GET /v1/qr-jobs/{jobId}/artifact` | Upstream → Worker | **Proposed Core** (`OQ-028`, `OQ-035`) | Retrieve immutable artifact metadata (checksum, format, key ID, private key ref, optional short-lived grant). |
| **4** | **Report Generation Outcome** | `POST {upstreamOutcomeCallbackUrl}` *(Option)* **or** polling via #2 | Worker → Upstream | **Proposed Option** (`ADR-P06`) | Notify upstream when job hits `SUCCEEDED`, `FAILED_DLQ`, `CANCELLED`, or `DISCARDED`. |

### 2.2 Optional / Conditional Supporting Operations *(Not Core Intake/Output — Require Explicit Sign-Off)*

| # | Operation | Method & Path *(Provisional)* | Condition / Owner | Notes |
|---|---|---|---|---|
| **5** | **Signal Ticket Cancellation** | `POST /v1/ticket-refs/{upstreamTicketId}/cancel` | Conditional (`OQ-004`, `OQ-028`) | Best-effort signal setting `upstream_cancel_state = CANCELLED` to stop queued/in-flight work from flipping active. Not a substitute for upstream conditional guards. |
| **6** | **Manual Dead-Letter Requeue** | `POST /v1/qr-jobs/{jobId}/requeue` | Conditional Ops Hook (`OQ-011`, `FR-010`) | Allows authorized operator service identity to requeue a `FAILED_DLQ` job with mandatory `reason`. UI excluded. |
| **7** | **Service Liveness / Readiness** | `GET /health/live`, `GET /health/ready` | Operational Baseline | Minimal health probes returning status only (zero config/secret/dependency details leaked). |

*(No batch submission endpoint, ticket CRUD endpoint, QR scan/verify endpoint, or user-management endpoint is proposed here to avoid inventing unapproved business operations.)*

### 2.3 Outcome Reporting Model: Polling vs. Upstream Callback (`ADR-P06`)

| Approach | How Upstream Learns Outcome | Pros | Cons | Provisional Proposal |
|---|---|---|---|---|
| **Polling Only** *(Upstream calls `GET /v1/qr-jobs/{jobId}`)* | Upstream polls with capped backoff until terminal status. | Smallest 5 SP footprint; no inbound callback listener or callback-signing setup needed on upstream; resilient to upstream firewall/downtime. | Slight added polling traffic and small latency delay before upstream notices completion. | **Recommended initial 5 SP baseline** |
| **Push Callback** *(Worker calls `POST {upstreamOutcomeCallbackUrl}`)* | Worker pushes terminal outcome (`SUCCEEDED`, `FAILED_DLQ`, `DISCARDED`) at-least-once to upstream. | Near-real-time completion visibility; eliminates steady-state polling load. | Requires callback auth, retry/backoff state (`outcome_delivery_state`), dead-lettering failed deliveries, and upstream idempotency. | **Optional phase-2 / ADR-P06 decision** |
| **Hybrid (Callback + Polling Fallback)** | Push primary with `GET` available for reconciliation/missed callbacks. | Fast happy path + self-healing recovery. | Slightly higher implementation & testing cost. | Evaluate once `OQ-001` / `OQ-007` are answered |

---

## 3. Request and Response Contracts

### 3.1 Common Headers *(Provisional)*

| Header | Required? | Direction | Purpose & Validation |
|---|---|---|---|
| `Authorization` | **Yes** *(except health probes)* | Both directions (service calls) | Service-to-service credential placeholder (exact scheme/product deferred to `ADR-P07`). |
| `X-Correlation-Id` | **Yes** *(generated by caller or intake if absent)* | Request & Response | End-to-end trace identifier (`bounded_text`, max 128 chars, allowlist `[A-Za-z0-9._:-]`). Echoed on every response and stored on jobs/audit events. |
| `Idempotency-Key` | **Yes** on `POST /v1/qr-jobs` *(and optional on requeue)* | Request | Caller-supplied replay identity (`bounded_text`, 8–128 chars, printable ASCII allowlist without whitespace). Derivation/retention pending `OQ-034`. |
| `Content-Type` | **Yes** on bodies | Request & Response | `application/json` (charset UTF-8). Reject unexpected media types (`415`). |
| `Idempotent-Replayed` | Conditional | Response | `"true"` when returning a safely replayed response for a duplicate `Idempotency-Key` (`"false"` or omitted otherwise). |

*Strict payload hygiene:* Unknown/unexpected JSON properties must be **rejected** (`400`/`422`), never silently ignored (`SEC-003`).

---

### 3.2 Operation 1 — Submit QR Generation Job (`POST /v1/qr-jobs`)

#### Request Body Schema (Generic Types & Limits)

| Field | Type | Required? | Constraints / Validation | Notes |
|---|---|---|---|---|
| `upstreamSourceSystem` | `bounded_text` | Conditional (`OQ-033`) | Length 1–64; allowlist `[a-z0-9_-]` | May default to single-source constant if `OQ-033` confirms one upstream system. |
| `upstreamTicketId` | `bounded_text` | **Yes** | Length 1–128; allowlist `[A-Za-z0-9._:-]` | Opaque ticket identifier. **No PII** (no names, emails, or free text). |
| `qrVersion` | `integer` | **Yes** | Integer `>= 1` and `<= 999999` | Version requested by upstream (monotonic per ticket). |
| `requestedFormat` | `enum_text` | Optional | Must match approved format allowlist *(pending `OQ-018`)* | Defaults to approved primary format once `OQ-018` is resolved. |
| `renderingOptions` | `object` | Optional | Allowlisted non-PII hints only (e.g., error correction tier); reject unknown fields | Exact options depend on `OQ-006` / `OQ-018` (printers/scanners). |

#### Representative Request JSON
```json
{
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "requestedFormat": "FORMAT_PLACEHOLDER_OQ018"
}
```

#### Representative Response JSON — Accepted (`202 Accepted`)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "status": "PENDING",
  "attemptCount": 0,
  "maxAttempts": 5,
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-23T04:15:00.000Z",
  "statusUrl": "/v1/qr-jobs/job_0194abc12345"
}
```

---

### 3.3 Operation 2 — Get Job Status (`GET /v1/qr-jobs/{jobId}`)

#### Path Parameter
| Parameter | Type | Validation |
|---|---|---|
| `jobId` | `opaque_identifier` | Length 1–128; strict identifier allowlist; reject malformed values (`400`). |

#### Representative Response JSON — In Progress / Pending (`200 OK`)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "status": "IN_PROGRESS",
  "attemptCount": 1,
  "maxAttempts": 5,
  "nextAttemptAt": null,
  "outcomeDeliveryState": "NOT_APPLICABLE",
  "artifactAvailable": false,
  "lastError": null,
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-23T04:15:00.000Z",
  "completedAt": null,
  "updatedAt": "2026-12-23T04:15:01.200Z"
}
```

#### Representative Response JSON — Completed (`200 OK`, `status = SUCCEEDED`)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "status": "SUCCEEDED",
  "attemptCount": 1,
  "maxAttempts": 5,
  "nextAttemptAt": null,
  "outcomeDeliveryState": "PENDING_DELIVERY",
  "artifactAvailable": true,
  "artifactMetadataUrl": "/v1/qr-jobs/job_0194abc12345/artifact",
  "lastError": null,
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-23T04:15:00.000Z",
  "completedAt": "2026-12-23T04:15:02.150Z",
  "updatedAt": "2026-12-23T04:15:02.150Z"
}
```

#### Representative Response JSON — Exhausted Failure (`200 OK`, `status = FAILED_DLQ`)
```json
{
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "status": "FAILED_DLQ",
  "attemptCount": 5,
  "maxAttempts": 5,
  "nextAttemptAt": null,
  "outcomeDeliveryState": "PENDING_DELIVERY",
  "artifactAvailable": false,
  "lastError": {
    "code": "ARTIFACT_STORAGE_UNAVAILABLE",
    "message": "Artifact persistence failed after maximum retry attempts.",
    "retryableByOperator": true
  },
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042",
  "requestedAt": "2026-12-23T04:15:00.000Z",
  "completedAt": "2026-12-23T04:22:18.400Z",
  "updatedAt": "2026-12-23T04:22:18.400Z"
}
```

*Allowed `status` values (aligned with [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md)):* `PENDING`, `IN_PROGRESS`, `RETRY_WAIT`, `SUCCEEDED`, `FAILED_DLQ`, `CANCELLED`, `DISCARDED`.

---

### 3.4 Operation 3 — Retrieve Artifact Metadata (`GET /v1/qr-jobs/{jobId}/artifact`)

#### Representative Response JSON — Ready (`200 OK`)
```json
{
  "qrAssetId": "ast_0194def67890",
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "artifactStatus": "ACTIVE",
  "artifactFormat": "FORMAT_PLACEHOLDER_OQ018",
  "storageArtifactKey": "qr/ticket-core/tkt_ext_00192837/v1.artifact",
  "contentChecksum": "digest-alg:0123456789abcdef_placeholder",
  "contentSizeBytes": 2480,
  "signingKeyId": "kid-2026-q4-01",
  "retrievalAccess": {
    "mode": "SHORT_LIVED_GRANT_PLACEHOLDER_OQ035",
    "accessReference": "<short-lived-authorized-grant-issued-at-runtime>",
    "expiresAt": "2026-12-23T04:20:05.000Z"
  },
  "generatedAt": "2026-12-23T04:15:02.100Z",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042"
}
```

**Security guarantees on Artifact Metadata responses:**
- **Never** returns raw signing keys, private keys, or secrets.
- **Never** returns raw signed QR payload strings inside metadata JSON.
- **Never** returns a permanent or anonymous public URL (`retrievalAccess` returns either a short-lived authorized grant or omits URLs entirely if upstream reads private storage directly — see `OQ-035`).
- If the job has not succeeded yet (e.g., `PENDING`, `IN_PROGRESS`, `RETRY_WAIT`, `FAILED_DLQ`, `CANCELLED`, `DISCARDED`), returns **`404 Not Found`** or **`409 Conflict`** with an explicit safe `errorCode` (e.g., `ARTIFACT_NOT_READY` or `ARTIFACT_DISCARDED`).

---

### 3.5 Operation 4 — Generation Outcome Callback *(Optional Push Model — Pending `ADR-P06`)*

#### Representative Request JSON (Worker → Upstream)
```json
{
  "eventId": "evt_0194ghi11223",
  "eventType": "QR_GENERATION_COMPLETED",
  "jobId": "job_0194abc12345",
  "upstreamSourceSystem": "ticket-core",
  "upstreamTicketId": "tkt_ext_00192837",
  "qrVersion": 1,
  "finalStatus": "SUCCEEDED",
  "artifact": {
    "qrAssetId": "ast_0194def67890",
    "artifactFormat": "FORMAT_PLACEHOLDER_OQ018",
    "storageArtifactKey": "qr/ticket-core/tkt_ext_00192837/v1.artifact",
    "contentChecksum": "digest-alg:0123456789abcdef_placeholder",
    "contentSizeBytes": 2480,
    "signingKeyId": "kid-2026-q4-01"
  },
  "error": null,
  "occurredAt": "2026-12-23T04:15:02.150Z",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042"
}
```

#### Expected Upstream Acknowledgement (`200 OK` or `204 No Content`)
```json
{
  "acknowledged": true,
  "disposition": "ACCEPTED",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000042"
}
```
*Allowed `disposition` values:* `ACCEPTED` (ticket transitioned to ready/active), `ALREADY_PROCESSED` (idempotent duplicate delivery), or `DISCARDED_CANCELLED` (ticket was already voided/superseded — worker marks `outcomeDeliveryState = DISCARDED_UPSTREAM`, `assetStatus = ORPHANED_DISCARDED`, and does **not** retry).

---

### 3.6 Optional Conditional Operations (Brief Field Contracts)

- **Signal Ticket Cancellation (`POST /v1/ticket-refs/{upstreamTicketId}/cancel`)** *(conditional on `OQ-004`)*
  - Required fields: `upstreamSourceSystem` *(if `OQ-033`)*, `cancelledAt` *(UTC timestamp, informational)*; optional `reason` *(sanitized bounded text, max 256, no PII)*.
  - Response (`200 OK`): `{ "upstreamTicketId": "...", "upstreamCancelState": "CANCELLED", "affectedPendingJobs": 1, "correlationId": "..." }`.
  - Idempotent: repeating on an already-cancelled ticket returns `200 OK` with unchanged `CANCELLED` state.
- **Manual Dead-Letter Requeue (`POST /v1/qr-jobs/{jobId}/requeue`)** *(conditional on `OQ-011` / `FR-010`)*
  - Requires separate elevated operator-service scope and mandatory `reason` *(bounded sanitized text, 5–256 chars, no PII)*.
  - Allowed **only** when current `status = FAILED_DLQ`; returns `202 Accepted` (new active job/requeued state) or `409 Conflict` if job is not dead-lettered.
- **Health Probes (`GET /health/live`, `GET /health/ready`)**
  - Returns `200 OK` `{ "status": "UP" }` or `503 Service Unavailable` `{ "status": "DEGRADED" }` — zero internal hostnames, versions, or dependency details.

---

## 4. HTTP Behavior & Status Codes

| Status Code | Meaning | When Returned | Client Action |
|---|---|---|---|
| **`200 OK`** | Completed / Retrieved | `GET` job status, `GET` artifact metadata, idempotent replay *(if configured — see `OQ-036`)*, cancel signal, liveness/readiness OK | Process response body. |
| **`202 Accepted`** | Asynchronous Job Accepted | New `POST /v1/qr-jobs` (or accepted manual requeue) durably queued for background processing | Save `jobId`, poll `statusUrl` with backoff (or await callback if `ADR-P06` enables push). |
| **`400 Bad Request`** | Malformed Request | Invalid JSON syntax, missing required header (`Idempotency-Key`), unexpected extra properties, malformed path ID | Do **not** retry; fix request payload/headers. |
| **`401 Unauthorized`** | Authentication Failed | Missing, expired, or invalid service credential | Do **not** retry blindly; refresh service credential and retry once. |
| **`403 Forbidden`** | Authorization Failed | Authenticated caller lacks required service permission (e.g., non-operator calling `/requeue`) | Do **not** retry; escalate permission configuration. |
| **`404 Not Found`** | Resource Missing | Unknown `jobId`, unknown `upstreamTicketId`, or no artifact exists yet | Stop polling if `jobId` unknown; check status before retrying artifact fetch. |
| **`409 Conflict`** | State or Idempotency Conflict | Reused `Idempotency-Key` with **different payload digest**; active job already exists for `(ticket, qrVersion)`; cancelled ticket conflict; artifact requested while discarded/not ready; requeue on non-`FAILED_DLQ` job | Do **not** auto-retry; inspect `errorCode` and reconcile upstream state. |
| **`415 Unsupported Media Type`** | Wrong Content-Type | Request body not `application/json` | Fix request `Content-Type` header. |
| **`422 Unprocessable Content`** | Semantic Validation Failed | Well-formed JSON failing domain/field checks (e.g., `qrVersion < 1`, unsupported format, disallowed chars, field over length cap) | Do **not** retry; inspect `details[]` and fix invalid fields. |
| **`429 Too Many Requests`** | Rate Limited | Caller exceeded configured request quota (`OQ-038`) | Retry only after waiting `Retry-After` duration + jitter. |
| **`500 Internal Server Error`** | Unexpected Worker API Error | Unhandled server failure (sanitized message only; correlation ID included) | Bounded retry with exponential backoff + jitter using **same** `Idempotency-Key`. |
| **`503 Service Unavailable`** | Temporary Dependency Outage | Queue, persistence, or readiness dependency unavailable | Retry with exponential backoff + jitter and honor `Retry-After` if present. |
| **`504 Gateway Timeout`** | Upstream Timeout | Gateway/network timed out before receiving acknowledgement | **Safe to retry `POST /v1/qr-jobs` using the exact same `Idempotency-Key`.** |

### Asynchronous Job Acceptance & Polling Lifecycle
1. Caller sends `POST /v1/qr-jobs` with a unique `Idempotency-Key` and `X-Correlation-Id`.
2. Worker validates and durably enqueues the job, returning **`202 Accepted`** with `jobId` and `statusUrl` (never blocking on signing, rendering, or artifact upload).
3. Caller polls `GET /v1/qr-jobs/{jobId}` using bounded backoff until `status` is terminal (`SUCCEEDED`, `FAILED_DLQ`, `CANCELLED`, `DISCARDED`).
4. When `status = SUCCEEDED` and `artifactAvailable = true`, caller requests `GET /v1/qr-jobs/{jobId}/artifact` to obtain artifact metadata (and short-lived grant if enabled).

---

## 5. Error Contract

All non-2xx responses (except empty `204` or proxy-level failures outside the service) return a **consistent, machine-readable JSON error envelope**. *(Alignment with a specific corporate error-envelope standard remains open under `ADR-P10`.)*

### 5.1 Error Envelope Fields
| Field | Type | Required? | Description |
|---|---|---|---|
| `errorCode` | `bounded_text` | **Yes** | Stable, machine-readable uppercase code (e.g., `VALIDATION_FAILED`, `IDEMPOTENCY_CONFLICT`). |
| `message` | `bounded_text` | **Yes** | Safe, plain-language summary with zero secrets, SQL/storage details, or stack traces. |
| `correlationId` | `bounded_text` | **Yes** | Echoed or server-generated correlation ID matching `X-Correlation-Id`. |
| `retryable` | `boolean` | **Yes** | `true` only for transient failures (`429`, `500`, `503`, `504`); `false` for client/conflict/auth errors. |
| `timestamp` | `timestamp_utc` | **Yes** | Authoritative server UTC error timestamp. |
| `details` | `array` | Optional | Present for `400`/`422` validation errors; each entry contains `field`, `code`, and safe `message`. |

### 5.2 Representative Error Examples

#### Validation Error (`422 Unprocessable Content`)
```json
{
  "errorCode": "VALIDATION_FAILED",
  "message": "One or more request fields failed validation.",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000099",
  "retryable": false,
  "timestamp": "2026-12-23T04:16:10.000Z",
  "details": [
    {
      "field": "qrVersion",
      "code": "MUST_BE_POSITIVE_INTEGER",
      "message": "qrVersion must be an integer greater than or equal to 1."
    },
    {
      "field": "upstreamTicketId",
      "code": "INVALID_CHARACTERS",
      "message": "upstreamTicketId contains disallowed characters."
    }
  ]
}
```

#### Idempotency Payload Conflict (`409 Conflict`)
```json
{
  "errorCode": "IDEMPOTENCY_KEY_CONFLICT",
  "message": "The supplied Idempotency-Key was already used with a different request payload.",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000105",
  "retryable": false,
  "timestamp": "2026-12-23T04:16:22.000Z"
}
```

#### Temporary Outage (`503 Service Unavailable`)
```json
{
  "errorCode": "TEMPORARY_UNAVAILABLE",
  "message": "The worker intake service is temporarily unavailable. Retry with backoff.",
  "correlationId": "corr_7f3c9a12-4b8e-4e10-a011-000000000112",
  "retryable": true,
  "timestamp": "2026-12-23T04:16:40.000Z"
}
```

*Strictly prohibited inside error responses:* stack traces, exception class internals, hostnames, IP addresses, database/queue/storage error strings, signing keys, tokens, raw QR payloads, or signed retrieval URLs.

---

## 6. Reliability and Security

### 6.1 Idempotent Request Replay & Conflict Handling
1. On `POST /v1/qr-jobs`, compute a cryptographic digest of the **normalized** request body (`upstreamSourceSystem`, `upstreamTicketId`, `qrVersion`, `requestedFormat`, `renderingOptions`).
2. **Same `Idempotency-Key` + Matching Digest:** Do **not** create a new job. Return the existing job's acceptance/current summary with `Idempotent-Replayed: true` (exact status code `200 OK` vs. `202 Accepted` tracked in `OQ-036`) and emit an `IDEMPOTENT_REPLAY` audit event.
3. **Same `Idempotency-Key` + Different Digest:** Reject immediately with **`409 Conflict`** (`IDEMPOTENCY_KEY_CONFLICT`), never mutate the existing job, and record an `IDEMPOTENCY_CONFLICT` audit event.
4. **Different `Idempotency-Key` + Same Active `(ticket, qrVersion)`:** Reject with **`409 Conflict`** (`ACTIVE_JOB_ALREADY_EXISTS`) per `uq_jobs_active_ticket_version` in [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md).
5. **Key Retention:** Keys remain enforceable at least through the approved idempotency retention window (`OQ-034`).

### 6.2 Client Retry & Timeout Expectations
- **Timeouts on `POST /v1/qr-jobs`:** Caller must assume the request *may* have been durably accepted server-side; **always retry using the identical `Idempotency-Key` and identical payload**.
- **Backoff Formula (Recommended):** Capped exponential backoff with full jitter for `retryable: true` errors (`429`, `500`, `503`, `504`) and network timeouts. Honor `Retry-After` when present.
- **Non-Retryable Errors:** Never automatically retry `400`, `401` (beyond one token refresh), `403`, `404`, `409`, `415`, or `422`.
- **Polling Behavior:** Poll `GET /v1/qr-jobs/{jobId}` with gentle backoff (e.g., increasing intervals up to a cap) and stop immediately once a terminal status is reached.
- **Callback Retries *(if `ADR-P06` enables push)*:** Worker retries non-2xx/timeout callback deliveries with bounded exponential backoff + jitter and marks `outcomeDeliveryState = DELIVERY_FAILED` after exhausting retries, raising an alert while leaving `GET /v1/qr-jobs/{jobId}` available for reconciliation.

### 6.3 Service-to-Service Authentication & Authorization *(Proposed Only — Technology Unapproved)*
- **Authentication:** Every non-health endpoint requires a verified **non-human service identity** presented via the corporate-approved machine-to-machine mechanism (`ADR-P07` — no specific auth product or token format selected yet).
- **Authorization (Least Privilege, Default-Deny):**
  - **Upstream Ticket Service Identity:** Allowed to call `POST /v1/qr-jobs`, `GET /v1/qr-jobs/{jobId}`, `GET /v1/qr-jobs/{jobId}/artifact`, and (if enabled) `POST /v1/ticket-refs/{upstreamTicketId}/cancel`.
  - **Elevated Operations Recovery Identity:** Required solely for `POST /v1/qr-jobs/{jobId}/requeue` (if enabled).
  - **Worker Callback Identity:** Distinct identity allowed solely to call the configured upstream outcome callback URL.
- **Transport Security:** Encrypted transport required on all service-to-service and callback links (`SEC-006`); reject plaintext connections.
- **Input & XSS Hygiene:** Enforce strict request size caps, allowlists, enum validation, and `additionalProperties` rejection (`SEC-003`, `SEC-007`). Sanitize all error messages and `reason` inputs.

### 6.4 Safe Private Artifact Retrieval
- Backing artifact storage stays **strictly private** with anonymous access disabled (`QR-007`).
- Artifact metadata never exposes a raw permanent URL or raw QR payload string.
- If `OQ-035` selects short-lived grants, each issued grant must be **read-only, single-artifact-scoped, time-bounded**, and excluded from logs/audit tables (`MON-002`).
- If `OQ-035` selects direct upstream storage reads, `retrievalAccess` is omitted and upstream uses its own read-only scoped identity against `storageArtifactKey` (verifying `contentChecksum` as needed).
- Discarded/superseded/purged artifacts must never issue active retrieval grants.

---

## 7. Open Decisions & Unresolved Questions

### 7.1 Preserved Decisions From Prior Documents

| ID | Decision Area | API Contract Impact |
|---|---|---|
| **OQ-028** | **System Boundary** | Decides whether these APIs are the complete ENG-139055 surface (Option A) or require separate user-facing Ticket CRUD/UI APIs (Option B). |
| **OQ-018** | **QR Format / Version Strategy** | Determines allowed enum values for `requestedFormat`/`artifactFormat` and whether one job produces one artifact or multiple format variants. |
| **OQ-033** | **Multiple Upstream Sources** | Determines whether `upstreamSourceSystem` is required on intake, scoping of `Idempotency-Key`, and path uniqueness for `/v1/ticket-refs/{upstreamTicketId}/cancel`. |
| **OQ-034** | **Idempotency Derivation & Retention** | Defines caller-generated vs. ticket/version-derived `Idempotency-Key`, exact replay window, and interaction with `MANUAL_REQUEUE`. |
| **ADR-P02** | **Database Technology Decision** | Affects underlying transactional consistency for conditional uniqueness, lease claiming, and status-query performance. |

### 7.2 Additional Questions Required to Finalize This API Contract

| ID | Question | Impact on Final Contract |
|---|---|---|
| **ADR-P06** | **Outcome Delivery Model:** Polling only, push callback only, or hybrid? | Determines whether Operation 4 (Worker → Upstream callback) is built in v1. |
| **ADR-P07** | **Service Auth & Callback Verification:** Which corporate machine-to-machine authentication and callback-signing standard applies? | Defines exact `Authorization` header semantics and callback replay/signature headers. |
| **ADR-P10** | **Error Envelope & Naming Convention:** Must errors follow a specific corporate HTTP error standard (and URL versioning scheme)? | Locks exact error JSON property names and `/v1` vs. header versioning. |
| **OQ-035** *(new)* | **Artifact Access Pattern:** Does the worker issue **short-lived read grants** in `GET .../artifact`, proxy artifact bytes, or return metadata only for upstream's direct private storage read? | Determines `retrievalAccess` payload shape and IAM permissions. |
| **OQ-036** *(new)* | **Idempotent Replay Status Code:** On duplicate `Idempotency-Key` with matching payload, should intake return **`200 OK`** or **`202 Accepted`** (matching original)? | Finalizes client contract for duplicate submission handling. |
| **OQ-037** *(new)* | **Callback Endpoint Configuration:** If push callbacks are enabled, how are callback target URL, timeout, retry ceiling, and `eventId` dedup contract managed? | Required before implementing Operation 4. |
| **OQ-038** *(new)* | **Rate Limits & Request Size Caps:** What per-caller RPS/burst limits, max JSON body size, and `Retry-After` defaults apply? | Finalizes `429` behavior and DoS protection bounds (`SEC-009`). |
| **OQ-004** | **Ticket Cancellation / Regeneration Rules:** Are in-flight cancellation signals and `qrVersion > 1` regenerations required in v1? | Confirms whether Operation 5 is in v1 or deferred. |
| **OQ-011** | **5 SP Scope Check:** Is `POST /v1/qr-jobs/{jobId}/requeue` included in MVP or deferred behind an ops runbook? | Confirms whether Operation 6 is in v1. |
| **OQ-031** | **Simulated Analytics Message (`MON-006`):** Exact message, trigger (API intake vs. worker completion), environment, and sink? | Confirms whether any API event triggers this telemetry message. |

### 7.3 Provisional Assumptions *(Not Yet Approved)*
1. JSON over HTTPS is acceptable for service-to-service communication (matching user request for a REST API contract proposal).
2. `upstreamTicketId` and `jobId` are opaque non-PII identifiers safe to place in URL paths and logs (never email, phone, or customer names).
3. One artifact format is generated per job (`OQ-018` provisional default).
4. Polling via `GET /v1/qr-jobs/{jobId}` is the simplest v1 outcome mechanism for a **5 Story Point** delivery; push callback stays optional under `ADR-P06`.
5. Upstream performs final conditional acceptance (`TL-002`) so cancelled/superseded tickets never revive from late completions.

---

## 8. Review & Approval Checklist

- [ ] Confirm **worker-only API ownership** vs. upstream boundary (`OQ-028`).
- [ ] Approve **minimum operations set** (Operations 1–3 + polling vs. callback Operation 4 under `ADR-P06`).
- [ ] Confirm whether optional **Cancel Signal** (Operation 5) and **Manual Requeue** (Operation 6) are in v1 (`OQ-004`, `OQ-011`).
- [ ] Resolve **`OQ-018`, `OQ-033`, `OQ-034`, `OQ-035`, `OQ-036`, `OQ-037`, `OQ-038`**.
- [ ] Approve **error envelope & versioning convention** (`ADR-P10`), **service auth standard** (`ADR-P07`), and **database choice** (`ADR-P02`).
- [ ] Verify **zero-PII, zero-secret, zero-public-URL** guarantees across all examples and headers.

---

*End of Provisional REST API Contract Proposal. Stopped as requested — awaiting stakeholder review and approval before generating executable API specifications (e.g., OpenAPI) or implementation code.*
