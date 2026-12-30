# ENG-139055 — Provisional System Architecture Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Baseline** | Consolidated Technical Requirements Specification (TRS) |
| **Version** | 0.1 (Provisional, Technology-Neutral) |

> **Governance & Scope Notice**
> - This document is a **provisional, technology-neutral system architecture proposal** prepared solely for review and approval.
> - **No existing files were modified.** The untracked draft [ARCHITECTURE.md](./ARCHITECTURE.md) remains untouched; its unapproved technology choices and self-reported *"Approved"* status are **not** adopted here.
> - **No database schemas, ERDs, API contracts, frontend code, backend code, or implementation files** are included.
> - **Backend-only worker scope is a proposed option, not an approved decision.** All user-interface requirements remain **conditional on `OQ-028`**.
> - **All technology selections remain unapproved** and are tracked as Open ADRs in Section 6.
> - **Missing input preserved:** The exact text, structure, trigger, and destination of the *"specified simulated analytics message"* (`MON-006` / `OQ-031`) were not provided and are **not invented**.

---

## 1. Architecture Objectives

### 1.1 Purpose
The current operational workflow relies on paper tickets and Excel spreadsheets, causing **data loss**, **operational delays**, and **inconsistent records** (`BR-001`, `BR-003`). This provisional proposal outlines a centralized, resilient **Ticket QR Code Generator Worker** subsystem that transforms authorized ticket requests into tamper-evident, non-PII, scannable QR code artifacts while preserving strong consistency and operational visibility (`BR-002`).

### 1.2 Architectural Goals
1. **Clear Responsibility Boundaries:** Cleanly separate asynchronous QR artifact generation (proposed worker boundary) from ticket business lifecycle, user workflows, and UI concerns (proposed upstream boundary) to prevent a dual source-of-truth (`RISK-012`).
2. **Asynchronous, Non-Blocking QR Generation:** Decouple potentially slow rendering, cryptographic signing, and artifact persistence from ticket intake so floor operations are never stalled (`BR-004`, `US-003`).
3. **Duplicate Processing & Data Loss Prevention:** Guarantee durable intake acceptance, idempotent job execution under at-least-once delivery, deterministic artifact storage, and protection against partial writes or silent drops (`IDM-003`, `QR-003`, `BR-003`).
4. **Reliable Failure Recovery:** Handle transient faults, worker crashes, poison-pill payloads, and cancellation race conditions deterministically with bounded retries, dead-letter isolation, lease-based recovery, and auditable manual requeue (`QR-005`, `TL-002`, `EC-009`, `EC-010`).
5. **Security & Auditability by Default:** Enforce least-privilege service identities, zero-PII opaque payloads, managed signing keys with rotation support, private short-lived artifact access, strict input validation/artifact safety, and redacted end-to-end correlation telemetry (`SEC-003`–`SEC-007`, `MON-001`–`MON-004`).
6. **Technology Neutrality & Right-Sizing:** Keep core processing decoupled from vendor/platform choices until approved (`NFR-006`, Section 6), while highlighting how to keep the deliverable aligned with the **5 Story Point** estimate (Section 7).

### 1.3 System Boundary Overview

| Inside Proposed Worker Boundary | Outside Proposed Worker Boundary *(Upstream / Separate Tickets)* |
|---|---|
| Accepting/claiming QR generation work items | Ticket creation, editing, listing, searching, and detail views |
| Input validation on worker job requests | Business-level duplicate detection (`OQ-019`) and client intake idempotency |
| Constructing opaque, non-PII, versioned QR payloads | Authoritative ticket lifecycle state machine (`OQ-004`) |
| Signing via managed key reference (`kid`) | User authentication, human RBAC (`FLOOR_STAFF`, `SUPERVISOR`, `ADMIN`) |
| Rendering scannable QR visual artifacts | Physical ticket scan/verification workflows and void/reversal UX |
| Storing immutable versioned artifacts privately | UI empty/loading states, print layouts, offline queueing (`OQ-020`) |
| Reporting `SUCCEEDED` / `FAILED` outcomes safely | Monochromatic design system, `16px/32px` grid, Lighthouse 100% (`OQ-028`) |
| Bounded retries, lease recovery, dead-letter state | Legacy Excel/paper migration (`OQ-005`) and external integrations (`OQ-027`) |
| Redacted worker logs, correlation propagation, core metrics/alerts | End-user analytics UX *(pending `OQ-031`)* |

---

## 2. Architecture Components

Each component is described strictly by **responsibility** and **conceptual interaction** (no products, protocols, or frameworks selected).

### 2.1 Upstream Ticket Management System *(External / Proposed Owner)*
- **Responsibilities:** Serves as the authoritative system of record for tickets, business fields, human-readable fallback references, business duplicate rules, client request idempotency, user authentication/authorization, ticket lifecycle transitions (including cancellation/voiding), business audit history, and any floor-staff user interface *(conditional on `OQ-028`)*.
- **Interactions:** Submits QR generation requests (with ticket ID, QR version, correlation ID, and optional rendering hints — no PII) to the **QR Generation Request Interface**; receives or consumes outcomes from **Generation Outcome Reporting**; reconciles outcomes against authoritative ticket state; grants authorized users short-lived access to artifacts retrieved from **Private Artifact Storage**.

