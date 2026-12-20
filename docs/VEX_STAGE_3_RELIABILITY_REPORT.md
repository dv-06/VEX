# VEX Stage 3 reliability

19 December 2026 · macOS arm64 · branch `vex`

## Controller and model contracts

Both structured and adaptive plans now pass through the same controller dispatch gate. The planner supplies an action proposal. The controller applies policy, sends independently available evidence to the verifier, requires separate user approval where applicable, records dispatch intent and evaluates the result. The executor retains its existing native review, browser target checks and abort handling.

`EvidenceVerifier.verify` accepts the original user objective, proposed action and arguments, observation, resolved target, prior steps, risk and expected milestones. A verifier returns `APPROVE`, `REJECT` or `UNCERTAIN`. Rejection, uncertainty and invalid responses close the proposal before dispatch. The controller accepts an injected verifier, and the default implementation uses deterministic checks. The planner remains a separate dependency. The same inference manager continues to enforce one active inference request, and planner cancellation now propagates to that request.

The Outcome Monitor evaluates browser milestones directly from observed state. It distinguishes verified success, verified failure and uncertainty for the supported checks. Native application focus, browser destination, retained input and selected dropdown values have action-specific checks. For browser clicks and search submissions, fresh evidence of a newly achieved required milestone can verify the outcome. A click receipt or an Enter attempt alone leaves the outcome uncertain. The controller still checks all required milestones before completion and requires fresh proof after structured mutations.

## Attempt and approval states

| Phase | Allowed next phases |
| --- | --- |
| Proposed | Policy checked, closed |
| Policy checked | Verified, closed |
| Verified | Dispatch intent, closed |
| Dispatch intent | Observing, uncertain, closed for read-only errors |
| Observing | Settled, uncertain, closed for read-only errors |
| Uncertain | Reviewed |

Each attempt carries separate action and attempt IDs, task and step IDs, timestamps, action type, backend, platform, observation identity where available, structural target identifiers, milestone IDs and decision, approval, dispatch and verification states. Persisted records omit raw action arguments, screenshots and page text. Retry eligibility remains false. The task timeline shows unknown mutation outcomes as uncertain.

Sensitive actions require a separate, single-use approval bound to the exact task, attempt, step, arguments, backend, platform and current browser observation. Approval expires after 24 seconds by default. Pause, takeover, cancellation, target mismatch and changed context invalidate authorization. Browser and native adapters also apply their existing live target checks.

## Persistence and recovery

The controller writes mutation intent to the existing SQLite settings table before asking the executor to send input. The record means delivery is possible. Recent resolved attempts are bounded, and unresolved attempts are retained. Repeated mutation signatures are blocked within a task, with exceptions for scrolling and Calculator digit entry. An unresolved sensitive action, key press, file open or form submission blocks further mutation in that task.

On the next run, the controller attempts a fresh observation and asks the user to inspect the affected application and acknowledge the unresolved action. The new run stops at the review boundary even if the user acknowledges it. A fresh request is required to perform another action. Recovery does not infer delivery from the absence of a receipt and never restores a prior approval token. A process-exit test reopened the actual SQLite file and verified this sequence.

## Scope and changes

- `app/agent/agent.js`, `app/agent/executor.js` and `app/agent/task-state.js` route proposals, approvals and dispatch through the lifecycle and report unknown outcomes.
- `app/agent/action-lifecycle.js` defines the transition guards, verifier and attempt journal. `app/agent/outcome-monitor.js` owns browser milestone evaluation and action outcome checks.
- `app/agent/planner.js` delegates milestone evaluation and propagates cancellation. `app/ai/inference.js` accepts the caller's cancellation signal. `app/ai/store.js` can reject malformed journal values through a strict settings read.
- `test/stage3.test.js` covers cancellation boundaries, independent verifier decisions, stale or conflicting evidence, approval binding, duplicates, timeout and process-exit recovery.
- `test/agent-execution.test.js` now supplies explicit evidence for its Calculator fixture. `test/ai-inference.test.js` exercises caller cancellation. `scripts/stage1.cjs` supplies an observed button in the existing retry, takeover and approval fixtures. `test/browser-perception.test.js` starts each Stage 2 round with its own controller because the ignored Enter intentionally leaves a pending attempt. Existing trial counts and assertions were retained.

## Verification

Run from `opensky` on macOS arm64.

| Command | Result |
| --- | --- |
| `npm run check` | Prettier passed. 507 tests passed, 3 skipped. |
| `node scripts/stage1.cjs 30` | 870 of 870 passed across 29 scenarios. 90 expected browser dispatches and 540 expected browser blocks. Controller outcomes matched 30 completed, 90 partial, 90 blocked and 30 stopped. |
| `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` | Five independent rounds passed in about 22 seconds. |
| `node --test test/{stage3,ai-inference}.test.js` | 11 passed. Seven Stage 3 tests run applicable safety assertions 30 times. |
| `npm run smoke` | Passed, including microphone permission handling and shutdown checks. |
| `npm run pack -- --config.directories.output="$stage3_final/build"` | Passed using a temporary output directory. The arm64 macOS build was unsigned. |
| `git diff --check` | Passed. |

The initial full-loop fixture needed a fresh Calculator observation. The initial repeated Stage 2 run reached the intended recovery gate when the next round reused the controller from an ignored submission. The fixture now uses a separate controller per round. The independent recovery test confirms that the same persisted attempt cannot replay.

The 870-trial output is in `<temporary-directory>/trials.json` with SHA-256 `c98925eb22d66b300b91503870b37ffe4a48a62ede9793e276ff516371b3fe45`. The prior Stage 1 and Stage 2 reports and result JSON files match their starting checksums. Git remained on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. No commits or pushes were made.

## Limits and release decision

The deterministic Stage 3 suite ran in about 0.22 seconds of wall time in a local measurement. Peak process memory was unavailable under the host sandbox. The existing 5,500,000,000-byte warning and 6,400,000,000-byte hard thresholds remain in force. The stage adds no inference model or background process. It adds synchronous journal writes at the dispatch boundary and bounded post-action checks.

The crash test demonstrates local process-exit recovery with a simulated side effect. Unknown delivery can still require manual reconciliation, including after routine actions with weak evidence. SQLite journal writes do not establish delivery across applications or guarantee durability through power loss. The default verifier checks represented target and observation conflicts. Its fixtures cannot measure a future AI verifier's intent judgment.

**GO** for continued engineering and supervised local fixture validation. **NO-GO** for unattended execution or claims of physical device safety or Windows parity. Validate native Accessibility, focus changes, real takeover and packaged permissions on macOS. Validate UI Automation, DPI and focus behavior, secure desktop denial, takeover and packaged execution on a physical Windows machine. The suite skipped two Windows-host checks and one PyGObject/GStreamer check.
