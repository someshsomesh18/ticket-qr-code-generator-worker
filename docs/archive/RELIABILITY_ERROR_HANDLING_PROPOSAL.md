# ENG-139055 — Provisional Reliability & Error-Handling Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | Consolidated TRS, [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md), [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md), [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md), [API_CONTRACT_PROPOSAL.md](./API_CONTRACT_PROPOSAL.md) |
| **Version** | 0.1 (Technology-Neutral Reliability & Recovery Design) |

> **Governance & Restrictions Notice**
> - **Documentation only:** No implementation code, configuration, SQL, migrations, tests, frontend components, or application files are included.
> - **No existing documents were modified.** All five prior documents remain untouched.
> - **Technology-neutral:** No database, queue, storage platform, runtime, framework, signing algorithm, or observability/auth product is selected.
> - **No invented approved values:** All retry counts, backoff durations, lease timeouts, rate limits, and SLO thresholds are **configurable parameters** or explicitly labeled **provisional placeholders** awaiting approval (`OQ-001`, `OQ-007`, `OQ-008`, `OQ-039`).
> - **Provisional scope:** Backend-only worker (`5 Story Points`) remains a proposed option pending `OQ-028`.

---

## 1. Failure Categories

Every failure occurring across the worker boundary is classified strictly to drive deterministic retry, recovery, alerting, and client-facing behavior.

| # | Failure Category | Representative Triggers | Class | HTTP / Job Impact | Automatic Retry? |
|---|---|---|---|---|---|
| **1** | **Request Validation & Malformed Input** | Missing required field or header, invalid JSON, unsupported media type, unexpected extra property, disallowed chars, `qrVersion < 1`, unsupported format | Permanent (Caller) | `400` / `415` / `422` *(no job created)*; or `PERMANENT_FAIL` → `FAILED_DLQ` if discovered inside worker | **No** |
| **2** | **Authentication & Authorization** | Missing/expired/invalid service credential; caller lacks scope (e.g., non-operator calling `/requeue`) | Permanent (Caller) / Config | `401` / `403` *(no mutation)* | **No** *(caller refreshes credential at most once on `401`)* |
| **3** | **Idempotency & State Conflicts** | Reused `Idempotency-Key` with altered digest; duplicate active job for `(ticket, qrVersion)`; cancelled ticket conflict; requeue on non-`FAILED_DLQ` job | Permanent (Conflict) | `409` *(no mutation)* | **No** |
| **4** | **Upstream Unavailability** | Upstream ticket system unreachable, timeout, or returning temporary errors during outcome callback delivery | Transient | Outcome stays `PENDING_DELIVERY` / `DELIVERY_FAILED`; polling endpoint unaffected | **Yes** *(bounded backoff)* |
| **5** | **Queue or Worker Failure** | Queue temporarily unavailable at intake (`503`); worker crash/OOM/host termination/partition mid-job; lease expiry; poison-pill job repeatedly crashing workers | Transient *(or Poison Pill → Permanent)* | Intake `503`; in-flight job returns via lease reclaim; exhausted job → `FAILED_DLQ` | **Yes** *(bounded by `max_attempts`)* |
| **6** | **Private Artifact Storage Failure** | Storage timeout, throttling, transient write outage, network reset, permission/bucket misconfiguration, checksum mismatch | Transient *(config errors escalated)* | Job enters `RETRY_WAIT`; persistent permission/quota fault eventually alerts + `FAILED_DLQ` | **Yes** *(bounded)* |
| **7** | **Signing & Rendering Failure** | Managed secrets/key store unreachable or timeout; active `kid` missing/revoked; invalid rendering hint; deterministic renderer error/panic | Transient *(store timeout)* / Permanent *(revoked key or invalid input)* | Transient → `RETRY_WAIT`; permanent/revoked-key config error → immediate alert + `FAILED_DLQ` | **Transient only** |
| **8** | **Callback or Polling Failure** | Callback non-2xx/timeout/connection reset; caller polling timeout, rate-limit (`429`), or stale poll after job purged | Transient *(network/5xx/429)* / Permanent *(4xx callback contract error)* | Callback tracked in `outcome_delivery_state`; polling relies on idempotent `GET` | **Yes for transient** |
| **9** | **Unexpected / Unclassified Errors** | Unhandled runtime exception, corrupted serialized state, unknown dependency fault | Fail-safe treated as Transient *(bounded)* | API returns sanitized `500`; worker logs redacted detail, increments attempt, and stops at `max_attempts` → `FAILED_DLQ` | **Bounded** *(never infinite)* |

