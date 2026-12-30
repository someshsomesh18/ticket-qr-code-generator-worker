# ENG-139055 — Definitive Relational Database Schema Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | Consolidated TRS, [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md), [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md) |
| **Version** | 0.1 (Database-Engine Neutral, Non-Executable Specification) |

> **Restrictions & Governance Notice**
> - **No executable SQL or DDL** is included.
> - **No database engine is selected** (`ADR-P02` remains open). All data types are **generic relational descriptors**.
> - **No application code or API contracts** are included.
> - **No existing documents were modified** ([ARCHITECTURE.md](./ARCHITECTURE.md), [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md), and [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md) remain untouched).
> - **Backend-only worker scope remains a proposed option (`OQ-028`).** All upstream ticket business data remains excluded from this schema.

---

## 1. Schema Overview

### 1.1 Design Principles
- **Worker-Boundary Only:** Stores solely QR generation orchestration, artifact metadata, execution diagnostics, and audit history. Never duplicates upstream ticket descriptions, notes, user accounts, roles, or scan history.
- **Engine-Neutral Normalized Relational Model:** Normalized to Third Normal Form (3NF) with explicit surrogate primary keys, composite integrity references where needed, and strict referential rules.
- **Generic Naming & Time Conventions:** `snake_case` plural table names and `snake_case` column names; constraints prefixed conceptually (`pk_`, `fk_`, `uq_`, `ck_`, `idx_`); all timestamps stored as **authoritative server UTC**.
- **Zero Secrets & Zero PII:** Neither cryptographic key material, credentials, raw QR payloads/tokens, short-lived retrieval URLs, nor personal data may be stored in any table.

### 1.2 Generic Relational Data Type Legend *(Engine-Neutral)*
| Generic Type | Conceptual Meaning |
|---|---|
| `identifier` | Fixed-size opaque unique surrogate key (generation strategy deferred to `ADR-P02`). |
| `bounded_text(N)` | Character string with enforced maximum length `N`. |
| `unbounded_sanitized_text` | Variable-length non-PII diagnostic/reason text with an enforced application cap. |
| `fixed_hash(N)` | Fixed-length hexadecimal or encoded cryptographic digest string of length `N`. |
| `integer` | Signed whole number (constrained by check rules where non-negative or positive). |
| `timestamp_utc` | Point-in-time value normalized to UTC with sub-second precision. |
| `enum_text(N)` | `bounded_text(N)` restricted to an explicit allowlist of discrete state codes. |

### 1.3 Entity Evaluation (All Six Proposed Entities)

| Candidate Entity | Classification | Table Name | Evaluation & Justification |
|---|---|---|---|
| **`EXTERNAL_TICKET_REF`** | **Required Table** *(Lightweight Zero-PII Anchor)* | `external_ticket_refs` | **Keep as required.** Provides a single atomic row per upstream ticket to anchor foreign keys, track `highest_requested_qr_version` monotonically, and persist best-effort `upstream_cancel_state` across queued and in-flight jobs without copying any upstream ticket business data. *(Note: conditional on cancellation/multi-version tracking remaining in worker boundary — see `OQ-004`, `OQ-028`.)* |
| **`QR_GENERATION_JOB`** | **Required Table** | `qr_generation_jobs` | **Keep as required.** Core durable record for request idempotency (`idempotency_key` + `request_payload_digest`), state orchestration, lease exclusivity, monotonic `fencing_token`, retry scheduling, outcome delivery state, and correlation tracking. |
| **`QR_ASSET_METADATA`** | **Required Table** | `qr_asset_metadata` | **Keep as required.** Separates immutable artifact metadata (deterministic storage key, checksum, format, `qr_version`, `signing_key_id`, status) from job orchestration and keeps binary QR image payloads outside the database. |
| **`WORKER_EXECUTION_ATTEMPT`** | **Required Table** *(for Audit-Complete Retry Forensics)* | `worker_execution_attempts` | **Keep as required — do not collapse.** Collapsing attempt history into `attempt_count` + `sanitized_last_error` on `qr_generation_jobs` destroys prior failure diagnostics across retries and lease-expiry crashes. A dedicated append-only attempt table preserves per-try fencing tokens, worker instance IDs, durations, and sanitized error classes. *(Provisional 5 SP note: if stakeholders explicitly accept logs-only attempt forensics under `OQ-011`, this is the sole candidate for optional deferral.)* |
| **`GENERATION_AUDIT_EVENT`** | **Required Table** *(Append-Only)* | `generation_audit_events` | **Keep as required.** Captures immutable governance/lifecycle transitions distinct from worker runtime tries — including intake creation, duplicate replay detection, cancellation arrival, discarded late completions, dead-letter transitions, and **manual operator requeues** with actor and reason. |
| **`SIGNING_KEY_METADATA_REF`** | **Logical External Reference** *(Optional Read-Only Mirror Table)* | `signing_key_metadata_refs` *(optional mirror)* | **Treat as logical external reference.** The Managed Secrets / Key Store is authoritative for signing key lifecycle; duplicating mutable key status rows invites drift. Every `qr_asset_metadata` row stores the non-secret public `signing_key_id` (`kid`). **Optional mirror table** (defined in Sections 2–3) should be materialized *only* if strict relational FK enforcement or local key-rotation reporting is required under `ADR-P02` / `ADR-P07`. Never stores key bytes. |