### 2.2 QR Generation Request Interface
- **Responsibilities:** Acts as the controlled intake boundary into the worker subsystem. Authenticates the upstream service identity, validates required non-PII request attributes against strict allowlists, enforces payload size bounds, rejects unexpected fields, checks request-level deduplication/idempotency identity, attaches or preserves the correlation ID, and durably submits accepted work to the **Job Queue**.
- **Interactions:** Receives generation requests from the **Upstream Ticket Management System**; publishes durable work items into the **Job Queue**; emits acceptance/rejection telemetry to **Monitoring and Telemetry**. *(Note: Depending on Open ADR-01, intake may be an internal service boundary, a message handoff, or a durable outbox seam.)*

### 2.3 Job Queue
- **Responsibilities:** Durably buffers pending QR generation jobs, decouples intake throughput from worker rendering speed, prevents work loss across restarts, supports concurrent claim isolation (exclusive lease per active attempt), tracks retry counts and delayed retry scheduling, prevents head-of-line blocking from poison pills, and routes exhausted/unrecoverable jobs to a **dead-letter state** for inspection and authorized requeue.
- **Interactions:** Accepts durable work items from the **QR Generation Request Interface**; dispatches leased work items to one or more **QR Generation Worker** instances; receives acknowledgement, retry scheduling, or dead-letter transition signals; exposes backlog depth, oldest-job-age, and dead-letter metrics to **Monitoring and Telemetry**.

### 2.4 QR Generation Worker
- **Responsibilities:** Stateless, horizontally scalable orchestrator that claims one leased job at a time, re-validates job input defensively, checks that the job has not already been finalized or cancelled *(if cancellation awareness is available at claim/completion)*, coordinates **QR Payload and Signing Service**, **QR Rendering Component**, and **Private Artifact Storage**, records integrity metadata (e.g., checksum, format, key ID, version), updates **Generation Outcome Reporting**, and acknowledges or schedules retry on the **Job Queue**. Guarantees full idempotency across crash-and-reclaim replays (`IDM-003`).
- **Interactions:** Claims jobs from **Job Queue**; requests signed opaque payload from **QR Payload and Signing Service**; passes signed payload to **QR Rendering Component**; writes rendered artifact deterministically to **Private Artifact Storage**; reports final outcome via **Generation Outcome Reporting**; emits structured redacted logs, traces, and metrics to **Monitoring and Telemetry**.

### 2.5 QR Payload and Signing Service
- **Responsibilities:** Encapsulates construction and cryptographic signing of the opaque, versioned QR payload (`QR-001`, `SEC-004`). Enforces the **zero-PII policy** (only minimal opaque identifiers, payload/QR version, and signing key identifier `kid`). Retrieves the active signing key from a managed **Secrets / Key Store** without persisting keys in application records, logs, or source control. Provides a verification seam aligned with key-rotation overlap windows *(verification execution may reside in upstream or a shared verification library depending on `OQ-017`)*.
- **Interactions:** Invoked by the **QR Generation Worker**; reads active signing key material (via least-privilege workload identity) from the **Managed Secrets / Key Store**; emits key-usage/failure signals (never key material or raw tokens) to **Monitoring and Telemetry**.

### 2.6 QR Rendering Component
- **Responsibilities:** Converts the signed opaque payload into a clean, scannable QR visual artifact matching approved format, dimensions, error-correction level, and quiet-zone standards (`QR-002`, `ACC-006`). Enforces strict artifact safety (`SEC-007`): vector output (if selected) must contain pure geometric primitives only — zero embedded scripts, event handlers, external references, or untrusted text metadata. Operates deterministically and without side effects so retries yield equivalent scannable output.
- **Interactions:** Invoked in-process or as an isolated internal module by the **QR Generation Worker**; returns rendered artifact bytes, content metadata, and integrity checksum input to the worker.

### 2.7 Private Artifact Storage
- **Responsibilities:** Provides durable, encrypted-at-rest, non-public storage for immutable versioned QR artifacts (`QR-007`, `SEC-006`). Supports deterministic naming keyed by ticket identity and QR version (`QR-003`) so retrying an upload after a crash safely overwrites the exact same artifact instead of creating orphans. Rejects all anonymous public access; supports short-lived authorized retrieval grants (or authenticated upstream proxy access) and future retention/lifecycle cleanup rules (`QR-006`, `NFR-005`).
- **Interactions:** Receives deterministic writes from the **QR Generation Worker**; serves short-lived authorized reads to the **Upstream Ticket Management System** (never direct public links); emits storage latency/error telemetry to **Monitoring and Telemetry**.

### 2.8 Generation Outcome Reporting
- **Responsibilities:** Communicates terminal or state-changing job results (`SUCCEEDED` with non-sensitive artifact metadata, format, version, checksum, and `kid`; or `FAILED` with sanitized error class, retryability indicator, attempt count, and correlation ID) back to the **Upstream Ticket Management System** with at-least-once delivery safety. Supports conditional/version-aware acceptance so stale or late completions for voided/superseded tickets are safely rejected or marked discarded without flipping ticket status back to active (`TL-002`).
- **Interactions:** Triggered by the **QR Generation Worker** (and by dead-letter transitions from the **Job Queue**); delivers or exposes outcomes to the **Upstream Ticket Management System**; logs outcome and discarded-race events to **Monitoring and Telemetry**.

