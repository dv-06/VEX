# VEX Stage 9.1 offline skill slice

## Scope and initial state

Branch `vex`, HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. Preflight recorded 45 unstaged tracked modifications, 110 untracked paths and an empty staged diff. Tracked baseline diff SHA-256 was `288dc4726b1e8ea36ba82812eda999a0b55e450a806a184d83718c79cf9e3ac8`. Changes were applied on top of the existing work.

The Stage 9 assessment and AGENTS instructions informed the source trace. The workspace agent IPC already calls `AgentController.runTask`. The Quick Bar command handler otherwise branches into saved workflows, numbered/shortcut actions, point/mark, configured agent and provider routes. Saved workflows and direct guarded controls retain their legacy Guard path. The new `skill` prefix is intercepted before those dispatch branches or local-model availability checks and calls the same AgentController as workspace tasks. The existing provider, voice and native routes were inspected at the entry boundary and preserved. This slice centralizes the three new skills, with legacy workflow convergence deferred.

Inspected `app/main.js`, `app/agent/{agent,action-lifecycle,executor,capabilities,browser-cdp,observer,outcome-monitor,action-schema}.js`, `app/controls/{guard,mac,windows,input-lifecycle}.js`, `app/workflows.js`, `app/ai/store.js`, and reliability and workflow test coverage. No new persistence schema, approval source or input adapter was introduced.

## Offline contracts

| Command | Input and capability | Independent result |
| --- | --- | --- |
| `skill navigate https://example.test/path` | Absolute HTTP(S), no URL credentials, current managed browser, scoped user approval | Fresh, same-tab/frame/process observation with exact canonical URL and existing loaded-page proof |
| `skill select {"control":"Period","option":"Annual"}` | Exact label and option on one current enabled single-select, scoped user approval | Existing CDP verifies selected value/index and fresh retained selection. The controller requires another fresh observation and independently checks selected label and document scope. |
| `skill list Downloads` | Fixed Downloads under canonical home. Physical directory only, no arbitrary path inputs. | Bounded file name/type entries, explicit truncation and cancellation. At most 100 returned files or 500 examined directory entries. No file contents, symlinks, hidden files or recognized sensitive paths. |

Both browser skills are conservatively classified as approval-required. The existing single-use approval is bound to the attempt and current scope. The controller writes dispatch intent before the adapter runs, classifies fresh evidence through OutcomeMonitor and retains uncertain delivery for recovery without retry. CDP navigation checks the approved tab/process/frame/document and exact page address before delivery. Browser capability absence fails closed, including on systems where legacy navigation can launch an external browser. The file listing attempt is marked read-only and validates its structured result. The Quick Bar and workspace reuse existing status, approval, Stop and takeover surfaces.

The skill branch bypasses model admission and the decision coordinator. Fixture tests use a model coordinator that fails if called, plus real temporary-directory enumeration and mocked browser observations. No network destination was opened by the new tests. Existing regression browser interactions use local synthetic fixtures.

## Files and remaining limits

Added `app/agent/skills.js`, `test/stage91.test.js` and this report. Updated `app/main.js` and `app/agent/{agent,executor,outcome-monitor,capabilities,browser-cdp}.js`. Registry entries are fixed CommonJS definitions with shared platform, timeout, approval and recovery policy. A read-only workflow discovery adapter was deferred because the existing definitions use a separate schema and guard. No saved definitions were converted.

Node directory enumeration checks the directory identity and physical path before and after enumeration. It excludes symlink entries and never opens their targets. A hostile local process performing an ABA replacement during enumeration is outside the tested guarantee. Browser preflight also has a residual interval between the final scope check and CDP delivery. Redirects cannot be reported as the exact requested outcome. The existing CDP navigation may observe a redirect after it has occurred. This slice does not intercept network requests. Physical devices and packaged app paths remain unqualified.

Five warmed in-process samples of 20,000 registry prepare/build operations for the Downloads command measured approximately 0.21–0.33 microseconds per operation. This excludes IO, UI and controller latency. Browser skills add a fresh post-action read; navigation adds a pre-delivery frame-tree request. End-to-end latency was not measured. Existing inference memory limits remain unchanged.

## Physical validation checklists

- **macOS:** Packaged permission granted/denied for Accessibility and capture, correct managed profile and tab/frame identity, duplicate/disabled/changed options, redirect and readback, Downloads path/symlink behavior, Focus/Stop/Take Over, held input release and recovery after interruption.
- **Windows:** Packaged managed-browser startup and profile; tab/frame/process and select readback; UI Automation focus and mixed DPI; Downloads canonical paths, junctions and permission denial; elevated and secure-desktop denial; cancellation, input release and unresolved recovery. Do not infer Windows parity from fixtures.

**GO for review of the offline slice and separately authorized physical validation. NO-GO for autonomous input or Windows parity.** Stage 9.2 requires separate approval.

## Verification and final status

| Command | Result |
| --- | --- |
| `npm run check` | Final tree passed, 558 tests passed and three skipped. |
| `node --test test/{stage1,stage3,stage4,stage83,stage91}.test.js` | 33 passed, including six new Stage 9.1 tests. |
| `node scripts/stage1.cjs 30` | All 870 trial rows passed. |
| `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` | All five local browser rounds passed. |
| `git diff --check` | Passed. |

The model-free process boundary is verified in controller/executor tests. Packaged cold start with models removed or network explicitly disabled was not exercised. No models, prompts, dependencies, database schema or defaults were changed. Git finished at the starting branch and HEAD with 45 unstaged tracked modifications, 113 untracked paths and no staged changes. The three new paths account for the inventory change. Approved edits to existing dirty files are listed above. No resets, commits or pushes were performed.
