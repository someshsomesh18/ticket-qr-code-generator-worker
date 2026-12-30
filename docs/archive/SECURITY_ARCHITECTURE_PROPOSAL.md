# ENG-139055 — Provisional Security Architecture Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | Consolidated TRS, [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md), [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md), [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md), [API_CONTRACT_PROPOSAL.md](./API_CONTRACT_PROPOSAL.md), [RELIABILITY_ERROR_HANDLING_PROPOSAL.md](./RELIABILITY_ERROR_HANDLING_PROPOSAL.md) |
| **Version** | 0.1 (Technology-Neutral Security Architecture) |

> **Governance & Restrictions Notice**
> - **Architecture and documentation only:** No code, configuration, SQL, migrations, tests, implementation files, or actual secrets/key material are included.
> - **No existing documents were modified.** All six prior documents remain untouched.
> - **No compliance certifications or unapproved security standards are assumed or invented** (regulatory/compliance obligations remain open under `OQ-016`).
> - **Technology-neutral:** No authentication product, identity protocol, cryptographic algorithm, secrets manager, storage vendor, database engine, or framework is selected (`ADR-P04`, `ADR-P07`).
> - **Provisional scope:** Backend-only worker (`5 Story Points`) remains a proposed option pending `OQ-028`.

---

## 1. Security Scope, System Boundaries & Trust Boundaries

### 1.1 Scope
This proposal covers security controls for the **proposed Ticket QR Code Generator Worker subsystem**: request intake, job processing, QR payload integrity & signing, key lifecycle references, rendering safety, private artifact storage & access, outcome reporting, audit/telemetry hygiene, and failure-path security.

Human user authentication, session management, floor-staff RBAC, ticket business data, scanning UX, and browser/mobile offline security remain **upstream / client responsibilities** unless `OQ-028` expands ENG-139055 scope.

### 1.2 Trust Boundaries

```mermaid
flowchart LR
    subgraph TB0["Trust Boundary 0: External / Floor Environment (Untrusted)"]
        Users["Floor Staff, Operators\nand Physical Printed QRs"]
    end

    subgraph TB1["Trust Boundary 1: Upstream Ticket System & Conditional UI"]
        UP["Upstream Ticket System\n(Human AuthN/RBAC, Ticket CRUD, Verification)"]
    end

    subgraph TB2["Trust Boundary 2: Worker Subsystem (Proposed ENG-139055)"]
        REQ["QR Request Interface"]
        Q["Job Queue / Worker Store"]
        W["QR Generation Worker"]
        PAY["Payload and Signing Service"]
        REN["QR Rendering Component"]
        OUT["Outcome Reporting"]
    end

    subgraph TB3["Trust Boundary 3: Isolated Platform Security Services"]
        SEC["Managed Secrets and Key Store\n(Outside DB and Logs)"]
        ART["Private Artifact Storage\n(Non-Public, Encrypted)"]
    end

    subgraph TB4["Trust Boundary 4: Lower-Sensitivity Observability"]
        TEL["Monitoring, Logs and Alerts\n(Strictly Redacted)"]
    end

    Users -->|"TB0 to TB1: Untrusted input"| UP
    UP -->|"TB1 to TB2: Authenticated service call"| REQ
    OUT -.->|"TB2 to TB1: Authenticated callback (ADR-P06)"| UP
    REQ --> Q --> W
    W --> PAY -->|"TB2 to TB3: Key read (least privilege)"| SEC
    W --> REN
    W -->|"TB2 to TB3: Private write only"| ART
    UP -->|"TB1 to TB3: Short-lived read / authorized access"| ART
    REQ -.->|"TB2 to TB4: Redacted only"| TEL
    W -.->|"TB2 to TB4: Redacted only"| TEL
    OUT -.->|"TB2 to TB4: Redacted only"| TEL
```