### 2.9 Monitoring and Telemetry
- **Responsibilities:** Centralized observability sink collecting end-to-end correlation identifiers, distributed execution spans, redacted structured logs, operational SLIs/metrics (queue depth, oldest pending job age, claim-to-complete duration, retry rate, failure/dead-letter count, storage/signing errors), and alerting hooks (`MON-001`–`MON-004`). Strictly enforces redaction of credentials, tokens, signing keys, raw QR payloads, signed asset URLs, and any PII (`MON-002`).
- **Placeholder (`MON-006` / `OQ-031`):** Reserves an integration point for **the specified simulated analytics message** pending receipt of the exact message specification, environment scope, and target channel.
- **Interactions:** Receives telemetry passively from all worker components (and shares correlation IDs with the upstream system).

### 2.10 Conditional Component: Floor Staff Web UI *(Outside Proposed Worker — Conditional on `OQ-028`)*
- If stakeholders resolve `OQ-028` to include a frontend interface inside ENG-139055, a separate UI layer would own ticket forms, lookup lists, empty/loading states, error recovery UX, print preview, keyboard navigation, ARIA labels, **100% Lighthouse Accessibility**, monochromatic corporate design, `16px/32px` spacing, and semantic design tokens (`DES-001`–`003`, `ACC-001`–`007`). **It is not included in the proposed backend-only worker option.**

---

## 3. Architecture Flows

### 3.1 Successful QR Generation Flow
1. **Request Intake:** Upstream ticket system accepts a valid ticket and submits a QR generation request containing minimal non-PII attributes (ticket ID, QR version, optional format hint, idempotency identity, correlation ID).
2. **Validation & Durable Enqueue:** **QR Generation Request Interface** authenticates the caller, validates fields/bounds, verifies the request is not a duplicate, and durably places a `PENDING` job onto the **Job Queue**. Request is acknowledged promptly without waiting for rendering (`BR-004`).
3. **Exclusive Claim:** An available **QR Generation Worker** acquires a time-bounded lease on the job and marks it in-progress, carrying the original correlation ID forward.
4. **Payload & Signing:** Worker invokes the **QR Payload and Signing Service**, which constructs an opaque, versioned, zero-PII payload and signs it using the active managed key (`kid`).
5. **Safe Rendering:** Worker passes the signed payload to the **QR Rendering Component**, producing a scannable artifact with required contrast and quiet zone (no executable/unsafe content) and computes an integrity checksum.
6. **Deterministic Persistence:** Worker writes the artifact to **Private Artifact Storage** under the deterministic `(ticketId, qrVersion)` key.
7. **Outcome Reporting & Completion:** Worker reports `SUCCEEDED` (artifact reference, format, checksum, `kid`, version, completion timestamp, correlation ID) via **Generation Outcome Reporting**. Upstream conditionally transitions the ticket to ready/active only if it is still awaiting that `(ticketId, qrVersion)`.
8. **Acknowledge & Observe:** Worker acknowledges the job as completed on the **Job Queue** and emits redacted metrics/logs (plus the correlation span and `MON-006` once specified).

### 3.2 Failed Generation and Retry Flow
1. **Failure Occurs:** During step 4, 5, or 6, an error occurs (e.g., transient signing-store timeout, storage write failure, rendering error, or malformed job payload).
2. **Error Classification:** Worker classifies the failure strictly into:
   - **Transient / Retryable:** Temporary dependency unavailability, timeout, throttling, or network drop.
   - **Permanent / Non-Retryable:** Malformed/invalid payload, unsupported format, disallowed characters, or contract violation.
3. **Retryable Path (Attempts < Max):** Worker increments attempt count, releases the job back to the **Job Queue** with a scheduled **capped exponential backoff + jitter** delay, emits a warning log/metric carrying correlation ID and sanitized error class, and immediately moves on to healthy jobs (preventing head-of-line blocking).
4. **Exhausted / Permanent Path (Dead-Letter):** When retries reach the configured maximum — or immediately for permanent errors — the job transitions to a **dead-letter / terminal failed** state.
5. **Failure Notification & Alerting:** **Generation Outcome Reporting** notifies upstream with `FAILED` (sanitized error category, correlation ID, attempt count) so upstream can surface a clear pending/failed status rather than waiting indefinitely. **Monitoring and Telemetry** fires an actionable alert (`MON-004`).
6. **Manual Recovery:** An authorized operator diagnoses the root cause using the correlation ID, resolves the underlying issue, and triggers an auditable **manual requeue** (resetting attempt budget safely), re-entering step 2 of Flow 3.1.

### 3.3 Worker Crash and Job Recovery Flow
1. **Mid-Flight Crash:** Worker claims a job with a finite **lease timeout** and crashes (process termination, host loss, memory exhaustion, or network partition) at any point — including *after* writing the artifact to **Private Artifact Storage** but *before* reporting the outcome or acknowledging the queue.
2. **Lease Expiry:** Because no completion acknowledgement or lease heartbeat arrives before the lease expires, the **Job Queue** automatically makes the job visible/claimable again to healthy worker replicas.
3. **Safe Reclaim & Replay:** Another worker claims the job, observes the incremented attempt count, and re-executes the pipeline deterministically.
4. **Idempotent Artifact Overwrite:** If the crashed worker had already written the artifact for `(ticketId, qrVersion)`, the deterministic storage key guarantees the retry safely **overwrites the exact same artifact** — no duplicate or stray active files are created (`QR-003`).
5. **Idempotent Outcome Delivery:** If the crashed worker crashed *after* reporting `SUCCEEDED` but *before* queue acknowledgement, **Generation Outcome Reporting** and upstream treat the duplicate completion for the same `(ticketId, qrVersion)` as an **idempotent no-op** (already finalized), and the reclaiming worker cleanly acknowledges the job.
6. **Crash-Loop Guard:** If a specific job repeatedly crashes workers (poison pill), the attempt counter still advances on each lease reclaim; once max attempts are hit, the job is isolated in the **dead-letter state** and alerts ops (`RISK-014`).