---

## 2. Retry Strategy

### 2.1 Transient vs. Permanent Classification Rules
- **Retry ONLY transient failures** (timeouts, temporary unavailability, throttling, network resets, lost leases, unexpected unclassified errors up to the cap).
- **Fail fast on permanent failures** (schema/allowlist violations, malformed job payloads, missing/revoked signing key configuration, unsupported format, conflicting idempotency digests) — retrying deterministic errors wastes worker capacity and delays alerting.
- **No silent drops:** Every retry exhaustion or permanent failure **must** leave an explicit durable terminal state (`FAILED_DLQ`), an audit event, and an alert signal.

### 2.2 Backoff, Jitter & Bounds *(All Numeric Values Provisional / Parameterized)*
- **Formula (Capped Exponential Backoff with Full Jitter):**
  - `delay = random(0, min(MAX_BACKOFF, BASE_BACKOFF * 2^(attempt - 1)))`
  - Jitter is mandatory to prevent synchronized retry storms when a shared dependency recovers.
- **Configurable Parameters *(Unapproved — Pending `OQ-039`)*:**

| Parameter | Purpose | Status |
|---|---|---|
| `MAX_JOB_ATTEMPTS` | Ceiling on execution tries before `FAILED_DLQ` *(prior proposals used `5` as a provisional placeholder only)* | **Unapproved — `OQ-039`** |
| `JOB_RETRY_BASE_DELAY` / `JOB_RETRY_MAX_DELAY` | Base and ceiling for worker job `RETRY_WAIT` scheduling | **Unapproved — `OQ-039`** |
| `WORKER_LEASE_DURATION` | Time a worker holds exclusive job claim before reclaim eligibility | **Unapproved — `OQ-039`** |
| `CALLBACK_MAX_ATTEMPTS` / `CALLBACK_BACKOFF` | Bounded delivery retries if push callbacks are selected (`ADR-P06`) | **Unapproved — `ADR-P06`, `OQ-039`** |
| `CLIENT_HTTP_RETRY_BUDGET` | Upstream intake retry cap on `500`/`503`/`504`/`429`/timeout | **Unapproved — `OQ-039`** |
| `RATE_LIMIT_RETRY_AFTER` | Minimum wait signaled on `429 Too Many Requests` | **Unapproved — `OQ-038`** |

### 2.3 Retry Exhaustion & Dead-Letter Handling
1. When `attempt_count >= MAX_JOB_ATTEMPTS` on a transient failure (or immediately on a permanent worker error), the job transitions to **`FAILED_DLQ`**.
2. Active queue path is immediately cleared so **poison-pill jobs never cause head-of-line blocking** for healthy tickets (`RISK-014`).
3. A `DEAD_LETTERED` entry is appended to `generation_audit_events`, and `sanitized_last_error_code` / `sanitized_last_error_msg` are persisted (strictly redacted).
4. `outcome_delivery_state` is set to `PENDING_DELIVERY` (if callback enabled) and exposed immediately via `GET /v1/qr-jobs/{jobId}` (if polling).
5. An actionable alert fires (`MON-004`).
6. **Recovery:** Only an authorized operator (via ops runbook or optional `POST /v1/qr-jobs/{jobId}/requeue` — `OQ-011`) may requeue a `FAILED_DLQ` job, requiring a mandatory sanitized `reason`, appending a `MANUAL_REQUEUE` audit event, and resetting active execution safely.

### 2.4 Failure, Retry & Dead-Letter Sequence

