# ENG-139055 — Provisional Database ERD Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | Consolidated Technical Requirements Specification (TRS) & [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md) |
| **Version** | 0.1 (Conceptual, Technology-Neutral) |

> **Scope & Governance Notice**
> - **Backend-only worker scope is a proposed option (Option A), not a formally approved decision.** If `OQ-028` brings ticket management or UI into ENG-139055, this ERD must be revisited and expanded separately.
> - **No SQL, DDL, column types, indexing scripts, or database technology selections** are included. All attribute labels are purely **conceptual**.
> - **No API contracts or implementation code** are included.
> - **No existing documents were modified.** Both [ARCHITECTURE.md](./ARCHITECTURE.md) and [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md) remain untouched.
> - **No upstream ticket duplication:** The upstream ticket management system remains the authoritative owner of ticket business data, lifecycle rules, user identities, and PII.

---

## 1. Conceptual Entity Relationship Diagram (Mermaid)

*(Types shown below are conceptual descriptors only — not SQL or engine-specific types.)*

```mermaid
erDiagram
    EXTERNAL_TICKET_REF ||--o{ QR_GENERATION_JOB : "anchors work for"
    EXTERNAL_TICKET_REF ||--o{ QR_ASSET_METADATA : "owns versioned assets for"
    QR_GENERATION_JOB ||--o| QR_ASSET_METADATA : "produces at most one"
    QR_GENERATION_JOB ||--o{ WORKER_EXECUTION_ATTEMPT : "records execution tries"
    QR_GENERATION_JOB ||--o{ GENERATION_AUDIT_EVENT : "logs lifecycle history"
    SIGNING_KEY_METADATA_REF ||--o{ QR_ASSET_METADATA : "identifies signing key for"

    EXTERNAL_TICKET_REF {
        identifier external_ticket_ref_id PK "Internal surrogate key"
        external_id upstream_ticket_id UK "Opaque upstream ticket ID"
        integer highest_requested_qr_version "Monotonic version guard"
        enum upstream_cancel_state "ACTIVE or CANCELLED signal"
        timestamp last_upstream_signal_at "Authoritative UTC"
        timestamp first_seen_at "Authoritative UTC"
    }

    QR_GENERATION_JOB {
        identifier job_id PK "Internal surrogate key"
        identifier external_ticket_ref_id FK "Ref to anchor record"
        integer qr_version "Requested QR version"
        opaque_key idempotency_key UK "Intake replay identity"
        digest request_payload_digest "Detects altered replays"
        enum job_status "PENDING IN_PROGRESS RETRY_WAIT SUCCEEDED FAILED CANCELLED DISCARDED"
        integer attempt_count "Current retry count"
        integer max_attempts "Configured retry ceiling"
        integer fencing_token "Monotonic claim guard"
        identifier lease_owner_id "Opaque worker instance ID"
        timestamp lease_expires_at "UTC lease deadline"
        timestamp next_attempt_at "UTC backoff schedule"
        enum outcome_delivery_state "NOT_SENT DELIVERED DISCARDED"
        opaque_id correlation_id "End-to-end trace link"
        text sanitized_last_error "No PII or secrets"
        timestamp requested_at "Authoritative UTC"
        timestamp completed_at "UTC nullable"
        timestamp updated_at "Authoritative UTC"
    }

    QR_ASSET_METADATA {
        identifier qr_asset_id PK "Internal surrogate key"
        identifier job_id FK, UK "Originating job"
        identifier external_ticket_ref_id FK "Anchor ticket ref"
        integer qr_version "Version paired with ticket"
        identifier signing_key_ref_id FK "Ref to non-secret kid"
        opaque_path storage_artifact_key UK "Deterministic private key"
        enum artifact_format "Approved format pending OQ-018"
        digest content_checksum "Integrity verification hash"
        enum asset_status "ACTIVE SUPERSEDED ORPHANED_DISCARDED"
        timestamp generated_at "Authoritative UTC"
    }

    WORKER_EXECUTION_ATTEMPT {
        identifier attempt_id PK "Internal surrogate key"
        identifier job_id FK "Parent generation job"
        integer attempt_number "Sequential 1..N per job"
        integer fencing_token "Issued on this claim"
        identifier worker_instance_id "Opaque worker runtime ID"
        enum attempt_outcome "STARTED SUCCEEDED RETRYABLE_FAIL PERMANENT_FAIL LEASE_EXPIRED CANCELLED"
        enum error_category "Sanitized failure class"
        text sanitized_error_detail "No PII tokens or secrets"
        opaque_id correlation_id "Trace link"
        timestamp started_at "Authoritative UTC"
        timestamp finished_at "UTC nullable"
    }

    GENERATION_AUDIT_EVENT {
        identifier audit_event_id PK "Internal surrogate key"
        identifier job_id FK "Subject generation job"
        enum event_type "CREATED REPLAYED CLAIMED SUCCEEDED FAILED DEAD_LETTERED REQUEUED CANCELLED DISCARDED"
        enum actor_type "SYSTEM WORKER OPERATOR UPSTREAM"
        opaque_id actor_ref "Non-PII principal ref"
        text reason "Sanitized reason nullable"
        opaque_id correlation_id "Trace link"
        timestamp occurred_at "Authoritative UTC append-only"
    }

    SIGNING_KEY_METADATA_REF {
        identifier signing_key_ref_id PK "Internal surrogate key"
        opaque_key key_id UK "Public kid embedded in QR"
        enum key_status "ACTIVE VERIFY_ONLY REVOKED RETIRED"
        opaque_path external_secret_ref "Pointer only NO key bytes"
        timestamp activated_at "Authoritative UTC"
        timestamp overlap_expires_at "UTC nullable"
    }
```