### 3.4 Duplicate Job Submission Flow
1. **Duplicate Arrives:** Upstream retries a request after a network timeout, double-delivery, or replay carrying the **same logical job/idempotency identity**.
2. **Identity & Payload Check:** The **QR Generation Request Interface** inspects the idempotency identity and compares a digest of the normalized request payload against the previously recorded request:
   - **Case A — Identical Identity & Matching Payload:** Intake accepts the duplicate *safely as a no-op replay*, does **not** enqueue a second generation job, preserves the original correlation linkage (recording replay telemetry), and returns the existing acceptance/status reference.
   - **Case B — Identical Identity & Conflicting Payload:** Intake **rejects** the request explicitly as a conflict error (`IDM-002`), does **not** overwrite or enqueue conflicting work, and logs the conflict with correlation ID.
   - **Case C — Distinct Identity for Same Physical Ticket (Business Duplicate):** Outside the worker's intake idempotency scope — **must be prevented upstream** using approved business uniqueness rules (`DP-002`, `OQ-019`). If upstream emits a new `qrVersion` intentionally (e.g., authorized regeneration), it represents a *distinct legitimate job*.
3. **Defense-in-Depth:** Even if a duplicate job slips onto the **Job Queue**, `(ticketId, qrVersion)` determinism in **Private Artifact Storage** and version-guarded acceptance in **Generation Outcome Reporting** ensure only one authoritative artifact and outcome exist.

### 3.5 Ticket Cancellation During QR Generation Flow
1. **Race Begins:** A ticket has an active `PENDING` or in-progress QR generation job. While the worker is signing, rendering, or uploading, the **Upstream Ticket Management System** cancels/voids the ticket and transitions its authoritative state to `VOIDED` (terminal).
2. **Best-Effort Cancellation Signal (Optional Optimization):** Upstream may signal cancellation to the **Job Queue** / request boundary. If the job has not yet been claimed, it is marked `CANCELLED` and skipped immediately.
3. **In-Flight Completion Arrives Late:** If the worker had already claimed the job and completes rendering/upload, it delivers `SUCCEEDED` for `(ticketId, qrVersion)` to **Generation Outcome Reporting**.
4. **Conditional Guard (Authoritative Protection):** Upstream attempts a conditional transition (*only accept ready/active if current state is still awaiting this `(ticketId, qrVersion)`*). Because the ticket is now `VOIDED`, **zero state change occurs** — the voided ticket **never** flips back to active (`TL-002`, `EC-010`).
5. **Artifact Disposition & Audit:** Outcome is recorded as `DISCARDED_CANCELLED` in audit/telemetry. The orphaned artifact key is flagged for future retention/cleanup sweep (`QR-006`, deferred) and **never** exposed to users because the upstream ticket state remains `VOIDED` and QR verification rejects voided/superseded tickets.
6. **Worker Acknowledgement:** Worker cleanly acknowledges the job as finished (not failed — no retry storm or false DLQ alert).

---

## 4. Architecture Diagrams

### 4.1 System Context Diagram

```mermaid
flowchart LR
    Staff["Floor Staff and Supervisors\n(Interactions Owned Upstream)"]
    UI["Conditional Web UI\n(Out of Scope Unless OQ-028 Confirms)"]
    Upstream["Upstream Ticket Management System\n(Ticket CRUD, Lifecycle, Auth, Business Dedup)"]
    WorkerSys["QR Code Generator Worker Subsystem\n(ENG-139055 Proposed Boundary)"]
    Secrets["Managed Secrets and Key Store\n(Signing Keys by kid)"]
    Storage["Private Artifact Storage\n(Encrypted, Non-Public QR Assets)"]
    Telemetry["Monitoring and Telemetry Platform\n(Redacted Logs, Traces, Metrics, Alerts)"]

    Staff -.->|"Conditional (OQ-028)"| UI
    UI -.->|"Authorized Operations"| Upstream
    Upstream -->|"1. Submit QR Work (Non-PII + Correlation ID)"| WorkerSys
    WorkerSys -->|"2. Report Outcome (Succeeded / Failed / Discarded)"| Upstream
    WorkerSys -->|"Read Active Signing Key"| Secrets
    WorkerSys -->|"Deterministic Private Write"| Storage
    Upstream -->|"Authorized Short-Lived Read"| Storage
    WorkerSys -.->|"Redacted Telemetry + Alerts"| Telemetry
    Upstream -.->|"Correlated Telemetry"| Telemetry
```

### 4.2 Container / Component Architecture Diagram