```mermaid
sequenceDiagram
    autonumber
    participant Q as Job Queue / Job Store
    participant W as QR Generation Worker
    participant DEP as Signing Store or Artifact Storage
    participant AUD as Audit Events
    participant TEL as Monitoring and Alerts

    W->>Q: Claim job (attempt_count + 1, new fencing_token)
    Q-->>W: Job leased (lease_expires_at)

    W->>DEP: Sign payload or write artifact
    DEP-->>W: Transient failure / timeout

    alt attempt_count < MAX_JOB_ATTEMPTS
        W->>Q: Transition to RETRY_WAIT (verify fencing_token, set next_attempt_at with backoff + jitter)
        W->>AUD: Append RETRY_SCHEDULED (sanitized error code, correlationId)
        W->>TEL: Emit retry metric + warning log (redacted)
    else Permanent error or attempt_count >= MAX_JOB_ATTEMPTS
        W->>Q: Transition to FAILED_DLQ (verify fencing_token, set completed_at)
        W->>AUD: Append DEAD_LETTERED (sanitized error code, correlationId)
        W->>TEL: Emit dead-letter metric + trigger operational alert
    end
```

---

## 3. Idempotency and Duplicate Prevention

Three separate protections are enforced; none replaces the others:

| Layer | Mechanism | Prevents | Owner |
|---|---|---|---|
| **Intake Request Idempotency** | `Idempotency-Key` + `request_payload_digest` | Duplicate job creation from client timeouts, double submits, and replays | Request Interface (`OQ-034`) |
| **Worker Execution Idempotency** | Exclusive lease + monotonic `fencing_token` + deterministic `storage_artifact_key` | Duplicate artifacts, lost updates, and stale-worker overwrites under at-least-once execution | **Worker** |
| **Business Duplicate Detection** | Domain uniqueness rules (e.g., order/reference/shift) | Two distinct requests representing the same real-world ticket | **Upstream** (`OQ-019`) |

### 3.1 Request Replay & Conflict Behaviour
- **Same `Idempotency-Key` + Matching Digest:** No second job is enqueued; existing job state/acceptance is returned with replay indicator (`Idempotent-Replayed: true`); `IDEMPOTENT_REPLAY` audit event recorded. *(Exact status code `200` vs. `202` pending `OQ-036`.)*
- **Same `Idempotency-Key` + Different Digest:** Immediately rejected with **`409 Conflict`** (`IDEMPOTENCY_KEY_CONFLICT`); existing job untouched; `IDEMPOTENCY_CONFLICT` audit event recorded. Never auto-retried.
- **Different `Idempotency-Key` + Same Active `(ticket, qrVersion)`:** Rejected with **`409 Conflict`** (`ACTIVE_JOB_ALREADY_EXISTS`) via conditional active-job uniqueness constraint.
- **Preserved Decision (`OQ-034`):** Exact `Idempotency-Key` derivation (caller-generated vs. `(ticket, qrVersion)`-derived), replay retention duration, and interaction with `MANUAL_REQUEUE` remain **unresolved**.

### 3.2 Duplicate Delivery, Crash Recovery & Fencing-Token Behaviour
- Even if a message is delivered twice or a slow worker pauses past its lease deadline, every worker state mutation **must** match both `job_id` **and** current `fencing_token`.
- When Worker B reclaims an expired lease, `fencing_token` increments atomically (`N → N + 1`).
- If paused Worker A later wakes up and attempts to commit status, retry, or register metadata with stale token `N`, the write affects zero rows and logs `REJECTED_STALE_FENCE` — **preventing zombie overwrites**.
- Because `storage_artifact_key` is deterministic for `(source, ticket, qrVersion, format)`, retrying an upload after a post-write crash safely overwrites the exact same artifact path rather than spawning duplicate files.

