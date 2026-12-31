# Architecture & Documentation Phase Prompts

This file records the exact user prompts from the available chat history for the `ENG-139055` architecture and documentation consolidation phase, in chronological order.

> **Availability Note:** Prompts from prior sessions that produced the initial `ARCHITECTURE.md` and `docs/archive/*_PROPOSAL.md` drafts are **unavailable** in the current chat history and are not reconstructed here.

---

## Prompt 1 — Initial Review of Architecture & Proposal Documents

```text
Review the existing architecture and proposal documents in this project, including ARCHITECTURE.md and the database, API, accessibility, reliability, and security proposals.

Do not write application code or modify files yet. Compare the proposals and report:
1. Any contradictions, gaps, or duplicated decisions.
2. Whether the database schema and API contracts fit together.
3. Whether the original requirements are covered, including empty results, slow connectivity, invalid inputs, accessibility, XSS handling, and the analytics message.
4. Any assumptions that need a product decision.
5. A recommended list of documents and decisions to consolidate into the definitive architecture.

Keep the response focused on review findings and next steps. Do not claim a requirement is satisfied unless the documents show how.
```

---

## Prompt 2 — Define v1 Scope & Request Canonical Plan

```text
Use the original project brief as the source of truth. Review findings identified conflicts between ARCHITECTURE.md and the proposal documents. Do not write application code or tests.

For the next planning draft, use this scope:
- The eventual product has a user-facing Ticket QR Code Generator interface.
- This stage produces architecture documents only: a definitive database schema/ERD and API contracts.
- Keep v1 focused on submitting a QR generation request and viewing its status/result.
- Exclude ticket CRUD, scanning/verification, offline outbox, and DLQ console unless the existing documents show they are required by the original brief.
- Preserve the stated UI requirements as future behavior: loading feedback, friendly empty states, invalid-field feedback, keyboard accessibility, monochromatic design, XSS-safe handling, and the specified analytics message.
- Do not treat any draft as approved. Label unresolved platform and product choices as open questions.

Based on this boundary, provide:
1. A proposed canonical document list.
2. The specific conflicting decisions that must be reconciled across the existing files.
3. Your recommended resolutions for the four worker schema/API gaps identified in the review.
4. A short list of only the product decisions that I must answer before you can produce the final schema and contracts.

Do not modify files yet.
```

---

## Prompt 3 — Product Decisions & Proposed Canonical Document Changes

```text
Use these product decisions for the next architecture draft:

1. Include GET /v1/qr-jobs so the UI can list jobs and display a friendly empty state.
2. POST /v1/qr-jobs accepts upstreamSourceSystem and upstreamTicketId. qrVersion defaults to 1. Do not include a human-readable fallback label in v1.
3. Defer cancellation and regeneration. V1 creates the initial QR generation request only.
4. Generate SVG only in v1. Do not accept renderingOptions.
5. Require a caller-generated Idempotency-Key for each logical request. A new request returns 202 Accepted; a replay returns 200 OK with the existing job. Defer manual requeue.
6. Use polling via GET /v1/qr-jobs/{jobId}. Artifact retrieval returns metadata and a short-lived retrieval grant. Keep the grant mechanism’s platform choice as an Open ADR.
7. The UI logs exactly “[Analytics] User interacted with Ticket QR Code Generator Worker” to the console after the user completes the primary generate action. This is UI-only simulation; do not store it in the database or send it through the API.

Now reconcile the existing documents into the proposed canonical document set from your prior response. Keep all documents provisional, remove or update broken links, align the ERD with the schema, and clearly label any remaining open questions. Do not write application code or tests. Before modifying files, show me the proposed document changes and any decisions you still need.
```

---

## Prompt 4 — Confirm Archival, Anchor Table & Cursor Pagination Decisions

```text
Proceed with these decisions:

1. Move the existing *_PROPOSAL.md files to docs/archive/ after the canonical documents are created. Preserve their contents and make clear they are superseded drafts.
2. Keep external_ticket_refs as the minimal anchor table. Enforce uniqueness on (upstream_source_system, upstream_ticket_id), and reference it from jobs and artifacts as appropriate.
3. Use cursor pagination for GET /v1/qr-jobs: limit and cursor, optional status, upstreamSourceSystem, and upstreamTicketId filters, sorted newest-first. Define the cursor as opaque in the API contract.

Now create/update the five canonical documents described in your proposal. Keep them provisional, update their cross-links, and make sure the ERD and table dictionary agree. Do not write application code or tests. Afterward, summarize the files changed and any remaining open questions.
```