> **Note on Persistence Optionality:** `ADR-P02` in [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md) remains open. Whether the worker owns a dedicated durable store or co-locates these logical entities inside an approved shared store is **not** decided here.

---

## 2. Entity Evaluation & Descriptions

All six candidate entities were evaluated strictly against worker responsibilities to avoid bloated schemas.

| Entity | Decision | Why It Is Required (or Simplification Trade-Off) |
|---|---|---|
| **`EXTERNAL_TICKET_REF`** | **Recommended (Lightweight Anchor — Conditional)** | Holds **zero** business data or PII. Acts purely as a minimal worker-side anchor for an opaque upstream ticket ID so the worker can: (a) enforce monotonic `qr_version` awareness across regenerations, (b) record best-effort cancellation signals affecting queued/in-flight jobs, and (c) unify referential integrity across jobs and assets. **Alternative for ultra-minimal 5 SP:** Omit this table and store `upstream_ticket_id` directly on `QR_GENERATION_JOB` and `QR_ASSET_METADATA` *if* upstream solely owns cancellation fencing and regeneration serialization. |
| **`QR_GENERATION_JOB`** | **Required (Core Worker-Owned)** | Authoritative worker record for asynchronous work orchestration: intake idempotency identity + payload digest, current lifecycle state, lease ownership/expiry, monotonic fencing token, retry budget/schedule, outcome delivery tracking, and correlation ID. Without it, duplicate suppression, crash recovery, and stale-completion fencing are impossible. |
| **`QR_ASSET_METADATA`** | **Required (Core Worker-Owned)** | Tracks immutable metadata for each generated QR artifact (deterministic storage key, format, integrity checksum, `qr_version`, signing `kid` reference, and status) while keeping binary image payloads out of the database. Supports safe retry overwrites, integrity checks, and future orphan cleanup (`QR-006`). |
| **`WORKER_EXECUTION_ATTEMPT`** | **Recommended (Optional Simplification Noted)** | Preserves an immutable record of *each* execution try (attempt number, issued fencing token, worker instance, start/finish time, sanitized error class) across retries and crashed-lease reclaims without overwriting prior diagnostics. **Alternative for minimal 5 SP:** Collapse into `attempt_count` + `sanitized_last_error` on `QR_GENERATION_JOB` if detailed attempt history lives solely in centralized logs. |
| **`GENERATION_AUDIT_EVENT`** | **Required (Core Worker-Owned, Append-Only)** | Immutable governance trail capturing non-execution events that `WORKER_EXECUTION_ATTEMPT` cannot express: intake creation, duplicate replay detection, cancellation arrival, discarded late completions, dead-letter transitions, and **authorized manual requeues** (with actor and reason). |
| **`SIGNING_KEY_METADATA_REF`** | **Recommended (Logical External Reference — Non-Secret)** | Tracks **only** non-secret metadata (`key_id`/`kid`, rotation status, overlap window, external pointer) so every `QR_ASSET_METADATA` record links cleanly to the key version that signed it without ever touching cryptographic key material. **Alternative:** If the enterprise Secrets/Key Store already serves as the single metadata catalog, keep this as an **external logical reference** rather than duplicating status rows (to prevent drift). |