```mermaid
sequenceDiagram
    autonumber
    participant Q as Job Store / Queue
    participant WA as Worker A (Slow / Crashed)
    participant WB as Worker B (Reclaimer)
    participant ART as Private Artifact Storage
    participant AUD as Audit Events

    WA->>Q: Claim job (fencing_token = 1, lease_expires_at = T1)
    Note over WA: Worker A hangs or crashes after writing artifact
    WA->>ART: Write deterministic artifact key (ticketId + qrVersion)
    Note over Q: Authoritative UTC passes T1 (lease expired)

    WB->>Q: Reclaim expired job (fencing_token = 2, lease_expires_at = T2)
    WB->>ART: Overwrite same deterministic artifact key (safe idempotent write)
    ART-->>WB: Write confirmed
    WB->>Q: Complete job (WHERE job_id and fencing_token = 2)
    Q-->>WB: Committed (status = SUCCEEDED)
    WB->>AUD: Append JOB_SUCCEEDED (attempt 2, fencing 2)

    Note over WA: Delayed Worker A wakes up and attempts late commit
    WA->>Q: Attempt complete (WHERE job_id and fencing_token = 1)
    Q-->>WA: Rejected (stale fencing_token)
    WA->>AUD: Record REJECTED_STALE_FENCE (zero mutation)
```

---

## 4. Job Lifecycle

Aligned with [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md) and [API_CONTRACT_PROPOSAL.md](./API_CONTRACT_PROPOSAL.md). **No upstream ticket business states** (such as `SCANNED`, `EXPIRED`, or `VOIDED`) live inside this worker state machine.

```mermaid
stateDiagram-v2
    [*] --> PENDING : Valid intake accepted
    PENDING --> IN_PROGRESS : Worker claims lease (fencing + 1)
    PENDING --> CANCELLED : Upstream cancel signal (pre-claim)
    IN_PROGRESS --> SUCCEEDED : Artifact written + valid fence + not cancelled
    IN_PROGRESS --> DISCARDED : Completed late after cancel signal
    IN_PROGRESS --> RETRY_WAIT : Transient failure + attempts < max
    IN_PROGRESS --> RETRY_WAIT : Lease expired + attempts < max (reclaimable)
    IN_PROGRESS --> FAILED_DLQ : Permanent error or attempts >= max
    RETRY_WAIT --> IN_PROGRESS : Worker claims after next_attempt_at
    RETRY_WAIT --> CANCELLED : Upstream cancel signal while waiting
    FAILED_DLQ --> PENDING : Authorized manual requeue (reason required)
    SUCCEEDED --> [*]
    CANCELLED --> [*]
    DISCARDED --> [*]
```

| State | Terminal? | Meaning & Ownership Note |
|---|---|---|
| **`PENDING`** | No | Durably queued and awaiting first worker claim. *(Worker-owned.)* |
| **`IN_PROGRESS`** | No | Exclusively leased by one worker (`lease_owner_id`, `lease_expires_at`, `fencing_token`). *(Worker-owned.)* |
| **`RETRY_WAIT`** | No | Transient failure encountered; eligible for claim at `next_attempt_at`. *(Worker-owned.)* |
| **`SUCCEEDED`** | Yes | Artifact persisted deterministically and metadata finalized; outcome delivery/polling ready. *(Worker-owned.)* |
| **`FAILED_DLQ`** | Terminal *(manual requeue only)* | Exhausted retries or hit permanent worker error; awaiting operator diagnosis & optional requeue. *(Worker-owned.)* |
| **`CANCELLED`** | Yes | Pre-claim/waiting job stopped due to upstream cancellation signal. *(Conditional on `OQ-004`, `OQ-028`.)* |
| **`DISCARDED`** | Yes | In-flight job finished after upstream cancelled the ticket; state never becomes active and artifact is flagged `ORPHANED_DISCARDED`. *(Conditional on `OQ-004`, `OQ-028`.)* |

**Unresolved Lifecycle Ownership Decisions:**
- **`OQ-004`:** Does v1 support cancellation signals and `qrVersion > 1` regenerations? If generation-only with no cancellation, `CANCELLED` and `DISCARDED` remain unused or deferred.
- **`OQ-028`:** Under Option A, **upstream** owns ticket business states (`ACTIVE`, `SCANNED`, `VOIDED`, `EXPIRED`). If Option B merges ticket management here, a separate business lifecycle model must be approved.

---

## 5. Connectivity and Timeout Handling

