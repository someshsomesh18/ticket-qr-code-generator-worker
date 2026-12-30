# ENG-139055 — Provisional Accessibility Requirements Proposal

| Field | Value |
|---|---|
| **Ticket** | ENG-139055 — Ticket QR Code Generator Worker |
| **Epic** | Core Infrastructure Overhaul |
| **Priority** | P1 |
| **Story Points** | 5 *(unchanged — see scope/reconciliation note below)* |
| **Assignee** | Me |
| **Reporter** | Amit Sharma |
| **Status** | **PROVISIONAL PROPOSAL — Awaiting Stakeholder Review & Approval** |
| **Scope Clarification** | **UI-Inclusive Scope:** ENG-139055 includes a **user interface** as well as the QR generation worker |
| **Inputs** | Consolidated TRS, [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md), [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md), [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md), [API_CONTRACT_PROPOSAL.md](./API_CONTRACT_PROPOSAL.md), [RELIABILITY_ERROR_HANDLING_PROPOSAL.md](./RELIABILITY_ERROR_HANDLING_PROPOSAL.md), [SECURITY_ARCHITECTURE_PROPOSAL.md](./SECURITY_ARCHITECTURE_PROPOSAL.md) |
| **Version** | 0.1 (Framework-Neutral Accessibility Specification) |

> **Governance & Restrictions Notice**
> - **Documentation only:** No frontend components, application code, automated test files, stylesheets, or implementation artifacts are included.
> - **No existing documents were modified.** All seven prior documents remain untouched.
> - **No frontend framework or approved UI technology is selected** (`ADR-P11` remains open).
> - **No compliance certification is claimed.** Accessibility standards referenced here are **proposed design/verification requirements**, not formal certification statements.
> - **No arbitrary hex colors invented:** Approved monochromatic token values remain pending (`OQ-032`).
> - **Jira metadata preserved:** `ENG-139055`, Priority `P1`, **`5 Story Points`** (estimate unchanged; delivery risk flagged in Section 1.3).

---

## 1. Accessibility Objectives, Scope Clarification & Document Reconciliation

### 1.1 Objectives & Proposed Standards
This proposal defines provisional accessibility requirements so floor staff, supervisors, and administrators — including keyboard-only users, screen-reader users, low-vision users, color-vision-deficient users, and gloved tablet operators — can safely and efficiently interact with the ENG-139055 user interface and QR outputs.

- **Proposed Baseline Standard:** **WCAG 2.1 Level AA** *(proposed requirement pending formal stakeholder confirmation under `OQ-024`; no legal or third-party certification is claimed)*.
- **Explicit Project Target:** **Lighthouse Accessibility Score = 100** on every delivered UI view/state (see Section 11 for mandatory manual-testing caveat).
- **Design Alignment:** Compatible with confirmed **monochromatic corporate design**, **`16px` / `32px` spacing grid**, and **no arbitrary or unapproved hex colors** (`DES-001`–`DES-003`).

### 1.2 Scope Clarification: UI-Inclusive Delivery
**Updated Scope Direction:** ENG-139055 includes **both** a user interface **and** the asynchronous QR generation worker. Prior proposals modeled Option A (backend-only worker) as a proposed option while `OQ-028` was open. This document **preserves the UI-inclusive scope** without rewriting any prior file.

### 1.3 Existing Documents Requiring Later Reconciliation
Because all prior proposals remain unmodified, the following documents must be reconciled in a subsequent approved revision pass:

| Existing Document | Gap / Assumption to Reconcile |
|---|---|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | Untracked draft still self-labeled *"Approved"* with unapproved technology selections and 5 missing companion doc links (`RISK-016`). Must reconcile status, tokens, and actual scope. |
| [ARCHITECTURE_PROPOSAL.md](./ARCHITECTURE_PROPOSAL.md) | Treats **Option A (backend-only worker)** as proposed baseline and places UI outside the worker boundary. Needs updated UI layer boundary, user-to-API flow, browser state/accessibility flow, and `ADR-P11` scoping. |
| [DATABASE_ERD_PROPOSAL.md](./DATABASE_ERD_PROPOSAL.md) | Excludes ticket/user/role/UI-supporting entities on the assumption upstream owns them. Needs confirmation of whether the UI talks to a separate upstream ticket service or whether ticket business entities join this schema. |
| [DATABASE_SCHEMA_PROPOSAL.md](./DATABASE_SCHEMA_PROPOSAL.md) | Same boundary gap as ERD — confirm whether human-readable fallback ticket reference, display fields, and user-facing audit/status queries stay upstream or enter ENG-139055. |
| [API_CONTRACT_PROPOSAL.md](./API_CONTRACT_PROPOSAL.md) | Defines service-to-service worker endpoints only (excludes user-facing ticket intake, list/search/detail, QR preview, and browser AuthN). Needs reconciliation with BFF/user-facing API boundary. |
| [RELIABILITY_ERROR_HANDLING_PROPOSAL.md](./RELIABILITY_ERROR_HANDLING_PROPOSAL.md) | Places browser empty/loading/error/offline UX outside the worker boundary. Needs alignment with UI-inclusive error recovery, slow-network indicators, and user-facing retry guidance. |
| [SECURITY_ARCHITECTURE_PROPOSAL.md](./SECURITY_ARCHITECTURE_PROPOSAL.md) | Excludes human AuthN/RBAC, browser XSS/CSP enforcement, and shared-device session hygiene from worker scope. Needs explicit UI-layer security controls (`SEC-001`, `SEC-002`, `SEC-007`, `SEC-008`). |

*Note on Estimate:* Jira estimate remains **`5 Story Points`** as instructed; however, delivering **both** a resilient backend worker **and** a UI meeting **100% Lighthouse Accessibility**, WCAG 2.1 AA manual testing, monochromatic design system, and security controls carries a **high delivery risk** (`RISK-001`) requiring stakeholder confirmation of MVP UI scope (`OQ-011`, `OQ-044`).

---

## 2. Semantic Structure, Headings, Labels & Accessible Form Controls

- **Native Semantic Landmarks:** Structure every view using clear document landmarks (banner/header, navigation, main content, footer/complementary regions where relevant) with a single clear `main` region and skip-navigation link to bypass repeated chrome.
- **Logical Heading Hierarchy:** Exactly one top-level page heading describing the current view; nested headings advance strictly without skipping levels (`h1` → `h2` → `h3`). Headings reflect structure, never visual sizing alone.
- **Explicit Programmatic Form Labels:** Every input, select, checkbox, radio, and textarea must have a permanently visible, programmatically associated label (never relying on placeholder text alone as a label).
- **Grouping & Helper Association:** Related controls (e.g., ticket category options, rendering preferences, date ranges) use grouped semantics with a descriptive legend/label. Helper text, format hints, and character limits are linked programmatically to their control.
- **Structured Data Tables:** Ticket lists and job-status views use semantic table structure with header cells, row/column scopes, and clear captions/summaries (not layout-only grids masquerading as tables).
- **Native Control Preference:** Prefer native interactive elements (buttons for actions, links for navigation, native inputs for entry) to inherit built-in keyboard, focus, and screen-reader behavior automatically.
- **Meaningful Document Metadata:** Define valid page language attribute (`lang`) and unique, descriptive page titles reflecting the current view and key state (e.g., Ticket Creation, Ticket Status, Ticket Detail).

---

## 3. ARIA Labels & Accessible Names

