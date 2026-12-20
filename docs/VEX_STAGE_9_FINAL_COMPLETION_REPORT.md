# VEX Stage 9 final status

## Decision

**Stage 9 is incomplete.** The fixed native fixture lifecycle works with injected test capabilities and real disposable SQLite storage. The live macOS AX and Windows UIA evidence and delivery paths remain disabled. No native activation was performed. Stage 9.3 route cutover remains gated on M3, as specified by the workflow convergence plan. [Workflow convergence plan](VEX_STAGE_9_2_WORKFLOW_CONVERGENCE_PLAN.md) · [Adapter evidence investigation](VEX_STAGE_9_2_M3_1_1_ADAPTER_EVIDENCE_INVESTIGATION.md)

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
| M3.5 macOS | Compiled an arm64 standalone fixture bundle in temporary storage and validated its Info.plist. VEX and the fixture were never launched. No packaged VEX or physical qualification in this execution. |
| M3.5 Windows | WPF source and project added. This host is macOS and has no Windows SDK/runtime or isolated Windows environment. Windows fixture/control exports, build, packaged startup and physical delivery remain unqualified. |
| Stage 9.3 | M4/M5 are the documented convergence dependencies. Acceptance requires common typed saved-run admission across qualified Quick Bar, voice and explicit workspace routes, cancellation/approval/recovery parity with the shared controller and source validation, and a compatibility ledger for any retired legacy subset. M3 qualification and route parity are prerequisites to retiring legacy routes. No Stage 9.3 cutover or legacy retirement was performed. |

The next gate is a disposable AX/UIA read-only fixture session on each OS, with approved artifact provenance and controlled permissions. Establish real identity fields, static status export, exact uniqueness, scope change detection, freshness and helper/worker drainage before plugging in delivery. Then qualify package startup, exact one-time delivery, Stop/Take Over, readback, crash/restart and cleanup in the disposable environments. Existing macOS account settings and real user data were untouched. Managed browser containment remains a separate gate. [Stage 9.1 closure](VEX_STAGE_9_1_CLOSURE_AND_ARCHITECTURE_REVIEW.md) · [M3 safety plan](VEX_STAGE_9_2_M3_ARCHITECTURE_AND_SAFETY_PLAN.md)

## Verification

| Check | Result |
| --- | --- |
| `node --test test/{stage92,stage92-m3-contract,stage92-m3-native,stage92-m3-lifecycle,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` | **85 passed**, including 7 new controller lifecycle tests and the existing 58-test regression set. |
| `node --test test/{mac-controls,windows-controls,control-guard,input-guard}.test.js` | **61 passed**, one Windows-only UIA compile check skipped. |
| Fixture crash subprocesses | Five exit boundaries checked with on-disk journal reopening, alongside separate Stop and review-only restart coverage. |
| macOS fixture `swiftc -parse-as-library` and `plutil -lint` | Passed. Produced an arm64 Mach-O inside a temporary fixture bundle. |
| `node --check` on edited JavaScript and `git diff --check` | Passed. |

No browser trials, external-account activity or physical input were run. The Windows adapter results are mocks. The macOS binary build does not qualify startup, accessibility or delivery.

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

