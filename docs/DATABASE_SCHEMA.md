# ENG-139055 — Definitive Relational Database Schema & ERD (Provisional)

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | [ARCHITECTURE.md](./ARCHITECTURE.md) |
| **Version** | 0.3 (Database-Engine Neutral, Non-Executable Specification) |

> **Governance & Scope Notice**
> - **No executable SQL or DDL** is included; database engine selection remains open under **`ADR-P02`**.
> - **v1 Scope Alignment:** Models initial QR generation (`qr_version = 1`, `artifact_format = 'SVG'`), cursor-paginated job listing, idempotent replay, lease fencing, retry forensics, and append-only audit events. Cancellation, regeneration (`qr_version > 1`), push-callback delivery state, and manual `/requeue` are **deferred** from v1.
> - **Signing Decision Open (`ADR-P04`):** Cryptographic signing is not yet selected; `signing_key_id` and `signing_key_metadata_refs` are strictly optional/conditional until `ADR-P04` is resolved.
> - **Zero Secrets & Zero PII:** Signing keys, raw QR payloads, retrieval grant URLs, binary `SVG` payloads, and personal data are strictly excluded from all tables.

---

## 1. Conceptual Entity-Relationship Diagram (Aligned 1:1 With Tables)

```mermaid
erDiagram
    EXTERNAL_TICKET_REFS ||--o{ QR_GENERATION_JOBS : "anchors"
    EXTERNAL_TICKET_REFS ||--o{ QR_ASSET_METADATA : "owns_assets_for"
    QR_GENERATION_JOBS ||--o| QR_ASSET_METADATA : "produces_at_most_one"
    QR_GENERATION_JOBS ||--o{ WORKER_EXECUTION_ATTEMPTS : "records_attempts"
    QR_GENERATION_JOBS ||--o{ GENERATION_AUDIT_EVENTS : "logs_audit_events"
    SIGNING_KEY_METADATA_REFS |o--o{ QR_ASSET_METADATA : "optionally_identifies_kid_for"

    EXTERNAL_TICKET_REFS {
        identifier external_ticket_ref_id PK
        bounded_text upstream_source_system UK
        bounded_text upstream_ticket_id UK
        timestamp_utc first_seen_at
        timestamp_utc last_seen_at
    }

    QR_GENERATION_JOBS {
        identifier job_id PK
        identifier external_ticket_ref_id FK
        integer qr_version
        enum_text artifact_format
        bounded_text idempotency_key UK
        fixed_hash request_payload_digest
        enum_text job_status
        integer attempt_count
        integer max_attempts
        integer fencing_token
        bounded_text lease_owner_id
        timestamp_utc lease_expires_at
        timestamp_utc next_attempt_at
        bounded_text correlation_id
        bounded_text sanitized_last_error_code
        unbounded_sanitized_text sanitized_last_error_msg
        timestamp_utc requested_at
        timestamp_utc completed_at
        timestamp_utc updated_at
    }

    QR_ASSET_METADATA {
        identifier qr_asset_id PK
        identifier job_id FK, UK
        identifier external_ticket_ref_id FK
        integer qr_version
        enum_text artifact_format
        bounded_text storage_artifact_key UK
        fixed_hash content_checksum
        integer content_size_bytes
        bounded_text signing_key_id FK
        enum_text asset_status
        timestamp_utc generated_at
        timestamp_utc status_changed_at
        timestamp_utc purged_at
    }

    WORKER_EXECUTION_ATTEMPTS {
        identifier attempt_id PK
        identifier job_id FK
        integer attempt_number
        integer fencing_token
        bounded_text worker_instance_id
        enum_text attempt_outcome
        bounded_text error_category
        unbounded_sanitized_text sanitized_error_detail
        bounded_text correlation_id
        timestamp_utc started_at
        timestamp_utc finished_at
    }

    GENERATION_AUDIT_EVENTS {
        identifier audit_event_id PK
        identifier job_id FK
        enum_text event_type
        enum_text from_status
        enum_text to_status
        enum_text actor_type
        bounded_text actor_ref
        unbounded_sanitized_text reason
        bounded_text correlation_id
        timestamp_utc occurred_at
    }

    SIGNING_KEY_METADATA_REFS {
        bounded_text signing_key_id PK
        enum_text key_status
        bounded_text external_secret_ref UK
        timestamp_utc activated_at
        timestamp_utc overlap_expires_at
        timestamp_utc last_synced_at
    }
```