---

## 2. Table Definitions Summary

| Table | Status | Primary Key | Key Foreign Keys | Core Purpose |
|---|---|---|---|---|
| `external_ticket_refs` | Required | `pk_external_ticket_refs` (`external_ticket_ref_id`) | None | Minimal zero-PII anchor for upstream ticket identity, version monotonicity, and cancellation signal. |
| `qr_generation_jobs` | Required | `pk_qr_generation_jobs` (`job_id`) | `external_ticket_ref_id` → `external_ticket_refs` | Durable job queue/state record, idempotency guard, lease & fencing control, retry/DLQ tracking, outcome delivery status. |
| `qr_asset_metadata` | Required | `pk_qr_asset_metadata` (`qr_asset_id`) | `(job_id, external_ticket_ref_id, qr_version)` → `qr_generation_jobs`; `external_ticket_ref_id` → `external_ticket_refs`; *(optional)* `signing_key_id` → `signing_key_metadata_refs` | Immutable artifact metadata, deterministic storage pointer, integrity checksum, key reference, active/superseded lifecycle. |
| `worker_execution_attempts` | Required *(forensic retries)* | `pk_worker_execution_attempts` (`attempt_id`) | `job_id` → `qr_generation_jobs` | Immutable per-attempt runtime history across retries and crash recoveries. |
| `generation_audit_events` | Required *(append-only)* | `pk_generation_audit_events` (`audit_event_id`) | `job_id` → `qr_generation_jobs` | Immutable governance/lifecycle audit log (human & system actions). |
| `signing_key_metadata_refs` | **Optional Mirror** *(Logical External Ref)* | `pk_signing_key_metadata_refs` (`signing_key_id`) | None | Read-only mirror of non-secret key lifecycle metadata from Managed Secrets / Key Store; **zero secret bytes**. |

---

## 3. Column-Level Data Dictionary

### 3.1 `external_ticket_refs` *(Required — Zero-PII Anchor)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `external_ticket_ref_id` | `identifier` | `NOT NULL` | System-generated | `PK` | Internal opaque surrogate key isolating worker linkages from upstream ID format changes. |
| `upstream_source_system` | `bounded_text(64)` | `NOT NULL` | Provisional single-source code *(pending `OQ-033`)* | Part of `uq_ext_ticket_refs_source_ticket` | Identifies originating upstream ticket system. Single constant if `OQ-033` confirms one source; extensible if multiple emerge. |
| `upstream_ticket_id` | `bounded_text(128)` | `NOT NULL` | None | Part of `uq_ext_ticket_refs_source_ticket` | Opaque ticket identifier assigned by the upstream ticket management system. |
| `highest_requested_qr_version` | `integer` | `NOT NULL` | `1` | `CK >= 1` | Highest `qr_version` ever accepted for this ticket; supports monotonic version checks. |
| `upstream_cancel_state` | `enum_text(16)` | `NOT NULL` | `'ACTIVE'` | `CK IN ('ACTIVE', 'CANCELLED')` | Best-effort worker-side mirror of upstream cancellation signal (prevents late/queued work from surfacing as active). |
| `cancelled_at` | `timestamp_utc` | `NULL` | `NULL` | `CK` paired w/ state | Timestamp when cancellation signal was recorded (`NOT NULL` iff `upstream_cancel_state = 'CANCELLED'`). |
| `last_upstream_signal_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp of the most recent upstream request or cancellation signal. |
| `first_seen_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp when this anchor was first created. |
| `record_version` | `integer` | `NOT NULL` | `1` | `CK >= 1` | Optimistic concurrency token protecting concurrent updates (e.g., simultaneous cancellation and new version request). |