---

## Prompt 5 — Revise `DATABASE_SCHEMA.md`

```text
Revise DATABASE_SCHEMA.md before I accept it. Keep the existing v1 scope and do not write executable SQL.

Resolve these issues explicitly:
1. Make the idempotency_key uniqueness and retention rules consistent. State how a replay behaves within the retention period and what happens after expiry.
2. Since signing is still an open architecture decision, make signing_key_id and signing_key_metadata_refs consistently optional or mark the signing choice as a blocking open decision. Do not require a signing key in the schema while its use is undecided.
3. Ensure storage_artifact_key does not contain or reveal upstream ticket identifiers. Specify an opaque or non-reversible derivation.
4. Clarify job timestamp constraints and transitions for PENDING, IN_PROGRESS, RETRY_WAIT, SUCCEEDED, and FAILED_DLQ, including next_attempt_at and completed_at.
5. Recheck that every ERD field, table dictionary field, foreign key, unique constraint, and index agrees after these changes.

Return the revised document and a short list of changes. Keep it provisional.
```

---

## Prompt 6 — Propose `API_CONTRACTS.md` Updates

```text
Update API_CONTRACTS.md for the agreed v1 scope, using DATABASE_SCHEMA.md as the source of truth. Keep the document provisional. Do not write application code or tests.

V1 includes:
- POST /v1/qr-jobs
- GET /v1/qr-jobs with cursor pagination
- GET /v1/qr-jobs/{jobId} for polling
- GET /v1/qr-jobs/{jobId}/artifact for SVG metadata and a short-lived retrieval grant
- GET /health/live and GET /health/ready

Check that request fields, response fields, job statuses, idempotency behavior, validation, and error cases agree with DATABASE_SCHEMA.md. Keep unresolved authentication, error-envelope, and artifact-grant choices clearly marked as open decisions. Exclude cancellation, regeneration, push callbacks, and manual requeue.

Show me the proposed API_CONTRACTS.md changes before modifying files.
```

---

## Prompt 7 — Apply `API_CONTRACTS.md` Updates With Adjustments

```text
Apply the proposed API_CONTRACTS.md updates, with these adjustments:

1. Do not expose storageArtifactKey in the public API response. Keep it internal; return artifact metadata and the short-lived retrieval grant.
2. After idempotency expiry, return 409 ASSET_ALREADY_EXISTS if any retained qr_asset_metadata row exists for the ticket and QR version, including a PURGED row, consistent with uq_assets_ticket_version.

Keep the contract provisional, align it with DATABASE_SCHEMA.md v0.3, and do not write application code or tests.
```

---

## Prompt 8 — File Reference (`API_CONTRACTS.md`)

```text
@[c:\Users\HP\Desktop\ticket-qr-code-generator-worker\docs\API_CONTRACTS.md]
```

---

## Prompt 9 — Update `artifactAvailable` & Review `SECURITY_AND_RELIABILITY.md`

```text
First, update API_CONTRACTS.md so artifactAvailable is true only when a matching qr_asset_metadata row is ACTIVE. If the job is SUCCEEDED but its asset is PURGED, return artifactAvailable: false. Clarify this for both job status and job list responses.

Then show me the revised API response examples and wording. After that, review SECURITY_AND_RELIABILITY.md against the accepted provisional DATABASE_SCHEMA.md and API_CONTRACTS.md. List proposed changes only; do not modify files yet. Keep open ADRs unresolved and do not write code or tests.
```

---

## Prompt 10 — File References (`API_CONTRACTS.md`, `SECURITY_AND_RELIABILITY.md`)

```text
@[c:\Users\HP\Desktop\ticket-qr-code-generator-worker\docs\API_CONTRACTS.md] @[c:\Users\HP\Desktop\ticket-qr-code-generator-worker\docs\API_CONTRACTS.md] @[c:\Users\HP\Desktop\ticket-qr-code-generator-worker\docs\SECURITY_AND_RELIABILITY.md]
```

---