---

## 2. Generic Data Type Legend *(Engine-Neutral)*

| Generic Type | Conceptual Meaning |
|---|---|
| `identifier` | Fixed-size opaque unique surrogate key (generation strategy deferred to `ADR-P02`). |
| `bounded_text(N)` | Character string with enforced maximum length `N`. |
| `unbounded_sanitized_text` | Variable-length non-PII diagnostic/reason text with an enforced application cap. |
| `fixed_hash(N)` | Fixed-length cryptographic digest string of length `N`. |
| `integer` | Signed whole number (constrained by check rules). |
| `timestamp_utc` | Point-in-time value normalized to authoritative server UTC with sub-second precision. |
| `enum_text(N)` | `bounded_text(N)` restricted to an explicit allowlist of discrete state codes. |

---

## 3. Table Definitions & Column Data Dictionary

### 3.1 `external_ticket_refs` *(Required — Minimal Zero-PII Anchor)*
Preserves a clean 3NF anchor for `(upstream_source_system, upstream_ticket_id)` without storing ticket business fields or PII, and provides a clean seam for future v2 cancellation/regeneration.

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `external_ticket_ref_id` | `identifier` | `NOT NULL` | System-generated | `PK` (`pk_external_ticket_refs`) | Internal opaque surrogate key. |
| `upstream_source_system` | `bounded_text(64)` | `NOT NULL` | None | Part of `uq_ext_ticket_refs_source_ticket` | Originating upstream system identifier. |
| `upstream_ticket_id` | `bounded_text(128)` | `NOT NULL` | None | Part of `uq_ext_ticket_refs_source_ticket` | Opaque ticket ID from upstream system. |
| `first_seen_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp when first seen. |
| `last_seen_at` | `timestamp_utc` | `NOT NULL` | Current UTC | `CK >= first_seen_at` | Authoritative UTC timestamp of most recent intake request. |

### 3.2 `qr_generation_jobs` *(Required — Core Orchestration)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `job_id` | `identifier` | `NOT NULL` | System-generated | `PK` (`pk_qr_generation_jobs`); part of `uq_jobs_id_ticket_version` | Unique worker job identifier. |
| `external_ticket_ref_id` | `identifier` | `NOT NULL` | None | `FK` (`fk_jobs_ticket_ref`) → `external_ticket_refs`; part of `uq_jobs_id_ticket_version` & `uq_jobs_active_ticket_version` | Anchor reference to the upstream ticket. |
| `qr_version` | `integer` | `NOT NULL` | `1` | `CK = 1` *(v1; `>= 1` when v2 regeneration enabled)*; part of `uq_jobs_id_ticket_version` & `uq_jobs_active_ticket_version` | Target QR version (defaults to `1` in v1). |
| `artifact_format` | `enum_text(16)` | `NOT NULL` | `'SVG'` | `CK IN ('SVG')` *(v1 `SVG` only)* | Target artifact format (`SVG` in v1). |
| `idempotency_key` | `bounded_text(128)` | `NOT NULL` | None | `uq_jobs_idempotency_key` | Caller-generated replay identity per logical request (see Section 5). |
| `request_payload_digest` | `fixed_hash(64)` | `NOT NULL` | None | Fixed-length digest check | Cryptographic digest of normalized intake request; detects conflicting reuse of `idempotency_key`. |
| `job_status` | `enum_text(24)` | `NOT NULL` | `'PENDING'` | `CK IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED_DLQ')` | Current lifecycle state (`CANCELLED`/`DISCARDED` deferred from v1). |
| `attempt_count` | `integer` | `NOT NULL` | `0` | `CK >= 0` | Number of execution attempts claimed so far. |
| `max_attempts` | `integer` | `NOT NULL` | Configurable *(provisional: 5)* | `CK >= 1` | Maximum allowed attempts before `FAILED_DLQ` (`OQ-039`). |
| `fencing_token` | `integer` | `NOT NULL` | `0` | `CK >= 0` | Monotonically incremented on every lease claim/reclaim; blocks stale worker commits. |
| `lease_owner_id` | `bounded_text(128)` | `NULL` | `NULL` | `CK` non-null iff `job_status = 'IN_PROGRESS'` | Opaque worker instance holding the active lease. |
| `lease_expires_at` | `timestamp_utc` | `NULL` | `NULL` | `CK` non-null iff `job_status = 'IN_PROGRESS'` | Authoritative UTC deadline after which a stalled lease may be reclaimed. |
| `next_attempt_at` | `timestamp_utc` | `NULL` | `requested_at` *(when `PENDING`)* | `CK` non-null iff `job_status IN ('PENDING', 'RETRY_WAIT')` | Earliest UTC time the job is eligible for claim (`requested_at` when `PENDING`; backoff target when `RETRY_WAIT`; `NULL` otherwise). |
| `correlation_id` | `bounded_text(128)` | `NOT NULL` | None | Non-empty check | End-to-end trace / correlation ID (`MON-001`). |
| `sanitized_last_error_code` | `bounded_text(64)` | `NULL` | `NULL` | — | Sanitized machine-readable error code for most recent failure. |
| `sanitized_last_error_msg` | `unbounded_sanitized_text` | `NULL` | `NULL` | Length cap *(no PII/secrets)* | Brief sanitized summary of most recent failure. |
| `requested_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp when job intake was accepted. |
| `completed_at` | `timestamp_utc` | `NULL` | `NULL` | `CK` non-null iff `job_status IN ('SUCCEEDED', 'FAILED_DLQ')`; `CK >= requested_at` | Authoritative UTC timestamp when job reached terminal status. |
| `updated_at` | `timestamp_utc` | `NOT NULL` | Current UTC | `CK >= requested_at` | Authoritative UTC timestamp of last state mutation. |

### 3.3 `qr_asset_metadata` *(Required — Artifact Metadata Only)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `qr_asset_id` | `identifier` | `NOT NULL` | System-generated | `PK` (`pk_qr_asset_metadata`) | Unique artifact metadata identifier. |
| `job_id` | `identifier` | `NOT NULL` | None | `uq_assets_job_id`; part of `fk_assets_job_composite` | Originating job (enforces 1 : 0..1 per job). |
| `external_ticket_ref_id` | `identifier` | `NOT NULL` | None | `FK` (`fk_assets_ticket_ref`) → `external_ticket_refs`; part of `fk_assets_job_composite` & `uq_assets_ticket_version` | Anchor reference matching parent job. |
| `qr_version` | `integer` | `NOT NULL` | `1` | `CK = 1` *(v1)*; part of `fk_assets_job_composite` & `uq_assets_ticket_version` | QR version matching parent job. |
| `artifact_format` | `enum_text(16)` | `NOT NULL` | `'SVG'` | `CK IN ('SVG')` *(v1)* | Rendered output format (`SVG`). |
| `storage_artifact_key` | `bounded_text(512)` | `NOT NULL` | None | `uq_assets_storage_key` | **Opaque, non-reversible** private storage path (e.g., `qr-assets/{opaque_digest}/v{qr_version}.svg` where `opaque_digest` is a non-reversible keyed/salted hash of `(upstream_source_system, upstream_ticket_id)`, or keyed by `external_ticket_ref_id`). **Must never contain raw `upstream_source_system` or `upstream_ticket_id`.** |
| `content_checksum` | `fixed_hash(64)` | `NOT NULL` | None | Fixed-length digest check | Cryptographic integrity checksum of stored `SVG` bytes. |
| `content_size_bytes` | `integer` | `NOT NULL` | None | `CK > 0` | Stored `SVG` byte length. |
| `signing_key_id` | `bounded_text(64)` | `NULL` | `NULL` | Optional `FK` (`fk_assets_signing_key`) → `signing_key_metadata_refs` | **Optional/Conditional (`ADR-P04`):** Non-secret public `kid` when keyed signing is used; `NULL` while signing is undecided or unkeyed. |
| `asset_status` | `enum_text(24)` | `NOT NULL` | `'ACTIVE'` | `CK IN ('ACTIVE', 'PURGED')` | Asset lifecycle state (`SUPERSEDED`/`ORPHANED_DISCARDED` deferred from v1). |
| `generated_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp when artifact write succeeded. |
| `status_changed_at` | `timestamp_utc` | `NOT NULL` | Current UTC | `CK >= generated_at` | Authoritative UTC timestamp of last status change. |
| `purged_at` | `timestamp_utc` | `NULL` | `NULL` | `CK` non-null iff `asset_status = 'PURGED'`; `CK >= generated_at` | UTC timestamp when backing `SVG` object was removed per retention policy. |