### 3.2 `qr_generation_jobs` *(Required — Core Orchestration)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `job_id` | `identifier` | `NOT NULL` | System-generated | `PK`; part of `uq_jobs_id_ticket_version` | Unique worker job identifier. |
| `external_ticket_ref_id` | `identifier` | `NOT NULL` | None | `FK` → `external_ticket_refs`; part of `uq_jobs_id_ticket_version` & active-job unique rule | Anchor reference to the upstream ticket. |
| `qr_version` | `integer` | `NOT NULL` | `1` | `CK >= 1`; part of `uq_jobs_id_ticket_version` & active-job unique rule | Target QR version requested by upstream. |
| `requested_format` | `enum_text(16)` | `NOT NULL` | Provisional default *(pending `OQ-018`)* | `CK` allowlist *(approved formats)* | Target artifact format requested for generation (exact allowed set pending `OQ-018`). |
| `idempotency_key` | `bounded_text(128)` | `NOT NULL` | None | `uq_jobs_idempotency_key` | Intake replay identity scoped per source (`(upstream_source_system, idempotency_key)` if `OQ-033` confirms multi-source — see `OQ-034`). |
| `request_payload_digest` | `fixed_hash(64)` | `NOT NULL` | None | Fixed-length digest check | Cryptographic digest of normalized intake request; detects conflicting reuse of `idempotency_key`. |
| `job_status` | `enum_text(24)` | `NOT NULL` | `'PENDING'` | `CK` state allowlist | Discrete values: `PENDING`, `IN_PROGRESS`, `RETRY_WAIT`, `SUCCEEDED`, `FAILED_DLQ`, `CANCELLED`, `DISCARDED`. |
| `attempt_count` | `integer` | `NOT NULL` | `0` | `CK >= 0` | Number of execution attempts claimed so far. |
| `max_attempts` | `integer` | `NOT NULL` | Configured default *(provisional: 5)* | `CK >= 1` | Maximum allowed attempts before transitioning to `FAILED_DLQ`. |
| `fencing_token` | `integer` | `NOT NULL` | `0` | `CK >= 0` | Monotonically incremented on every lease claim/reclaim; blocks stale/zombie workers from committing results. |
| `lease_owner_id` | `bounded_text(128)` | `NULL` | `NULL` | `CK` paired w/ `IN_PROGRESS` | Opaque worker runtime instance currently holding the claim lease. |
| `lease_expires_at` | `timestamp_utc` | `NULL` | `NULL` | `CK` paired w/ `IN_PROGRESS` | Authoritative UTC deadline after which a crashed worker's lease may be reclaimed. |
| `next_attempt_at` | `timestamp_utc` | `NULL` | Current UTC *(when `PENDING`)* | `CK` required when `RETRY_WAIT` | Earliest UTC time the job is eligible to be claimed (supports exponential backoff + jitter). |
| `outcome_delivery_state` | `enum_text(20)` | `NOT NULL` | `'NOT_APPLICABLE'` | `CK` allowlist | Values: `NOT_APPLICABLE`, `PENDING_DELIVERY`, `DELIVERED`, `DISCARDED_UPSTREAM`, `DELIVERY_FAILED`. |
| `correlation_id` | `bounded_text(128)` | `NOT NULL` | None | Non-empty check | End-to-end distributed trace / correlation ID propagated from upstream (`MON-001`). |
| `sanitized_last_error_code` | `bounded_text(64)` | `NULL` | `NULL` | — | Sanitized machine-readable error category for most recent failure. |
| `sanitized_last_error_msg` | `unbounded_sanitized_text` | `NULL` | `NULL` | Length cap *(no PII/secrets)* | Brief human-readable sanitized summary of most recent failure. |
| `requested_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp when job intake was accepted. |
| `completed_at` | `timestamp_utc` | `NULL` | `NULL` | `CK >= requested_at` *(when set)* | Authoritative UTC timestamp when job reached a terminal status. |
| `updated_at` | `timestamp_utc` | `NOT NULL` | Current UTC | `CK >= requested_at` | Authoritative UTC timestamp of last state mutation. |

### 3.3 `qr_asset_metadata` *(Required — Artifact Metadata Only)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `qr_asset_id` | `identifier` | `NOT NULL` | System-generated | `PK` | Unique artifact metadata identifier. |
| `job_id` | `identifier` | `NOT NULL` | None | `uq_assets_job_id`; part of composite `FK` → `qr_generation_jobs` | Originating job that produced this artifact (guarantees 1 : 0..1 per job unless multi-format per job is chosen in `OQ-018`). |
| `external_ticket_ref_id` | `identifier` | `NOT NULL` | None | `FK` → `external_ticket_refs`; part of composite `FK` & `uq_assets_ticket_version` | Anchor reference matching parent job's ticket. |
| `qr_version` | `integer` | `NOT NULL` | None | `CK >= 1`; part of composite `FK` & `uq_assets_ticket_version` | QR version matching parent job. |
| `artifact_format` | `enum_text(16)` | `NOT NULL` | None | `CK` allowlist *(pending `OQ-018`)* | Rendered output format (e.g., lossless vector or raster — exact options pending `OQ-018`). |
| `storage_artifact_key` | `bounded_text(512)` | `NOT NULL` | None | `uq_assets_storage_key` | Deterministic private storage path derived from ticket ID, `qr_version`, and format *(never a signed/public URL)*. |
| `content_checksum` | `fixed_hash(64)` | `NOT NULL` | None | Fixed-length digest check | Cryptographic integrity checksum of stored artifact bytes. |
| `content_size_bytes` | `integer` | `NOT NULL` | None | `CK > 0` | Stored artifact byte length for anomaly/truncation detection. |
| `signing_key_id` | `bounded_text(64)` | `NOT NULL` | None | Optional `FK` → `signing_key_metadata_refs` *(if mirrored)* | Non-secret public key identifier (`kid`) embedded in the QR payload. |
| `asset_status` | `enum_text(24)` | `NOT NULL` | `'ACTIVE'` | `CK` allowlist | Values: `ACTIVE`, `SUPERSEDED`, `ORPHANED_DISCARDED`, `PURGED`. |
| `generated_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC timestamp when artifact write succeeded. |
| `status_changed_at` | `timestamp_utc` | `NOT NULL` | Current UTC | `CK >= generated_at` | Authoritative UTC timestamp of last status change. |
| `purged_at` | `timestamp_utc` | `NULL` | `NULL` | `CK` paired w/ `PURGED` | UTC timestamp when backing binary object was removed per retention policy (`QR-006`). |

