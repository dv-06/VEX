# VEX Stage 9 final status

> **This is not a Stage 9 completion declaration.** For the current consolidated status, integration findings, test matrix and blockers, see the [Stage 9 cross-platform integration report](VEX_STAGE_9_CROSS_PLATFORM_INTEGRATION_REPORT.md). Its decision is **B: implementation consolidated; physical qualification remains blocked**.

## Decision

**Stage 9 is incomplete.** The fixed native fixture lifecycle works with injected test capabilities and real disposable SQLite storage. The macOS probe now has a fixture-window-only ScreenCaptureKit path, but its single physical attempt refused at process validation before AX or capture evidence was produced. Windows remains partially qualified. The live macOS AX and Windows UIA evidence and delivery paths remain disabled. No native activation was performed. Stage 9.3 route cutover remains gated on M3, as specified by the workflow convergence plan. [Workflow convergence plan](VEX_STAGE_9_2_WORKFLOW_CONVERGENCE_PLAN.md) · [Adapter evidence investigation](VEX_STAGE_9_2_M3_1_1_ADAPTER_EVIDENCE_INVESTIGATION.md)

## Implemented and verified in fixtures

- The existing `AgentController` owns the internal test fixture path. It validates the fixed M3.0 request, uses M3.1 evidence, requires the existing explicit single-use approval, and revalidates identity, session, display, generation, Ready marker, controller epoch and freshness before delivery. The integration is available only with constructor-injected fixture capabilities. Main, workflow, executor and model schemas have no route to it.
- The existing `AttemptJournal` saves the fixture's intent and correlated evidence before the injected delivery callback. File-backed VexStore uses a scoped SQLite FULL synchronous transaction for fixture writes, restoring the connection setting afterward. The admission transaction rejects retained duplicate request IDs and unresolved attempts. A write error blocks delivery or quarantines the controller if finalization is ambiguous. The existing history limit means duplicate detection is bounded to retained records, while unresolved entries remain retained. No physical power-loss or filesystem guarantee was established.
- Only one callback can be issued for the attempt. A scope change after intent and before the callback closes the record with verified non-dispatch. Uncertainty after possible delivery is retained for manual review. An outstanding fixture promise blocks controller admission after cancellation until it settles. The injected transport must itself promise actual settlement, and the native Access lease still needs to be enforced when that transport is implemented.
- OutcomeMonitor compares fresh independent readback against the Ready baseline. It requires matching fixture identity, display, generation and a new observation after settlement, the same marker, count one and a disabled button. Receipt alone conveys no success. Inconclusive readback produces a partial task status and an unresolved journal entry. Review does not replay, and skips generic observation for unresolved fixture records.
- Added standalone AppKit and WPF fixture sources with fixed control IDs, per-launch synthetic session and marker, and a one-shot transition in memory. The fixture sources have no VEX entry point or activation transport. Native provider export of the expected fields still requires observation on each OS. Human activation is possible through the fixture UI, so qualification must exclude competing activators before treating the state transition as attributable to VEX.

[Controller](../app/agent/agent.js) · [Journal](../app/agent/action-lifecycle.js) · [Store](../app/ai/store.js) · [OutcomeMonitor](../app/agent/outcome-monitor.js) · [Preflight and readback](../app/controls/native-fixture-preflight.js)

## Milestone and qualification ledger

| Milestone | Evidence and remaining gate |
| --- | --- |
| M3.1.1 adapter evidence | Investigation complete. The current adapters still expose no fixture read. macOS requires running-code/start/window attestation plus complete fixture AX lookup. Windows requires process image/start and loaded-artifact continuity, exact UIA lookup and same-owner scope. Both need independent session enrollment, foreground and lifetime checks, correlated capture/settlement and baseline extraction. |
| M3.2 approval and intent | Integrated and tested through the shared controller and journal with synthetic evidence. Real approval UI focus continuity, production single-profile admission and native handoff remain unqualified. |
| M3.3 semantic delivery | Synthetic single-send boundary tested. AppKit and WPF applications authored. No AXPress or UIA Invoke transport for this route was enabled. |
| M3.4 readback and recovery | Synthetic independent evidence, crash-boundary persistence and review-only restart verified. Native causality, provider interruption and physical release remain open. |
| M3.5 macOS | Compiled and pinned the arm64 fixture and probe; one fixture launch and one read-only probe were attempted. The probe refused at its process gate before AX or capture. No retry; see the continuation checkpoint below. |
| M3.5 Windows | WPF source and project added. This host is macOS and has no Windows SDK/runtime or isolated Windows environment. Windows fixture/control exports, build, packaged startup and physical delivery remain unqualified. |
| Stage 9.3 | M4/M5 are the documented convergence dependencies. Acceptance requires common typed saved-run admission across qualified Quick Bar, voice and explicit workspace routes, cancellation/approval/recovery parity with the shared controller and source validation, and a compatibility ledger for any retired legacy subset. M3 qualification and route parity are prerequisites to retiring legacy routes. No Stage 9.3 cutover or legacy retirement was performed. |

