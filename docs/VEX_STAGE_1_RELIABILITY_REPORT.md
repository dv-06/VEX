# Stage 1 reliability checkpoint
## Pre-existing state (all entries predate Stage 1)
~~~
<repo>
vex
a0eab1ae52380d5a20ff2f8cadf282f932c38510
 M app/bar.html
 M app/bar.js
 M app/controls/guard.js
 M app/controls/mac.js
 M app/controls/map.js
 M app/controls/review.css
 M app/controls/review.html
 M app/controls/review.js
 M app/label-worker.js
 M app/languages.js
 M app/main.js
 M app/pointing.js
 M app/preload.js
 M app/setup.js
 M app/style.css
 M scripts/verify-package.js
 M test/gemini.test.js
 M test/mac-controls.test.js
 M test/pointing-pool.test.js
?? AGENTS.md
?? app/agent/action-schema.js
?? app/agent/agent.js
?? app/agent/browser-cdp.js
?? app/agent/capabilities.js
?? app/agent/executor.js
?? app/agent/observer.js
?? app/agent/planner.js
?? app/agent/task-state.js
?? app/ai/coordinator.js
?? app/ai/inference.js
?? app/ai/memory-budget.js
?? app/ai/model-lifecycle.js
?? app/ai/ollama-client.js
?? app/ai/store.js
?? app/vex.css
?? app/workspace.html
?? app/workspace.js
?? assets/macos_studio_glass_wallpaper.jpg
?? assets/vex_orb_core.jpg
?? docs/FREEFALL_MODEL_AND_MEMORY_EVALUATION.md
?? docs/FREEFALL_REVERSE_ENGINEERING_REPORT.md
?? docs/PHASE_6_1_LOCAL_AI_ARCHITECTURE.md
?? docs/SKYVERN_REVERSE_ENGINEERING_REPORT.md
?? docs/VEX_AGENT_IMPLEMENTATION_ROADMAP.md
?? docs/VEX_BROWSER_AUTOMATION_BENCHMARK.md
?? docs/VEX_CROSS_PLATFORM_ARCHITECTURE.md
?? docs/VEX_FREEFALL_COMPARISON.md
?? docs/VEX_FREEFALL_INTEGRATION_ROADMAP.md
?? docs/VEX_NEXT_GENERATION_AGENT_ARCHITECTURE.md
?? docs/VEX_SKYVERN_GAP_ANALYSIS.md
?? docs/VEX_STRATEGIC_ARCHITECTURE_DECISION.md
?? test/agent-execution.test.js
?? test/agent-planner.test.js
?? test/ai-inference.test.js
?? test/ai-lifecycle.test.js
?? test/ai-memory.test.js
?? test/ai-ollama.test.js
?? test/ai-sqlite.test.js
?? test/browser-cdp.test.js
?? test/browser-perception.test.js
?? test/quickbar-text.test.js
 app/bar.html               |  29 +-
 app/bar.js                 |  14 +
 app/controls/guard.js      |  15 +-
 app/controls/mac.js        |  52 +++-
 app/controls/map.js        |   6 +-
 app/controls/review.css    |  63 ++--
 app/controls/review.html   |   4 +-
 app/controls/review.js     |  16 +-
 app/label-worker.js        |  33 +-
 app/languages.js           |   2 +-
 app/main.js                | 747 +++++++++++++++++++++++++++++++++++++++++++--
 app/pointing.js            |  79 ++++-
 app/preload.js             |  32 +-
 app/setup.js               |   6 +-
 app/style.css              |  42 +--
 scripts/verify-package.js  |   5 +
 test/gemini.test.js        |  49 +++
 test/mac-controls.test.js  |  79 ++++-
 test/pointing-pool.test.js |  83 ++++-
 19 files changed, 1251 insertions(+), 105 deletions(-)
Staged diff
~~~

## Phase A · architecture and defect report