| Scenario | Expected Handling | Recovery After Reconnection |
|---|---|---|
| **Upstream → Worker Intake Timeout / Drop** | Caller treats outcome as **indeterminate** (job may already be enqueued). Never generate a new `Idempotency-Key`; retry the **exact same request + key**. | Replay returns existing job (`Idempotent-Replayed: true`) with zero duplicate creation. |
| **Worker ↔ Queue / Persistence Interruption** | Intake fails fast with `503` (`retryable: true`); readiness probe reports `DEGRADED`. Active worker stops claiming new jobs and lets unexpired leases recover cleanly. | Readiness returns `UP`; expired leases reclaim automatically; callers resume retries with backoff. |
| **Worker ↔ Signing Store / Artifact Storage Timeout** | Bounded per-call timeouts prevent hung worker threads exceeding `WORKER_LEASE_DURATION`! On timeout, treat as transient failure and enter `RETRY_WAIT`. | Next attempt retries cleanly; deterministic artifact overwrite resolves any ambiguous prior write. |
| **Polling Failures (`GET /v1/qr-jobs/{jobId}`)** | Polling uses bounded increasing intervals (avoiding aggressive tight loops); honors `Retry-After` on `429`; tolerates transient `5xx`/timeouts by continuing with backoff. | Next successful poll returns latest authoritative state; stop polling immediately upon terminal state. |
| **Callback Delivery Failure (`ADR-P06` push option)** | If upstream is unreachable, times out, or returns `5xx`/`429`, worker tracks `outcome_delivery_state = PENDING_DELIVERY` and retries with capped backoff + jitter. After exhaustion, marks `DELIVERY_FAILED` and raises alert. **Job itself remains `SUCCEEDED`/`FAILED_DLQ` — never re-renders QR!** | Upstream can reconcile anytime via `GET /v1/qr-jobs/{jobId}` using `jobId`; duplicate callbacks are safe via `eventId` dedup (`OQ-037`). |
| **Timeout Alignment Rule** | Dependency call timeouts must be strictly shorter than `WORKER_LEASE_DURATION` (so a stalled dependency aborts before another worker reclaims the job, minimizing duplicate work). | Reduces unnecessary concurrent attempts during brief brownouts. |

---

## 6. Offline Behavior Boundary

**Critical Distinction — Do Not Conflate Worker Resilience With Offline UI:**

| Concern | Owner | Inside Backend-Only Worker (`OQ-028` Option A)? |
|---|---|---|
| Queue buffering, transient outage retries, lease recovery, idempotent replays, and outcome reconciliation | **Backend Worker** | **Yes** — core backend reliability responsibility. |
| Persisting user-entered ticket drafts during floor Wi-Fi drops (browser/mobile local outbox) | **Frontend / Client Layer** | **No** — out of scope unless `OQ-028` assigns UI here *(and `OQ-020` justifies offline outbox complexity)*. |
| Blocking offline scans, voids, or printing of unready tickets | **Frontend / Upstream Client** | **No** — client/upstream UX responsibility. |
| Offline banner, "Needs Attention" sync queue, shared-device logout cache wipe | **Frontend / Client Layer** | **No** — out of scope under Option A. |
| Disconnected cryptographic QR scanning | **Upstream / Edge Scanner** | **No** — unresolved open question (`OQ-021`, `OQ-017`). |

*No offline UI, browser storage, or client sync-queue requirements are assumed to belong to the worker while `OQ-028` remains unresolved.*

---

## 7. Data Consistency and Recovery