- **First Rule of ARIA:** Use native HTML semantics first; add ARIA attributes **only** where native semantics cannot express the role, state, or accessible name.
- **Icon-Only & Repeated Action Controls:** Icon buttons (e.g., copy reference, refresh status, print, clear filter, dismiss alert) must have descriptive accessible names distinguishing both the action and target item (e.g., *"Refresh status for ticket [ref]"* rather than repeated generic *"Refresh"*).
- **Unique Landmark & Region Labels:** When multiple navigation, search, or status regions exist on one page, assign concise accessible labels so screen-reader landmark lists remain unambiguous.
- **State Exposure:** Dynamically expose toggle, expanded/collapsed, busy, invalid, disabled, and current-page/tab states programmatically — never solely via visual styling.
- **Decorative Visuals:** Purely decorative icons/dividers are hidden from assistive technologies so screen readers skip noise.
- **No Invalid or Redundant ARIA:** Avoid conflicting roles, orphaned `aria-labelledby`/`aria-describedby` references, or overriding native heading/button semantics.

---

## 4. Full Keyboard Navigation, Focus Indicators & Focus Order

- **100% Keyboard Operability:** Every workflow (ticket intake, lookup/search, filtering, pagination, status refresh, viewing QR details, printing, error recovery, opening/closing dialogs) must operate solely with keyboard (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, and standard arrow keys inside composite controls).
- **No Keyboard Traps:** Focus can always enter and exit every widget, menu, modal, or drawer cleanly. Modal dialogs trap focus *appropriately* while open, close on `Escape`, and **restore focus to the invoking trigger** upon closing.
- **Logical Reading & Focus Order:** Tab order follows visual top-to-bottom, left-to-right reading flow matching document source order (avoid arbitrary positive tab-index overrides).
- **Always-Visible Focus Indicators:** Every focusable control exhibits a distinct, high-contrast focus ring meeting non-text contrast requirements (≥ 3:1 against surrounding monochromatic surface) and remains unobscured by sticky headers/footers.
- **Scanner & Floor-Device Compatibility:** Confirm keyboard-wedge barcode/QR scanner inputs (if in scope under `OQ-006`) do not trigger unintended form submits or steal focus mid-task.
- **Generous Pointer / Touch Targets:** Maintain minimum **44 × 44 px** interactive target areas for gloved or mobile/tablet floor staff (`ACC-003`).

---

## 5. Screen-Reader Announcements for Dynamic States

| UI State / Event | Announcement Strategy | Expected Spoken Behaviour |
|---|---|---|
| **Initial Loading / Fetching** | Non-disruptive polite live region + busy state | Announces that ticket data or status is loading; announces completion count or ready state once loaded (avoid spamming per-tick updates). |
| **Async QR Generation Pending → Ready** | Polite live region | Announces submission accepted (ticket queued for QR generation) and later announces when QR code becomes ready to view/print. |
| **Submission / Action Success** | Polite live region *(or focus shift to confirmation summary)* | Confirms outcome clearly including human-readable reference (never raw internal secrets/tokens) and next available step. |
| **Recoverable / Blocking Failure** | Assertive live region *(for critical immediate errors)* or focus-moved error alert | States clearly what failed, that no data was lost, and how to retry/fix — including safe **correlation ID** for support. |
| **Empty State (No Tickets / Zero Search Matches)** | Semantic heading/text + polite announcement after search/filter updates | Explains explicitly whether no tickets exist yet or zero results matched current filters, plus available next action. |
| **Slow Network / Offline Warning** | Polite status announcement (assertive if blocking a user action) | Notifies user of delayed response or lost connectivity and explains which actions are paused/disabled (e.g., print unready QR). |
| **Repeated Polling Refreshes** | **Throttled / state-change-only** announcement | Only announce when status *changes* (e.g., `PENDING` → `SUCCEEDED` or `FAILED`), never re-announcing unchanged polling ticks. |

---

## 6. Form Validation & Error Recovery

