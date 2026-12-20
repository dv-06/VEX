# VEX Next-Generation Agent Implementation Roadmap

**Target Codebase:** `<repo>` (branch `vex`, Electron + CommonJS + `node:sqlite`)\
**Prerequisite:** User approval of this research & architecture design before modifying application source code.\
**Dependency Rule:** Zero Python, zero Playwright install, zero cloud services, zero heavy npm packages (only built-in Node `24.23.0` + Electron APIs + existing `ws`).

---

## Priority Overview

| Phase | Track | Primary Goal | Risk | Complexity |
|---|---|---|---|---|
| **P1** | Critical Reliability & Browser Perception | Fix card detection, multi-point hit testing, scrollIntoView, `:hover` pointers, Shadow DOM & iframes | Low | Medium |
| **P2** | Action Escalation (`chainClick`) & Verification | Multi-strategy click recovery, mutation-quiet waits, dynamic dropdowns, tight verification gates | Medium | Medium |
| **P3** | Visual Grounding (Local Set-of-Marks) | Server-side numbered SoM overlay (`<= 1024px`) for ambiguous DOM / visual fallback + `dom-first` gating | Medium | Medium |
| **P4** | Planning, Loops & Internal Primitives | Scroll exploration, `ProgressLedger`, `act`/`extract`/`validate`/`ask`, SQLite trace v3 & RecipeCache | Low–Medium | Medium–High |
| **P5** | Debugging Inspector, Memory & Security Hardening | Grounded debug preview ring-buffer, buffer disposal, `sanitizeUntrustedWebData()` NFKC/sentinel defense | Low | Low–Medium |

---

## Phase 1 — Critical Reliability Fixes & Browser Perception

### 1.1 Replace Card-Dropping DOM Fallback & 90-Node Starvation
- **Existing Files Affected:**
  - `app/agent/browser-cdp.js` (`READONLY_DOM_INTERACTIVE_FALLBACK_FN`, `observePage()`, `#inspectNode()`)
- **New Files Required:** None (or optional read-only helper `app/agent/dom-collector.js` imported as module string into `browser-cdp.js` for clean testability).
- **Changes:**
  - Consolidate AX + DOM extraction into a single read-only in-page walker (`maxScan = 4000`) covering light DOM + open `shadowRoot`, returning viewport-sorted interactable elements (`cards`, `links`, `buttons`, `inputs`, `options`) up to `MAX_ELEMENTS = 180`.
  - Remove `if (el.children.length > 3) continue;` and overly strict `name.length > 120` dropping multi-child cards; keep parent card wrappers as `role: "card"`/`"link"` while preserving distinct inner icon buttons (`_WITH_POINTER_ROOTS_JS` holder concept).
  - Add `:hover` CSS `cursor: pointer` stylesheet scanning + Tailwind `hover:cursor-pointer` check.
  - Switch `elementFromPoint(cx, cy)` from single-center discard to multi-point `elementsFromPoint` coverage check recording `partiallyCovered` instead of hiding overlaid cards; surface viewport-blocking `[role="dialog"]` modals explicitly.
  - Maintain a WeakMap / temporary `globalThis.__vexRefs[snapshotId]` handle table so **every** element (not just AX `backendNodeId` items) supports scrolling and DOM attribute re-check prior to click.
- **Dependencies:** None.
- **Risk & Complexity:** Low risk / Medium complexity (pure read-only JS extraction inside browser tab).
- **Tests Required (`test/browser-cdp.test.js`):**
  - Mocked HTML page with 5-child `<div style="cursor:pointer">` movie card + rating scrim overlay + `:hover` CSS card + Shadow DOM button + >100 header nav links above mid-page card.
- **Acceptance Criteria:**
  - Single `observePage()` call reduces CDP round-trips by `> 80%`.
  - Nested movie poster cards and shadow-DOM buttons are reliably surfaced in `snapshot.elements` with accurate bounding boxes and `visible: true`.

### 1.2 Same-Origin Iframe & Popup Tab Tracking + Transient Navigation Recovery
- **Existing Files Affected:**
  - `app/agent/browser-cdp.js` (`ensureStarted()`, `observePage()`, `send()`, `selectTab()`)
- **New Files Required:** None.
- **Changes:**
  - Wrap `Runtime.evaluate` / observation calls in transient retry (`<= 3` retries) on `"Execution context was destroyed"` or `"Cannot find context with specified id"` during mid-navigation redirects.
  - Listen for CDP `Target.targetCreated` / `Target.attachedToTarget` (`noopener`/popup tabs opened by a click) and auto-focus newly opened active tabs (`tabCap <= 4`) on `navigate`/`clickElement`.
  - Enumerate `Page.getFrameTree` to inspect visible same-origin child frames cleanly.
- **Dependencies:** Existing `ws` CDP client.
- **Risk & Complexity:** Low–Medium.
- **Tests Required:** `test/browser-cdp.test.js` — test navigation-destroy retry mock & new-tab switch.
- **Acceptance Criteria:** Redirecting immediately after a click or search submit recovers cleanly without throwing transient context errors.

