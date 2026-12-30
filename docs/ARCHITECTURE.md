# ENG-139055 — System Architecture (Provisional)

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL — Awaiting Stakeholder Review & Approval** |
| **Version** | 0.3 (Consolidated Provisional Architecture) |

> **Governance & Scope Notice**
> - This document is a **provisional, technology-neutral system architecture** prepared for stakeholder review. No technology choices (database, queue, object storage, auth provider, signing algorithm, or frontend framework) are approved yet; all concrete selections are tracked as **Open ADRs** in Section 5.
> - **No application code, SQL/DDL, or tests** are included in this phase.
> - Superseded draft proposals are preserved unmodified in [`docs/archive/`](./archive/).

---

## 1. Purpose & v1 Scope Boundary

### 1.1 Business Context
Manual paper logs and Excel spreadsheets cause lost ticket records, slow floor turnaround, duplicate entries, and inconsistent status tracking. ENG-139055 introduces a **Ticket QR Code Generator Worker** platform with a user-facing interface and an asynchronous QR generation backend.

### 1.2 Confirmed v1 Scope Boundary
- **UI-Inclusive Product:** The eventual product includes a user-facing Ticket QR Code Generator interface.
- **v1 Core Capability:** Submitting a QR generation request (`upstreamSourceSystem`, `upstreamTicketId`, `qrVersion = 1`, `SVG` format only) and viewing its status and generated QR result (`GET /v1/qr-jobs` list + `GET /v1/qr-jobs/{jobId}` polling + short-lived artifact retrieval grant).
- **UI-Only Analytics (`MON-006`):** After the user completes the primary generate action, the UI logs exactly `"[Analytics] User interacted with Ticket QR Code Generator Worker"` to the browser console. This is a UI-only simulation and is **not** persisted in the database or sent through the API.
- **Preserved Future UI Requirements:** Loading feedback, friendly empty states, invalid-field feedback, keyboard accessibility, WCAG 2.1 AA / Lighthouse 100 targets, monochromatic `16px`/`32px` design system, and XSS-safe handling are preserved in [ACCESSIBILITY_AND_UI_REQUIREMENTS.md](./ACCESSIBILITY_AND_UI_REQUIREMENTS.md).

### 1.3 Explicitly Excluded / Deferred From v1
- Full ticket CRUD (edit/update/delete, notes, categories, human-readable fallback labels).
- Physical QR scanning / verification workflows.
- Persistent browser offline outbox / disconnected sync queues.
- Ticket cancellation, voiding, and `qrVersion > 1` regeneration flows.
- Push outcome callbacks (v1 uses polling via `GET /v1/qr-jobs/{jobId}`).
- Admin DLQ console UI and manual `/requeue` API endpoint (dead-lettered jobs are triaged via operational runbook).

---

## 2. System Context & Component Architecture

### 2.1 High-Level Context

```mermaid
flowchart LR
    Staff["Floor Staff & Operators\n(Browser / Tablet UI)"]
    UI["Ticket QR Generator Web UI\n(Monochromatic, Accessible, UI-Only Console Analytics)"]
    API["QR Job API Service\n(AuthN/AuthZ, Validation, Idempotency)"]
    DB[("Relational Metadata & Job Store\n(Technology Open: ADR-P02)")]
    Q["Durable Job Queue\n(Technology Open: ADR-P01)"]
    Worker["QR Generation Worker\n(Stateless Replicas)"]
    Secrets["Managed Secrets / Key Store\n(Conditional Signing Keys if ADR-P04; Secrets: ADR-P07)"]
    Storage["Private Artifact Storage\n(Encrypted Non-Public SVG Assets: ADR-P03)"]
    Tel["Observability Sink\n(Redacted Logs, Metrics, Traces: ADR-P08)"]

    Staff -->|"HTTPS"| UI
    UI -->|"POST /v1/qr-jobs\nGET /v1/qr-jobs, /v1/qr-jobs/{id}, /artifact"| API
    API -->|"ACID Read/Write"| DB
    API -->|"Enqueue Durable Job"| Q
    API -->|"Issue Short-Lived Grant"| Storage
    Worker -->|"Lease Claim / Retry / Ack"| Q
    Worker -->|"Update Job, Attempts, Metadata, Audit"| DB
    Worker -.->|"Read Active Signing Key (if ADR-P04 keyed)"| Secrets
    Worker -->|"Deterministic Private SVG Write"| Storage
    API -.->|"Redacted Telemetry + Correlation ID"| Tel
    Worker -.->|"Redacted Telemetry + Correlation ID"| Tel
```

### 2.2 Component Responsibilities