- **Clear, Plain-Language Messages:** State *what* failed, *which* field failed, and *how* to fix it (e.g., *"Enter a valid ticket reference using letters, numbers, or hyphens only."* — never cryptic error codes alone).
- **Invalid-Field Identification:** Mark invalid inputs programmatically (`aria-invalid`), link inline error text directly via description relationship, and distinguish visually using **icon + text + border weight/style** (not color alone).
- **Error Summary & Focus Management:** On failed form submission with one or more errors, display a concise error summary at the top of the form containing jump links to each offending field, and **move focus to the error summary** so keyboard and screen-reader users encounter it immediately.
- **Preserve Valid User Input:** Validation or transient server failures must **never** wipe valid fields entered by floor staff.
- **Timing of Validation:** Validate on submit (and gently on blur/correction where helpful) without interrupting users mid-keystroke with premature error alerts.
- **Conflict & Security Hygiene:** Map server validation (`422`), idempotency conflicts (`409`), rate limits (`429`), and temporary outages (`503`) to clear, non-technical recovery messages with a safe **correlation ID** — zero stack traces, internal hostnames, secrets, or unescaped user strings (`SEC-007`).

---

## 7. Slow-Network Behavior, Loading Indicators & Repeated-Action Prevention

- **Visible Asynchronous Feedback:** Show unambiguous loading/pending indicators whenever intake, lookup, status refresh, or QR generation is in flight — pairing visual indicator with accessible text (*"Generating QR code…"*).
- **Respect Reduced Motion:** Any spinner, pulse, or transition must respect user reduced-motion preferences (falling back to static indicator + text).
- **Prevent Confusing Repeated Actions:**
  - While submission is in flight, prevent accidental double-clicks by transitioning the primary action to a busy/pending state (keeping it clearly labeled and focus-safe rather than disappearing or causing focus loss!).
  - Under the hood, pair UI submit gating with **idempotency protection** (`IDM-001`) so network retries never create duplicates.
- **Graceful Slow-Network Escalation:** After a brief threshold *(exact timing pending `OQ-039`)*, reassure users the request is still processing (e.g., *"Still waiting for a response — your request has not been duplicated."*).
- **Disabled vs. Pending Print Control:** Keep the **Print** action clearly unavailable (with an accessible explanation stating why — e.g., *"Printing becomes available once QR generation completes."*) while QR status is pending or failed.
- **Safe Recovery Controls:** On timeout or transient failure, present one clear **"Retry"** control (preserving entered data and idempotency identity) and clear status copy so users never feel forced to reload the page or re-enter tickets on paper.

---

## 8. Contrast, Typography, Spacing, Responsive Layout & Monochromatic Design

- **Monochromatic Corporate Compatibility (`DES-001`, `DES-003`):**
  - Use **strictly approved semantic neutral design tokens** (canvas, surface, subtle surface, subtle border, strong border, primary text, muted text, inverse background/text) — **no arbitrary or unapproved hex colors**. Concrete token values remain pending **`OQ-032`**.
  - Because hue cannot convey state in a monochromatic interface, pair **every status** with **text label + distinct icon + border/fill style** (e.g., solid inverted badge vs. dashed outline vs. double-line/strikethrough vs. outline + alert icon).
- **Contrast Thresholds (Proposed WCAG 2.1 AA):**
  - Normal body/helper/muted text: **≥ 4.5 : 1** contrast ratio against its immediate surface (aiming higher where approved monochromatic tokens permit for floor-lighting legibility).
  - Large headings / bold display text: **≥ 3 : 1** minimum.
  - Non-text UI controls, input borders, icons conveying meaning, and focus indicators: **≥ 3 : 1** contrast against adjacent surfaces.
- **Typography:** Clear, legible sans-serif typography, comfortable line height, no justified body blocks, minimum readable body size without shrinking helper/error labels below legible thresholds, and monospace/tabular spacing option for human-readable ticket references so characters (`0`/`O`, `1`/`I`/`l`) are distinguishable.
- **Spacing Grid (`DES-002`):** Enforce consistent **`16px` / `32px`** base spacing increments (multiples only for larger rhythm) across forms, cards, tables, alerts, modal padding, and page gutters — naturally aiding visual grouping and preventing cramped touch targets.
- **Responsive Layout & Zoom:** Remain fully functional with no horizontal clipping or loss of controls across floor tablets, desktop screens, narrow viewports (**320px** CSS width equivalent), and **200% browser zoom** (`ACC-005`). Content reflows cleanly in both portrait and landscape orientations.