- The AX probe checks the frontmost application's exact executable URL and bundle identifier, obtains the LaunchServices launch date and checks a requirement pinned to the running process's code identity through Security.framework. It verifies foreground ownership and the focused fixture window, walks a bounded AX subtree with same-owner checks, rejects duplicate fixture IDs, and reads the exact button and static Ready/session values. It repeats the window, node and baseline checks within the same capture. It does not establish display continuity or occlusion, and those gates remain required. [AX probe](../test/fixtures/native-m3/macos/probe/main.swift) · [Apple running application](https://developer.apple.com/documentation/appkit/nsrunningapplication) · [Apple guest code lookup](https://developer.apple.com/documentation/security/seccodecopyguestwithattributes(_:_:_:_:))
- Built an arm64 probe with `swiftc -swift-version 6 -parse-as-library`, built an arm64 fixture bundle, linted the plist with `plutil -lint`, and applied and verified an ad hoc signature to that temporary bundle with `codesign`. The code pin was obtained from the signed build. The guest has to establish its own pin from the artifact it provisions. No signed artifact was enrolled, launched, or read through AX on this host, so runtime code attestation and property mapping remain unverified.

### Windows

- The UIA probe uses Win32 foreground ownership and a limited process-query handle for the executable path and creation time. It checks the expected on-disk image digest, scans a bounded same-owner Raw View for exact AutomationIds, refuses duplicates or truncation, and rereads the root, target and Ready/session properties. It labels loaded-image attestation as unavailable. File pinning and a queried path do not establish what was loaded if the file could be replaced before the probe acquired it. A protected, independently controlled provisioning/launch arrangement is required before the evidence can be admitted. [UIA probe](../test/fixtures/native-m3/windows-probe/Program.cs) · [Windows image query](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-queryfullprocessimagenamew) · [Windows process times](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes)
- The WPF fixture and UIA probe require actual Windows build and execution. The macOS host had no Windows .NET SDK/runtime or available Windows guest. Neither Windows project was compiled or run this checkpoint.

### Running the next gate

On a disposable host with the operator-built fixture already running, invoke `node test/fixtures/native-m3/run-probe.js <absolute-probe-path> <absolute-fixture-executable-path> <pin>`. The pin is the macOS code directory hash from the signed fixture artifact, or the Windows SHA-256 file digest from the locally provisioned fixture. The runner does not start the fixture, change permissions or pass caller data to VEX. It accepts one bounded JSON frame after child close, rejects results outside the 500 ms host capture bracket, and always labels output diagnostic. The Access lease integration was exercised with a mocked child and no production transport registration. If a child fails to close, cancellation still provides no proof of drainage. [Runner](../test/fixtures/native-m3/run-probe.js) · [Transport](../test/fixtures/native-m3/probe-transport.js)

Provide access to a disposable macOS graphical session and a Windows graphical guest with .NET 10 Desktop SDK for the next live evidence checks. The current Mac account and personal data were left alone. Lima reported no existing guest. Before connecting either reader, compare the independently enrolled scope with the actual probe values and qualify changed foreground, stale PID/window/element, duplicates, denial, time limits, native visibility and teardown. A successful diagnostic sample cannot authorize delivery or route convergence.

### Checkpoint verification and repository comparison

- `node --test test/{stage92,stage92-m3-contract,stage92-m3-native,stage92-m3-lifecycle,stage92-m3-probe,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` passed **88 of 88** tests. The three new transport cases cover successful close, malformed or excess output, and cancel/late-response lease retention.
- `node --test test/{mac-controls,windows-controls,control-guard,input-guard}.test.js` passed **61** tests. The Windows-only UIA compilation check was skipped. No native probe, fixture, packaged VEX or browser was launched.
- `node --check` passed on the three added JavaScript files. `git diff --check` passed.
- Branch `vex`, HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, the tracked diff digest and empty index matched preflight. Verified the checksums of all 137 pre-existing untracked files except this report, which received this appended checkpoint. Added the six files below. The untracked count rose from 138 to 144. Existing work was preserved. Nothing was staged, committed or pushed.

New files in this checkpoint:

- `test/fixtures/native-m3/macos/probe/main.swift`
- `test/fixtures/native-m3/windows-probe/Program.cs`
- `test/fixtures/native-m3/windows-probe/VexFixtureUiaProbe.csproj`
- `test/fixtures/native-m3/probe-transport.js`
- `test/fixtures/native-m3/run-probe.js`
- `test/stage92-m3-probe.test.js`

## Windows qualification checkpoint

Windows remains partially qualified. The earlier physical UIA-only observation completed with cleanup. The later approved HWND-scoped surface attempt timed out and was not retried. Protected staging passed. Independent Ready/session corroboration, loaded-image attestation, unobstructed desktop visibility and orderly WGC failure-mode cleanup remain unverified. Native activation and Stage 9.3 remain disabled. See the [Windows checkpoint](VEX_STAGE_9_WINDOWS_CHECKPOINT.md) for the implementation, verification and remaining gates.