| Failure / Anomaly | Consistency Risk | Recovery & Reconciliation Mechanism |
|---|---|---|
| **Partial Write: Artifact Uploaded, Metadata Commit Failed** | Unreferenced file sitting in private storage while job retries. | Retry re-executes deterministically, overwrites the **exact same `storage_artifact_key`**, and commits `qr_asset_metadata`. No duplicate active artifacts created. |
| **Partial Write: Job Claimed, Worker Crashed Before Finish** | Job stuck in `IN_PROGRESS` indefinitely. | `lease_expires_at` sweep (`idx_jobs_lease_expiry`) detects expired lease, increments `fencing_token`, logs `LEASE_EXPIRED` attempt, and returns job for reclaim. |
| **Orphaned Artifact After Cancellation Race** | Late upload completes after upstream marks ticket `VOIDED` / `CANCELLED`. | Conditional check blocks ticket revival; job becomes `DISCARDED`, metadata marked `ORPHANED_DISCARDED`, audit logs `COMPLETED_DISCARDED`, and artifact is never exposed. Scheduled cleanup deletes orphaned bytes later (`QR-006`, `OQ-041`). |
| **Storage vs. Metadata Drift (Missing File or Checksum Mismatch)** | `qr_asset_metadata` says `ACTIVE`, but backing object is corrupted/missing. | Integrity checksum check detects anomaly; future reconciliation job (`OQ-041`) audits `ACTIVE` rows against storage existence/checksum and flags discrepancies without silently altering audit history. |
| **Outcome Delivery Failure (Push Callback Exhausted)** | Worker finished job (`SUCCEEDED`), but upstream never received confirmation. | Job state stays immutable; `outcome_delivery_state = DELIVERY_FAILED` triggers alert (`MON-004`). Upstream reconciles via `GET /v1/qr-jobs/{jobId}` or operator triggers redelivery. |
| **Retry Exhaustion / Stuck `FAILED_DLQ` Jobs** | Ticket remains indefinitely without a QR code. | Alert fires immediately; operator investigates via `correlation_id`, resolves root cause, and runs auditable `MANUAL_REQUEUE` preserving prior attempts and audit trail. |
| **Audit Trail Integrity During Recovery** | Overwriting prior errors hides root cause of recurring outages. | `generation_audit_events` and completed `worker_execution_attempts` are **strictly append-only** — requeues, replays, stale-fence rejections, and discarded races append new entries. |

### Cancellation Race Recovery Diagram

```mermaid
sequenceDiagram
    autonumber
    participant UP as Upstream Ticket System
    participant REF as External Ticket Ref
    participant W as QR Generation Worker
    participant ART as Private Artifact Storage
    participant AUD as Audit Events

    Note over W: Worker is mid-flight generating QR for (ticketId, qrVersion)
    UP->>REF: Cancel signal (upstream_cancel_state = CANCELLED)
    W->>ART: Upload completes (deterministic key)
    W->>REF: Check cancel state before finalizing SUCCEEDED
    REF-->>W: CANCELLED (irreversible)
    W->>AUD: Record COMPLETED_DISCARDED (flag asset ORPHANED_DISCARDED)
    Note over UP,ART: Ticket remains CANCELLED/VOIDED; orphan key flagged for later cleanup sweep
```

---

## 8. Observability

*(All telemetry tooling choices remain unapproved under `ADR-P08` / `OQ-025`.)*

### 8.1 End-to-End Correlation
- Propagate `correlation_id` across every boundary: Intake Request → `qr_generation_jobs` → `worker_execution_attempts` → `generation_audit_events` → Logs / Traces → Outcome Callback / Error Responses (`MON-001`).
- Generate a fresh correlation ID only if caller omits one (and echo it back in the response).

### 8.2 Structured Redacted Logging
- Machine-readable structured log fields: `timestamp` (UTC), `level`, `component`, `event`, `correlationId`, `jobId`, `upstreamTicketId` *(opaque non-PII)*, `qrVersion`, `attemptNumber`, `fencingToken`, `errorCategory`, `durationMs`, `outcome`.
- **Strict Redaction Allowlist:** Never emit secrets, signing keys, authorization headers, raw QR payloads, signed retrieval grants/URLs, or PII (`MON-002`).

### 8.3 Operational Metrics & Alert Conditions *(Thresholds Pending `OQ-007` / `OQ-025` / `OQ-039`)*

