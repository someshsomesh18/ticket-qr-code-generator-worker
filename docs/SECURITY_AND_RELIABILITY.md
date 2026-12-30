# ENG-139055 — Security & Reliability Architecture (Provisional)

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | [ARCHITECTURE.md](./ARCHITECTURE.md), [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) (v0.3), [API_CONTRACTS.md](./API_CONTRACTS.md) (v0.3) |
| **Version** | 0.3 (Consolidated Technology-Neutral Security & Reliability) |

> **Governance & Scope Notice**
> - **Documentation only:** No code, configs, or compliance certifications are claimed.
> - **v1 Scope:** Covers intake, worker execution, `SVG` rendering safety, private artifact access, retry/dead-letter handling, lease fencing, and preserved future UI XSS/CSP hygiene. Push callbacks, cancellation races, offline outbox, and `/requeue` are **deferred** from v1.
> - **Signing Decision Open (`ADR-P04`):** Cryptographic signing is not yet selected; signing-key controls below apply conditionally when `ADR-P04` selects a keyed signing scheme.

---

## 1. Trust Boundaries & Least Privilege

1. **External / Browser UI ↔ API Service:** Untrusted user input terminates at the API validation boundary. Require authenticated sessions/identities (`ADR-P07`), default-deny authorization, and fail-closed behavior if auth verification is unavailable.
2. **API / Worker ↔ Relational Store & Queue:** Parameterized queries only; runtime worker identity has write/append-only access to `generation_audit_events` (no `UPDATE` or `DELETE`).
3. **Worker ↔ Managed Secrets / Key Store *(Conditional on `ADR-P04`)*:** When keyed signing is selected, the worker has read-only access to the `ACTIVE` signing key; key creation, rotation, and revocation are segregated to admin/platform roles.
4. **Worker ↔ Private Artifact Storage:** Worker has write/overwrite access under the designated `SVG` prefix; anonymous/public read and bucket listing are disabled.
5. **Telemetry Sink:** One-way redacted flow—zero secrets, signing keys, raw QR payloads, retrieval grant URLs, or PII.

---

## 2. QR Payload, Signing Keys & XSS/Input Safety

- **Opaque Zero-PII QR Payload:** Encodes only non-sensitive identifiers and `qrVersion = 1`—never names, emails, notes, or sequential DB IDs. If `ADR-P04` selects a keyed signing scheme, the payload also carries `kid` and a cryptographic integrity tag verified using **constant-time comparison** (algorithm open under `ADR-P04`).
- **Signing Key Rotation (`kid`) *(Conditional on `ADR-P04`)*:** Keys live solely in the Managed Secrets / Key Store (`signing_key_id` in `qr_asset_metadata` is `NULL` while `ADR-P04` is undecided or unkeyed). When keyed signing is active, new generations use the single `ACTIVE` key; prior keys stay `VERIFY_ONLY` during the overlap window (`OQ-042`) before moving to `RETIRED`, and suspected compromise transitions the `kid` to `REVOKED` immediately.
- **Strict Input Validation & Cursor Hygiene:** Allowlists, length caps, `Content-Type: application/json` enforcement (`415`), and rejection of unexpected JSON properties (`400`/`422`). For `GET /v1/qr-jobs`, opaque `cursor` values must be validated strictly—malformed or tampered cursors are rejected with `400 Bad Request` without leaking internal DB sort keys or table structure (exact cursor encoding/tamper-protection mechanism remains an **Open Decision**).
- **XSS & `SVG` Safety:**
  - Generated `SVG` artifacts contain **pure geometric primitives only** (`<path>`/`<rect>`)—zero `<script>`, `<foreignObject>`, event handlers, or external references.
  - Future UI renders QR assets via isolated `<img src="...">` (never unsanitized inline `SVG` or `innerHTML`), escapes all rendered text, and enforces strict Content Security Policy (`SEC-007`).
  - Error responses and `sanitized_last_error_msg` never echo raw untrusted input, stack traces, hostnames, or internal SQL/storage details.

---

## 3. Private Artifact Access

- Backing `SVG` storage is strictly private (`QR-007`).
- **`storage_artifact_key` Privacy:** Storage keys use an **opaque, non-reversible derivation** (never containing raw `upstream_source_system` or `upstream_ticket_id`) and are **never exposed** in public API responses (`GET /v1/qr-jobs/{jobId}/artifact`).
- **Grant Gating:** `GET /v1/qr-jobs/{jobId}/artifact` issues a **short-lived, single-artifact, read-only retrieval grant** only when `job_status = 'SUCCEEDED'` and `asset_status = 'ACTIVE'` (exact grant mechanism open under `ADR-P07` / `OQ-035`).
- **Purged Artifacts:** When `job_status = 'SUCCEEDED'` but `asset_status = 'PURGED'`, `GET /v1/qr-jobs/{jobId}` and `GET /v1/qr-jobs` return `artifactAvailable: false` (and `artifactMetadataUrl: null`), and `GET /v1/qr-jobs/{jobId}/artifact` returns `404 Not Found` (`ARTIFACT_NOT_READY`)—never issuing a grant.
- Issued grant URLs/tokens are never logged or stored in the database.