### 3.4 `worker_execution_attempts` *(Required — Retry Forensics)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `attempt_id` | `identifier` | `NOT NULL` | System-generated | `PK` (`pk_worker_execution_attempts`) | Unique attempt record identifier. |
| `job_id` | `identifier` | `NOT NULL` | None | `FK` (`fk_attempts_job`) → `qr_generation_jobs`; part of `uq_attempts_job_number` & `uq_attempts_job_fencing` | Parent generation job. |
| `attempt_number` | `integer` | `NOT NULL` | None | `CK >= 1`; part of `uq_attempts_job_number` | Sequential attempt index (`1..N`) per job. |
| `fencing_token` | `integer` | `NOT NULL` | None | `CK >= 1`; part of `uq_attempts_job_fencing` | Exact fencing token granted when this attempt claimed the lease. |
| `worker_instance_id` | `bounded_text(128)` | `NOT NULL` | None | — | Opaque identifier of the worker instance executing this attempt. |
| `attempt_outcome` | `enum_text(24)` | `NOT NULL` | `'STARTED'` | `CK IN ('STARTED', 'SUCCEEDED', 'RETRYABLE_FAIL', 'PERMANENT_FAIL', 'LEASE_EXPIRED', 'REJECTED_STALE_FENCE')` | Outcome of this execution try. |
| `error_category` | `bounded_text(64)` | `NULL` | `NULL` | — | Sanitized failure class. |
| `sanitized_error_detail` | `unbounded_sanitized_text` | `NULL` | `NULL` | Length cap *(no PII/secrets)* | Redacted diagnostic message. |
| `correlation_id` | `bounded_text(128)` | `NOT NULL` | None | Non-empty check | Trace correlation ID matching parent job. |
| `started_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC start time of claim execution. |
| `finished_at` | `timestamp_utc` | `NULL` | `NULL` | `CK >= started_at` *(when set)* | Authoritative UTC completion/failure/expiry timestamp. |

### 3.5 `generation_audit_events` *(Required — Append-Only Governance Log)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `audit_event_id` | `identifier` | `NOT NULL` | System-generated | `PK` (`pk_generation_audit_events`) | Unique immutable audit entry identifier. |
| `job_id` | `identifier` | `NOT NULL` | None | `FK` (`fk_audit_job`) → `qr_generation_jobs` | Subject generation job. |
| `event_type` | `enum_text(32)` | `NOT NULL` | None | `CK IN ('JOB_CREATED', 'IDEMPOTENT_REPLAY', 'IDEMPOTENCY_CONFLICT', 'JOB_CLAIMED', 'JOB_SUCCEEDED', 'RETRY_SCHEDULED', 'DEAD_LETTERED')` | Immutable lifecycle/governance event (`MANUAL_REQUEUE`/`CANCEL_*` deferred from v1). |
| `from_status` | `enum_text(24)` | `NULL` | `NULL` | `CK` status allowlist *(nullable on create)* | Previous `job_status` before transition. |
| `to_status` | `enum_text(24)` | `NULL` | `NULL` | `CK` status allowlist | Resulting `job_status` after transition. |
| `actor_type` | `enum_text(16)` | `NOT NULL` | None | `CK IN ('CALLER_SERVICE', 'WORKER', 'SYSTEM')` | Principal category. |
| `actor_ref` | `bounded_text(128)` | `NOT NULL` | None | — | Non-PII opaque principal/service identifier. |
| `reason` | `unbounded_sanitized_text` | `NULL` | `NULL` | Length cap *(no PII/secrets)* | Sanitized operational reason (optional). |
| `correlation_id` | `bounded_text(128)` | `NOT NULL` | None | Non-empty check | End-to-end trace ID. |
| `occurred_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC event time; row is **strictly immutable**. |