| Component | Responsibilities | Explicitly Does Not Do (v1) |
|---|---|---|
| **Web UI** | Submit QR generation requests (`upstreamSourceSystem`, `upstreamTicketId`), list jobs with friendly empty states, poll status, display/print `SVG` via isolated `<img>`, log `"[Analytics] User interacted with Ticket QR Code Generator Worker"` to console | Persist offline drafts in IndexedDB, verify/scan QRs, void tickets, or manage DLQ requeues |
| **QR Job API Service** | Authenticate callers, validate inputs against strict allowlists, enforce caller-generated `Idempotency-Key`, persist job + audit event, return `202 Accepted` (new) or `200 OK` (replay), serve cursor-paginated `GET /v1/qr-jobs`, issue short-lived artifact grants | Render QR SVGs synchronously inside the HTTP request thread |
| **Relational Store** | Authoritative persistence for `external_ticket_refs`, `qr_generation_jobs`, `qr_asset_metadata`, `worker_execution_attempts`, and append-only `generation_audit_events` | Store raw `SVG` binary payloads, signing key material, raw QR tokens, or PII |
| **Durable Job Queue** | Buffer pending jobs, support exclusive time-bounded leases, track delayed retries, isolate exhausted poison-pill jobs | Store business ticket records |
| **QR Generation Worker** | Claim leased jobs, construct opaque zero-PII payload (`qrVersion = 1`; signed with `kid` only if `ADR-P04` selects keyed signing), render pure-geometry `SVG` with 4-module quiet zone, write deterministically to private storage, record metadata and audit events | Expose public HTTP endpoints or mutate append-only audit rows |
| **Private Artifact Storage** | Store encrypted, non-public `SVG` assets under deterministic, opaque non-reversible `storage_artifact_key` paths (never exposed in public API responses) | Serve anonymous/public URLs |
| **Managed Secrets / Key Store** | Store service secrets and (if `ADR-P04` selects keyed signing) signing keys keyed by `kid`, enforcing rotation and least-privilege access | Expose key material in logs, DB, or source control |
| **Observability Sink** | Collect redacted structured logs, correlation IDs, metrics, and DLQ alerts | Store PII, raw QR payloads, secrets, or retrieval grant URLs |

---

## 3. Core v1 Runtime Flows

### 3.1 Submit Request & Asynchronous SVG Generation
1. **Submit:** User/caller submits `POST /v1/qr-jobs` with `upstreamSourceSystem`, `upstreamTicketId`, `Idempotency-Key`, and optional `X-Correlation-Id` (`qrVersion` defaults to `1`; `SVG` only).
2. **Idempotency Check:**
   - **New `Idempotency-Key`:** API creates/anchors `external_ticket_refs`, inserts `qr_generation_jobs` (`status = PENDING`, `qr_version = 1`), appends `JOB_CREATED` to `generation_audit_events`, enqueues work, and returns **`202 Accepted`**.
   - **Matching Replay:** Same `Idempotency-Key` + matching payload digest returns **`200 OK`** with the existing job and `Idempotent-Replayed: true` (emits `IDEMPOTENT_REPLAY`).
   - **Conflicting / Duplicate Rejections (`409 Conflict`):** Same `Idempotency-Key` + differing payload digest returns `IDEMPOTENCY_KEY_CONFLICT`; concurrent active jobs return `ACTIVE_JOB_ALREADY_EXISTS`; any retained `qr_asset_metadata` row (`ACTIVE` or `PURGED`, including post-expiry requests) returns `ASSET_ALREADY_EXISTS`.
3. **Worker Execution:** Worker claims a lease (incrementing `fencing_token`), optionally fetches the active signing key (`kid`) if `ADR-P04` selects keyed signing, constructs an opaque zero-PII payload, renders a pure-geometry `SVG` with a 4-module quiet zone, writes deterministically to an opaque `storage_artifact_key` in private storage, inserts `qr_asset_metadata` (`ACTIVE`), transitions job to `SUCCEEDED`, and appends `JOB_SUCCEEDED`.
4. **UI Status & Result:** UI polls `GET /v1/qr-jobs/{jobId}` (or refreshes `GET /v1/qr-jobs`). `artifactAvailable` is `true` **only** when `qr_asset_metadata.asset_status = 'ACTIVE'`; the UI then fetches `GET /v1/qr-jobs/{jobId}/artifact` for `SVG` metadata and a short-lived retrieval grant. If a `SUCCEEDED` job's asset is `PURGED`, `artifactAvailable` is `false` (`artifactMetadataUrl: null`), and `GET /v1/qr-jobs/{jobId}/artifact` returns `404 Not Found` (`ARTIFACT_NOT_READY`) with no grant.