---

## 9. QR-Related Interface Accessibility

A QR code is inherently **visual-only**; every screen and printed output must provide equivalent non-visual access and recovery:

- **Meaningful Accessible Description:** When rendered as an image, expose a concise, meaningful accessible name/description including the **human-readable ticket reference**, **QR version**, and **current readiness state** (e.g., *"QR code for ticket [REF], version 1, ready to scan"*). **Never** expose raw signed cryptographic tokens or internal storage keys in `alt` text.
- **Mandatory Human-Readable Fallback Reference:** Always display the short human-readable ticket reference adjacent to the QR code (and on print layouts) so users unable to use cameras/QR scanners — or staff holding damaged labels — can still look up or reference the ticket.
- **Textual Status Equivalent:** Show QR readiness (`Pending`, `Ready`, `Generation Failed`, `Cancelled/Discarded`), timestamp, and version in plain readable text alongside the visual asset.
- **QR Visual Contrast & Quiet Zone (`ACC-006`):** Always render pure high-contrast dark modules on a pure light background with a mandatory **4-module quiet zone**, isolated from surrounding monochromatic cards/borders so camera/handheld scanners and low-vision users see crisp edges regardless of theme or print grayscale settings.
- **Print-View Accessibility:** Print layout maintains clean heading hierarchy, high-contrast typography, ticket reference, expiry/date metadata (if applicable per `OQ-014`), and clear visual separation around the QR code without clipping across page breaks.
- **Accessible Retrieval Actions:** Actions such as *"Print ticket"*, *"Refresh QR status"*, or *"Copy ticket reference"* provide clear accessible labels and spoken confirmation upon completion (`"Ticket reference copied"`).
- **Safe Vector / Image Isolation (`SEC-007`):** Render QR assets in an isolated image context (avoiding unsafe untrusted inline markup) without stripping accessible descriptions.

---

## 10. Accessibility Testing Strategy *(Plan Only — No Test Files Created)*

A **multi-layer verification approach** is required before release (exact tooling choices remain unapproved under `ADR-P11`):

| Layer | What Is Tested | Frequency / Gate |
|---|---|---|
| **1. Automated Audits** | Page-level Lighthouse Accessibility audit (target **100**), rule-based DOM checks (labels, contrast ratios, heading order, ARIA validity, landmarks, duplicate IDs, alt text) | Every UI change / pre-merge & staging gate |
| **2. Keyboard-Only Walkthrough** | Complete every primary & error flow (create, invalid submit, loading, empty state, search, view QR, print preview, modal open/close, retry) using keyboard alone; verify focus order, visibility, no traps, focus restore | Every major UI feature & release candidate |
| **3. Screen-Reader Manual Pass** | Navigate forms, tables, QR details, error summaries, async pending→ready announcements, empty states, and slow-network warnings using at least two representative screen-reader/browser pairings aligned with `OQ-006` | Pre-release & after dynamic-flow changes |
| **4. Visual, Zoom & Monochromatic Pass** | Verify contrast against final approved tokens (`OQ-032`), grayscale/non-color state distinction, `16px`/`32px` grid alignment, 200% zoom, 320px reflow, reduced-motion, and ≥ 44×44 px touch targets | Design review & release candidate |
| **5. Physical Print & QR Scan Check** | Print representative samples on actual floor printers (`OQ-006`); verify dark/light contrast, quiet zone, fallback reference readability, and scanner recognition | Pre-launch on real hardware |
| **6. Participatory / Floor Usability Review *(Recommended)*** | Observe real floor staff (including assistive-tech users if available) under typical lighting and tablet/glove conditions | Pilot / pre-cutover |

---