---

## 4. Reliability, Retries, Idempotency & Crash Recovery

### 4.1 Failure Classification, State Invariants & Retry Policy
- **Permanent (No Retry):** `400`, `401` (refresh at most once), `403`, `404`, `409`, `415`, `422`, malformed worker payloads, or *(if `ADR-P04` selects keyed signing)* revoked/missing active `kid` → fail fast (`FAILED_DLQ` if inside worker).
- **Transient (Bounded Retry):** `429` (honor `Retry-After`), `500`/`503`/`504`, network drops, queue/storage/secrets-store timeouts → retry with **capped exponential backoff + full jitter**:
  - `delay = random(0, min(MAX_BACKOFF, BASE_BACKOFF * 2^(attempt - 1)))`
- **State & Timestamp Invariants:** Follow [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) Section 4.2 (`next_attempt_at` non-null iff `PENDING` or `RETRY_WAIT`; `lease_owner_id`/`lease_expires_at` non-null iff `IN_PROGRESS`; `completed_at` non-null iff `SUCCEEDED` or `FAILED_DLQ`).
- **Dead-Letter Isolation (`FAILED_DLQ`):** When `attempt_count >= max_attempts` (or on permanent worker error), transition job to `FAILED_DLQ`, append `DEAD_LETTERED` to `generation_audit_events`, and fire an alert (`MON-004`). Poison-pill jobs leave the active queue immediately.

### 4.2 Three-Layer Idempotency, Retention & Fencing
1. **Intake Idempotency & Retention (`OQ-034`):**
   - Within the configured retention window, same `Idempotency-Key` + matching `request_payload_digest` returns **`200 OK`** (`Idempotent-Replayed: true`) and emits `IDEMPOTENT_REPLAY`; differing digest rejects with **`409 Conflict`** (`IDEMPOTENCY_KEY_CONFLICT`) and emits `IDEMPOTENCY_CONFLICT`.
   - After retention expiry/purge, reusing an expired `Idempotency-Key` is treated as a new logical request—however, if any retained `qr_asset_metadata` row (`ACTIVE` or `PURGED`) already exists for `(upstreamSourceSystem, upstreamTicketId, qrVersion = 1)` per `uq_assets_ticket_version`, intake rejects with **`409 Conflict`** (`ASSET_ALREADY_EXISTS`).
2. **Active-Job Uniqueness:** `uq_jobs_active_ticket_version` blocks concurrent active jobs (`PENDING`, `IN_PROGRESS`, `RETRY_WAIT`) for the same `(external_ticket_ref_id, qr_version)` (`409 ACTIVE_JOB_ALREADY_EXISTS`).
3. **Worker Lease & `fencing_token`:** Every claim/reclaim increments `fencing_token`. Stale/zombie workers attempting to commit with an outdated `fencing_token` are rejected (`REJECTED_STALE_FENCE`) with zero mutation. Deterministic opaque `storage_artifact_key` ensures crash-reclaim overwrites the exact same `SVG` path safely.

---

## 5. Observability & Redaction

- **Correlation:** Propagate `correlation_id` across API → DB → Queue → Worker → Logs/Metrics.
- **Redaction Allowlist:** Log only `timestamp`, `level`, `component`, `event`, `correlationId`, `jobId`, opaque `upstreamTicketId`, `qrVersion`, `attemptNumber`, `fencingToken`, `errorCategory`, `durationMs`, `outcome`.
- **UI-Only Analytics (`MON-006`):** Browser console log `"[Analytics] User interacted with Ticket QR Code Generator Worker"` is excluded from backend logs, DB, and APIs.

---

## 6. Open Security & Reliability Questions

- **`ADR-P04` / `OQ-017` / `OQ-021`:** Symmetric HMAC-SHA256 vs. asymmetric Ed25519 vs. unkeyed scheme (governs `kid` and signing-key controls).
- **`ADR-P07` / `OQ-035` / `OQ-042`:** Auth mechanism, short-lived grant implementation, key rotation cadence, and overlap window.
- **`OQ-046` *(Cursor Protection)*:** Exact opaque cursor encoding and tamper-protection mechanism (e.g., HMAC-signed vs. encrypted cursor) for `GET /v1/qr-jobs`.
- **`OQ-016` / `OQ-034` / `OQ-043`:** Regulatory/compliance requirements, data residency, idempotency retention window, and audit tamper-evidence.
- **`OQ-038` / `OQ-039` / `OQ-040`:** Rate limits, numeric retry/backoff/lease/timeout values, and DLQ on-call ownership.