| Boundary | Crossing Data | Security Principle |
|---|---|---|
| **TB0 → TB1** | Human input, printed QR scans, browser sessions | Treat all external input as untrusted; terminate human AuthN/AuthZ and business validation upstream. |
| **TB1 → TB2** | Non-PII QR generation requests, status polls, optional cancel signals | Require authenticated non-human service identity, strict allowlist validation, payload caps, and idempotency checks. |
| **TB2 → TB1** *(if callback)* | Job outcomes (`SUCCEEDED`, `FAILED_DLQ`, `DISCARDED`) | Authenticate worker callback identity, protect against replay/spoofing, enforce conditional acceptance upstream (`ADR-P06`, `OQ-037`). |
| **TB2 → TB3** | Signing key reads, artifact writes | Separate minimal workload permissions; zero static credentials; encrypted transit. |
| **TB1 → TB3** | Authorized artifact reads *(per `OQ-035`)* | Read-only, short-lived or proxy-mediated access; zero anonymous/public URLs. |
| **TB2 → TB4** | Structured logs, metrics, traces, alerts | One-way sanitized flow — **zero** secrets, keys, tokens, raw QR payloads, signed URLs, or PII. |

---

## 2. Service-to-Service Authentication & Authorization

*(All authentication mechanisms and authorization products remain unapproved under `ADR-P07` and `OQ-023`.)*

- **Non-Human Service Identities:** Every service participating across TB1–TB3 must present a distinct, verifiable machine identity — never shared human accounts or static long-lived shared passwords.
- **Default-Deny Authorization:** Every non-health endpoint and dependency operation denies requests unless the caller explicitly holds the exact required capability/scope.
- **Fail-Closed Behaviour:** If the authentication or authorization verification dependency is unavailable, requests must be **rejected safely** (never falling back to anonymous or bypass mode).
- **Credential Rotation:** Service credentials must support automated short-lived renewal or rotation without downtime, and must never appear in source control, plaintext config files, logs, or error bodies.
- **Callback Authentication *(if `ADR-P06` enables push)*:** Worker-to-upstream outcome callbacks must carry verifiable origin authentication and replay protection (exact mechanism pending `ADR-P07`, `OQ-037`).
- **Health Probes:** Liveness/readiness checks expose status only — zero identity, topology, version, or dependency diagnostics.

---

## 3. Least-Privilege Access Matrix