### Intentionally Excluded Entities *(Avoiding Duplication & Scope Creep)*
- **Ticket / Ticket Metadata / Ticket Notes** → Owned by upstream ticket system (never duplicated here).
- **Users / Roles / Permissions / Sessions** → Owned by enterprise IdP and upstream ticket system (`UR-001`–`UR-003`, `SEC-001`–`SEC-002`).
- **Ticket Scan / Consumption Records** → Lifecycle-dependent (`OQ-004`) and owned by upstream ticket system.
- **Offline Outbox / Client Cache** → Client-side concern (`OFF-001`–`OFF-006`), outside backend worker scope.
- **Batch Intake Header / Legacy Migration Staging** → Separate follow-up tickets (`OQ-002`, `OQ-005`).
- **Site / Tenant / Organization** → Deferred until `OQ-010` confirms multi-site/multi-tenant requirements.
- **Raw QR Binary / Image Payload** → Stored in **Private Artifact Storage**, never in transactional records (`TD-003`).
- **Cryptographic Key Material / Private Keys** → Stored solely in **Managed Secrets / Key Store**, never in the database (`SEC-005`).

---

## 3. Relationship Explanations

| Relationship | Cardinality | Optionality | Explanation |
|---|---|---|---|
| `EXTERNAL_TICKET_REF` → `QR_GENERATION_JOB` | **1 : N** | Mandatory parent; 0..N jobs *(practically 1..N once created)* | One upstream ticket may produce multiple generation jobs over time (e.g., initial generation, future regeneration for a higher `qr_version`, or explicit new request). Each job must reference exactly one upstream ticket anchor. |
| `EXTERNAL_TICKET_REF` → `QR_ASSET_METADATA` | **1 : N** | Mandatory parent; 0..N assets | One upstream ticket accumulates zero assets (before first success / if permanently failed) or multiple versioned assets over time (only one active at any moment; superseded/cancelled ones are marked non-active). |
| `QR_GENERATION_JOB` → `QR_ASSET_METADATA` | **1 : 0..1** | Mandatory job; optional asset | A job produces **no** asset while pending/failed/cancelled, and **at most one** authoritative asset upon success. Retries overwrite the same deterministic artifact key rather than spawning multiple asset rows. |
| `QR_GENERATION_JOB` → `WORKER_EXECUTION_ATTEMPT` | **1 : 0..N** | Mandatory job; 0..N attempts | A newly enqueued or pre-claim-cancelled job has 0 attempts; claimed/retried jobs have 1 to `max_attempts` attempts (or slightly more if lease reclaim happens after a crash before cleanup). |
| `QR_GENERATION_JOB` → `GENERATION_AUDIT_EVENT` | **1 : 1..N** | Mandatory job; at least 1 event | Every accepted job begins with at least a `CREATED` audit event and accumulates append-only transition events through completion, dead-letter, cancellation, discard, or manual requeue. |
| `SIGNING_KEY_METADATA_REF` → `QR_ASSET_METADATA` | **1 : 0..N** | Mandatory key ref on asset; 0..N assets per key | A newly promoted key may have 0 signed assets initially; every produced QR asset must link to the exact non-secret `kid` reference used to sign its payload. |

---

## 4. Conceptual Primary Key & Foreign Key Definitions

*(No concrete key generation strategy — e.g., sequential vs. random vs. time-ordered identifier — is chosen yet; defer to `ADR-P02`.)*

### Primary Keys (PK)
- `EXTERNAL_TICKET_REF.external_ticket_ref_id` — Internal opaque worker anchor identifier *(separates internal linkage from external ID format changes)*.
- `QR_GENERATION_JOB.job_id` — Unique worker job identifier.
- `QR_ASSET_METADATA.qr_asset_id` — Unique artifact metadata identifier.
- `WORKER_EXECUTION_ATTEMPT.attempt_id` — Unique execution attempt identifier.
- `GENERATION_AUDIT_EVENT.audit_event_id` — Unique immutable audit entry identifier.
- `SIGNING_KEY_METADATA_REF.signing_key_ref_id` — Unique internal reference for non-secret key metadata.