| Signal / Metric | Operational Purpose | Alert Trigger *(Threshold Unapproved)* |
|---|---|---|
| **Pending / Retry Queue Depth** | Detects intake spikes or stalled worker pool | Sustained high depth beyond approved capacity |
| **Age of Oldest Pending Job** | Primary SLA indicator of hidden stalls or silent deadlocks | Exceeds approved latency warning / page thresholds |
| **Worker Processing Duration** | Spots slow rendering, storage, or signing-store latency | p95 degradation sustained across alert window |
| **Retry Rate by Error Category** | Early warning of dependency brownouts before DLQ fills | Sudden spike over baseline |
| **Dead-Letter (`FAILED_DLQ`) Count** | Direct visibility into ungenerated tickets | Any new `FAILED_DLQ` (warn) / burst (escalate) |
| **Expired Lease Reclaim Count** | Detects worker crashes, OOM kills, or undersized leases | Repeated reclaims on same job or rising fleet rate |
| **Stale Fence Rejections** | Detects hung/zombie workers or severe network pauses | Unexpected recurring count |
| **Outcome Delivery Failures** *(if callbacks)* | Spots upstream outage or callback auth breakage | Any `DELIVERY_FAILED` entry |
| **Idempotency Replay & Conflict Rates** | Measures client retry pressure vs. buggy key reuse | Sudden conflict spike |
| **Discarded Late Completions** | Measures cancellation-race frequency | Operational visibility |
| **Signing / Storage Error Rate** | Isolates external dependency faults immediately | Elevated error ratio |

- **Simulated Analytics Message Placeholder (`MON-006` / `OQ-031`):** Reserved integration hook only — exact message text, schema, trigger, environment scope, and target sink remain **missing and uninvented**.

---

## 9. Security During Failures

Failure paths frequently leak sensitive internals if not explicitly guarded. Enforce these controls on **all** API error responses, job failure fields, audit events, and logs:

1. **Zero Secret / Key Leakage:** Never include signing keys, private keys, secret aliases with sensitive parameters, service tokens, or `Authorization` headers in logs, error payloads, or retry diagnostics (`SEC-005`).
2. **Zero Raw QR Payload or Access Grant Leakage:** Never log or return raw signed QR tokens or short-lived retrieval grant URLs inside exception strings or callback error bodies (`MON-002`, `QR-007`).
3. **Zero PII Leakage:** Never echo names, emails, notes, or raw rejected input values containing user data into error messages, `sanitized_last_error_msg`, or logs (`TD-005`).
4. **Zero Internal Infrastructure Disclosure:** Never return stack traces, exception class internals, file paths, hostnames, IP addresses, database/queue error messages, or dependency vendor names to callers (`EC-012`).
5. **Fail-Closed Auth & Signing:** If the auth verification path or Managed Secrets / Key Store is unavailable, **reject/retry safely** — never fall back to anonymous access, default/hardcoded keys, or unauthenticated unsigned QR generation.
6. **Sanitized Failure Storage:** Bound and sanitize `sanitized_last_error_msg`, `sanitized_error_detail`, and operator `reason` fields against control characters, excessive length, and injection patterns before persistence or display (`SEC-003`, `SEC-007`).
7. **Error-Response Uniformity:** Avoid revealing whether non-authorized internal resources exist (return `401`/`403` cleanly without leaking record metadata).

---

## 10. Open Questions and Decision Register

### 10.1 Preserved Open Questions & ADRs