| Principal | Worker Intake / Status / Artifact Metadata | Optional Cancel / Requeue | Job Queue / Worker Store | Managed Secrets / Key Store | Private Artifact Storage | Observability Sink |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| **Upstream Ticket Service** | Submit, poll status, get metadata *(no other caller's jobs)* | Cancel signal *(if `OQ-004`)*; **NO** `/requeue` | **None** | **None** *(unless verifier needs public/verification key via separate read role — `OQ-017`)* | Read-only via short-lived grant or scoped proxy *(per `OQ-035`)* | Write own correlated telemetry |
| **QR Generation Worker** | Internal execution only | **None** | Claim/update leased jobs; append attempts & audit *(no delete/update on audit)* | **Read active signing key only** *(no write/delete/rotate)* | **Write/overwrite** artifacts under designated prefix *(no public ACL changes, no delete)* | Write redacted telemetry |
| **Elevated Operator Recovery Identity** *(conditional `OQ-011`)* | Read DLQ summary | **Requeue `FAILED_DLQ` only** *(mandatory reason)* | Via controlled recovery operation only | **None** | **None** | Read-only operational dashboards |
| **Security / Platform Admin** | Audited break-glass only | Audited break-glass only | Managed maintenance | Key creation, rotation, revocation *(segregated from runtime worker)* | Policy & retention lifecycle governance | Platform administration |
| **Floor Staff / Anonymous Public** | **None** *(routed via Upstream)* | **None** | **None** | **None** | **None** | **None** |

---

## 4. QR Payload Security

- **Opaque Identifiers Only:** QR payloads encode strictly minimal, non-guessable, non-sequential references — never internal database sequences, raw business records, or free-text ticket descriptions (`QR-001`, `SEC-004`).
- **Zero PII Policy:** Names, emails, phone numbers, addresses, notes, or customer/staff identifiers are **strictly prohibited** inside QR payloads so discarded or photographed printed tickets expose no personal data.
- **Versioned Format:** Every payload includes an explicit payload-format version, `qrVersion`, and non-secret key identifier (`kid`) so format upgrades, ticket regenerations, and key rotations remain unambiguous.
- **Integrity Verification:** Every payload must carry a cryptographic integrity proof verifiable using **constant-time comparison** (eliminating timing side channels). Whether the scheme is **symmetric** (internal-only verifier) or **asymmetric** (external or offline verifiers) remains open under **`ADR-P04`**, **`OQ-017`**, and **`OQ-021`**.
- **Rejection of Superseded / Cancelled Codes:** Verifiers must check not only payload integrity, but also authoritative ticket status and matching `qrVersion` so old printed copies of regenerated or cancelled tickets are rejected (`OQ-004`).
- **No Raw Payload Exposure:** Raw signed QR payload strings are never logged, stored in worker audit/metadata tables, or echoed inside API status/metadata JSON.

---

## 5. Signing-Key Protection, Rotation, Revocation & `kid` Handling

*(No actual secrets, sample keys, or cryptographic algorithms are documented or selected.)*

1. **External Isolated Custody:** All signing key material resides exclusively in the **Managed Secrets / Key Store** (`ADR-P07`) — strictly forbidden inside the worker database, source repository, build artifacts, container images, environment dumps, or logs.
2. **Non-Secret Key Identifier (`kid`):** Only the public identifier (`kid`), status (`ACTIVE`, `VERIFY_ONLY`, `REVOKED`, `RETIRED`), external secret pointer alias, and rotation timestamps are referenced by `qr_asset_metadata.signing_key_id` (and optional read-only mirror `signing_key_metadata_refs`).
3. **Single Active Signing Key:** At any point during normal operation, new QR generations sign with the promoted `ACTIVE` key. If the active key is missing, unreadable, or revoked, generation **fails closed** (never falls back to an unverified default or unsigned output).
4. **Zero-Downtime Planned Rotation (`kid` Overlap):**
   - Generate and register a new key with a fresh `kid` inside the Managed Secrets / Key Store.
   - Promote the new `kid` to `ACTIVE` for all new generations; transition the previous `kid` to `VERIFY_ONLY`.
   - Retain `VERIFY_ONLY` keys throughout an approved overlap window spanning the maximum lifetime of live tickets (`OQ-014`, `OQ-042`).
   - Move expired overlap keys to `RETIRED` once no live ticket references them (historical metadata rows keep the retired `kid` string for auditability).
5. **Emergency Revocation:**
   - Upon suspected compromise, immediately transition the affected `kid` to `REVOKED`, promote a clean `ACTIVE` key, alert security/operations, and use index `idx_assets_signing_key` on `qr_asset_metadata` to identify impacted `ACTIVE` assets for controlled invalidation/regeneration (if in scope).
   - Never silently overwrite historical `qr_asset_metadata` rows.

---

## 6. Input Validation, Sanitization & Injection/XSS Considerations

*Responsibilities are strictly separated across upstream UI/API and the backend worker (`OQ-028`).*

| Control Area | Worker Subsystem Responsibility | Upstream System / Conditional UI Responsibility |
|---|---|---|
| **Structural & Allowlist Validation** | Enforce strict field presence, types, length caps, numeric ranges (`qrVersion >= 1`), character allowlists, enum allowlists (`requestedFormat`), and **reject unexpected extra properties** on intake requests and job records (`SEC-003`). | Validate all human-entered form fields, search queries, notes, and external references before persisting or calling worker. |
| **Injection Prevention** | Use safe parameterized access for all data operations (zero dynamic query construction from untrusted input); sanitize `reason`, `error_category`, and diagnostic strings against control chars and injection payloads. | Same safe parameterized discipline for ticket CRUD, search filters, and reporting. |
| **XSS Prevention** | Never echo untrusted input verbatim into error messages, logs, or audit metadata; ensure generated **vector QR artifacts (if chosen in `OQ-018`) contain pure geometric primitives only** — zero embedded scripts, event handlers, external references, or untrusted text metadata (`SEC-007`). | Safely encode/escape all rendered text; prohibit raw HTML injection; apply browser script-execution restrictions (if UI is in scope); render QR images isolated from active document scripting context. |
| **Content-Type & Payload Size Caps** | Enforce expected JSON media type (`415` otherwise) and strict body-size limits (`OQ-038`) to prevent parser/memory exhaustion. | Enforce upload/form size limits and client-side error presentation without losing valid draft fields. |
| **Canonical Error Messages** | Return safe, bounded error strings and stable `errorCode` values — never reflect attacker-controlled strings back inside HTML or unescaped responses. | Present plain-language, accessible recovery messages (never raw backend stack traces). |

---

## 7. Data Protection

- **Encryption in Transit:** Require modern encrypted transport across every network hop — external ↔ upstream, upstream ↔ worker, worker ↔ queue/store/secrets/artifact storage, callback links, and telemetry export (`SEC-006`). Disable plaintext endpoints. *(Specific protocol versions/ciphers governed by corporate policy under `ADR-P07` / `OQ-016`.)*
- **Encryption at Rest:** Encrypt worker persistence stores, backups, immutable audit archives, and private artifact storage at rest using platform-managed encryption (`ADR-P02`, `ADR-P03`, `ADR-P07`).
- **Strict Data Minimization:** Never store customer/staff PII, raw QR payloads, bearer tokens, signed URLs, secrets, or binary image blobs inside worker relational records (`DATABASE_SCHEMA_PROPOSAL.md` Section 7.1).
- **Access Control Segregation:** Separate runtime service accounts from operator/admin/migration identities; enforce append-only (no update/delete) access on `generation_audit_events` for all runtime principals.
- **Retention & Secure Deletion (`OQ-009`, `OQ-016`):**
  - Keep active artifacts and metadata strictly while backing tickets remain valid.
  - Purge superseded/orphaned binary objects only via approved retention workflows (`QR-006`, `OQ-041`), retaining `PURGED` metadata + `purged_at` for audit traceability.
  - Archive/dispose of terminal jobs, attempts, and expired idempotency records without breaking active replay protection (`OQ-034`) or legal holds.
  - Regulatory/compliance mandates (data residency, privacy erasure requests, certification scope) remain **open under `OQ-016`** — none are invented here.

---

## 8. Artifact Access Security

- **Private Storage by Default:** Block all anonymous/public read and list operations on artifact storage (`QR-007`). Prevent bucket/container listing and guessable sequential URLs.
- **Short-Lived Authorized Access (`OQ-035`):**
  - *Option 1 (Short-lived scoped grant):* Worker issues a read-only, single-artifact-scoped, time-bounded access reference — never a permanent public link — only when `asset_status = ACTIVE`.
  - *Option 2 (Authenticated upstream proxy):* Upstream fetches bytes using its own scoped read-only identity and streams them securely to authorized callers.
  - *Option 3 (Direct private storage read):* Metadata endpoint returns `storageArtifactKey` + `contentChecksum` only; upstream reads privately with its own least-privilege identity.
- **State Gate Before Access:** Never expose or grant access to artifacts whose status is `ORPHANED_DISCARDED`, `SUPERSEDED`, or `PURGED` (or whose backing job failed/cancelled).
- **Client Handling & Caching *(if delivered to browsers)*:** Use restrictive private caching and content-type safety headers so shared floor devices do not retain printable artifacts past session timeout (`SEC-008`, `OQ-022`).
- **Log Redaction:** Never persist or log any issued retrieval grant/URL query component (`MON-002`).

---

## 9. Replay, Tampering, Duplicate Requests, Idempotency & Abuse Protection

| Threat Vector | Proposed Protection | Reference |
|---|---|---|
| **Intake Request Replay** | Require `Idempotency-Key` + `request_payload_digest`; identical replay returns existing job without duplicate creation; altered payload rejects with `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`). Retention tied to `OQ-034`. | `IDM-001`, `IDM-002`, `API_CONTRACT_PROPOSAL.md` |
| **Callback Replay / Spoofing** *(if `ADR-P06` push)* | Carry unique `eventId`, timestamp freshness window, and authenticated origin proof (`OQ-037`); upstream treats duplicate `eventId` as idempotent no-op. | `ADR-P06`, `ADR-P07` |
| **In-Flight Tampering** | Encrypted transit on all hops + cryptographic integrity verification of QR payloads + stored `content_checksum` on artifacts for drift/corruption detection. | `SEC-004`, `SEC-006` |
| **Duplicate Concurrent Jobs / Zombie Workers** | Conditional uniqueness on active `(ticket, qrVersion)`, exclusive expiring leases, and monotonic `fencing_token` blocking stale commits. | `IDM-003`, `RELIABILITY_ERROR_HANDLING_PROPOSAL.md` |
| **Superseded QR Reuse** | Embed `qrVersion` and verify against upstream authoritative state so regenerated/voided QRs fail validation even with intact signatures. | `QR-004`, `TL-002` |
| **Abuse / Burst / DoS / Retry Storms** | Enforce per-caller rate limits (`429` + `Retry-After`), strict payload size caps (`OQ-038`), bounded retries with jitter, and dead-letter isolation so poison pills never starve healthy jobs. | `SEC-009`, `RISK-014` |
| **Business-Level Duplicates** | Owned upstream using approved domain uniqueness rules (`OQ-019`) — distinct from worker transport idempotency. | `DP-002` |