---

## Phase 2 — Action Escalation (`chainClick`), Dynamic Waits & Verification

### 2.1 Multi-Strategy `chainClick` & Mutation-Aware `enterText`
- **Existing Files Affected:**
  - `app/agent/browser-cdp.js` (`clickElement()`, `enterText()`, `waitForState()`)
- **New Files Required:** None.
- **Changes:**
  - Always `scrollIntoView({ block: "center", behavior: "instant" })` before inspecting final `(cx, cy)` for any `ref` (including DOM-fallback elements).
  - Implement 4-stage `chainClick`:
    1. Multi-point `elementsFromPoint`: retarget onto exposed child or card owner if sibling badge intercepts center.
    2. Dispatch CDP mouse click (`mouseMoved`/`mousePressed`/`mouseReleased`) on verified un-occluded point.
    3. If zero state delta (`urlChanged == false && titleChanged == false && textHashChanged == false`) and element/descendant has validated `http:`/`https:` `href`, escalate to clicking the `<a>` or calling `navigate(href)`.
    4. If zero delta on JS-bound `<div>`/`<span>`, dispatch controlled synthetic `pointerdown`/`mousedown`/`mouseup`/`click` event sequence on the resolved element ref (never evaluating page/model JS strings — fixed module function only).
  - Upgrade `enterText`: support `contenteditable`, key-by-key typing when an input has ARIA `combobox`/`autocomplete` attributes, wait briefly via an in-page `MutationObserver` probe for dynamic typeahead options, and verify actual value (`el.value` or `textContent`) held post-blur/Enter.
  - Upgrade `waitForState` and post-click settle waits: replace fixed `450ms` sleeps with an async DOM-quiet / navigation-settle check (`200ms` quiet window capped at `1400ms`, or immediate exit on URL transition + `complete` readyState).
- **Dependencies:** None.
- **Risk & Complexity:** Medium risk (synthetic click fallback must preserve `BLOCKED_ACTION_TEXT_RE` & `SENSITIVE_FIELD_RE` checks prior to every escalation stage) / Medium complexity.
- **Tests Required (`test/browser-cdp.test.js`):**
  - Overlaid `<a href>` card test, offscreen DOM card click test, dynamic AJAX search result (`setTimeout(..., 500)`) settle test, combobox typeahead test, and strict payment button block test.
- **Acceptance Criteria:** Offscreen multi-child cards click cleanly on first attempt; dynamic JS search result pages (e.g. Sphinx `docs.python.org/3/search.html`) settle before inspection.

---

## Phase 3 — Visual Grounding: Local Set-of-Marks (SoM) & Vision Gating

### 3.1 Server-Side Set-of-Marks Annotator & Hybrid Vision Retry
- **Existing Files Affected:**
  - `app/agent/observer.js`, `app/agent/capabilities.js`, `app/agent/planner.js` (`decideNextAction()`), `app/agent/agent.js` (`#runAdaptiveTask`)
- **New Files Required:**
  - `app/agent/som-annotator.js` (offscreen Canvas/SVG overlay renderer using Electron hidden `BrowserWindow` or pure PNG/SVG composite -> JPEG `<= 1024px`, immediately releasing raw PNG buffers).
- **Changes:**
  - Keep **Attempt 0 (`retryIndex === 0`) DOM-first (`requireVision: false`)** when DOM elements are available, reducing prompt latency and KV-cache RAM.
  - When a DOM click/locate fails to progress (`stateDelta === false`), DOM elements are sparse (`< 3`), or canvas UI is encountered:
    1. Capture 1 viewport screenshot (`Page.captureScreenshot` or `desktopCapturer`).
    2. Draw numbered crisp red bounding tags (`[1]..[45]`) in `som-annotator.js` outside webpage DOM (never mutating site CSS/layout).
    3. Send SoM JPEG to `qwen3-vl:2b-instruct` with structured `{ action, args: { mark } }` output schema.
    4. Resolve `mark` back to its verified DOM ref or OCR/AX coordinate box.
  - Upgrade `findUniqueOcrBox` in `app/agent/capabilities.js` to allow contextual ranking (e.g., matching nearest visible heading / primary section) rather than aborting whenever >1 instance of a text label exists on screen.
- **Dependencies:** Electron built-in `nativeImage` / offscreen renderer (zero external deps).
- **Risk & Complexity:** Medium risk (must ensure SoM `BrowserWindow` uses `sandbox: true`, `contextIsolation: true`, no network load, and `<= 30 MB` lifecycle cleanup) / Medium complexity.
- **Tests Required (`test/som-annotator.test.js`, `test/agent-execution.test.js`):**
  - Mocked SoM mark -> DOM `ref` resolution; retry escalation from failed DOM click -> SoM vision click; memory buffer disposal check.