### 3.4 `worker_execution_attempts` *(Required — Forensic Retry History)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `attempt_id` | `identifier` | `NOT NULL` | System-generated | `PK` | Unique attempt record identifier. |
| `job_id` | `identifier` | `NOT NULL` | None | `FK` → `qr_generation_jobs`; part of `uq_attempts_job_number` | Parent generation job. |
| `attempt_number` | `integer` | `NOT NULL` | None | `CK >= 1`; part of `uq_attempts_job_number` | Sequential attempt index (`1..N`) for this job. |
| `fencing_token` | `integer` | `NOT NULL` | None | `CK >= 1`; part of `uq_attempts_job_fencing` | Exact fencing token granted when this attempt claimed the lease. |
| `worker_instance_id` | `bounded_text(128)` | `NOT NULL` | None | — | Opaque identifier of the worker instance executing this attempt. |
| `attempt_outcome` | `enum_text(24)` | `NOT NULL` | `'STARTED'` | `CK` allowlist | Values: `STARTED`, `SUCCEEDED`, `RETRYABLE_FAIL`, `PERMANENT_FAIL`, `LEASE_EXPIRED`, `CANCELLED`, `REJECTED_STALE_FENCE`. |
| `error_category` | `bounded_text(64)` | `NULL` | `NULL` | — | Sanitized failure class (e.g., signing-store timeout, storage failure, validation error). |
| `sanitized_error_detail` | `unbounded_sanitized_text` | `NULL` | `NULL` | Length cap *(no PII/secrets)* | Redacted diagnostic message; never contains raw tokens, keys, or signed URLs. |
| `correlation_id` | `bounded_text(128)` | `NOT NULL` | None | Non-empty check | Trace correlation ID matching parent job. |
| `started_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC start time of claim execution. |
| `finished_at` | `timestamp_utc` | `NULL` | `NULL` | `CK >= started_at` *(when set)* | Authoritative UTC completion/failure/expiry timestamp. |

### 3.5 `generation_audit_events` *(Required — Append-Only Governance Log)*

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `audit_event_id` | `identifier` | `NOT NULL` | System-generated | `PK` | Unique immutable audit entry identifier. |
| `job_id` | `identifier` | `NOT NULL` | None | `FK` → `qr_generation_jobs` | Subject generation job. |
| `event_type` | `enum_text(32)` | `NOT NULL` | None | `CK` allowlist | Values: `JOB_CREATED`, `IDEMPOTENT_REPLAY`, `IDEMPOTENCY_CONFLICT`, `JOB_CLAIMED`, `JOB_SUCCEEDED`, `RETRY_SCHEDULED`, `DEAD_LETTERED`, `MANUAL_REQUEUE`, `CANCEL_SIGNALLED`, `COMPLETED_DISCARDED`, `OUTCOME_DELIVERED`, `OUTCOME_FAILED`. |
| `from_status` | `enum_text(24)` | `NULL` | `NULL` | `CK` status allowlist *(nullable on create)* | Previous `job_status` before transition. |
| `to_status` | `enum_text(24)` | `NULL` | `NULL` | `CK` status allowlist | Resulting `job_status` after transition. |
| `actor_type` | `enum_text(16)` | `NOT NULL` | None | `CK` allowlist | Values: `UPSTREAM_SERVICE`, `WORKER`, `OPERATOR`, `SYSTEM`. |
| `actor_ref` | `bounded_text(128)` | `NOT NULL` | None | — | Non-PII opaque principal/service identifier (never email or full name). |
| `reason` | `unbounded_sanitized_text` | `NULL` | `NULL` | Required for `MANUAL_REQUEUE` & `COMPLETED_DISCARDED` | Sanitized operational reason for governance actions. |
| `correlation_id` | `bounded_text(128)` | `NOT NULL` | None | Non-empty check | End-to-end trace ID (`MON-001`). |
| `occurred_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | Authoritative UTC event time; row is **strictly immutable**. |