```mermaid
flowchart TB
    subgraph External["Upstream and Conditional Layers (Outside Proposed Worker)"]
        UP["Upstream Ticket Management System"]
        UI["Conditional Web UI (Pending OQ-028)\nMonochromatic, 16px/32px, Lighthouse 100%"]
        UI -.-> UP
    end

    subgraph Platform["Shared Platform Services (Technology Unapproved)"]
        SEC["Managed Secrets and Key Store\n(Active + Overlap Signing Keys)"]
        ART["Private Artifact Storage\n(Versioned Non-Public Assets)"]
        TEL["Monitoring and Telemetry\n(Logs, Metrics, Traces, Alerts,\nPending MON-006 Spec)"]
    end

    subgraph WorkerBoundary["QR Code Generator Worker Subsystem (ENG-139055 Proposed Boundary)"]
        REQ["QR Generation Request Interface\n(Service Auth, Validation, Dedup Check)"]
        Q["Job Queue\n(Durable Lease, Backoff Retry, Dead-Letter)"]
        W["QR Generation Worker\n(Stateless Replicas, Idempotent Orchestrator)"]
        PAY["QR Payload and Signing Service\n(Opaque, Zero-PII, Versioned + kid)"]
        REN["QR Rendering Component\n(Scannable, Quiet Zone, Safe Output)"]
        OUT["Generation Outcome Reporting\n(Version-Guarded Outcome Delivery)"]
    end

    UP -->|"Submit Request\n(ticketId, qrVersion, idempotencyKey, correlationId)"| REQ
    REQ -->|"Enqueue Durable Job"| Q
    Q -->|"Lease Claim / Reclaim"| W
    W -->|"Build and Sign Payload"| PAY
    PAY -->|"Fetch Active Key (kid)"| SEC
    W -->|"Render Artifact"| REN
    W -->|"Deterministic Write\n(ticketId + qrVersion)"| ART
    W -->|"Emit Outcome\n(SUCCEEDED / FAILED)"| OUT
    OUT -->|"Conditional Acceptance\n(Guard Against Voided/Stale)"| UP
    Q -->|"Exhausted Job Alert / Outcome"| OUT
    W -->|"Ack / Retry Delay / Dead-Letter"| Q
    UP -->|"Short-Lived Authorized Retrieval"| ART

    REQ -.->|"Redacted Telemetry"| TEL
    Q -.->|"Queue Depth / Age Metrics"| TEL
    W -.->|"Logs, Traces, Duration"| TEL
    OUT -.->|"Outcome / Discarded Metrics"| TEL
```

### 4.3 QR Generation Sequence Diagram (Happy Path, Retry, Duplicate & Cancel Guard)

```mermaid
sequenceDiagram
    autonumber
    participant UP as Upstream Ticket System
    participant REQ as QR Request Interface
    participant Q as Job Queue
    participant W as QR Generation Worker
    participant PAY as Payload and Signing Service
    participant SEC as Managed Secrets Store
    participant REN as QR Rendering Component
    participant ART as Private Artifact Storage
    participant OUT as Outcome Reporting
    participant TEL as Monitoring and Telemetry

    UP->>REQ: Submit QR request (ticketId, qrVersion, idempotencyKey, correlationId)
    REQ->>REQ: Authenticate service, validate input, check payload digest

    alt Duplicate idempotencyKey with matching payload
        REQ-->>TEL: Record idempotency replay event
        REQ-->>UP: Replay prior acceptance response (no duplicate job)
    else Duplicate idempotencyKey with different payload
        REQ-->>TEL: Record conflict error (redacted)
        REQ-->>UP: Reject with explicit conflict error
    else New valid request
        REQ->>Q: Enqueue durable job (status = PENDING, attempt = 0)
        REQ-->>UP: Accepted asynchronously (non-blocking)
    end

    W->>Q: Claim job with finite lease timeout
    Q-->>W: Job payload (correlationId, ticketId, qrVersion, attempt)

    W->>PAY: Build opaque zero-PII payload and sign
    PAY->>SEC: Read active signing key (kid)
    SEC-->>PAY: Key reference / material (never logged)
    PAY-->>W: Signed opaque payload + kid

    W->>REN: Render scannable QR artifact (safe output, quiet zone)
    REN-->>W: Artifact bytes + metadata + checksum

    alt Transient error during signing, rendering, or upload
        W->>Q: Release for retry (exponential backoff + jitter)
        W-->>TEL: Log sanitized retry metric (correlationId, attempt)
        Note over W,Q: When max attempts exceeded, move to Dead-Letter,\nreport FAILED to upstream, and raise operational alert
    else Upload succeeds deterministically
        W->>ART: Write artifact to deterministic key (ticketId + qrVersion)
        ART-->>W: Write confirmed (immutable private asset)
        W->>OUT: Report SUCCEEDED (artifact ref, checksum, kid, version)
        OUT->>UP: Conditional update (only if awaiting ticketId + qrVersion)
        alt Ticket still awaiting this QR version
            UP-->>OUT: Accepted (ticket transitions to ready/active)
            OUT-->>TEL: Record generation success + latency SLI
        else Ticket voided or superseded during generation
            UP-->>OUT: Ignored / DISCARDED_CANCELLED (state unchanged)
            OUT-->>TEL: Record discarded late completion (flag orphan key)
        end
        W->>Q: Acknowledge job complete
    end
```

---

## 5. Security and Reliability