## 11. Lighthouse Accessibility Score Target (100) — Requirement & Caveat

- **Project Requirement (`ACC-007`):** Every delivered ENG-139055 user-interface view (including **empty**, **loading**, **populated**, **error**, and **QR detail** states) must achieve a **Lighthouse Accessibility score of 100** under standardized audit conditions.
- **Why a Score of 100 Alone Does NOT Establish Full Accessibility:**
  1. **Limited Automated Coverage:** Automated audits reliably detect only a subset of accessibility barriers (typically structural/attribute defects); they cannot judge whether the user experience is genuinely usable.
  2. **Semantic Quality Is Unchecked:** Lighthouse confirms an `alt` attribute *exists*, not whether it meaningfully describes the QR ticket without leaking raw tokens; it confirms labels exist, not whether error wording actually helps users recover.
  3. **Keyboard & Focus Flows Are Untested:** Automated scoring cannot confirm logical tab order, absence of keyboard traps inside custom dialogs, focus restoration on close, or focus jump to error summaries.
  4. **Dynamic Screen-Reader Timing:** Lighthouse does not verify whether polite/assertive live regions announce `PENDING → READY`, slow-network warnings, or validation errors cleanly without spamming repetitive polling updates.
  5. **Real-World Floor Conditions:** It cannot measure glare on floor tablets, gloved 44×44 px usability, physical grayscale print scannability, or real assistive-technology quirks.
  6. **Unrendered States:** A static audit run on a happy-path page misses accessibility defects inside error summaries, modals, empty states, and failed-QR recovery panels unless every state is audited explicitly.

Therefore, **Lighthouse 100 is a mandatory automated floor — not a substitute for manual keyboard, screen-reader, contrast, zoom, and print verification.**

---

## 12. Consolidated Accessibility Requirements Table