### 3.6 `signing_key_metadata_refs` *(Conditional / Optional Read-Only Mirror — Zero Key Material)*
**Optional table:** Materialize **only** if `ADR-P04` selects keyed signing **and** `ADR-P02`/`ADR-P07` require relational FK enforcement for `signing_key_id`. The Managed Secrets / Key Store remains authoritative.

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `signing_key_id` | `bounded_text(64)` | `NOT NULL` | None | `PK` (`pk_signing_key_metadata_refs`) | Public non-secret `kid` embedded in QR payloads. |
| `key_status` | `enum_text(16)` | `NOT NULL` | `'VERIFY_ONLY'` | `CK IN ('ACTIVE', 'VERIFY_ONLY', 'REVOKED', 'RETIRED')` | Non-secret lifecycle status. |
| `external_secret_ref` | `bounded_text(256)` | `NOT NULL` | None | `uq_key_refs_secret_ref` | Pointer/alias in Managed Secrets / Key Store (**zero key bytes**). |
| `activated_at` | `timestamp_utc` | `NULL` | `NULL` | — | UTC timestamp when promoted to `ACTIVE`. |
| `overlap_expires_at` | `timestamp_utc` | `NULL` | `NULL` | `CK >= activated_at` *(when both set)* | UTC deadline after which `VERIFY_ONLY` key may retire. |
| `last_synced_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | UTC timestamp of last read-only sync. |

---

## 4. Job State Transitions & Timestamp Invariants

### 4.1 Allowed v1 Transitions
- `[*] → PENDING` — Valid intake accepted (`next_attempt_at = requested_at`, `completed_at = NULL`).
- `PENDING → IN_PROGRESS` — Worker claims lease (`fencing_token + 1`, `attempt_count + 1`, `next_attempt_at = NULL`, `lease_owner_id` & `lease_expires_at` set).
- `IN_PROGRESS → SUCCEEDED` — Deterministic `SVG` persisted and `qr_asset_metadata` committed with matching `fencing_token` (`lease_owner_id = NULL`, `lease_expires_at = NULL`, `next_attempt_at = NULL`, `completed_at = updated_at`).
- `IN_PROGRESS → RETRY_WAIT` — Transient failure or expired lease when `attempt_count < max_attempts` (`lease_owner_id = NULL`, `lease_expires_at = NULL`, `next_attempt_at = backoff_target >= updated_at`, `completed_at = NULL`).
- `IN_PROGRESS → FAILED_DLQ` — Permanent failure or `attempt_count >= max_attempts` (`lease_owner_id = NULL`, `lease_expires_at = NULL`, `next_attempt_at = NULL`, `completed_at = updated_at`).
- `RETRY_WAIT → IN_PROGRESS` — Worker claims job once `NOW() >= next_attempt_at` (`fencing_token + 1`, `attempt_count + 1`, `next_attempt_at = NULL`, `lease_owner_id` & `lease_expires_at` set).
- `SUCCEEDED` and `FAILED_DLQ` are **terminal** in v1 (no outbound transitions).

### 4.2 Per-State Field Invariants
| `job_status` | `lease_owner_id` & `lease_expires_at` | `next_attempt_at` | `completed_at` |
|---|---|---|---|
| `PENDING` | `NULL` | `NOT NULL` (`= requested_at`) | `NULL` |
| `IN_PROGRESS` | `NOT NULL` (`lease_expires_at > updated_at`) | `NULL` | `NULL` |
| `RETRY_WAIT` | `NULL` | `NOT NULL` (`>= updated_at`) | `NULL` |
| `SUCCEEDED` | `NULL` | `NULL` | `NOT NULL` (`>= requested_at`) |
| `FAILED_DLQ` | `NULL` | `NULL` | `NOT NULL` (`>= requested_at`) |

---

## 5. Idempotency Uniqueness & Retention Rules

1. **Uniqueness Enforcement Scope:** `uq_jobs_idempotency_key` enforces uniqueness of `idempotency_key` across all retained rows in `qr_generation_jobs`. Terminal `qr_generation_jobs` rows (and their dependent `worker_execution_attempts` / `generation_audit_events` / `qr_asset_metadata` per `OQ-009`) **must be retained for at least the configured idempotency retention window (`OQ-034`)** before archival/purge.
2. **Replay Within the Retention Window:**
   - **Matching `request_payload_digest`:** Intake returns **`200 OK`** (`Idempotent-Replayed: true`) with the existing job's current state, appends `IDEMPOTENT_REPLAY` to `generation_audit_events`, and creates no new job.
   - **Conflicting `request_payload_digest`:** Intake rejects with **`409 Conflict`** (`IDEMPOTENCY_KEY_CONFLICT`), appends `IDEMPOTENCY_CONFLICT` to `generation_audit_events`, and leaves the existing job unchanged.
3. **Behavior After Expiry (Post-Retention Purge/Archival):**
   - Once a terminal job exceeds the configured idempotency retention window and is purged/archived from `qr_generation_jobs`, its `idempotency_key` is no longer present in the live table.
   - A subsequent request reusing that expired `idempotency_key` is treated as a **new logical request** (creating a new job unless blocked by `uq_jobs_active_ticket_version` or an existing `qr_asset_metadata` row for `(external_ticket_ref_id, qr_version)` in v1).

---

## 6. Foreign Keys & Unique Constraints

### 6.1 Foreign Keys
| Constraint Name | Child Table & Column(s) | Parent Table & Referenced Column(s) | On Delete / Update |
|---|---|---|---|
| `fk_jobs_ticket_ref` | `qr_generation_jobs (external_ticket_ref_id)` | `external_ticket_refs (external_ticket_ref_id)` | Restrict delete / disallow PK change |
| `fk_assets_job_composite` | `qr_asset_metadata (job_id, external_ticket_ref_id, qr_version)` | `qr_generation_jobs (job_id, external_ticket_ref_id, qr_version)` | Restrict delete / disallow key change |
| `fk_assets_ticket_ref` | `qr_asset_metadata (external_ticket_ref_id)` | `external_ticket_refs (external_ticket_ref_id)` | Restrict delete / disallow PK change |
| `fk_assets_signing_key` *(conditional)* | `qr_asset_metadata (signing_key_id)` | `signing_key_metadata_refs (signing_key_id)` | Restrict delete / disallow `kid` change *(only if `ADR-P04` + `ADR-P02` enable table)* |
| `fk_attempts_job` | `worker_execution_attempts (job_id)` | `qr_generation_jobs (job_id)` | Restrict delete / disallow PK change |
| `fk_audit_job` | `generation_audit_events (job_id)` | `qr_generation_jobs (job_id)` | Restrict delete; **forbid update** |

### 6.2 Unique Constraints
| Constraint Name | Table | Column(s) | Scope | Purpose |
|---|---|---|---|---|
| `uq_ext_ticket_refs_source_ticket` | `external_ticket_refs` | `(upstream_source_system, upstream_ticket_id)` | All rows | Exactly one anchor per `(upstream_source_system, upstream_ticket_id)`. |
| `uq_jobs_idempotency_key` | `qr_generation_jobs` | `(idempotency_key)` | All retained rows in `qr_generation_jobs` | Enforces idempotent replay/conflict detection during retention window. |
| `uq_jobs_id_ticket_version` | `qr_generation_jobs` | `(job_id, external_ticket_ref_id, qr_version)` | All rows | Target unique key for `fk_assets_job_composite`. |
| `uq_jobs_active_ticket_version` | `qr_generation_jobs` | `(external_ticket_ref_id, qr_version)` | **Conditional:** `job_status IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAIT')` | Prevents concurrent active jobs for the same ticket + version. |
| `uq_assets_job_id` | `qr_asset_metadata` | `(job_id)` | All rows | Enforces 1 : 0..1 job-to-asset invariant. |
| `uq_assets_ticket_version` | `qr_asset_metadata` | `(external_ticket_ref_id, qr_version)` | All rows | Prevents duplicate metadata rows for the same ticket + version. |
| `uq_assets_storage_key` | `qr_asset_metadata` | `(storage_artifact_key)` | All rows | Ensures deterministic opaque storage overwrite without orphan duplicates. |
| `uq_attempts_job_number` | `worker_execution_attempts` | `(job_id, attempt_number)` | All rows | Sequential attempt uniqueness per job. |
| `uq_attempts_job_fencing` | `worker_execution_attempts` | `(job_id, fencing_token)` | All rows | Uniquely identifies each claimed lease execution. |
| `uq_key_refs_secret_ref` *(conditional)* | `signing_key_metadata_refs` | `(external_secret_ref)` | All rows | Prevents aliasing two `kid` entries to one secret pointer. |