| ID | Topic | Relevance to Reliability & Error Handling |
|---|---|---|
| **OQ-028** | System Boundary *(Option A vs. B)* | Defines ownership of offline client UX, ticket voiding, and user-facing error recovery. |
| **OQ-011** | 5 SP Scope Alignment | Confirms whether callback push, `/requeue` endpoint, cancellation signal, and `worker_execution_attempts` remain in MVP or defer. |
| **OQ-004** | Ticket Lifecycle Model | Confirms whether `CANCELLED`/`DISCARDED` states and regeneration races apply in v1. |
| **OQ-001 / OQ-007 / OQ-008** | Volume, Operating Hours, SLA, RPO/RTO | Sets real targets for latency alerts, retry windows, queue capacity, and DR failover. |
| **OQ-009 / OQ-016** | Retention, Compliance, Residency | Controls retention of `FAILED_DLQ` jobs, attempt diagnostics, audit events, and purged orphan artifacts. |
| **OQ-017 / OQ-021** | Signing Model & Offline Verification | Determines key-store failure blast radius and whether offline scan errors apply. |
| **OQ-018** | QR Format / Version Strategy | Affects whether partial multi-format failures can occur per job. |
| **OQ-019** | Business Duplicate Rules | Upstream responsibility; distinct from worker intake idempotency. |
| **OQ-020 / OQ-022** | Floor Wi-Fi Profile & Shared Devices | Governs whether separate client offline-queue ticket is needed. |
| **OQ-025 / ADR-P08** | Observability & Alerting Stack | Platform where metrics, redacted logs, traces, and DLQ alerts route. |
| **OQ-031** | Simulated Analytics Message (`MON-006`) | Missing exact text, trigger, environment, and sink. |
| **OQ-033** | Multiple Upstream Sources | Affects per-source failure isolation, quotas, and idempotency scoping. |
| **OQ-034** | Idempotency Derivation & Retention | Exact key origin, replay window, and `MANUAL_REQUEUE` interaction. |
| **OQ-035** | Artifact Retrieval Access Mode | Affects retrieval error handling (grant expiry vs. direct private storage failure). |
| **OQ-036** | Replay HTTP Status Code (`200` vs. `202`) | Exact client contract on idempotent intake replay. |
| **OQ-037** | Callback Endpoint Config & Dedup | Retry limits, timeout, and `eventId` dedup contract if push callback is selected. |
| **OQ-038** | Rate Limits & Payload Size Caps | Sets `429` thresholds and `Retry-After` policy. |
| **ADR-P02** | Database Technology Decision | Determines atomic lease claim, fencing update, and conditional index mechanics. |
| **ADR-P06** | Polling vs. Callback vs. Hybrid | Decides whether callback retry/delivery-failure handling is in v1. |
| **ADR-P07** | Service Auth & Secrets Store | Governs auth-failure refresh flow and signing-store outage handling. |
| **ADR-P10** | Corporate Error Envelope Standard | Locks final JSON error field names and conventions. |

### 10.2 New Open Questions Identified in This Proposal

| ID | Question | Why It Matters |
|---|---|---|
| **OQ-039** *(new)* | What are the approved numeric values for `MAX_JOB_ATTEMPTS`, backoff base/max delays, `WORKER_LEASE_DURATION`, dependency timeouts, and client retry budgets? | No concrete SLA/timeout/retry numbers are approved yet; avoids hardcoding unvalidated guesses. |
| **OQ-040** *(new)* | Who owns **on-call alerting, `FAILED_DLQ` triage, and escalation** (and within what response SLA)? | Alerts without named operational ownership leave dead-lettered floor tickets stranded. |
| **OQ-041** *(new)* | How frequently should **orphan artifact / storage-metadata reconciliation** run, and should missing/corrupted `ACTIVE` artifacts trigger automatic regeneration or manual review? | Balances storage cost, integrity assurance, and automated vs. controlled recovery risk. |

---

## 11. Review & Approval Checklist

- [ ] Approve **failure category taxonomy** and transient vs. permanent classification (Section 1).
- [ ] Supply approved values for **`OQ-039`** (retry counts, backoff bounds, lease & dependency timeouts).
- [ ] Confirm **idempotency & fencing-token guarantees** and resolve **`OQ-034`**.
- [ ] Confirm **job lifecycle states** (`CANCELLED` / `DISCARDED` inclusion pending `OQ-004`, `OQ-028`).
- [ ] Confirm **offline boundary** stays outside the backend-only worker unless `OQ-028` changes (Section 6).
- [ ] Confirm **alert ownership (`OQ-040`)**, **reconciliation cadence (`OQ-041`)**, and **redaction rules** (Sections 8–9).
- [ ] Resolve **`OQ-031`** (exact simulated analytics message) and **`ADR-P06`** (polling vs. callback) before detailed design or coding.

---

*End of Provisional Reliability & Error-Handling Proposal. Stopped as requested — no further documents or implementation files created.*