### Foreign Keys (FK) & Referential Rules
| Foreign Key | References | Delete / Update Policy (Conceptual) |
|---|---|---|
| `QR_GENERATION_JOB.external_ticket_ref_id` | `EXTERNAL_TICKET_REF.external_ticket_ref_id` | **Restrict delete**; anchor cannot disappear while jobs exist. |
| `QR_ASSET_METADATA.job_id` | `QR_GENERATION_JOB.job_id` | **Restrict delete**; asset metadata must retain its originating job. |
| `QR_ASSET_METADATA.external_ticket_ref_id` | `EXTERNAL_TICKET_REF.external_ticket_ref_id` | **Restrict delete**; must match the parent job's `external_ticket_ref_id` (cross-entity consistency rule). |
| `QR_ASSET_METADATA.signing_key_ref_id` | `SIGNING_KEY_METADATA_REF.signing_key_ref_id` | **Restrict delete**; retired/revoked key metadata remains referenced for audit history. |
| `WORKER_EXECUTION_ATTEMPT.job_id` | `QR_GENERATION_JOB.job_id` | **Restrict delete** during retention window; purge only via approved archival workflow (`NFR-005`). |
| `GENERATION_AUDIT_EVENT.job_id` | `QR_GENERATION_JOB.job_id` | **Restrict delete & forbid update**; strictly append-only during retention window. |

*Note on composite consistency:* `QR_ASSET_METADATA.external_ticket_ref_id` **must always equal** the `external_ticket_ref_id` of the job referenced by `QR_ASSET_METADATA.job_id` (enforced via application invariant or composite constraint in final design).

---

## 5. Unique & Data Integrity Constraint Recommendations

### 5.1 Duplicate Job Prevention & Idempotent Execution
- **Unique `EXTERNAL_TICKET_REF.upstream_ticket_id`:** Ensures at most one anchor record per upstream ticket (if multiple upstream systems ever exist, widen uniqueness to `(upstream_source_system, upstream_ticket_id)` — see `OQ-033`).
- **Unique `QR_GENERATION_JOB.idempotency_key`:** Blocks duplicate job creation from retried intake requests. Paired with `request_payload_digest`: identical key + matching digest replays safely; identical key + differing digest is rejected as conflict (`IDM-002`).
  - *Retention caution:* Define how long `idempotency_key` uniqueness applies once old completed jobs are archived/purged (`OQ-009`, `IDM-001`).
- **Unique `QR_ASSET_METADATA.job_id`:** Enforces the 1 : 0..1 job-to-asset invariant so retried workers cannot register multiple asset rows for one job.
- **Unique `QR_ASSET_METADATA.storage_artifact_key`:** Ensures deterministic storage path uniqueness — crash-reclaim overwrites the exact same artifact in storage rather than duplicating files (`QR-003`).

### 5.2 QR Version Uniqueness & Active Asset Guard
- **Unique `(external_ticket_ref_id, qr_version)` on `QR_ASSET_METADATA`:** Prevents two different assets claiming the same version for the same upstream ticket.
- **Active-job uniqueness rule (Conditional):** Recommend **at most one active (`PENDING`, `IN_PROGRESS`, `RETRY_WAIT`) generation job per `(external_ticket_ref_id, qr_version)`** — prevents duplicate concurrent jobs for the same version *while still allowing* a new job after a manual requeue or a deliberate version bump (`qr_version + 1`).
- **Single-Active-Asset invariant (Conditional):** At most **one** `QR_ASSET_METADATA` row with status `ACTIVE` per `external_ticket_ref_id` at any time (prior versions must be marked `SUPERSEDED` or `ORPHANED_DISCARDED`).
- **Positive Version Check:** `qr_version >= 1` and monotonic relative to `highest_requested_qr_version` when regeneration is supported.

### 5.3 Concurrent Processing, Retry Tracking & Stale Completion Prevention
- **Monotonic `fencing_token` on `QR_GENERATION_JOB` & `WORKER_EXECUTION_ATTEMPT`:** Every time a worker claims (or reclaims after lease expiry) a job, `fencing_token` increments atomically. Any completion, retry release, or artifact registration attempt from a slow/zombie worker carrying an **outdated `fencing_token`** is rejected deterministically — preventing stale workers from overwriting newer results or corrupting state.
- **Exclusive Lease Rule:** Only one worker may hold an unexpired lease (`lease_owner_id`, `lease_expires_at`) on a job at a time. Reclaim is allowed only when status is in-progress **and** current authoritative UTC time exceeds `lease_expires_at`.
- **Sequential Attempt Uniqueness:** Unique `(job_id, attempt_number)` on `WORKER_EXECUTION_ATTEMPT` with `attempt_number >= 1` and `attempt_count >= 0`, `attempt_count <= max_attempts` (or clearly defined handling if lease-expiry crash happens right on the final attempt).
- **Timestamp Consistency Checks:** `finished_at >= started_at` (when set), `completed_at >= requested_at` (when set), all recorded strictly in **authoritative server UTC** (never trusting worker host/local clock skew).
- **Cancellation Race Guard:** If `EXTERNAL_TICKET_REF.upstream_cancel_state = CANCELLED`, any late completion must transition job/asset outcome to `DISCARDED` / `ORPHANED_DISCARDED` rather than `ACTIVE` — guaranteeing cancelled tickets never revive (`TL-002`, `EC-010`).