### 3.6 `signing_key_metadata_refs` *(Optional Read-Only Mirror — Zero Key Material)*

> **Authoritative Source Warning:** The **Managed Secrets / Key Store** is the single source of truth for key lifecycle. Materialize this table **only** if `ADR-P02` / `ADR-P07` require relational FK enforcement or local rotation reporting.

| Column Name | Generic Type | Nullability | Default | Key / Constraint | Description |
|---|---|---|---|---|---|
| `signing_key_id` | `bounded_text(64)` | `NOT NULL` | None | `PK` | Public, non-secret key identifier (`kid`) embedded in QR payloads. |
| `key_status` | `enum_text(16)` | `NOT NULL` | `'VERIFY_ONLY'` | `CK` allowlist | Values: `ACTIVE`, `VERIFY_ONLY`, `REVOKED`, `RETIRED`. |
| `external_secret_ref` | `bounded_text(256)` | `NOT NULL` | None | `uq_key_refs_secret_ref` | Logical pointer/alias into Managed Secrets / Key Store (**NO key bytes or secrets**). |
| `activated_at` | `timestamp_utc` | `NULL` | `NULL` | — | UTC timestamp when promoted to `ACTIVE` signing. |
| `overlap_expires_at` | `timestamp_utc` | `NULL` | `NULL` | `CK >= activated_at` *(when both set)* | UTC deadline after which `VERIFY_ONLY` key may retire. |
| `last_synced_at` | `timestamp_utc` | `NOT NULL` | Current UTC | — | UTC timestamp of last read-only sync from authoritative key store. |

---

## 4. Primary Key & Foreign Key Relationships

| Constraint Name | Child Table & Column(s) | Parent Table & Referenced Column(s) | Cardinality | On Delete / On Update |
|---|---|---|---|---|
| `fk_jobs_ticket_ref` | `qr_generation_jobs (external_ticket_ref_id)` | `external_ticket_refs (external_ticket_ref_id)` | `N : 1` | Restrict delete / disallow PK change |
| `fk_assets_job_composite` | `qr_asset_metadata (job_id, external_ticket_ref_id, qr_version)` | `qr_generation_jobs (job_id, external_ticket_ref_id, qr_version)` | `0..1 : 1` | Restrict delete / disallow key change |
| `fk_assets_ticket_ref` | `qr_asset_metadata (external_ticket_ref_id)` | `external_ticket_refs (external_ticket_ref_id)` | `N : 1` | Restrict delete / disallow PK change |
| `fk_assets_signing_key` *(optional)* | `qr_asset_metadata (signing_key_id)` | `signing_key_metadata_refs (signing_key_id)` | `N : 1` | Restrict delete / disallow `kid` change |
| `fk_attempts_job` | `worker_execution_attempts (job_id)` | `qr_generation_jobs (job_id)` | `N : 1` | Restrict delete during retention window / disallow PK change |
| `fk_audit_job` | `generation_audit_events (job_id)` | `qr_generation_jobs (job_id)` | `1..N : 1` | Restrict delete; **forbid update** / disallow PK change |

**Cross-Table Consistency Guarantee:** The composite foreign key `fk_assets_job_composite` makes it structurally **impossible** for an asset metadata row to claim Ticket A while linking to a generation job for Ticket B, or to store a mismatched `qr_version`.

---

## 5. Constraints & Data Integrity Rules