- **Acceptance Criteria:** Visually ambiguous icon buttons or repeated text labels on complex pages are cleanly disambiguated via `mark=N` without ungrounded hallucinated pixel clicks.

---

## Phase 4 — Agent Planning, Primitives, Verification & Lightweight Recipes

### 4.1 Scroll-Exploration & `ProgressLedger` Loop Guards
- **Existing Files Affected:**
  - `app/agent/planner.js`, `app/agent/agent.js` (`#runAdaptiveTask`), `app/agent/action-schema.js`
- **New Files Required:** None.
- **Changes:**
  - Add bounded vertical scroll exploration (`<= 3` viewport scrolls per milestone) inside `#semanticBrowserFallback` when a target card/control is absent from the initial viewport before escalating to SoM or returning `BLOCKED`.
  - Add `ProgressLedger` tracking canonical `stateFingerprint` across iterations (preventing oscillation and rejecting exact or semantic-equivalent repeated no-op actions on the same `stateFingerprint`).
  - Tighten `details_opened` milestone in `planner.js`: add `Special:Search` / `?search=` / `?s=` / `/results` URLs alongside `/explore/` and `q=` so search result pages never falsely verify `details_opened`.
- **Risk & Complexity:** Low–Medium.
- **Tests Required (`test/agent-planner.test.js`, `test/agent-execution.test.js`):**
  - Below-the-fold card triggers scroll then click; Wikipedia `Special:Search` does not falsely verify `details_opened`; oscillation guard halts gracefully with `PARTIALLY_COMPLETED`.
- **Acceptance Criteria:** Below-the-fold links/cards succeed cleanly; false completion rate drops to `0%` on automated search tests.

### 4.2 Internal AI Primitives (`act`, `extract`, `validate`, `ask`) & `TaskRecipe` Store
- **Existing Files Affected:**
  - `app/ai/store.js` (`SCHEMA_VERSION = 3`: `task_steps` trace columns + `task_recipes` table), `app/agent/executor.js`, `app/main.js`, `app/preload.js`
- **New Files Required:**
  - `app/agent/primitives.js` (`vexAct`, `vexExtract`, `vexValidate`, `vexAsk`)
- **Changes:**
  - Expose reusable internal primitives so Computer Mode, Study Mode, and Developer Mode share the same grounded browser/DOM extraction (`extract` with JSON schema) and verification (`validate`) helpers.
  - Add optional `task_recipes` storage (`SCHEMA_VERSION = 3`) saving verified semantic step sequences cleanly in SQLite; replay via zero-LLM semantic target matching first and fall back automatically to the adaptive planner on layout drift (reusing/extending existing `app/workflows.js` safely).
- **Dependencies:** Existing built-in `node:sqlite` (`DatabaseSync`).
- **Risk & Complexity:** Low risk / Medium–High complexity.
- **Tests Required (`test/ai-sqlite.test.js`, `test/agent-primitives.test.js`):**
  - SQLite v2 → v3 migration test; `vexExtract` structured schema test; `vexValidate` pass/fail test; recipe replay fallback on missing element.
- **Acceptance Criteria:** Clean migration of existing `vex.db`; structured extraction returns schema-valid JSON without breaking `6.4 GB` memory gates.

---

## Phase 5 — Safe Debugging, Memory & Security Hardening

### 5.1 Prompt Injection Hardening & Safe Grounded Trace Inspector
- **Existing Files Affected:**
  - `app/agent/planner.js`, `app/agent/browser-cdp.js`, `app/agent/task-state.js`, `app/workspace.html`, `app/workspace.js`, `app/agent/action-schema.js`
- **New Files Required:** None.
- **Changes:**
  - Add `sanitizeUntrustedWebData()` (Unicode `NFKC` normalization + escaping fence delimiters `--- END UNTRUSTED_PAGE`, ```` ``` ````, `<|im_end|>`, `<|endoftext|>`) for every page-derived string injected into Ollama prompts.
  - Add a bounded `<= 5` step diagnostic trace ring buffer (`{ stepIndex, backend, strategy, targetName, verificationDelta, durationMs, redactedPreviewDataUrl }`) displayed inside Computer Mode / Tasks & Activity (password fields strictly masked/omitted, raw buffers cleared on task completion).
  - Add active-tab cap (`<= 4` tabs) + idle browser cleanup trigger in `main.js` when `MemoryBudgetManager` reports `status === "warning"` (`>= 5.5 GB`) and no browser task is actively running.
- **Risk & Complexity:** Low risk / Low–Medium complexity.
- **Tests Required (`test/agent-planner.test.js`, `test/ai-memory.test.js`, `test/quickbar-text.test.js`):**
  - Prompt-injection NFKC / delimiter-breakout test; bounded debug preview eviction test; memory cleanup behavior above `5.5 GB`.
- **Acceptance Criteria:** Adversarial DOM strings containing prompt delimiters cannot break prompt fences; combined Electron + Brave + Ollama memory stays `<= 5.5 GB` during steady multi-site benchmarks.