---

## 10. Logging, Audit Trails, Correlation IDs, Redaction & Incident Investigation

- **End-to-End Correlation (`MON-001`):** Propagate `correlation_id` through every request, job, execution attempt, audit event, log line, alert, and error response to reconstruct any incident timeline instantly.
- **Immutable Audit Trail:** `generation_audit_events` is strictly append-only (no update/delete grants for runtime principals), recording `JOB_CREATED`, `IDEMPOTENT_REPLAY`, `IDEMPOTENCY_CONFLICT`, `DEAD_LETTERED`, `MANUAL_REQUEUE` (mandatory `actor_ref` + `reason`), `CANCEL_SIGNALLED`, and `COMPLETED_DISCARDED`.
- **Mandatory Redaction Allowlist (`MON-002`):** Log only safe structured fields (`timestamp`, `level`, `component`, `event`, `correlationId`, `jobId`, opaque `upstreamTicketId`, `qrVersion`, `attemptNumber`, `fencingToken`, `errorCategory`, `durationMs`, `outcome`). Strictly block secrets, keys, credentials, `Authorization` headers, cookies, raw QR payloads, retrieval grant URLs, and PII.
- **Security Signal Alerts *(thresholds pending `OQ-025` / `OQ-040` / `OQ-043`)*:**
  - Repeated `401`/`403` authentication or authorization failures.
  - Spike in `IDEMPOTENCY_KEY_CONFLICT` or malformed/injection validation rejections.
  - Repeated `INVALID_SIGNATURE` / tampered QR verification alerts (reported upstream).
  - Unexpected active-key unavailability or sudden `FAILED_DLQ` spike.
  - Recurring `REJECTED_STALE_FENCE` anomalies.