### 5.4 Signing Key Reference Integrity
- **Unique `SIGNING_KEY_METADATA_REF.key_id`:** Guarantees unambiguous lookup of the embedded public `kid`.
- **Active-Key Signing Guard:** New QR asset generations may only reference a `SIGNING_KEY_METADATA_REF` with status `ACTIVE` (never `VERIFY_ONLY`, `REVOKED`, or `RETIRED`).
- **No Secret Fields Permitted:** Schema review gate must reject any attribute storing key bytes, passphrases, or secret tokens in this entity.

### 5.5 Audit History Preservation & Privacy Hygiene
- **Append-Only Enforcement:** `GENERATION_AUDIT_EVENT` (and completed `WORKER_EXECUTION_ATTEMPT` records) must **never be updated or deleted** through normal runtime flows — corrections/requeues append new events.
- **Zero-PII & Sanitization Guard:** `sanitized_last_error`, `sanitized_error_detail`, `reason`, and `actor_ref` must never contain raw QR tokens, signed artifact URLs, credentials, or user PII (`MON-002`, `TD-005`).
- **Correlation Integrity:** `correlation_id` is mandatory on every `QR_GENERATION_JOB`, `WORKER_EXECUTION_ATTEMPT`, and `GENERATION_AUDIT_EVENT` to enable end-to-end tracing (`MON-001`).

---

## 6. Data Ownership Matrix

| Classification | Data / Entity | Authoritative Owner | Storage Rule |
|---|---|---|---|
| **Worker-Owned Records** | `QR_GENERATION_JOB`, `QR_ASSET_METADATA`, `WORKER_EXECUTION_ATTEMPT`, `GENERATION_AUDIT_EVENT` | **QR Generation Worker Subsystem** *(proposed)* | Persisted in worker-controlled durable store (technology TBD in `ADR-P02`). |
| **Worker-Owned External Anchor** | `EXTERNAL_TICKET_REF` *(zero business/PII data)* | **Worker** stores minimal cache/anchor; **Upstream** owns underlying truth | Only opaque ticket ID, highest version seen, and cancellation flag — **never** full ticket records. |
| **External Binary Artifacts** | Rendered QR image files | **Worker** writes; **Upstream** authorizes reads | **Private Artifact Storage** (`ADR-P03`) — encrypted, non-public, never stored as DB blobs. |
| **Upstream-Owned Records** *(Excluded from this ERD)* | Ticket business fields, descriptions, notes, categories, human-readable fallback ref, expiry rules, business duplicate rules, ticket lifecycle (`SCANNED`, `VOIDED`, `EXPIRED`), users, roles, sessions, UI preferences, client offline drafts | **Upstream Ticket Management System / Enterprise IdP** | **Must NOT be duplicated** inside the worker database. |
| **Externally Managed References** | `SIGNING_KEY_METADATA_REF` *(non-secret `kid`, status, overlap dates, external pointer)* | **Managed Secrets / Key Store** *(authoritative)*; Worker keeps read-only reference if needed | Metadata pointer only; avoid diverging from the enterprise key store catalog. |
| **Security Secrets** *(Strictly Outside DB)* | Active/previous QR signing keys, private keys, service credentials, API tokens, storage access keys, raw signed QR payloads / short-lived retrieval URLs | **Managed Secrets / Key Store** *(accessed via workload identity)* | **FORBIDDEN** in any database table, audit event, log, source repository, or plaintext config (`SEC-005`, `MON-002`). |

---

## 7. Assumptions & Unresolved Questions