### 5.1 Trust Boundaries
1. **External / User ↔ Upstream Boundary:** Untrusted human input, browser/tablet sessions, and floor scanners terminate exclusively at the upstream system (or conditional UI). No user or scanner accesses the worker, queue, or artifact storage directly.
2. **Upstream ↔ Worker Intake Boundary:** Service-to-service trust boundary requiring strong non-human authentication, strict allowlist validation, payload bounds, and idempotency checks.
3. **Worker ↔ Platform Dependency Boundary:** Separate least-privilege boundaries between the worker, the **Managed Secrets / Key Store**, **Private Artifact Storage**, and **Job Queue**.
4. **Telemetry Boundary:** Observability sink is treated as a lower-sensitivity operational boundary — **zero** secrets, tokens, signing keys, raw QR payloads, signed asset URLs, or PII may cross into it (`MON-002`).

### 5.2 Service Identity and Least Privilege
- Distinct non-human service identity for the **QR Generation Worker** (`UR-004`) separate from upstream API and operator identities.
- Scoped permissions: worker may **claim/update** jobs on its designated queue, **read** active signing key metadata/material from the secrets store, **write** artifacts under the designated prefix in private storage, and **deliver** outcomes — nothing else (no admin queue purging, no key deletion, no user-table access, no public storage policy changes).
- Credentials are rotated automatically via workload identity / managed secrets — zero long-lived static secrets embedded in code, repositories, or plaintext config (`SEC-005`).

### 5.3 Secure QR Payload Handling
- **Zero PII Inside QR Codes:** Names, emails, notes, phone numbers, and free-text fields never enter the QR payload (`QR-001`, `SEC-004`).
- **Opaque, Versioned Structure:** Payload carries only minimal non-sensitive identifiers, payload format version, `qrVersion`, and cryptographic integrity tag referencing `kid`.
- **Tamper & Forgery Resistance:** Verification performs integrity validation using **constant-time comparison** to prevent timing side channels. Exact cryptographic algorithm/scheme remains an **Open ADR** pending `OQ-017` and `OQ-021`.
- **Input & Rendered Artifact Safety:** Worker re-validates all incoming fields against allowlists and size limits (`SEC-003`). Vector QR artifacts (if chosen) must output pure geometric primitives only — zero scripts, external links, or event handlers (`SEC-007`).

### 5.4 Signing Key Management
- Signing keys live solely inside a **Managed Secrets / Key Store** (never in application records, logs, or container images).
- Each generated payload embeds a non-secret **key identifier (`kid`)** to support **zero-downtime key rotation**:
  - New generations immediately sign using the newly promoted active `kid`.
  - Prior `kid`(s) remain trusted for verification throughout a configured overlap window aligned with maximum ticket lifetime (`OQ-014`).
  - Emergency revocation removes a compromised `kid` from verification immediately with an audit record and alert.

### 5.5 Private Artifact Access
- **Private by Default:** Anonymous/public reads are strictly disabled (`QR-007`, `SEC-006`).
- **Encryption:** Modern transport encryption in transit and encryption at rest for all artifacts and backups.
- **Short-Lived Authorized Access:** Upstream retrieves artifacts via authenticated proxy or short-lived, scoped access grants — never permanent URLs. Caching headers (if delivered to clients) restrict storage to private/short TTL.
- **Content Integrity:** Checksum metadata recorded at generation enables integrity verification on read or audit.

### 5.6 Idempotent Processing
- **Three Distinct Safeguards (Not Interchangeable):**
  1. **Intake Idempotency (`IDM-001`/`IDM-002`):** Protects against retried/replayed submission of the *same* logical request (matching payload replays safely; conflicting payload rejects explicitly).
  2. **Worker Execution Idempotency (`IDM-003`, `QR-003`):** Protects against at-least-once delivery and crash-and-reclaim via deterministic `(ticketId, qrVersion)` artifact keys and idempotent version-guarded outcome reporting.
  3. **Business Duplicate Detection (`DP-002`):** Owned strictly **upstream** based on approved business uniqueness rules (`OQ-019`).

### 5.7 Retry and Dead-Letter Handling
- **Transient vs. Permanent Split:** Only transient failures retry; malformed or invalid jobs go directly to terminal failure (`EC-009`).
- **Capped Exponential Backoff with Jitter:** Prevents synchronized retry storms against degraded dependencies while avoiding rapid thrashing.
- **Finite Lease Timeout:** Guarantees stalled or crashed workers never lock jobs indefinitely.
- **Dead-Letter Isolation:** Exhausted/poison-pill jobs leave the active processing path immediately so healthy tickets proceed unaffected (`RISK-014`), emit a `FAILED` outcome, and trigger an alert.
- **Auditable Recovery:** Requeueing dead-letter jobs requires authorized operator action, resets retry bounds deliberately, and records actor, timestamp, reason, and correlation ID.

### 5.8 Correlation IDs and Operational Monitoring
- Every job carries an end-to-end **correlation identifier** (and distributed trace context, if supported by the approved platform) propagated across Upstream → Request Interface → Queue → Worker → Artifact Storage → Outcome Reporting (`MON-001`).
- **Core Operational Signals (`MON-003`, `MON-004`):**
  - Job intake rate, duplicate/idempotency replay rate, and conflict rejections.
  - Active queue depth and **age of oldest pending job** (primary stall indicator).
  - Worker processing latency (claim → outcome reported) and retry rate by error class.
  - Dead-letter / terminal failure count (alert on threshold breach).
  - Discarded late completions (cancellation race visibility).
  - Signing-store and artifact-storage error rates and latencies.