- **Incident Investigation Workflow:** Triage by `correlation_id` across redacted logs → `generation_audit_events` → `worker_execution_attempts` → upstream ticket state, without exposing sensitive secrets to investigators outside authorized roles.
- **Placeholder (`MON-006` / `OQ-031`):** Exact simulated analytics message remains unspecified and uninvented; ensure once provided that it complies with all redaction rules above.

---

## 11. Concise Threat Model

| ID | Asset | Threat | Potential Impact | Proposed Mitigation |
|---|---|---|---|---|
| **TM-01** | **Signing Keys** | Key theft, leakage into repo/logs, or unauthorized read | Forgery of arbitrary valid tickets; systemic trust collapse | Isolated Managed Secrets / Key Store, workload least privilege, zero keys in DB/logs/code, `kid` rotation & revocation (`SEC-005`). |
| **TM-02** | **QR Payload / Ticket Integrity** | Forged, altered, or replayed QR codes (including superseded versions) | Fraudulent floor entry/processing; duplicate fulfillment | Opaque versioned signed payload, constant-time check, `qrVersion` + upstream state verification (`QR-001`, `QR-004`). |
| **TM-03** | **Private QR Artifacts** | Public bucket/storage exposure, URL guessing, or leaked permanent links | Unauthorized harvesting/printing of valid active tickets | Private encrypted storage, deterministic non-PII keys, short-lived scoped access or proxy, zero logs of grant URLs (`QR-007`, `OQ-035`). |
| **TM-04** | **Worker Intake / Callback Boundary** | Spoofed upstream requests, unauthorized `/requeue`, or replayed callbacks | Unauthorized QR generation, spoofed `SUCCEEDED` status, disruption | Default-deny service AuthN/AuthZ, callback origin proof + `eventId` dedup, elevated ops role for requeue (`ADR-P06`, `ADR-P07`). |
| **TM-05** | **Rendering & Upstream UI** | Malicious strings causing script injection / XSS via vector SVG or DOM | Session hijack or malicious execution on floor staff devices | Strict input allowlists, pure-geometry vector artifacts (no scripts/refs), output escaping, isolated image rendering (`SEC-003`, `SEC-007`). |
| **TM-06** | **Job Queue / Worker Capacity** | Flood/burst traffic, oversized payloads, or poison-pill jobs | Service denial stalling floor ticket issuance (`BR-003`) | Rate limits (`429`), payload caps, bounded retries + backoff/jitter, DLQ isolation (`SEC-009`, `OQ-038`). |
| **TM-07** | **Worker Data & Audit Logs** | Accidental PII or secret leakage into logs, errors, or DB tables | Privacy breach, credential compromise, audit exposure | Zero-PII job contract, allowlist redaction, sanitized errors, append-only audit permissions (`MON-002`, `TD-005`). |
| **TM-08** | **Cancelled / Voided Ticket State** | Late worker completion flipping cancelled ticket back to active | Invalid/voided ticket honored on the floor | Irreversible cancel anchor, conditional upstream acceptance, `DISCARDED` / `ORPHANED_DISCARDED` audit (`TL-002`). |
| **TM-09** | **Stale Worker / Concurrent Claims** | Zombie worker overwriting newer state or duplicating artifacts | Corrupted metadata or inconsistent ticket-to-QR mapping | Exclusive expiring leases, monotonic `fencing_token`, deterministic artifact keys, composite FK (`IDM-003`). |
| **TM-10** | **Shared Floor Tablets** *(Upstream/UI — `OQ-022`)* | Surviving session or cached artifact viewed/submitted by next shift user | Cross-user exposure and misattributed ticket actions | Upstream/UI scope: idle timeout, logout cache purge, user-bound draft checks (`SEC-008`). |