### 3.2 Failure, Crash Recovery & Dead-Letter Flow
- **Transient Failures:** Worker records a `RETRYABLE_FAIL` attempt, schedules `RETRY_WAIT` using capped exponential backoff with full jitter, and appends `RETRY_SCHEDULED`.
- **Worker Crash:** When `lease_expires_at` passes, another worker reclaims the job, increments `fencing_token`, and overwrites the deterministic `SVG` path safely. Stale commits with an old `fencing_token` are rejected (`REJECTED_STALE_FENCE`).
- **Exhaustion / Permanent Error:** Once `attempt_count >= max_attempts` (or on permanent error), the job moves to `FAILED_DLQ`, appends `DEAD_LETTERED`, and triggers an operational alert.

---

## 4. Non-Functional & Quality Targets (Provisional)

- **Accessibility:** WCAG 2.1 Level AA baseline, **100 Lighthouse Accessibility** score on all delivered UI states, full keyboard operability, and monochromatic `16px`/`32px` grid (details in [ACCESSIBILITY_AND_UI_REQUIREMENTS.md](./ACCESSIBILITY_AND_UI_REQUIREMENTS.md)).
- **Security:** Default-deny AuthN/AuthZ, zero PII in QR payloads and DB, pure-geometry `SVG` (no `<script>` or external refs), short-lived private artifact grants, and strict log redaction (details in [SECURITY_AND_RELIABILITY.md](./SECURITY_AND_RELIABILITY.md)).
- **Naming & Time Standards:** `snake_case` plural DB tables, `camelCase` JSON API fields, UTC ISO-8601 timestamps everywhere.

---

## 5. Open Architecture Decisions (ADRs Requiring Approval)

| ADR ID | Decision Area | Neutral Options / Scope | Linked Open Questions |
|---|---|---|---|
| **ADR-P01** | **Job Queue & Intake Handoff** | Embedded DB transactional outbox vs. dedicated managed queue | `OQ-001`, `OQ-026` |
| **ADR-P02** | **Database Engine & ID Strategy** | Relational DB engine, UUIDv7/v4 vs. sequence, partial index support | `OQ-008`, `OQ-026` |
| **ADR-P03** | **Private Artifact Storage** | Cloud object storage vs. on-prem blob store | `OQ-009`, `OQ-016`, `OQ-026` |
| **ADR-P04** | **QR Payload Signing Scheme** | Symmetric HMAC-SHA256 vs. asymmetric Ed25519 vs. unkeyed scheme | `OQ-017`, `OQ-021` |
| **ADR-P05** | **QR Rendering Library** | Approved pure-geometry `SVG` generator library (v1 `SVG` only) | `OQ-006` |
| **ADR-P06** | **Outcome Delivery Model** | *Resolved for v1:* Polling via `GET /v1/qr-jobs/{jobId}` (push callbacks deferred) | — |
| **ADR-P07** | **AuthN, Secrets Store & Retrieval Grant** | OIDC/JWT / service identity, KMS/Vault, and short-lived grant mechanism | `OQ-023`, `OQ-035`, `OQ-042` |
| **ADR-P08** | **Observability & Telemetry Stack** | OpenTelemetry / corporate logging, metrics, and alerting platform | `OQ-025`, `OQ-040` |
| **ADR-P09** | **Runtime, Language & Hosting** | Corporate-approved backend & worker runtime, container/serverless topology | `OQ-001`, `OQ-007`, `OQ-026` |
| **ADR-P10** | **Error Envelope & Cursor Standard** | RFC 9457 (`application/problem+json`) vs. custom JSON error envelope; opaque cursor encoding/tamper protection | `OQ-026`, `OQ-046` |
| **ADR-P11** | **Frontend Framework & Audit Tooling** | Approved UI framework, CSS token architecture, Lighthouse CI gate | `OQ-024`, `OQ-032` |

*Additional Open Questions:* `OQ-034` (idempotency retention window), `OQ-038` (rate limits & payload size caps), `OQ-039` (retry/backoff/lease/timeout & slow-network UI thresholds), `OQ-046` (opaque cursor tamper-protection mechanism for `GET /v1/qr-jobs`).

---

## 6. Related Canonical Documents

- [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) — Aligned Mermaid ERD, engine-neutral 3NF tables, constraints, indexes, and retention rules
- [API_CONTRACTS.md](./API_CONTRACTS.md) — Provisional REST API contracts (`POST /v1/qr-jobs`, `GET /v1/qr-jobs`, `GET /v1/qr-jobs/{jobId}`, `GET /v1/qr-jobs/{jobId}/artifact`, health probes)
- [SECURITY_AND_RELIABILITY.md](./SECURITY_AND_RELIABILITY.md) — Consolidated threat model, XSS/input safety, redaction, retry/backoff, and lease fencing
- [ACCESSIBILITY_AND_UI_REQUIREMENTS.md](./ACCESSIBILITY_AND_UI_REQUIREMENTS.md) — WCAG 2.1 AA, Lighthouse 100, monochromatic `16px`/`32px` design, empty/loading/error UX, and UI console analytics rule
- [`docs/archive/`](./archive/) — Superseded draft proposal documents preserved for historical reference