- **Strict Redaction (`MON-002`):** Allowlist-based structured logging; never emit secrets, credentials, signing keys, raw QR payloads, signed retrieval URLs, or PII.
- **Simulated Analytics Message (`MON-006` / `OQ-031`):** Deferred pending exact message wording, schema, environment scope, and target sink.

---

## 6. Open Technology Decisions (ADRs Requiring Approval)

*No concrete technologies, vendors, databases, queues, storage products, frameworks, or signing algorithms are selected in this proposal. Each item below requires formal decision after platform, compliance, and volume constraints are confirmed.*

| ADR ID | Decision Area | Neutral Options to Evaluate | Key Inputs / Blockers |
|---|---|---|---|
| **ADR-P01** | **Job Queue & Intake Handoff** | Embedded transactional outbox vs. dedicated managed message queue vs. event stream vs. push-based task queue | `OQ-001` (volume/burst), `OQ-026` (platform standards), `OQ-028` (ownership) |
| **ADR-P02** | **Worker Metadata & Idempotency Persistence** | Existing upstream relational store vs. dedicated lightweight store vs. stateless worker relying solely on upstream + queue | `OQ-026`, `OQ-028`, `OQ-008` (RPO/RTO) |
| **ADR-P03** | **Private Artifact Storage** | Cloud object storage vs. on-prem blob store vs. enterprise document store | `OQ-009` (retention), `OQ-016` (residency), `OQ-026` |
| **ADR-P04** | **QR Payload Signing Model** | Symmetric keyed integrity tag *(internal-only verifier)* vs. asymmetric digital signature *(external/offline verifiers)* | `OQ-017` (verifier audience), `OQ-021` (offline scan) |
| **ADR-P05** | **QR Rendering Format** | Lossless vector format *(print scaling)* vs. raster image format *(email/legacy compatibility)* vs. dual output | `OQ-006` (printers/scanners), `OQ-018` (consumers) |
| **ADR-P06** | **Intake & Outcome Transport Protocol** | Synchronous request/ack API + async callback vs. queue/event bus handoff vs. polling | `OQ-026`, upstream system capabilities |
| **ADR-P07** | **Service Identity & Secrets Store** | Platform workload identity + managed secrets/KMS service vs. enterprise vault | `OQ-023`, `OQ-026`, `OQ-016` |
| **ADR-P08** | **Observability & Telemetry Stack** | Corporate logging/metrics/tracing standard + alerting/on-call routing | `OQ-025`, `OQ-031` (simulated analytics message) |
| **ADR-P09** | **Runtime, Language & Hosting Topology** | Approved corporate runtime, container/serverless compute, scaling & HA strategy | `OQ-001`, `OQ-007`, `OQ-008`, `OQ-026` |
| **ADR-P10** | **Error Envelope & Naming Standards** | Corporate API/message error structure, casing, versioning, and correlation conventions | `OQ-026` |
| **ADR-P11** | **Frontend Stack & Design System *(Conditional)*** | *Only if `OQ-028` includes UI:* approved web framework, semantic monochromatic token values, Lighthouse 100% CI gate | `OQ-028`, `OQ-032` |
| **ADR-P12** | **Offline Resilience Strategy *(Conditional)*** | *Only if `OQ-028` + `OQ-020` require it:* transient retry only vs. persistent local outbox | `OQ-020`, `OQ-021`, `OQ-022` |

---

## 7. Scope, Assumptions & 5 Story Point Alignment

### 7.1 Backend-Only Worker Is a Proposed Option (Not Approved)
- This document proposes a **backend-only QR Code Generator Worker** architecture as **Option A** because it matches the Jira title (*"Ticket QR Code Generator Worker"*), minimizes dual-source-of-truth risk (`RISK-012`), and aligns realistically with **5 Story Points**.
- **Alternative — Option B (Full-Stack Application):** If stakeholders confirm in `OQ-028` that ENG-139055 must also deliver ticket CRUD, floor-staff UI, monochromatic design, `16px/32px` spacing, Lighthouse 100%, keyboard/ARIA, and print flows, then this proposal must be **expanded and ENG-139055 must be decomposed/re-estimated**.

### 7.2 Conditional Frontend Requirements (Dependent on `OQ-028`)
The following TRS requirements apply **only if** ENG-139055 includes a user-facing interface (otherwise they transfer to the upstream UI ticket):
- `DES-001`–`DES-003`: Monochromatic corporate design, `16px / 32px` spacing grid, zero arbitrary/unapproved hex colors *(values pending `OQ-032`)*.
- `ACC-001`–`ACC-005`, `ACC-007`: **100% Lighthouse Accessibility score**, full keyboard navigation, ARIA labels/live regions, non-color status badges, zoom/reduced motion.
- `US-001`, `US-002`: User interaction, accessibility, empty states, and UI validation UX.
- `EC-001`, `EC-002`, `EC-004`, `EC-006`, `EC-011`: UI empty lists, loading states, offline banners, and session-expiry UX.
- `OFF-001`–`OFF-006`, `SEC-008`: Offline client behavior and shared-device session hygiene.

### 7.3 Components Likely Exceeding the 5 Story Point Scope