---

## 12. Security Failure Scenarios & Recommended Responses

| Scenario | Immediate Safe Response | Follow-Up Action |
|---|---|---|
| **Suspected Signing Key Compromise** | Fail new generations or immediately promote clean key `ACTIVE` and mark compromised `kid` as `REVOKED`; alert security immediately. | Query `idx_assets_signing_key` for impacted active assets; coordinate upstream invalidation/regeneration & incident review (`OQ-042`, `OQ-043`). |
| **Secrets / Key Store Unavailable** | **Fail closed** — never fall back to cached default/static keys or unsigned QRs; treat as transient retry up to cap, then `FAILED_DLQ` + alert. | Restore store health; requeue affected `FAILED_DLQ` jobs after verification. |
| **Repeated `401` / `403` Failures** | Reject with uniform error body (no internal details); alert on abnormal rate. | Check credential rotation health vs. unauthorized probe; rotate affected identity if compromised. |
| **Suspected Accidental Public Storage Exposure** | Disable public access immediately at storage policy level; revoke outstanding short-lived grants if supported. | Audit access logs, assess impacted `ACTIVE` assets, rotate affected tickets/keys if warranted (`OQ-043`). |
| **Poison / Malicious Payload Detected** | Reject at intake (`400`/`422`) with zero persistence; if discovered in worker, fail permanently to `FAILED_DLQ` without retry loop; never reflect raw input. | Review caller validation, tighten allowlist rules if bypassed, preserve redacted forensic audit entry. |
| **Secret or PII Accidentally Logged** | Restrict access to affected log slice, purge/redact per incident procedure, rotate any exposed secret/key immediately. | Patch redaction allowlist & add automated negative verification test before re-deploy. |
| **Audit Write Failure During Mutation** | Do **not** silently succeed without required governance trail for privileged actions (e.g., `MANUAL_REQUEUE`, `COMPLETED_DISCARDED`); fail/retry atomically where supported. | Restore audit persistence; verify zero gaps via correlation IDs. |

---

## 13. Open Questions, Provisional Assumptions & Approval Checklist

### 13.1 Preserved Open Questions & ADRs