The broader M3 gate still requires disposable AX/UIA read-only fixture sessions on each OS, with approved artifact provenance and controlled permissions. Establish real identity fields, static status export, exact uniqueness, scope change detection, freshness and helper/worker drainage before plugging in delivery. Then qualify package startup, exact one-time delivery, Stop/Take Over, readback, crash/restart and cleanup in the disposable environments. This continuation attempted the macOS reader once and stopped at process validation; no retry was made. A Windows guest remains unavailable. Existing macOS account settings and real user data were untouched. Managed browser containment remains a separate gate. [Stage 9.1 closure](VEX_STAGE_9_1_CLOSURE_AND_ARCHITECTURE_REVIEW.md) · [M3 safety plan](VEX_STAGE_9_2_M3_ARCHITECTURE_AND_SAFETY_PLAN.md)

## Verification

| Check | Result |
| --- | --- |
| `node --test test/{stage92,stage92-m3-contract,stage92-m3-native,stage92-m3-lifecycle,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` | **85 passed**, including 7 new controller lifecycle tests and the existing 58-test regression set. |
| `node --test test/{mac-controls,windows-controls,control-guard,input-guard}.test.js` | **61 passed**, one Windows-only UIA compile check skipped. |
| Fixture crash subprocesses | Five exit boundaries checked with on-disk journal reopening, alongside separate Stop and review-only restart coverage. |
| macOS fixture `swiftc -parse-as-library` and `plutil -lint` | Passed. Produced an arm64 Mach-O inside a temporary fixture bundle. |
| `node --check` on edited JavaScript and `git diff --check` | Passed. |

The earlier verification above did not include physical fixture startup. The continuation checkpoint below records the one permitted physical attempt and the new build and test results. No physical input or native activation was performed.

## Repository preservation

Repository `<repo>` stayed on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. Baseline had 46 unstaged tracked paths with 2,612 insertions and 446 deletions, 132 untracked paths and an empty index diff. All 46 tracked working copies and all 127 pre-existing untracked files outside the five intentional edits matched their initial checksums. Final status retains all original paths and adds six. The index stayed empty. Nothing was staged, committed or pushed.

Existing untracked source files edited:

- `app/agent/agent.js`
- `app/agent/action-lifecycle.js`
- `app/agent/outcome-monitor.js`
- `app/ai/store.js`
- `app/controls/native-fixture-preflight.js`

New files:

- `test/stage92-m3-lifecycle.test.js`
- `test/fixtures/native-m3/macos/main.swift`
- `test/fixtures/native-m3/macos/Info.plist`
- `test/fixtures/native-m3/windows/Program.cs`
- `test/fixtures/native-m3/windows/VexNativeTestFixture.csproj`
- `docs/VEX_STAGE_9_FINAL_COMPLETION_REPORT.md`

## Native qualification checkpoint

Stage 9 remains incomplete. This checkpoint adds standalone, read-only diagnostic probes and a bounded runner under `test/fixtures/native-m3`. Neither probe is connected to the production adapters, controller or normal workflow routes. No activation, Stage 9.3 cutover or permission change occurred.

### macOS