| Item / Component | Why It Exceeds 5 SP | Proposed Disposition |
|---|---|---|
| **Upstream Ticket Management System** (ticket CRUD, search, void, lifecycle, RBAC, audit UI) | Full domain application requiring its own data model and UX. | Separate ticket(s) or confirm existing Epic owner |
| **Conditional Floor-Staff Web UI + Design System + 100% Lighthouse Gate** | Complete accessible UI delivery, token system, and manual/automated audits. | Separate frontend ticket(s) |
| **Scan / Verification & QR Regeneration Workflows** | Blocked on `OQ-004` (single-use vs. multi-stage) and `OQ-017`. | Follow-up ticket(s) |
| **Persistent Offline Outbox & Sync Conflict Queue** | Substantial client state, sync throttling, and shared-device security work. | Separate ticket *only if* `OQ-020` warrants it |
| **Admin Dead-Letter Console UI** | Dedicated ops UI beyond core worker failure hooks/runbook. | Follow-up ops ticket |
| **Automated Orphan/Retention Sweep Jobs** | Lifecycle housekeeping beyond v1 core generation. | Follow-up ticket |
| **Legacy Excel Migration & External Integrations (ERP/WMS/POS)** | Independent cutover/integration streams. | Separate Epic tickets |

*Realistic 5 SP Core (Option A):* **Request Interface + Job Queue integration + Worker orchestration + Payload/Signing integration + Rendering + Private Artifact write + Outcome Reporting (with cancellation guard) + Retry/Dead-Letter + Core Redacted Observability.**

### 7.4 Confirmed Baseline vs. Assumptions vs. Unresolved Decisions

- **Confirmed:** Ticket `ENG-139055`, Epic `Core Infrastructure Overhaul`, `P1`, `5 SP`, `Assignee: Me`, `Reporter: Amit Sharma`; legacy paper/Excel causing data loss, delays, and inconsistent records; centralized ticket management & QR processing for floor staff; XSS/input security; *(if UI applies:)* 100% Lighthouse accessibility, keyboard/ARIA, monochromatic corporate design, `16px/32px` spacing, no arbitrary hex; telemetry including an unspecified simulated analytics message.
- **Unconfirmed Assumptions Used in This Proposal:** An upstream ticket management system exists (or will exist separately) to own ticket state/CRUD/auth; jobs carry zero PII; QR verification may occur outside the worker; at-least-once queue semantics apply; short-lived artifact access replaces public URLs.
- **Key Unresolved Decisions Blocking Final Design:**
  - **`OQ-028`:** Backend-only worker vs. full-stack UI inclusion.
  - **`OQ-011`:** Confirm 5 SP MVP cutline vs. re-estimate/decomposition.
  - **`OQ-031`:** Exact text, schema, trigger, environment, and sink of the simulated analytics message (`MON-006`).
  - **`OQ-032`:** Approved corporate monochromatic design token specification *(if UI in scope)*.
  - **`OQ-004`:** Ticket lifecycle model (single-use vs. multi-stage vs. reusable lookup vs. generation-only).
  - **`OQ-001`, `OQ-007`, `OQ-008`:** Volume/burst, SLA/operating hours, latency targets, and RPO/RTO.
  - **`OQ-006`, `OQ-018`:** Printers, scanners, label dimensions, and required QR format(s).
  - **`OQ-009`, `OQ-014`, `OQ-016`, `OQ-017`, `OQ-021`:** Retention, expiry/rotation window, compliance/residency, verifier audience, offline scanning.
  - **`OQ-015`, `OQ-019`:** Actual paper/Excel field samples and business duplicate rules.
  - **`OQ-020`, `OQ-022`:** Wi-Fi outage profile and shared vs. personal devices.
  - **`OQ-023`, `OQ-025`, `OQ-026`:** Corporate IdP, observability platform, cloud/hosting platform, and approved stack standards.
  - **`OQ-005`, `OQ-027`, `OQ-029`, `OQ-030`:** Legacy migration, external integrations, timezone/shift rules, and cutover/rollback plan.

---

## 8. Review & Approval Checklist (Gate Before Detailed Design)

- [ ] **Scope Boundary (`OQ-028`, `OQ-011`):** Approve **Option A** (backend-only worker, 5 SP) vs. **Option B** (full-stack, decomposed & re-estimated).
- [ ] **Upstream Ownership (`RISK-012`):** Confirm which service/ticket owns ticket CRUD, lifecycle, user AuthN/AuthZ, business duplicates, and UI.
- [ ] **Component Boundaries (Section 2) & Flows (Section 3):** Confirm happy path, retry/DLQ, crash recovery, duplicate handling, and cancellation race guard meet operational expectations.
- [ ] **Missing Inputs:** Supply exact simulated analytics message spec (`OQ-031`), design tokens if UI applies (`OQ-032`), and paper/Excel samples (`OQ-015`).
- [ ] **Technology ADR Inputs (`ADR-P01`–`ADR-P12`):** Supply platform standards, IdP, secrets store, observability stack, volume/SLA/DR targets, and compliance constraints so Open ADRs can be decided.
- [ ] **Draft Governance (`RISK-016`):** Confirm disposition of untracked [ARCHITECTURE.md](./ARCHITECTURE.md) (mark as superseded/draft once this proposal is reviewed).

---

*End of Provisional System Architecture Proposal. Stopped as requested — awaiting stakeholder review and approval before moving to ADR resolution, data design, interface contracts, or implementation.*