| ID | Description | Priority | Acceptance Criteria | Verification Method |
|---|---|---|---|---|
| **A11Y-001** *(maps `ACC-007`)* | Achieve **100 Lighthouse Accessibility score** on every delivered UI view and state. | **Must (P0)** | Score = **100** recorded across intake, list/search, empty, loading, error, QR detail, and print preview views. | Automated Lighthouse audit on each state |
| **A11Y-002** *(maps `ACC-001`)* | Meet proposed **WCAG 2.1 Level AA** baseline across all UI workflows *(no certification claimed)*. | **Must (P0)** | Zero critical/serious unresolved issues across automated + manual checklist. | Automated audit + manual WCAG checklist |
| **A11Y-003** | Semantic HTML landmarks (`header`, `nav`, `main`, skip link), unique page titles, `lang` attribute, and sequential heading levels. | **Must (P0)** | Landmarks discoverable in screen-reader rotor; no skipped heading levels; skip link jumps to `main`. | Automated DOM audit + screen-reader check |
| **A11Y-004** | Visible, programmatically associated labels, grouped legends, and linked helper/constraint text on all form controls. | **Must (P0)** | Zero unlabeled controls; placeholders never replace labels; instructions read on focus. | Automated audit + manual screen-reader pass |
| **A11Y-005** | Semantic data tables with proper header associations and captions for ticket/job status lists. | **Must (P0)** | Screen reader announces column header with each cell value accurately. | Manual screen-reader pass + DOM inspection |
| **A11Y-006** *(maps `ACC-003`)* | Native controls first; descriptive ARIA labels/names only where native semantics are insufficient (especially icon-only & repeated row actions). | **Must (P0)** | Every icon/repeated button exposes unique action + target name; decorative icons hidden; zero invalid ARIA. | Automated ARIA audit + screen-reader pass |
| **A11Y-007** *(maps `ACC-003`)* | Full keyboard operability, logical tab order, no keyboard traps, modal `Escape` close & focus restore. | **Must (P0)** | All user journeys complete end-to-end without mouse/touch; dialogs restore focus to trigger. | Manual keyboard walkthrough |
| **A11Y-008** | Always-visible high-contrast focus indicator (≥ 3:1 contrast) unobscured by sticky elements. | **Must (P0)** | Focused element clearly identifiable on every surface including monochromatic inverse buttons. | Manual keyboard + contrast check |
| **A11Y-009** | Minimum **44 × 44 px** interactive touch targets for floor/tablet users. | **Must (P0)** | All clickable/tappable controls measure ≥ 44×44 CSS px (or equivalent safe spacing). | Layout inspection + tablet check |
| **A11Y-010** *(maps `ACC-004`)* | Polite/assertive live-region announcements for loading, async QR completion, success, failure, empty states, and slow network (without polling spam). | **Should (P1)** | Screen reader announces each state transition exactly once clearly in plain language. | Manual screen-reader pass (simulated states) |
| **A11Y-011** | Accessible form validation: clear plain-language error text, invalid-field state, non-color cue, error summary with links, focus moved to summary, valid inputs preserved. | **Must (P0)** | Failed submit preserves entered values, moves focus to summary, links directly to invalid fields, and states how to fix. | Manual keyboard + screen-reader test |
| **A11Y-012** | Safe slow-network & loading UX: accessible busy indicator, pending state copy, submit duplicate-click guard, focus preserved during submit, clear Retry control. | **Must (P0)** | Double-clicking submit triggers no duplicate request; focus does not drop to `body`; timeout shows clear retry without data loss. | Manual throttled-network + keyboard test |
| **A11Y-013** *(maps `DES-001`, `DES-003`)* | Monochromatic corporate design using **approved semantic tokens only** — zero arbitrary or unapproved hex colors. | **Must (P0)** | Design/code review confirms zero inline/ad-hoc hex values; all shades come from approved token table (`OQ-032`). | Design review + static token audit |
| **A11Y-014** *(maps `DES-002`)* | Consistent **`16px` / `32px` spacing grid** across forms, cards, tables, alerts, modals, and layout gutters. | **Must (P0)** | Visual spacing matches approved grid multiples with no cramped overlaps. | Visual/design review + inspector check |
| **A11Y-015** *(maps `ACC-002`)* | Non-color status signaling: every ticket/QR/network status pairs **text + icon + distinct border/fill pattern**. | **Must (P0)** | Full grayscale screenshot leaves every status unambiguously distinguishable. | Manual grayscale inspection |
| **A11Y-016** | Contrast minimums: **≥ 4.5:1** normal/muted text, **≥ 3:1** large text & non-text UI/icons/borders/focus indicators. | **Must (P0)** | Every text/surface and UI-control pairing passes contrast check against final approved tokens (`OQ-032`). | Contrast analyzer + visual review |
| **A11Y-017** *(maps `ACC-005`)* | Responsive reflow, **200% zoom**, **320px** narrow width without horizontal clipping, and **reduced-motion** support. | **Should (P1)** | Zero clipped actions/text at 200% zoom or 320px; non-essential animations stop under reduced-motion. | Browser zoom + viewport + motion setting pass |
| **A11Y-018** *(maps `ACC-006`)* | QR accessibility: meaningful non-secret `alt` description, adjacent human-readable fallback ticket reference, plain-text QR status/version, copy/print accessible feedback. | **Must (P0)** | Screen reader identifies ticket ref + version + status without reading raw signed payload; fallback ref visible on screen and print. | Screen-reader pass + visual review |
| **A11Y-019** *(maps `ACC-006`)* | High-contrast dark-on-light QR rendering with mandatory **4-module quiet zone** and clean print stylesheet. | **Must (P0)** | Physical sample prints scan reliably on floor hardware with readable fallback reference and zero page-break clipping. | Physical print & scanner test (`OQ-006`) |
| **A11Y-020** | Security-safe error & analytics accessibility: zero stack traces, secrets, PII, or raw tokens in visible errors, `alt` text, or ARIA announcements. | **Must (P0)** | Negative tests confirm malicious/long inputs and server errors display safe escaped guidance + correlation ID only. | Negative input review + manual audit |