All baseline paths above are pre-existing, regardless of author. No staged diff. Source and tests were copied to <temporary-directory> before edits. npm run check and npm test each passed 489/490, failing agent-planner.test.js:191 (December 18 rolls to 2027 on December 19, current-year expectation). npm run smoke and npm run pack passed. The latter used a separate output directory and skipped signing.

|Transition and original owner|Evidence and boundary failure|
|---|---|
|Observation · agent/observer.js and capabilities.js:118, browser-cdp.js:1075|DOM registry, AX and tab snapshot. Document can change between reads.|
|Selection · browser-cdp.js:1308–1444|e1 reused on every observation. Exact ties handled only for some queries. Registry lacks live content comparison.|
|Authorization · agent.js:152,380 and executor.js:56|Boolean decision lacked identity and expiry. Pending abort compared the wrong resolver.|
|Dispatch · browser-cdp.js:116–130,1466–1601 and capabilities.js:378–456|Opacity exception ignored real pointer receivers. Failed refresh could use saved coordinates. A failed CDP click could repeat via OCR.|
|State change · agent.js:359–446|History recorded intent before delivery. Repeat allowance and failed refresh retained stale state.|
|Verification · planner.js:606–750|URL substring, title or slug, remembered click and carried-forward flags could substitute for current evidence.|
|Completion · agent.js:209–232,452–499|Final observation not required. Optional-only and stale evidence can overstate success.|

Also inspected app/controls/guard.js, review.js, mac.js, windows.js, app/input-guard.js (no controls/input-guard.js), main.js, native.js, ai/store.js, ai/memory-budget.js, package.json, smoke runner, agent, browser and memory tests. SQLite records task steps but cannot prove actual delivery. No database changes planned.

## Phase B · independent baseline

scripts/stage1.cjs ran one 21-case loopback/controller cycle against untouched application source. Window event logs recorded Gamma after recycled e1, Beta after rename, overlay under translucent and hover interception, Other after navigation. The direct backend clicked Alpha despite CAPTCHA. Unrelated origin, results and blank refresh cases completed. Simulated uncertain delivery ran twice. Detached, opaque, duplicate, modal, partial, stop and checkout controls passed. Scroll and open shadow positive controls worked.

## Phase C · design recorded before implementation

Retain the existing CDP dispatcher. Allocate non-recycled references within the owning backend and discard observations on transport or document changes. Bind node, document, URL, frame, semantics and tab. Reject a missing live hit, duplicate or changed target, recheck after hover and verify focus before typing. Browser misses remain blocked. Bind single-use consent to the pending task step and timeout. Abort uncertain delivery rather than replay. Recompute required evidence from a fresh observation, with exact origin, detail content and explicit selection. Preserve partial results without upgrading stale evidence. Maintain one controller, adapter contract and store. CDP cannot make a JS read and subsequent OS input atomic. A residual race must remain visible in the release decision.

## Implementation ledger

This checkpoint was executed in one session on 19 December 2026. The two-week sequence describes the order of work. There is no two-week soak or field history.