### 5.1 Unique Constraints
| Constraint Name | Table | Column(s) | Conditional Scope | Purpose |
|---|---|---|---|---|
| `uq_ext_ticket_refs_source_ticket` | `external_ticket_refs` | `(upstream_source_system, upstream_ticket_id)` | All rows | Exactly one worker anchor per upstream ticket per source (`OQ-033`). |
| `uq_jobs_idempotency_key` | `qr_generation_jobs` | `(idempotency_key)` *(or `(external_source, idempotency_key)` per `OQ-033`/`OQ-034`)* | Active retention window | Prevents duplicate job creation from retried requests. |
| `uq_jobs_id_ticket_version` | `qr_generation_jobs` | `(job_id, external_ticket_ref_id, qr_version)` | All rows | Target unique key for `fk_assets_job_composite`. |
| `uq_jobs_active_ticket_version` | `qr_generation_jobs` | `(external_ticket_ref_id, qr_version)` | **Conditional:** `job_status IN ('PENDING', 'IN_PROGRESS', 'RETRY_WAIT')` | Prevents two concurrent active jobs for the same ticket + version while still permitting manual requeue or higher `qr_version`. |
| `uq_assets_job_id` | `qr_asset_metadata` | `(job_id)` *(add `artifact_format` if `OQ-018` allows multi-format per job)* | All rows | Enforces 1 : 0..1 job-to-asset invariant. |
| `uq_assets_ticket_version` | `qr_asset_metadata` | `(external_ticket_ref_id, qr_version)` *(add `artifact_format` if `OQ-018` confirms dual formats)* | All rows | Prevents duplicate metadata rows for the same ticket QR version. |
| `uq_assets_single_active` | `qr_asset_metadata` | `(external_ticket_ref_id)` *(add `artifact_format` if dual formats)* | **Conditional:** `asset_status = 'ACTIVE'` | Guarantees at most **one** active QR asset per ticket (or ticket+format). |
| `uq_assets_storage_key` | `qr_asset_metadata` | `(storage_artifact_key)` | All rows | Ensures deterministic storage overwrite without orphan duplicates. |
| `uq_attempts_job_number` | `worker_execution_attempts` | `(job_id, attempt_number)` | All rows | Sequential attempt uniqueness per job. |
| `uq_attempts_job_fencing` | `worker_execution_attempts` | `(job_id, fencing_token)` | All rows | Uniquely identifies each claimed lease execution. |
| `uq_key_refs_secret_ref` *(optional)* | `signing_key_metadata_refs` | `(external_secret_ref)` | All rows | Prevents aliasing two `kid` entries to the same secret pointer. |

### 5.2 Behavioral & Check Integrity Rules
1. **Payload Digest Validation:** On duplicate `idempotency_key` intake, compare incoming `request_payload_digest` to stored digest; exact match replays safely, mismatch rejects as conflict (`IDM-002`) without mutating existing rows.
2. **Worker Lease & Fencing Protection:**
   - When `job_status = 'IN_PROGRESS'`, both `lease_owner_id` and `lease_expires_at` must be `NOT NULL`; otherwise both must be `NULL`.
   - Every claim or lease-expiry reclaim atomically increments `fencing_token` by `1` and inserts a matching `worker_execution_attempts` row.
   - Every subsequent completion, retry transition, or asset registration **must verify** both `job_id` **and** `fencing_token` equal the current row value; mismatch records `REJECTED_STALE_FENCE` and performs zero mutation.
3. **Retry Attempt Limits:** `attempt_count >= 0`, `max_attempts >= 1`. Policy note: allow `attempt_count` to increment past `max_attempts` **only if** explicitly decided for post-crash final-attempt reclamation, or transition directly to `FAILED_DLQ` once `attempt_count >= max_attempts` on failure/lease expiry. When `job_status = 'RETRY_WAIT'`, `next_attempt_at` must be `NOT NULL`.
4. **Cancellation Race Protection:** Before setting `qr_asset_metadata.asset_status = 'ACTIVE'` or transitioning a job to `'SUCCEEDED'`, check `external_ticket_refs.upstream_cancel_state`. If `'CANCELLED'`, transition job to `'DISCARDED'`, record asset (if already uploaded) as `'ORPHANED_DISCARDED'`, and append `COMPLETED_DISCARDED` to `generation_audit_events`. Cancelled state (`upstream_cancel_state = 'CANCELLED'`) is **irreversible**.
5. **Audit Event Immutability:** Enforce write-once / append-only permissions on `generation_audit_events` (no update or delete grants for runtime worker/service identities); `reason` is mandatory for `MANUAL_REQUEUE` and `COMPLETED_DISCARDED`.
6. **Chronological & State Consistency:** All completion/finish/status-change timestamps must be `>=` their respective creation/start timestamps; `completed_at` is `NOT NULL` iff `job_status` is terminal (`SUCCEEDED`, `FAILED_DLQ`, `CANCELLED`, `DISCARDED`); `purged_at` is `NOT NULL` iff `asset_status = 'PURGED'`.
7. **Deterministic Artifact Key Rule:** `storage_artifact_key` must be derived deterministically from non-PII `(upstream_source_system, upstream_ticket_id, qr_version, artifact_format)` — never from random filenames or user-supplied text.
8. **Active Key Signing Rule:** New asset creations must reference a signing key whose authoritative status in the Managed Secrets / Key Store is `ACTIVE` (never `VERIFY_ONLY`, `REVOKED`, or `RETIRED`).

---

## 6. Index Strategy

*(Names, column order, and uniqueness are engine-neutral recommendations; physical partial/composite index mechanics depend on `ADR-P02`.)*