---

## 7. Index Strategy

| Index Name | Table | Indexed Columns (Order) | Filter *(if supported)* | Operational Purpose |
|---|---|---|---|---|
| `idx_jobs_list_newest` | `qr_generation_jobs` | `(requested_at DESC, job_id DESC)` | All rows | Powers cursor pagination for `GET /v1/qr-jobs` sorted newest-first. |
| `idx_jobs_status_newest` | `qr_generation_jobs` | `(job_status, requested_at DESC, job_id DESC)` | All rows | Powers filtered cursor pagination (`?status=...`) on `GET /v1/qr-jobs`. |
| `idx_jobs_claim_ready` | `qr_generation_jobs` | `(job_status, next_attempt_at, requested_at)` | `job_status IN ('PENDING', 'RETRY_WAIT')` | Fast worker job claiming & oldest-job-age SLI. |
| `idx_jobs_lease_expiry` | `qr_generation_jobs` | `(lease_expires_at)` | `job_status = 'IN_PROGRESS'` | Fast detection and reclaim of expired worker leases. |
| `idx_jobs_ticket_version` | `qr_generation_jobs` | `(external_ticket_ref_id, qr_version)` | All rows | Fast lookup by ticket anchor. |
| `idx_jobs_correlation_id` | `qr_generation_jobs` | `(correlation_id)` | All rows | End-to-end incident triage. |
| `idx_assets_ticket_active` | `qr_asset_metadata` | `(external_ticket_ref_id, asset_status, qr_version)` | All rows | Fast asset retrieval for a ticket's `ACTIVE` QR metadata. |
| `idx_assets_signing_key` *(conditional)* | `qr_asset_metadata` | `(signing_key_id, asset_status)` | `signing_key_id IS NOT NULL` | Impact assessment during key rotation/revocation (if `ADR-P04` uses keyed signing). |
| `idx_audit_job_time` | `generation_audit_events` | `(job_id, occurred_at)` | All rows | Ordered audit timeline reconstruction. |
| `idx_audit_correlation_time` | `generation_audit_events` | `(correlation_id, occurred_at)` | All rows | Cross-event troubleshooting by correlation ID. |

---

## 8. Open Database Questions (Blocking Physical DDL)

- **`ADR-P02`:** Database engine selection, identifier generation (`UUIDv7` vs. `UUIDv4`), partial/filtered unique index support, and atomic lease-claim mechanics.
- **`ADR-P04` *(Blocking Signing Schema)*:** Whether QR payloads use keyed signing (HMAC-SHA256 or Ed25519)—determining if `qr_asset_metadata.signing_key_id` is populated and whether `signing_key_metadata_refs` is materialized.
- **`OQ-009` / `OQ-016` / `OQ-034`:** Exact retention durations for terminal `qr_generation_jobs`, `idempotency_key` enforcement window, `worker_execution_attempts`, `qr_asset_metadata`, and `generation_audit_events` archival/compliance rules.
- **`OQ-001`:** Expected daily job volume and peak burst rate (to size partitioning/connection pooling).