| ID | Topic | Security Impact |
|---|---|---|
| **OQ-017** | **Internal vs. External QR Verification** | Governs symmetric vs. asymmetric signing scheme (`ADR-P04`) and whether external parties receive verification key access. |
| **OQ-021** | **Offline QR Verification** | If disconnected scanning is required, asymmetric signing and offline revocation trade-offs become mandatory. |
| **OQ-028** | **System Boundary (Option A vs. B)** | Determines whether human AuthN/RBAC, browser XSS/CSP, and shared-tablet hygiene live here or upstream. |
| **OQ-034** | **Idempotency Derivation & Retention** | Controls replay-protection window and key archival security boundary. |
| **OQ-035** | **Artifact Access Pattern** | Chooses short-lived grant vs. authenticated proxy vs. direct private storage read. |
| **OQ-037** | **Callback Auth, Config & Dedup** | Defines worker-to-upstream callback signing, replay protection, and target trust rules. |
| **OQ-038** | **Rate Limits & Payload Size Caps** | Defines anti-abuse / DoS throttling thresholds and request body limits. |
| **ADR-P07** | **Service Identity & Secrets Store** | Selects concrete machine-to-machine AuthN mechanism, KMS/secrets manager, and rotation tooling. |
| **ADR-P02 / P03 / P04 / P05 / P06 / P08 / P10** | Platform, storage, signing, format, transport, telemetry & error-envelope choices | Determine concrete technical enforcement of encryption, signing, artifact safety, redaction, and error uniformity. |
| **OQ-004 / OQ-009 / OQ-011 / OQ-013 / OQ-014 / OQ-016 / OQ-018 / OQ-022 / OQ-023 / OQ-031 / OQ-033 / OQ-039–041** | Lifecycle, retention, 5 SP scope, roles, TTL, compliance, formats, shared devices, IdP, analytics spec, multi-source, numeric bounds, alert ownership, reconciliation | Cross-cutting security and privacy dependencies preserved without assuming answers. |

### 13.2 New Security-Specific Open Questions

| ID | Question | Why It Matters |
|---|---|---|
| **OQ-042** *(new)* | What are the approved **key rotation cadence**, **verification overlap window**, and **emergency revocation SLA**? | Must align with max ticket lifetime (`OQ-014`) so rotation never breaks valid tickets while limiting compromise exposure. |
| **OQ-043** *(new)* | Who owns **security incident response / breach notification** and is **cryptographic tamper-evidence** (beyond append-only permissions) required for `generation_audit_events`? | Determines incident runbook ownership and whether immutable cold-archive or hash-chaining controls are needed (`OQ-016`). |

### 13.3 Provisional Assumptions *(Not Yet Approved)*
1. **Option A Baseline:** Worker is a headless backend service accessed solely by trusted authenticated services — no direct floor-user or anonymous access.
2. **Zero-PII Job Contract:** Intake and worker tables hold only opaque identifiers, versions, and sanitized metadata.
3. **Managed Secrets Store Available:** An enterprise secrets/key management capability exists on the target platform (`ADR-P07`).
4. **No Compliance Certification Assumed:** No specific standard/certification is claimed approved until Security/Compliance answers `OQ-016`.
5. **5 Story Point Alignment:** Security controls described here cover the worker boundary only; upstream UI/AuthN/offline/shared-tablet security belongs in separate tickets unless `OQ-028` changes.

### 13.4 Stakeholder Approval Checklist
- [ ] **Security / Compliance Lead:** Confirm regulatory/compliance requirements (`OQ-016`), data residency, retention/deletion policy (`OQ-009`), and audit tamper-evidence (`OQ-043`).
- [ ] **Security / Platform Lead:** Approve **trust boundaries** (Section 1.2), **least-privilege matrix** (Section 3), **`ADR-P07`** (identity & secrets store), and **key rotation/revocation policy** (`OQ-042`).
- [ ] **Product Owner (`Amit Sharma`) / Architect:** Resolve **`OQ-017`**, **`OQ-021`**, **`OQ-028`**, **`OQ-034`**, **`OQ-035`**, **`OQ-037`**, and **`OQ-038`**.
- [ ] **Operations / On-Call Lead:** Confirm security alert routing, incident response owner (`OQ-040`, `OQ-043`), and log redaction sign-off (Section 10).
- [ ] **Verification Gate:** Confirm zero secrets, raw payloads, or unapproved technologies exist before advancing to ADR approval or implementation.

---

*End of Provisional Security Architecture Proposal. Stopped as requested — awaiting stakeholder review and approval.*
