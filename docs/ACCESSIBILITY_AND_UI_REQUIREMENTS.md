# ENG-139055 — Accessibility & UI Requirements (Provisional)

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL — Awaiting Stakeholder Review & Approval** |
| **Inputs** | [ARCHITECTURE.md](./ARCHITECTURE.md), [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) (v0.3), [API_CONTRACTS.md](./API_CONTRACTS.md) (v0.3), [SECURITY_AND_RELIABILITY.md](./SECURITY_AND_RELIABILITY.md) (v0.3) |
| **Version** | 0.3 (Framework-Neutral UI & Accessibility Specification) |

> **Governance & Scope Notice**
> - **Documentation only:** No frontend components, stylesheets, or test files are included; frontend framework choice remains open under **`ADR-P11`**.
> - **v1 Scope Alignment:** Preserves all stated UI/accessibility requirements for the v1 user-facing workflow (**submitting a QR generation request** via `POST /v1/qr-jobs` and **viewing job list, status, and `SVG` result** via `GET /v1/qr-jobs`, `GET /v1/qr-jobs/{jobId}`, and `GET /v1/qr-jobs/{jobId}/artifact`).
> - **Deferred From v1:** Ticket CRUD, human-readable fallback labels, QR scanning/verification, cancellation/voiding, `qrVersion > 1` regeneration, offline IndexedDB outbox, and DLQ console are excluded from v1 acceptance criteria.
> - **No arbitrary hex colors:** Approved monochromatic token values remain open under **`OQ-032`**.

---

## 1. Accessibility Baseline & Lighthouse Target

- **Baseline Standard:** **WCAG 2.1 Level AA** *(proposed requirement pending `OQ-024`; no formal certification claimed)*.
- **Automated Target:** **Lighthouse Accessibility Score = 100** across every delivered UI state (empty list, loading, populated list, invalid submission, job detail/`SVG` result, purged-artifact state, error state).
- **Mandatory Manual Verification Caveat:** Lighthouse 100 is an automated floor only—manual keyboard-only walkthroughs, screen-reader passes, contrast checks against final tokens, 200% zoom/320px reflow checks, and print checks are required before release.

---

## 2. Core UI Behavior & Accessibility Requirements (v1)

| ID | Area | Requirement |
|---|---|---|
| **A11Y-001** | **Lighthouse 100** | Achieve score **100** on empty, loading, populated, error, purged-artifact, and `SVG` result views. |
| **A11Y-002** | **Semantic Structure & List Pagination** | Native landmarks (`header`, `nav`, `main`, skip link), unique page `<title>`, `lang` attribute, sequential headings (`h1` → `h2` → `h3`), and semantic `<table>` with `<th>` scopes for `GET /v1/qr-jobs` (newest-first opaque cursor pagination with `limit`, `cursor`, and optional `status`, `upstreamSourceSystem`, `upstreamTicketId` filters; keyboard-accessible pagination controls). |
| **A11Y-003** | **Generate Form Labels & Controls** | Visible, programmatically associated `<label>` for `upstreamSourceSystem` and `upstreamTicketId` (placeholders never replace labels; `qrVersion` defaults to `1` in v1); submits `POST /v1/qr-jobs` with a caller-generated `Idempotency-Key` (handling `202 Accepted` new jobs and `200 OK` idempotent replays); native `<button>`/`<a>` controls; unique accessible names on repeated row actions (e.g., *"View QR for ticket [upstreamTicketId]"*). |
| **A11Y-004** | **Keyboard & Focus** | 100% keyboard operable (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`); logical tab order; no keyboard traps; modal focus restore on close; always-visible focus ring (`>= 3:1` contrast); minimum **`44 × 44 px`** touch targets. |
| **A11Y-005** | **Dynamic Announcements** | `aria-live="polite"` for loading, async `PENDING → SUCCEEDED` transitions, and empty-state updates (throttled so polling ticks do not spam); `aria-live="assertive"` for blocking submission/network errors. |
| **A11Y-006** | **Friendly Empty State** | When `GET /v1/qr-jobs` returns `items: []`, display a clear heading, plain-language explanation (whether no jobs exist yet or filters matched zero jobs), and primary action to submit a new request or clear filters. |
| **A11Y-007** | **Invalid-Field & Conflict Feedback** | Map `400`/`422` (`details[]`) and `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`, `ACTIVE_JOB_ALREADY_EXISTS`, `ASSET_ALREADY_EXISTS`) to plain-language inline/summary messages with `correlationId`; link inline errors via `aria-describedby` and `aria-invalid="true"`, use non-color indicators (icon + text + border), display a top-of-form error summary with jump links, move focus to the summary on failed submit, and **preserve valid inputs**. |
| **A11Y-008** | **Loading & Slow Connectivity** | Visible busy indicator + text (*"Generating QR code…"*), `prefers-reduced-motion` support, duplicate-click prevention while preserving focus, "Still waiting…" reassurance after threshold (`OQ-039`), and Retry button preserving form data and `Idempotency-Key`. |
| **A11Y-009** | **Monochromatic Design, Grid & v1 Status Badges** | Approved semantic neutral tokens only (`OQ-032`, zero arbitrary hex); **`16px` / `32px` spacing grid** (`--space-1: 16px`, `--space-2: 32px`); `>= 4.5:1` text contrast and `>= 3:1` UI/border/focus contrast; non-color status badges (**text + icon + border/fill style**) scoped to the v1 statuses (`PENDING`, `IN_PROGRESS`, `RETRY_WAIT`, `SUCCEEDED`, `FAILED_DLQ`) plus `SUCCEEDED` with `PURGED` asset (`artifactAvailable: false`); functional at **200% zoom** and **320px** width. |
| **A11Y-010** | **QR `SVG`, Purged State & Print Safety** | Fetch `GET /v1/qr-jobs/{jobId}/artifact` and render `<img src="...">` (using `retrievalAccess.accessUrl`, isolated from DOM scripting) **only** when `status === 'SUCCEEDED'` and `artifactAvailable === true`. Use meaningful non-secret `alt` text (e.g., *"QR code for ticket [upstreamTicketId], version 1, ready"*)—never expose `storageArtifactKey`, raw signed payloads, or retrieval grant URLs in `alt` text or logs. Render pure dark-on-light modules with **4-module quiet zone** and clean print layout. When `status === 'SUCCEEDED'` and `artifactAvailable === false` (asset `PURGED`), display an accessible plain-text notice (*"QR artifact has been purged and is no longer available to view or print"*) and keep Print disabled. |

---

## 3. UI-Only Analytics Simulation (`MON-006`)

- After the user completes the primary generate action, the UI logs **exactly**:
  `[Analytics] User interacted with Ticket QR Code Generator Worker`
  to the browser console.
- This is strictly a **UI-only console simulation**—it must **not** be stored in the database or sent to any backend API.

---

## 4. Open UI & Accessibility Questions

- **`ADR-P11`:** Frontend framework and automated Lighthouse/DOM audit tooling.
- **`OQ-024`:** Formal accessibility standard confirmation and localization/RTL needs.
- **`OQ-032`:** Approved monochromatic corporate design token values, font family, and icon set.
- **`OQ-035` / `ADR-P07`:** Short-lived retrieval grant TTL and how the UI handles grant expiry/refresh on open detail views.
- **`OQ-039`:** Slow-network "Still waiting…" threshold and UI polling interval.
- **`OQ-006` / `OQ-045`:** Target floor tablets, browsers, printers, and required screen-reader/browser test matrix.