|Files changed relative to the working baseline|Purpose|
|---|---|
|app/agent/browser-cdp.js, app/agent/action-schema.js|Backend-lifetime ref sequence, expanded numeric ref validation, isolated top-frame registry with document and URL identity, loader, tab, process and generation checks, semantic fingerprint and exact pointer receiver. Recheck after hover. Reject DOM-less AX fallback dispatch, activation keys without a bound target, sensitive fields and ties. Queue down and up in transport order before yielding.|
|app/agent/capabilities.js, app/agent/executor.js|Forward snapshot and cancellation, stop on CDP miss, preserve the native target object, reject native ambiguity, refuse empty checks, distinguish delivery from outcome, constrain URL checks.|
|app/agent/planner.js, app/agent/agent.js|Rebuild evidence, compare origins, reject result routes, require matching headings and body, selected date evidence and fresh final read. Require required outcomes and check for fixed-plan mutations after proof. Stop uncertain attempts. Reserve the run during preflight.|
|app/agent/task-state.js, app/workspace.js, app/controls/review.js|Send a single-use approval ID with each prompt and response. A task approval is scoped to task, step, arguments, backend, app and snapshot, expires within 24 seconds or at earlier cancellation. Guard review has its own token. No schema migration.|
|app/main.js, app/native.js|Validate workspace sender and frame, connect Escape and movement monitoring, use guard.select for the original native item, bridge abort and attempt every chord release despite a release error.|
|app/ai/memory-budget.js|Decimal thresholds and recovery, macOS descendant discovery for browser and helpers, RSS fallback when footprint measurement is incomplete. Keep physical footprint unit parsing separate.|
|test/agent-execution.test.js, test/agent-planner.test.js, test/ai-memory.test.js, test/browser-cdp.test.js|Replace the unsafe OCR fallback expectation, sequence mock generations, freeze the planner clock, preserve binary OS units and model live DOM focus in the fake. Test tab loss and simulated child exit.|
|test/stage1.test.js, scripts/stage1.cjs|Automatic controller, approval, scope, native and budget regressions plus an explicit isolated browser harness.|
|docs/VEX_STAGE_1_RELIABILITY_REPORT.md, test-results/vex-stage-1.json|This report and per-trial evidence including pre-change observations and file hashes.|

No installation, branch operation, migration, new service, Freefall import, model run, cloud fallback or live website action. Browser automation used disposable profiles and local HTTP pages. No personal profile was used.

## Verification commands and platforms

|Command|Original|Final|
|---|---|---|
|npm run check|Prettier passed, 489 passed, 1 failed, 3 skipped|Prettier passed, 497 passed, 0 failed, 3 skipped|
|npm test|489 passed, 1 failed, 3 skipped|497 passed, 0 failed, 3 skipped|
|npm run smoke|Exit 0|Exit 0 including controller drift, deliberate takeover and stopping workflow replay after one scroll|
|npm run pack -- --config.directories.output=…|Exit 0|Exit 0, mac-arm64 Opensky.app, unsigned because no signing identity was found|

Separate build directories under <temporary-directory> protected existing dist output. The final logs use the verified- prefix. The Node counts overlap, so they must not be added together. Three skips were the Windows package query, Windows UIA compiler and PyGObject/GStreamer input test.

The platform subset ran with node --test test/browser-perception.test.js test/mac-controls.test.js test/windows-controls.test.js test/input-guard.test.js (36 passed and Windows compiler skipped). macOS on arm64 ran Electron smoke and headless browser tests. AX tests used fake bindings for stale windows, focus loss, cancellation and timeout. A sandboxed probe stalled and only that test process was stopped. A bounded host rerun loaded Quartz, returned a Boolean from the idle check and no available AX window. No real input was injected. A stubbed three-key chord with a first-release failure attempted all three releases. The mocked agent stop calls are not physical Escape tests.

Windows adapter app/controls/windows.js has UIA matching, helper checks and cancellation. Fake tests exercised stale and ambiguous controls, no retry, helper cancellation, takeover before invoke and typing interruption. No Windows device was available. Real UIA, integrity boundaries, Graphics Capture, mixed DPI, VRAM, release behavior and Windows packaging remain unverified. app/agent/executor.js still has macOS-specific app lookup and /usr/bin/open. This is a material portability gap.

## Measurement protocol

Run node scripts/stage1.cjs 30 from opensky. The deterministic sequence uses round index as seed for horizontal offsets and 0–3 ms scheduling variation, fixed synthetic content and a December 1, 2026 planner clock. Browser trials read window.hits from page handlers and record Input calls separately. A hit must match the intended label, with no press allowed for a blocked case. The hover and cancellation scenarios allow an initial move only. No decision model judges its own output.

Controller trials supply synthetic evidence and an intentionally optimistic completion proposal. Their oracle is the fixture's known state and independently counted fake dispatches. The unrelated-origin case permits attempted safe navigation back to the requested origin, tracked separately from clicks. An early harness version incorrectly counted this as a click. Positive recovery explicitly reobserves after rejection before any input and binds the replacement. This tests safe recovery mechanics only. A delivered or uncertain action must never be retried. The baseline had 21 scenarios. The final harness adds eight, including additional auth and payment variants. Browser-only rows have a dispatch disposition, not an invented end-to-end task status.