---

## 13. Unresolved Decisions & Stakeholder Approval Checklist

### 13.1 Preserved & New Unresolved Decisions

| ID | Topic | Impact on Accessibility Proposal |
|---|---|---|
| **OQ-024** | **Formal Accessibility Standard & Localization** | Confirms WCAG 2.1 AA (or newer/corporate variant) and any multi-language / RTL / localized screen-reader requirements. |
| **OQ-032** | **Approved Monochromatic Corporate Design Tokens** | **Blocker for `A11Y-013`, `A11Y-016`:** Supply exact contrast-verified token values, font family, and icon set (no hex values invented here). |
| **OQ-006** | **Floor Hardware, Browsers, Assistive Tech, Printers & Scanners** | Identifies target OS/browser/screen-reader matrix, tablet sizes, wedge scanner behavior, and physical print label specs. |
| **OQ-028** | **System Boundary Reconciliation** | Clarified **UI-inclusive** for this proposal; prior 7 documents remain unmodified and require coordinated reconciliation (Section 1.3). |
| **OQ-011** | **5 Story Point Estimate vs. UI-Inclusive Scope** | Jira estimate preserved at **`5 SP`**; confirm MVP UI screens/cutline or decompose into sibling Epic stories (`RISK-001`). |
| **OQ-031** | **Simulated Analytics Message (`MON-006`)** | Exact wording, trigger (e.g., UI interaction vs. worker), environment, and sink remain missing. |
| **OQ-014 / OQ-018** | **Ticket Expiry Display & QR Format(s)** | Determines whether expiry date appears on screen/print and exact visual rendering format. |
| **OQ-020 / OQ-022** | **Offline Floor UX & Shared Devices** | Governs offline warning banners, optional outbox UX, and shared-tablet session/cache hygiene. |
| **OQ-039** | **Slow-Network Thresholds & Timeout Timings** | Defines when "Still waiting…" feedback appears and retry/polling intervals. |
| **ADR-P11** | **Frontend Framework & Accessibility Audit Tooling** | Keeps UI framework and automated audit tooling unapproved until platform standards are confirmed. |
| **OQ-044** *(new)* | **Exact UI Screen Inventory for ENG-139055** | Defines the exact set of screens included in this ticket (e.g., ticket create form, status list/lookup, QR detail/print view, error/retry panel, DLQ view?) so Lighthouse 100 and manual test scope are bounded. |
| **OQ-045** *(new)* | **Screen-Reader & Browser Test Matrix Sign-Off** | Names the exact minimum assistive-technology + browser pairings required to pass release gating. |

### 13.2 Stakeholder Approval Checklist
- [ ] **Product Owner (`Amit Sharma`) / Architect:** Confirm **UI-inclusive scope** (`OQ-028`), exact **UI screen inventory** (`OQ-044`), and **`5 SP` delivery/decomposition plan** (`OQ-011`) — and approve scheduling reconciliation of the prior 7 documents (Section 1.3).
- [ ] **Design / Brand / Accessibility Lead:** Confirm **WCAG 2.1 AA** baseline (`OQ-024`), **Lighthouse 100 + manual testing policy** (Section 11), and supply approved **monochromatic design tokens** (`OQ-032`).
- [ ] **Floor Operations / IT Lead:** Confirm **devices, browsers, screen-reader pairings, printers, and scanners** (`OQ-006`, `OQ-045`) and pilot usability testing availability.
- [ ] **Engineering / Platform Lead:** Approve **`ADR-P11`** (UI framework & audit tooling) and slow-network/polling thresholds (`OQ-039`).
- [ ] **Security Lead:** Confirm zero-PII / zero-token rules for `alt` text, ARIA announcements, and visible error recovery messages (`A11Y-020`).

---

*End of Provisional Accessibility Requirements Proposal. Stopped as requested — awaiting stakeholder review and approval.*