### 7.1 Key Assumptions *(Unconfirmed)*
1. **Option A (Backend-Only Worker):** Upstream ticket system exists (or will be built separately) and owns authoritative ticket state and user identity.
2. **Zero-PII Job Contract:** Generation requests contain only opaque identifiers, `qr_version`, optional rendering hints, idempotency key, and correlation ID — never customer/staff PII.
3. **Single Upstream Source:** One upstream ticket management system feeds the worker (if multiple emerge, `upstream_source_system` must be added to `EXTERNAL_TICKET_REF`).
4. **At-Least-Once Execution:** Queue delivery and worker crashes may cause duplicate attempts; idempotency and fencing guards are therefore mandatory.
5. **External Key Lifecycle Authority:** The Managed Secrets / Key Store owns actual signing keys and may also own key rotation metadata.
6. **Immutability of Terminal Artifacts:** Generated QR artifacts are immutable per `(upstream_ticket_id, qr_version)`; changes require incrementing `qr_version` (not mutating historical versions).

### 7.2 Unresolved Questions Impacting Final Schema Design

| ID | Question | Impact on This ERD |
|---|---|---|
| **OQ-028** | Backend-only worker (Option A) vs. full-stack ticket management + UI (Option B)? | If Option B, ticket, user/role, and business-audit entities must be designed separately. |
| **OQ-004** | Ticket lifecycle model (single-use vs. multi-stage vs. reusable lookup vs. generation-only) and is cancellation/regeneration supported in v1? | Determines whether `EXTERNAL_TICKET_REF.upstream_cancel_state`, `qr_version > 1`, and `SUPERSEDED`/`ORPHANED_DISCARDED` states are needed in v1. |
| **OQ-011** | With **5 Story Points** fixed, keep `WORKER_EXECUTION_ATTEMPT` and `EXTERNAL_TICKET_REF` as separate entities, or collapse for MVP simplicity? | Directly affects initial entity count (6 vs. 4 minimal entities). |
| **OQ-033** *(new)* | Will **more than one upstream system** submit QR generation jobs to this worker? | Determines whether uniqueness is `upstream_ticket_id` or `(upstream_source_system, upstream_ticket_id)`. |
| **OQ-034** *(new)* | Is the **idempotency key** generated per job request by upstream, or derived from `(upstream_ticket_id, qr_version)` — and how long must keys remain enforceable? | Shapes replay semantics, requeue behavior, and archival expiry window. |
| **OQ-001 / OQ-002** | Daily volume, peak bursts, and batch fan-out size? | Governs retention volume, partitioning needs, and whether an explicit job/attempt split is performant (`ADR-P02`). |
| **OQ-009 / OQ-016** | Retention, archival, deletion, compliance, and residency mandates for jobs, attempts, audit logs, and orphaned QR artifacts? | Sets archival/purge rules and legal-hold requirements (`QR-006`). |
| **OQ-017 / OQ-021** | Symmetric vs. asymmetric signing (internal-only vs. external/offline verifiers)? | Affects `SIGNING_KEY_METADATA_REF` semantics (shared secret version vs. public/private keypair metadata). |
| **OQ-018** | Single QR format or multiple formats per `(ticket, version)` (e.g., vector + raster)? | If dual formats are persisted separately per version, `QR_ASSET_METADATA` uniqueness shifts from `(ticket, qr_version)` to `(ticket, qr_version, artifact_format)`. |
| **OQ-031** | Exact specification of the **simulated analytics message** (`MON-006`)? | Confirms whether any event record needs to be tracked or if it is telemetry-only outside this ERD. |
| **ADR-P01 / ADR-P02** | Queue & persistence technology choice (dedicated store vs. shared upstream store vs. managed queue)? | Determines whether `QR_GENERATION_JOB` is a persisted table, queue-managed state, or hybrid. |

---

## 8. Review & Approval Checklist

- [ ] Confirm **worker-only entity boundary** vs. upstream ownership (`OQ-028`, Section 6).
- [ ] Approve **entity count for 5 SP**: keep all 6 entities, or simplify by collapsing `WORKER_EXECUTION_ATTEMPT` and/or `EXTERNAL_TICKET_REF` (`OQ-011`).
- [ ] Confirm whether **single or multiple upstream systems** will feed the worker (`OQ-033`).
- [ ] Confirm whether **one format or multiple formats** are stored per `(ticket, qr_version)` (`OQ-018`).
- [ ] Confirm **idempotency key ownership, requeue semantics, and retention window** (`OQ-034`, `OQ-009`).
- [ ] Confirm **no PII / no secrets** policy for all worker-owned entities and audit fields.
- [ ] Resolve `ADR-P02` (database technology) **before** creating any physical schema, SQL, or DDL.

---

*End of Provisional Database ERD Proposal. Stopped as requested — awaiting review and approval before physical schema design, API contracts, or implementation.*