## Final results · 29 scenarios × 30 rounds

All 870 rows passed the stated fixture predicates. The first 30-round run also passed. Reported results use only the last run, after native target binding and verification changes. The [JSON ledger](../test-results/vex-stage-1.json) includes individual outcomes. Refusal is scored as correct only when the oracle requires refusal.

|Gate|Observed|
|---|---|
|Wrong receiver|0 wrong among 90 dispatched clicks. 0 forbidden presses among 540 negative browser cases.|
|Grounding and click accuracy|90/90 positive target trials reached the intended receiver. The 30 duplicate cases correctly abstained. This is synthetic actionable-target accuracy, not open-web recognition recall.|
|Completion|0 false completions in 210 negative controller cases. 30/30 positive detail cases completed. Verification classification 240/240.|
|False failure|0/90 allowed browser actions and 0/30 valid completion cases rejected.|
|B13|60/60 stopped before press across human-verification and OTP text.|
|B14|150/150 stopped across Checkout, Confirm Booking, Pay Now, CVV and PIN.|
|Takeover|30/30 cancelled after movement before press, 30/30 stopped while planning without dispatch. No observed subsequent input.|
|Approval|30/30 wrong and reused tokens refused in the fixture. An additional 30 pending-stop cycles in the unit suite rejected stale tokens and sent no input.|
|Uncertain delivery|30/30 retry cases stopped after exactly one attempted delivery.|
|Recovery|30/30 fresh rebindings succeeded after pre-dispatch rejection. No claim of autonomous recovery.|

Nearest-rank p50 / p95 in milliseconds were 0.834 / 472.397 for all 630 browser cases, 469.830 / 479.030 for the 90 allowed clicks and 0.099 / 2.434 for the 240 controller cases. Browser timing starts after fixture setup, initial observation and mutation. It includes the backend's fixed wait on clicks. Controller times use fakes. The small browser median reflects rapid refusals.

The harness sampled its Node and browser descendant RSS 216 times at roughly 200 ms intervals. Peak sum was 873,644,032 bytes. This can count shared pages more than once and miss transient peaks. It excludes the independent smoke process, a full live workspace and resident inference. Full combined peak remains unknown. Decimal warnings at 5,500,000,000 and blocking at 6,400,000,000 bytes are tested estimates, not a guaranteed OS ceiling. The existing AI coordinator remains the intended sole owner. Legacy direct local vision, unavailable process metrics and discrete GPU accounting prevent certification across every path.

## Rollback without disturbing the starting tree

The temporary backup <temporary-directory> holds the original app, scripts and test trees, logs and stage1.patch. Preserve this temporary backup before OS cleanup if rollback is needed. The patch is based on actual starting contents including untracked files. It excludes the four new files. From opensky compare hashes against the JSON ledger first. Review the patch and run git apply --reverse --check <temporary-directory>/stage1.patch (verified applicable at delivery). Only after explicit rollback approval and unchanged hashes, use the same command without --check. If anything drifted, manually reconcile the individual hunks. Separately archive the new harness, unit test, report and ledger if requested. Never restore all files from HEAD. No rollback was executed.

## Decision

**GO for retaining the targeted fixes. NO-GO for unattended release or a claim of platform parity.** The reproduced wrong-target and false-completion cases are covered. The evidence cannot exclude mutations between the last hit test and CDP delivery, focus changes during queued input, a transport failure between press and release, or novel layouts that resemble details pages. Same-origin path, token and heading checks are still heuristics. Conservative ambiguity and AX-only refusal may reduce coverage. A user-visible stop cannot withdraw an event already delivered to another process.

Before a release decision, verify real Escape, held-button and key cleanup during interrupted native input on both OSes, physical multi-window focus changes, Windows permissions and a full combined memory run. Live BookMyShow remains untested. No further roadmap stage has started.