## Prompt 11 — Apply `SECURITY_AND_RELIABILITY.md` Updates

```text
Yes, apply the four proposed updates to SECURITY_AND_RELIABILITY.md. Keep the cursor tamper protection mechanism as an open decision if it hasn’t been selected. Keep the document provisional; don’t write code or tests.
```

---

## Prompt 12 — Review `ACCESSIBILITY_AND_UI_REQUIREMENTS.md`

```text
Review ACCESSIBILITY_AND_UI_REQUIREMENTS.md against the agreed v1 scope and the current provisional ARCHITECTURE.md, DATABASE_SCHEMA.md, API_CONTRACTS.md, and SECURITY_AND_RELIABILITY.md.

Check that it covers the user-facing generate flow, loading feedback, empty job lists, invalid input feedback, keyboard access, the Lighthouse accessibility target, monochromatic design and 16px/32px spacing, safe SVG rendering, and the exact UI-only analytics message.

Remove or flag references to deferred features such as ticket CRUD, scanning, cancellation, regeneration, offline outbox, and DLQ console. Keep unresolved design tokens, browser/assistive technology coverage, and other undecided choices as open questions.

Show me proposed changes only. Do not edit files or write code/tests yet.
```

---

## Prompt 13 — Apply `ACCESSIBILITY_AND_UI_REQUIREMENTS.md` Updates

```text
Yes, apply the proposed updates to ACCESSIBILITY_AND_UI_REQUIREMENTS.md. Keep it provisional, preserve the open questions, and do not write application code or tests. After updating, summarize the changes and list any remaining inconsistencies with the other documents.
```

---

## Prompt 14 — Propose `ARCHITECTURE.md` Alignment Updates

```text
Update ARCHITECTURE.md to align with the current provisional v0.3 documents. Keep it provisional and do not write application code or tests.

1. Make signing and kid usage conditional on ADR-P04; remove wording that assumes an active signing key is always present.
2. Add OQ-046 for the cursor tamper-protection mechanism to the open questions.
3. Document that a SUCCEEDED job with a PURGED asset has artifactAvailable: false and no artifact retrieval grant.
4. Check cross-links and v1 scope against DATABASE_SCHEMA.md, API_CONTRACTS.md, SECURITY_AND_RELIABILITY.md, and ACCESSIBILITY_AND_UI_REQUIREMENTS.md.

Show me the proposed changes before editing files.
```

---

## Prompt 15 — File Reference (`ARCHITECTURE.md`)

```text
@[c:\Users\HP\Desktop\ticket-qr-code-generator-worker\docs\ARCHITECTURE.md]
```

---

## Prompt 16 — Apply `ARCHITECTURE.md` Updates

```text
Yes, apply the proposed updates
```

---

## Prompt 17 — Final Consistency Review

```text
Do a final documentation-only consistency review of the five canonical v0.3 provisional documents:
ARCHITECTURE.md
DATABASE_SCHEMA.md
API_CONTRACTS.md
SECURITY_AND_RELIABILITY.md
ACCESSIBILITY_AND_UI_REQUIREMENTS.md

Check scope, terminology, statuses, endpoint behavior, open questions, and cross-links. Also check that PROMPTS.md exists at the repository root and records the exact prompts used; report if it is missing or incomplete.

Do not modify files, resolve open ADRs, or write code/tests. Return only findings and any recommended final corrections.
```

---

## Prompt 18 — Create `PROMPTS.md`

```text
Create PROMPTS.md at the repository root. Record the exact prompts used during this architecture and documentation phase, in chronological order, including prompts that requested reviews and document updates. Copy the prompts verbatim from the available chat history; do not invent or paraphrase them. Label each prompt clearly. Do not modify any other files or resolve open ADRs. If you cannot recover a prompt exactly, mark it as unavailable rather than reconstructing it.
```


---

## Prompt 19 — File Reference (`PROMPTS.md`)

```text
@[c:\Users\HP\Desktop\ticket-qr-code-generator-worker\PROMPTS.md]
```

---

## Prompt 20 — Transition to Implementation & Request Test Suite