| Index Name | Table | Indexed Columns (Order) | Unique? | Condition / Filter *(if engine supports)* | Operational Purpose |
|---|---|---|---|---|---|
| `idx_jobs_claim_ready` | `qr_generation_jobs` | `(job_status, next_attempt_at, requested_at)` | Non-unique | `job_status IN ('PENDING', 'RETRY_WAIT')` | Fast worker job claiming & retry-schedule polling in FIFO/fair order; powers oldest-job-age SLI. |
| `idx_jobs_lease_expiry` | `qr_generation_jobs` | `(lease_expires_at)` | Non-unique | `job_status = 'IN_PROGRESS'` | Fast detection and reclaim of stalled/crashed worker leases. |
| `idx_jobs_dlq_ops` | `qr_generation_jobs` | `(completed_at, job_id)` | Non-unique | `job_status = 'FAILED_DLQ'` | Fast ops inspection of permanently failed/dead-letter jobs by recency. |
| `idx_jobs_outcome_pending` | `qr_generation_jobs` | `(outcome_delivery_state, updated_at)` | Non-unique | `outcome_delivery_state IN ('PENDING_DELIVERY', 'DELIVERY_FAILED')` | Fast sweep/retry of undelivered outcome reports to upstream. |
| `idx_jobs_ticket_version` | `qr_generation_jobs` | `(external_ticket_ref_id, qr_version)` | Non-unique | All rows *(unique variant for active rows — see `uq_jobs_active_ticket_version`)* | Fast lookup of all jobs (history + active) for a given ticket & version. |
| `idx_jobs_correlation_id` | `qr_generation_jobs` | `(correlation_id)` | Non-unique | All rows | Rapid incident triage across end-to-end traces. |
| `idx_ext_ticket_cancel_state` | `external_ticket_refs` | `(upstream_cancel_state, last_upstream_signal_at)` | Non-unique | `upstream_cancel_state = 'CANCELLED'` | Supports operational audit / orphan-cleanup sweeps targeting cancelled tickets. |
| `idx_assets_ticket_active` | `qr_asset_metadata` | `(external_ticket_ref_id, asset_status, qr_version)` | Non-unique | All rows *(paired w/ `uq_assets_single_active`)* | Fast asset retrieval for a ticket's active QR metadata and version history. |
| `idx_assets_signing_key` | `qr_asset_metadata` | `(signing_key_id, asset_status)` | Non-unique | All rows | Rapid impact assessment during signing-key rotation or emergency revocation. |
| `idx_assets_orphan_cleanup` | `qr_asset_metadata` | `(asset_status, status_changed_at)` | Non-unique | `asset_status IN ('ORPHANED_DISCARDED', 'SUPERSEDED')` | Supports future retention/cleanup sweep (`QR-006`). |
| `idx_attempts_job_order` | `worker_execution_attempts` | `(job_id, attempt_number)` | **Unique** (`uq_attempts_job_number`) | All rows | Ordered retrieval of per-job retry history. |
| `idx_audit_job_time` | `generation_audit_events` | `(job_id, occurred_at)` | Non-unique | All rows | Ordered audit timeline reconstruction for any job. |
| `idx_audit_correlation_time` | `generation_audit_events` | `(correlation_id, occurred_at)` | Non-unique | All rows | Cross-event troubleshooting by correlation ID. |

*(Unique indexes backing `PK` and `uq_*` constraints — such as `uq_jobs_idempotency_key`, `uq_ext_ticket_refs_source_ticket`, and `uq_assets_storage_key` — inherently serve point lookups and are not duplicated above.)*

---

## 7. Data Ownership, Security & Lifecycle

### 7.1 Sensitive Data That Must NEVER Be Stored in This Schema
- Cryptographic signing keys, private keys, passphrases, or key bytes (`SEC-005`).
- Service credentials, access tokens, session identifiers, or storage access keys.
- Raw signed QR payload strings or bearer/presigned artifact retrieval URLs (`MON-002`, `QR-007`).
- Raw rendered QR binary/image blobs (`TD-003`).
- Customer or staff PII (names, emails, phone numbers, free-text ticket notes, addresses) (`TD-005`).
- Unredacted upstream payloads, stack traces, or internal connection strings inside error/reason fields.

### 7.2 Signing Key References Without Key Material
- `qr_asset_metadata.signing_key_id` (and optional mirror `signing_key_metadata_refs`) store **only** the public non-secret identifier (`kid`), status code, external pointer alias, and rotation timestamps.
- Actual key fetch occurs exclusively at runtime via workload identity against the **Managed Secrets / Key Store** (`ADR-P07`).
- Rotating a key never requires altering historical `qr_asset_metadata` rows; retired keys remain referenced for auditability.