- The probe verifies the exact frontmost bundle and executable, launch date, running-code requirement pinned to the fixture CDHash, focused window, bounded same-PID AX subtree, unique target identifier, role, name, enabled state, and exact Ready/session baseline. It repeats the process, window, AX target and baseline checks. The host runner assigns an observation ID, generation and sequence, hashes the probe executable before spawn, holds the child until `close`, and accepts only a bounded strict JSON frame.
- For surface evidence, the probe enumerates on-screen ScreenCaptureKit metadata, accepts exactly one matching fixture `SCWindow` with the same PID, title and AX bounds, resolves the containing display UUID, then constructs `SCContentFilter(desktopIndependentWindow:)`. `SCScreenshotManager` returns one in-memory image; only its bounded SHA-256 digest and dimensions leave the helper. No pixels are persisted or exported. This is **window-surface evidence only**: it does not prove unobstructed visibility or composed-display state. `CGPreflightScreenCaptureAccess` and `AXIsProcessTrusted` fail closed; neither requests permission. [AX and capture probe](../test/fixtures/native-m3/macos/probe/main.swift) · [Apple window-only filter](https://developer.apple.com/documentation/screencapturekit/sccontentfilter/init(desktopindependentwindow:)) · [Apple running application](https://developer.apple.com/documentation/appkit/nsrunningapplication)
- The one physical attempt is recorded below. A pinned, ad-hoc-signed fixture was launched once. The probe returned `Fixture evidence refused: process` before AX traversal or the ScreenCaptureKit operation. A post-attempt read confirmed the expected bundle ID, executable path, active state and launch date, but does not identify which process predicate differed at probe time. No retry was made. The runner awaited child close; a later process query found no fixture remaining. No AX, display, capture digest or independent Ready/session corroboration was obtained. This does not qualify the native reader or activation.
- The executable CDHash verifies the running fixture executable against the expected code requirement; it is not loaded-image attestation for every library. The probe is standalone and is not registered with `mac.js`, `platformAccess`, the shared controller, or a production route.

### Windows

- The UIA probe uses Win32 foreground ownership and a limited process-query handle for the executable path and creation time. It checks the expected on-disk image digest, scans a bounded same-owner Raw View for exact AutomationIds, refuses duplicates or truncation, and rereads the root, target and Ready/session properties. It labels loaded-image attestation as unavailable. File pinning and a queried path do not establish what was loaded if the file could be replaced before the probe acquired it. A protected, independently controlled provisioning/launch arrangement is required before the evidence can be admitted. [UIA probe](../test/fixtures/native-m3/windows-probe/Program.cs) · [Windows image query](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-queryfullprocessimagenamew) · [Windows process times](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes)
- The WPF fixture and UIA probe require actual Windows build and execution. The macOS host had no Windows .NET SDK/runtime or available Windows guest. Neither Windows project was compiled or run this checkpoint.

### Running the next gate

On a disposable host, build and pin the operator-controlled binaries, launch the fixture once, then invoke `node scripts/run-stage9-probe.js <absolute-probe-path> <probe-SHA256> <absolute-fixture-executable-path> <fixture-pin>`. The fixture pin is its macOS code-directory hash or Windows SHA-256 file digest. The runner never launches the fixture or changes permissions, uses shell-free spawn, waits for child close and rejects evidence outside its 500 ms capture bracket. It always reports `qualified: false`; it is not connected to production transport. A refusal or uncertain close ends that attempt without retry. [Runner](../scripts/run-stage9-probe.js) · [Transport](../test/fixtures/native-m3/probe-transport.js)

The single permitted macOS physical attempt is complete and must not be retried in this qualification. The refusal log is preserved outside the repository at `stage9-macos-qualification/physical-run.log` in session files. Any later physical attempt requires separate authorization and a diagnosis of the process-gate refusal first. Lima reported no Windows guest; Windows build and physical checks remain unavailable here. A successful diagnostic sample cannot authorize delivery or route convergence.

### Earlier checkpoint verification and repository comparison

- `node --test test/{stage92,stage92-m3-contract,stage92-m3-native,stage92-m3-lifecycle,stage92-m3-probe,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` passed **88 of 88** tests. The three new transport cases cover successful close, malformed or excess output, and cancel/late-response lease retention.
- `node --test test/{mac-controls,windows-controls,control-guard,input-guard}.test.js` passed **61** tests. The Windows-only UIA compilation check was skipped. No native probe, fixture, packaged VEX or browser was launched.
- `node --check` passed on the three added JavaScript files. `git diff --check` passed.
- At that earlier checkpoint, branch `vex`, HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, the tracked diff digest and empty index matched preflight. Verified the checksums of all 137 pre-existing untracked files except this report, which received this appended checkpoint. Added the six files below. The untracked count rose from 138 to 144. Existing work was preserved. Nothing was staged, committed or pushed.

New files in this checkpoint:

- `test/fixtures/native-m3/macos/probe/main.swift`
- `test/fixtures/native-m3/windows-probe/Program.cs`
- `test/fixtures/native-m3/windows-probe/VexFixtureUiaProbe.csproj`
- `test/fixtures/native-m3/probe-transport.js`
- `test/fixtures/native-m3/run-probe.js`
- `test/stage92-m3-probe.test.js`

## Windows qualification checkpoint

Windows remains partially qualified. The earlier physical UIA-only observation completed with cleanup. The later approved HWND-scoped surface attempt timed out and was not retried. Protected staging passed. Independent Ready/session corroboration, loaded-image attestation, unobstructed desktop visibility and orderly WGC failure-mode cleanup remain unverified. Native activation and Stage 9.3 remain disabled. See the [Windows checkpoint](VEX_STAGE_9_WINDOWS_CHECKPOINT.md) for the implementation, verification and remaining gates.

## macOS continuation qualification — 20 December 2026

The current host is macOS 27.2.1 on arm64, Swift 6.4.2, and Node 24.23.0. The VEX `vex` checkout was left untouched. The isolated `stage9-macos-qualification` worktree is based on the verified Windows checkpoint commit `7c96c14e13cf80e176b7818480fb083e283dd34b`.

| Qualification item | Observed result |
| --- | --- |
| Fixture launch | One launch. A post-attempt LaunchServices query observed PID 1568, the expected bundle ID and executable path, a launch date, and an active non-terminated process. |
| Application identity | Source bundle ID and executable were checked; the temporary arm64 fixture signature verified with CDHash `80b1054295c3c32dc5945cf96b0fa569d67d5968`. The probe refused before its Security.framework running-code check, so live code identity was not established. |
| Window ownership | Not verified. The probe returned at its process gate before reading the AX window. |
| Accessibility target | Not verified. No AX tree or target properties were read. |
| Ready state | Not verified. No marker, session, or count was returned. |
| Observation freshness | Not established. The probe emitted no evidence frame or capture timestamp. |
| Display identity | Not established. The display UUID mapping is implemented but was not reached. |
| Capture scope | The code uses a unique same-PID `SCWindow` and `SCContentFilter(desktopIndependentWindow:)`, bounded to at most 1024×768. No capture operation or digest occurred in this attempt. |
| Independent verification | Not obtained. No separate before/after Ready/session samples exist. |
| Cancellation and drainage | No cancellation was injected. The diagnostic runner observed the probe child’s `close` event before returning the refusal. |
| Cleanup | A later process query found no enrolled fixture remaining. No helper process remained. |

Before launch, read-only preflight returned `AX_TRUSTED=true`, `SCREEN_CAPTURE=true`, and no existing enrolled fixture. The single probe invocation returned `Fixture evidence refused: process`; the log is preserved outside the repository in the session files. A separate post-attempt query showed the expected bundle, path, active state and launch date, but the original generic refusal did not isolate which process predicate differed at probe time. The probe now distinguishes bundle, executable and launch-date refusals for future diagnosis. **No screenshot was captured and no retry was made**; no input, control activation, permission change, native dispatch or booking/transaction occurred.

| Verification | Result |
| --- | --- |
| Swift probe build | Passed with `swiftc -swift-version 6 -warnings-as-errors -parse-as-library`; arm64 Mach-O. |
| Fixture bundle | arm64 build, `plutil -lint`, ad-hoc `codesign --verify --strict`, and CDHash extraction passed. |
| Focused M3 / macOS probe tests | 42 passed before the final source tightening; after it, `node --test test/stage92-m3-probe.test.js` passed 8 of 8. |
| Complete `node --test` | 630 tests: 625 passed, 2 failed, 3 skipped. The two failures are existing Stage 8 test imports of absent `docs/evaluation-results/stage6-cases.json`; the three skips are Windows-only. |
| `npm run check` | Stopped at Prettier before tests because 13 unchanged checkpoint files are unformatted. The two edited JavaScript files pass targeted Prettier, syntax checks, and `git diff --check`; the complete test suite was run separately. |
| `npm run smoke` | Failed in the offline workflow scenario: the smoke expects a `label Ready` step to complete, while the workflow runner reports that only `wait`, `wait for`, and `expect` are supported. Earlier smoke checks passed through label dispatch. |
| `npm run pack` | Passed for macOS arm64 with electron-builder 26.18.1 after restoring the locked dependencies in the isolated worktree. The temporary unsigned directory package was removed after verification; signing was not tested. |

This is a blocked, partial macOS qualification—not a Stage 9 pass. Independent corroboration, actual AX mapping, physical display evidence, a successful bounded capture, native cancellation under load, loaded-image attestation, and all production native routes remain unqualified and disabled. Windows remains partially qualified with its published WGC timeout unchanged.

## Consolidated cross-platform integration update

The integration report is authoritative for the combined branch's current status. It records the offline controller-ownership, native-drainage and browser-egress fixes; the corrected smoke workflow; restoration of the exact existing Stage 6 case inventory; deterministic macOS process-gate policy tests; and the current verification results (**639 Node tests: 636 passed, 0 failed, 3 skipped; offline smoke and macOS arm64 package passed**). `npm run check` still stops at ten pre-existing Prettier failures in unchanged checkpoint files. Windows native builds and PowerShell validation remain unrun on the macOS host. Neither physical failure has been resolved or retried, and native activation and Stage 9.3 remain disabled.