```text
We are moving from the completed architecture-planning phase into the implementation phase. Use the existing project stack and the agreed v1 scope in the canonical documents.

First inspect the repository and report the current stack and test setup. Then write the test suite only; do not write or change production code yet. Cover:
- The primary QR generation flow and analytics console message.
- Loading feedback during asynchronous operations.
- Friendly empty results.
- Missing and malformed form inputs, blocked submission, and clear field errors.
- XSS-safe handling of text inputs.
- Keyboard access and accessible labels for interactive controls.
- The agreed API contract behavior and job statuses where the current test setup supports it.

Use the existing test framework if one is present; otherwise recommend Jest or Vitest before adding dependencies. After creating the tests, report how to run them and which are expected to fail because implementation is missing. Update PROMPTS.md with this exact prompt. Do not implement the feature yet.
```


---

## Prompt 21 — Confirm Stack, Check Node.js & Write Test Suite Only

```text
Use Vitest. Target TypeScript + React + Vite for the UI, with a Node.js + Express API and SQLite for the local demo. Generate SVG artifacts. Keep the production database choice open in the architecture documents.

Node.js and npm are not currently available in PATH. Check whether they exist in a standard install location and report what you find; do not install software or change system settings.

Proceed with the test suite only. Do not write production code. If the missing Node/npm environment prevents running tests, document that clearly. Update PROMPTS.md with this exact prompt.
```


---

## Prompt 22 — Implement Application to Satisfy Tests & v1 Scope

```text
Implement the application to satisfy the existing tests and the agreed v1 documents. The latest test run could not collect tests because src/api/app.ts and src/ui/App.tsx are missing.

Do not change or remove tests to make them pass. Create the missing implementation, run npm.cmd test, and iterate on the implementation until the tests execute and pass. Then run linting if configured.

Preserve the agreed v1 scope and requirements: accessible QR generation UI, loading and empty states, validation, XSS-safe handling, the specified analytics console message, and the API contract. Don’t add deferred features or hardcoded secrets. Update PROMPTS.md with this exact prompt.
```


---

## Prompt 23 — Final DoD Pass (ESLint, XSS State Sanitization, Browser Preview & Lighthouse)

## Prompt 23 — Final DoD Pass (ESLint, XSS State Sanitization, Browser Preview & Lighthouse)

```text
Do a final DoD pass on the working implementation. Keep the existing tests and v1 scope; do not remove or weaken tests.

1. Add an ESLint configuration and package script. Run lint and fix all warnings/errors.
2. Check the XSS requirement: user text must be sanitized before it is stored in UI state, not merely rendered safely. If coverage is missing, write a failing test first, then make the smallest implementation change to pass it.
3. Run npm.cmd test and npm.cmd lint. Report the actual results.
4. Launch the app in the browser preview and manually check empty results, slow-network loading feedback, invalid form fields, keyboard navigation, and the primary QR generation flow.
5. Run Lighthouse accessibility and report the actual score. Do not claim 100% unless the run confirms it.
6. Check that implementation choices are documented without silently closing open ADRs. Update PROMPTS.md with this exact prompt.

If a browser or Lighthouse check cannot be run, say which one and why. Summarize any remaining DoD gaps.
```

```text
Do a final DoD pass on the working implementation. Keep the existing tests and v1 scope; do not remove or weaken tests.

1. Add an ESLint configuration and package script. Run lint and fix all warnings/errors.
2. Check the XSS requirement: user text must be sanitized before it is stored in UI state, not merely rendered safely. If coverage is missing, write a failing test first, then make the smallest implementation change to pass it.
3. Run npm.cmd test and npm.cmd lint. Report the actual results.
4. Launch the app in the browser preview and manually check empty results, slow-network loading feedback, invalid form fields, keyboard navigation, and the primary QR generation flow.
5. Run Lighthouse accessibility and report the actual score. Do not claim 100% unless the run confirms it.
6. Check that implementation choices are documented without silently closing open ADRs. Update PROMPTS.md with this exact prompt.

If a browser or Lighthouse check cannot be run, say which one and why. Summarize any remaining DoD gaps.
```
### Final Testing & Sanitization Fix
- Ran `npm run dev` to verify the Ticket QR Code Generator Worker UI locally at `http://127.0.0.1:5173`.
- Updated `sanitizeTextInput` in `src/ui/App.tsx` to strip HTML tags and inline `on*=` event attributes before entity encoding.
- Verified with `npm test` that all 2 test files and 11 tests pass.
-