### 7.3 Retention, Archival & Cleanup Considerations *(Exact Durations Pending `OQ-009` / `OQ-016`)*
| Data Category | Lifecycle Rule (Provisional) | Key Caution |
|---|---|---|
| **Active Jobs & Assets** | Retain live while ticket is active/pending or within operational lookup window. | Never purge an `ACTIVE` asset row while its upstream ticket may still be scanned. |
| **Terminal `qr_generation_jobs`** | Archive/purge after **max(`idempotency_key` retention window, operational triage window)** once `outcome_delivery_state` is finalized. | Purging too early silently disables `idempotency_key` replay protection (`OQ-034`). |
| **`worker_execution_attempts`** | Shorter operational retention than audit events (archive/purge after job archival or approved debug window). | Confirm no compliance rule requires keeping raw retry diagnostics long-term (`OQ-016`). |
| **`qr_asset_metadata` (`SUPERSEDED` / `ORPHANED_DISCARDED`)** | Retain metadata row as `PURGED` (with `purged_at` timestamp) even after underlying binary object is deleted (`QR-006`). | Preserves audit proof that an artifact once existed and was intentionally cleaned up. |
| **`generation_audit_events`** | Longest retention tier; strictly append-only; move older partitions/batches to immutable cold archive rather than destructive delete if mandated (`OQ-009`). | Deletion requires formal legal/compliance sign-off and legal-hold checks. |
| **`external_ticket_refs`** | Retain as long as **any** child job or asset metadata row exists (`fk_*` restrict-delete prevents premature removal). | Orphan anchors with zero retained children may be purged during scheduled archival. |

---

## 8. Open Decisions & Provisional Assumptions

### 8.1 Preserved Unresolved Decisions (Blockers Before Physical DDL)

| ID | Decision Area | Why It Blocks Final Physical Schema |
|---|---|---|
| **OQ-028** | **System Boundary** | Decides whether this schema stands alone (Option A: backend-only worker) or must be joined/expanded with upstream ticket, user, RBAC, and business-audit tables (Option B). |
| **OQ-018** | **QR Format / Version Strategy** | Decides whether each `(ticket, qr_version)` produces **one** artifact or **multiple formats** (changing uniqueness constraints on `qr_asset_metadata` and `qr_generation_jobs.requested_format`). |
| **OQ-033** | **Multiple Upstream Sources** | Decides whether `upstream_source_system` is required in `uq_ext_ticket_refs_source_ticket`, `uq_jobs_idempotency_key`, and deterministic `storage_artifact_key`. |
| **OQ-034** | **Idempotency Derivation & Retention** | Decides whether `idempotency_key` is caller-generated per request or derived from `(ticket, qr_version)`, how `MANUAL_REQUEUE` interacts with it, and how long uniqueness must survive before archival. |
| **ADR-P02** | **Database Technology Decision** | Determines physical data types, identifier strategy, partial/filtered unique index support, atomic lease-claim semantics, partitioning, encryption, and backup/PITR implementation. |

*Additional linked open questions:* `OQ-001`/`OQ-002` (volume/burst/sizing), `OQ-004` (cancellation & regeneration rules in v1), `OQ-009`/`OQ-016` (retention, compliance, residency), `OQ-011` (confirm keeping all 5 required tables vs. collapsing `worker_execution_attempts` for 5 SP), `OQ-017` (signing model impacting `signing_key_metadata_refs`), `OQ-031` (simulated analytics message — telemetry-only vs. persisted event).

### 8.2 Provisional Assumptions Requiring Confirmation
1. **Option A Baseline:** Upstream ticket system owns ticket CRUD, lifecycle, user identity, business duplicate checks, and PII.
2. **One Format per `(ticket, qr_version)`:** Assumed provisionally in `uq_assets_ticket_version` and `uq_assets_job_id` until `OQ-018` is answered.
3. **Single Upstream System:** `upstream_source_system` defaults to a single source placeholder pending `OQ-033`.
4. **Immutable Artifacts:** Regenerating a QR always increments `qr_version` (never overwrites a previously finalized version with different signed payload bytes).
5. **Cancellation Is Irreversible:** Once `upstream_cancel_state = 'CANCELLED'`, it cannot revert to `'ACTIVE'`.
6. **Logical Key Mirror Optional:** `signing_key_metadata_refs` stays external/logical unless `ADR-P02`/`ADR-P07` mandate local FK mirroring.
7. **Default Retry Ceiling:** Provisional default `max_attempts = 5` (tunable via configuration, not hardcoded policy).

---

## 9. Review & Approval Checklist

- [ ] Confirm **entity classifications** (Section 1.3): 5 required tables + 1 logical external ref / optional mirror — or approve collapsing `worker_execution_attempts` (`OQ-011`).
- [ ] Approve **`fk_assets_job_composite`** cross-table consistency invariant and **single-active-asset** constraint.
- [ ] Confirm **provisional decisions** on `OQ-028`, `OQ-018`, `OQ-033`, and `OQ-034`.
- [ ] Verify **no-PII / no-secrets** column inventory (Section 7.1) with Security/Compliance.
- [ ] Supply **retention durations & legal-hold rules** (`OQ-009`, `OQ-016`).
- [ ] Approve **`ADR-P02`** (database engine) **before** translating this specification into executable DDL, migrations, or API contracts.

---

*End of Definitive Relational Database Schema Proposal. Stopped as requested — awaiting stakeholder review and approval.*
