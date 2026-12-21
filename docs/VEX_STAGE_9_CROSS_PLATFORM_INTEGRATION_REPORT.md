# VEX Stage 9 cross-platform integration report

**Decision: B — implementation consolidated; physical qualification remains blocked.** Stage 9 is incomplete. Native activation and Stage 9.3 remain disabled. No physical qualification attempt was made during this integration.

## 1. Executive summary

The integration branch preserves the Windows and macOS qualification checkpoints and adds focused offline fixes for three cross-platform safety defects: legacy desktop commands no longer overlap an active `AgentController` task; cancelled native presses keep their `Access` lease until the macOS worker or Windows helper drains; and AgentExecutor URL navigation/browser skills fail closed because managed browser egress is not enforced. Regression coverage passes.

The offline smoke failure is corrected without enabling effectful saved workflows. The Stage 6 case inventory was restored byte-for-byte from an existing untracked artifact in the original local checkout; it was not found in repository history and no cases or results were fabricated. The full Node suite passes after restoration.

Neither physical failure has a proven operation-level root cause: the cited Windows physical log was unavailable, and the macOS log identifies only the combined `process` gate. The evidence supports documenting those failures, not changing their gates or claiming physical qualification.

## 2. Integration branch and base

- Branch: `stage9-cross-platform-integration`.
- Base: macOS checkpoint `b478b4e051a454840c626fa481035c42d5ebe903`, whose parent is Windows checkpoint `7c96c14e13cf80e176b7818480fb083e283dd34b`.
- The published Windows and macOS qualification refs were verified at those exact commits. The integration branch starts from the macOS tip; there was no reverse merge, duplicate cherry-pick, or history rewrite.
- The original `opensky` checkout remains on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, with its existing `origin` and `vex-github` remotes, 46 tracked modifications and 144 untracked files. It was not used as the integration worktree and was not modified.

## 3. Windows checkpoint status

The published Windows checkpoint reports that protected staging verified 491 payload hashes and 518 ownership/ACL checks. Its earlier physical UIA-only observation verified the enrolled fixture process/window and Ready state. A later one-shot HWND-scoped surface attempt passed the collector's pre-capture scope checks but timed out; no digest or capture timestamp was produced. Process and pipe drainage passed, and no retry or input occurred.

This remains partial qualification. An HWND surface is not composed-desktop visibility evidence; independent Ready/session corroboration, loaded-image attestation and orderly physical WGC cancellation remain unverified. Windows fixture and helper native builds were not available on this host. See [Windows qualification checkpoint](VEX_STAGE_9_WINDOWS_CHECKPOINT.md).

## 4. macOS checkpoint status

The published macOS checkpoint is based directly on the Windows checkpoint. Its Swift 6 arm64 probe and fixture sources build with warnings as errors; the probe test suite and package build pass offline. The single previous physical probe was refused at the process gate before AX inspection or capture. The subsequent process query observed the expected bundle, executable path and active process, but it does not establish what the process gate observed at refusal time. No capture digest or AX evidence was produced, and no retry occurred.

The probe remains diagnostic-only and is not connected to production native-control routes. ScreenCaptureKit remains fixture-window-only; raw pixels are not exported. See [final completion report](VEX_STAGE_9_FINAL_COMPLETION_REPORT.md) for the prior checkpoint evidence.

## 5. Architecture consistency review

The integration retains the Electron/CommonJS architecture, shared `AgentController`, `AttemptJournal`, independent `OutcomeMonitor`, Browser CDP implementation, local model coordinator, and platform-specific macOS/Windows adapters. The model still proposes; deterministic policy/controller authorize; independent fresh evidence verifies. There is no model shell or arbitrary JavaScript execution route.

The audit confirmed that controlled attempts persist dispatch intent before delivery, approval tokens are single-use, stale scope/approval is rejected, unresolved outcomes stay unresolved, and restart recovery reviews rather than replays. The findings and changes below preserve those contracts. No native fixture route, privilege elevation or production activation path was added.

## 6. Windows WGC timeout investigation

The named Windows physical log and setup report were not present in the integration checkout or available searched artifacts, so the exact sub-operation that consumed the physical 500 ms deadline cannot be identified. No reliable physical timestamp or trace separates helper startup, WGC initialization, frame acquisition, digesting, response, or close.

Source inspection establishes the bounds, not the physical cause:

- The JavaScript reader creates its 500 ms abort deadline before calling `openReader()`. That deadline therefore includes synchronous helper pin/open work, process startup, the request/response, and waiting for child close. `collectProbe` returns only after `close`; the surfaced error is a generic helper timeout.
- The native helper validates the process/window/session/bounds, pins the fixture files, creates the HWND-bound `GraphicsCaptureItem`, D3D device, frame pool and session, then calls `StartCapture`.
- `TryGetNextFrame()` is polled for at most 1,500,000 100-ns units (150 ms). The frame timestamp is also required to be within that interval.
- After `StartCapture`, the helper separately bounds processing through digest, explicit frame/session/pool close and final scope check to 5,000,000 100-ns units (500 ms). RAII closes resources on failure.

The outer reader deadline can expire during startup or teardown even if frame acquisition has its own bound. The source does not prove which phase stalled, whether a frame was unavailable, or whether the target changed state. The 500 ms budget was not increased, timeout enforcement was not weakened, no desktop-capture fallback was added, and no physical retry was made. A future diagnosis needs sanitized phase timestamps for helper start, capture-session setup, `StartCapture`, frame receipt, digest, teardown and child close, plus the corresponding target-scope outcome.

## 7. macOS process-gate refusal investigation

The probe's `process()` gate first requires `NSWorkspace.shared.frontmostApplication` to exist and not be terminated. Failure of either condition returns `Refusal.process`. Bundle identity, executable path, launch date and Security.framework running-code validation are checked afterward and have distinct refusal codes.

The saved refusal output is only `Fixture evidence refused: process`; it does not distinguish an absent frontmost application from a terminated one. The later observation of the expected bundle/path and active process is not contemporaneous evidence and cannot identify the failed predicate. The probe stopped before AX traversal and ScreenCaptureKit. No process-gate predicate was relaxed or retried. The exact predicate remains unresolved; a future authorized diagnosis needs bounded per-predicate diagnostics from the same observation, without caller-supplied PID/path substituting for OS-established identity.

For deterministic coverage, the unchanged ordered gate policy was extracted into a small Swift helper; production still builds its evidence from `NSWorkspace` and validates the live PID with Security.framework. Its synthetic tests cover a valid identity, absent/terminated process, wrong bundle or executable, missing launch date/signing evidence, stale PID or launch time, wrong window owner and mismatched session. They test policy behavior only and do not claim live process or window evidence.

## 8. Offline smoke-test failure

The old smoke scenario saved `label Ready` and expected `Workflow complete`. Stage 9's Quick Bar workflow route is deliberately read-only and accepts only `wait`, `wait for`, and `expect`; label and input actions are refused before desktop dispatch. A label workflow therefore cannot satisfy the old completion expectation.

The smoke now exercises a supported `wait` workflow and asserts the controller-owned read-only result. `scripts/smoke-workflows.js` retains explicit negative coverage proving label and scroll/input plans are blocked with zero frame or input dispatch. The test was updated to match existing workflow safety semantics; effectful behavior was not enabled to make it pass. `npm run smoke` passes.

## 9. Missing Stage 6 evaluation artifact

`docs/evaluation-results/stage6-cases.json` was absent from Git history, local refs/tags and the published qualification branch. An exact file existed untracked in the original local checkout. That file was copied byte-for-byte into the integration worktree and verified against the source with `cmp`; SHA-256 is `6761fdefaa12a980cb6792dd0babc52a055f5e28a3552a379227dd41066670a2`.

The restored version-1 artifact defines six planner cases, thirteen verifier cases and four fault cases. It contains case definitions, not fabricated run output. A sensitive-pattern scan found no credentials, local paths or email-like values. Because the file has no repository-history provenance, this local provenance is disclosed; it is retained as the exact existing artifact rather than regenerated or replaced with empty/dummy cases. The full suite now imports it successfully.

## 10. Shared controller and safety audit

| Area                     | Finding and disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Controller ownership     | The main command IPC could admit a legacy desktop command while the agent controller was active. It now rejects ordinary command admission while `AgentController.isRunning()` is true. The Stop IPC remains separate. Smoke coverage forces an active controller and verifies that a competing scroll never reaches the driver.                                                                                                                                                  |
| Native mutation drainage | `Access` previously requested drainage only for observations. It now passes `awaitDrain` for `press` and prevents even a snapshot from taking over while a press is pending. The macOS worker and Windows helper paths were tested through cancellation and their exit/close boundary; admission resumes only afterward.                                                                                                                                                          |
| Browser containment      | Loopback CDP is not an egress boundary, and arbitrary HTTP(S) navigation could reach network destinations without enforced containment. Main no longer injects the CDP backend into agent capabilities; AgentExecutor no longer falls back to opening arbitrary URLs with the OS browser. `open_url` and `navigate` fail closed with an explicit egress-boundary error. Managed browser skills remain disabled until a real enforced egress boundary is implemented and reviewed. |
| Persistence/recovery     | Intent-before-delivery, single-use approvals, uncertain-delivery non-replay and review-only recovery remain intact in the existing controller/journal tests. Receipts do not independently establish completion.                                                                                                                                                                                                                                                                  |
| Evidence and scopes      | The qualification probes remain isolated diagnostics. Windows HWND-surface digests do not prove composed visibility; the macOS ScreenCaptureKit path is fixture-window-only. Neither path was promoted into production evidence or activation.                                                                                                                                                                                                                                    |

## 11. Changes made

- Added main-process admission protection against legacy commands overlapping an active agent task, with smoke regression coverage.
- Kept cancelled `press` operations leased through native worker/helper drainage and added Access plus macOS/Windows adapter lifecycle regressions.
- Disabled agent-managed browser navigation in the application until egress is enforced; removed both Browser CDP injection and OS-browser fallbacks.
- Extracted the macOS probe's ordered process-identity policy for deterministic tests without changing its OS-derived evidence source or weakening its gate.
- Updated smoke coverage to exercise read-only workflow semantics and preserve fail-closed checks for label/input actions.
- Restored the exact existing Stage 6 case inventory from the original checkout.
- Added this consolidated report and updated the final status and Windows checkpoint links.
- No native fixture, capture, input, activation or Stage 9.3 operation was performed.

## 12. Tests and verification

| Check                                                                             | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --test`                                                                     | **639 tests: 636 passed, 0 failed, 3 skipped.** The skipped cases include Windows-only validation; skipped tests are not counted as Windows qualification.                                                                                                                                                                                                                                                                                                                                                                  |
| `npm run smoke`                                                                   | **Passed** after the read-only workflow correction and controller-overlap regression.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `npm run pack -- --config.directories.output=/tmp/vex-stage9-cross-platform-pack` | **Passed** for macOS arm64; temporary output removed. Product signing was skipped because no valid Developer ID identity was available.                                                                                                                                                                                                                                                                                                                                                                                     |
| Swift probe and fixture builds                                                    | **Passed** with `swiftc -swift-version 6 -warnings-as-errors -parse-as-library`; both outputs were arm64 Mach-O. No binary was launched.                                                                                                                                                                                                                                                                                                                                                                                    |
| macOS fixture metadata/signature                                                  | `plutil -lint` passed; ad-hoc fixture signature verification passed. This is not Developer ID product signing.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `node --test test/stage92-m3-probe.test.js`                                       | **9/9 passed**, including deterministic macOS process-gate policy tests using synthetic identity evidence.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Targeted changed-file Prettier check                                              | **Passed** for all integration-edited JavaScript files.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `git diff --check`                                                                | **Passed.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `npm run check`                                                                   | **Stopped at Prettier** before its test step: ten unchanged checkpoint files are unformatted: `app/agent/action-lifecycle.js`, `app/agent/agent.js`, `app/agent/native-fixture-contract.js`, `app/agent/outcome-monitor.js`, `app/controls/native-fixture-preflight.js`, `app/controls/windows.js`, `test/stage91.test.js`, `test/stage92-m3-contract.test.js`, `test/stage92-m3-lifecycle.test.js`, and `test/stage92-m3-native.test.js`. They were not mass-formatted. The full Node suite was run separately and passed. |
| Windows native/PowerShell validation                                              | **Not run / blocked by host toolchain:** `pwsh`, `dotnet`, `cl.exe` and `msbuild` are unavailable. Windows Release builds, UIA/WGC native compilation, PowerShell offline harness and staging integrity execution therefore remain unverified here.                                                                                                                                                                                                                                                                         |
| Physical qualification                                                            | **Not performed** in this integration task, as required.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

## 13. Known limitations

- The physical Windows timeout phase is unknown because its cited raw log was unavailable; source timing bounds alone cannot establish cause.
- The macOS refusal log reports only the combined process gate, not the exact predicate.
- Windows native build/harness verification requires a Windows toolchain/host.
- Agent-driven browser navigation is intentionally unavailable until egress containment is independently enforced.
- The Stage 6 case file's original local provenance is not represented in Git history.
- Repository-wide `npm run check` remains blocked by ten pre-existing formatting failures in unmodified files.

## 14. Physical qualification status

The earlier Windows checkpoint remains partial: the HWND-scoped physical surface attempt produced no digest. The earlier macOS checkpoint remains refused before AX/capture. This integration performed no physical attempt, did not repeat capture, did not send input, did not invoke AXPress/UIA Invoke, did not change permissions, and did not enable Stage 9.3. Deterministic tests and builds are not presented as physical qualification.

## 15. Remaining blockers

1. Establish the exact Windows timeout phase using sanitized diagnostics before any separately authorized physical follow-up.
2. Isolate the macOS process-gate predicate from independently sourced contemporaneous identity evidence before any separately authorized follow-up.
3. Run Windows Release builds, UIA/WGC tests, PowerShell validation and staging checks on an appropriate Windows host.
4. Implement and independently review enforceable browser egress containment before restoring managed browser skills.
5. Resolve the ten-file formatting baseline separately without expanding this integration's scope.
6. Preserve the Stage 6 case-file provenance note unless its source is established in repository history.

## 16. Recommended next steps

Use an authorized Windows build host for deterministic native/PowerShell validation first. Separately prepare bounded, sanitized phase diagnostics for both physical refusal paths. Any further physical attempt requires separate explicit authorization and must not be inferred from this integration report. Do not retry the Windows capture or macOS probe automatically. Keep native activation and Stage 9.3 disabled until the safety prerequisites, evidence scopes, platform builds and independently verified physical gates are reviewed.

## 17. Remaining-blockers investigation — 21 December 2026

This follow-up is based on integration checkpoint `739178d8a1b48f91fe3dde7e4edc936f94d3b148`. It preserves the checkpoint findings above and records additional offline investigation only. No physical attempt, fixture launch, native input, permission change, native activation or Stage 9.3 operation was performed.

The follow-up worktree is on `stage9-remaining-blockers`, branched directly from that checkpoint. The remote Windows and macOS qualification refs were rechecked at `7c96c14e13cf80e176b7818480fb083e283dd34b` and `b478b4e051a454840c626fa481035c42d5ebe903`, respectively. The original OpenSky checkout remains on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, with its existing remotes and dirty work preserved.

### Windows WGC timeout

The cited physical log `stage9-window-surface-physical-20261220T160716Z-e4e8a41e.log` is not present in the integration checkout, original checkout or this session's saved evidence. The available checkpoint report establishes that pre-capture scope checks passed, the bounded helper timed out without a digest/timestamp, and the runner drained. It has no operation-level timestamps, so the exact physical timeout phase is **not established**.

Source tracing confirms the reader starts its unchanged 500 ms deadline before opening the pinned helper. Its budget therefore includes local helper preflight/startup, request delivery, response processing and waiting for child close. The helper creates the HWND-bound capture item, device, frame pool and session before `StartCapture`; it then polls for a frame for at most 150 ms. After a frame, it bounds digest, explicit frame/session/pool close and final scope validation to 500 ms from capture start. Its exception output is generic, and its stderr is discarded by the reader. These bounds cannot prove whether the prior attempt stalled in startup, WGC initialization, frame acquisition, texture mapping/digest, scope revalidation or drainage. The source does not establish an unavailable frame or a target-window state change.

The reader now records a bounded, non-content transport phase (`helper-startup`, request write, waiting for response, response received, waiting for close, or helper closed) and elapsed milliseconds in timeout/refusal diagnostics. A synthetic regression verifies that a 500 ms timeout reports the last phase and still awaits the child close. This improves the next offline/authorized diagnostic record without changing the timeout, capture scope or helper binary. It cannot identify an internal WGC call that stalls after request delivery. To distinguish those calls, the native helper needs reviewed, static phase markers/timestamps, a refreshed helper hash pin, and Windows offline build/harness verification before any separately authorized physical attempt. No retry or timeout increase is justified by current evidence.

### macOS process refusal

The saved `stage9-macos-qualification/physical-run.log` was inspected and contains exactly `Fixture evidence refused: process`. It does not distinguish `NSWorkspace.shared.frontmostApplication == nil` from a terminated frontmost application. Later LaunchServices observations of the expected bundle/path, launch date and active state are not contemporaneous and cannot identify the failed predicate. The refusal occurred before AX window ownership, session/readback checks or capture.

The gate uses OS-derived `NSWorkspace` foreground identity, then checks the exact bundle identifier, symlink-resolved executable URL, non-nil launch date, and Security.framework running-code validity against the pinned requirement. Repeated reads compare PID plus launch date; AX nodes must have the same PID and the Ready/session values are rechecked. The source does not accept a caller-supplied PID or path as proof. LaunchServices metadata is not substituted for the live foreground process or code-validity checks.

The process policy now records distinct `frontmostUnavailable` and `processTerminated` refusal reasons; bundle, executable, launch-date and signing refusals retain their separate codes. Synthetic tests cover each refusal and valid identity, plus stale PID/start time, wrong owner and session. This clarifies future diagnostics without relaxing the gate. It cannot retroactively resolve the generic saved refusal; no physical retry was made. Any later authorized attempt would need the same-run refusal code plus privacy-safe evidence that each OS-derived predicate was evaluated, before AX or capture is considered.

### Independent audit of the three safety remediations

| Remediation | Source/test result |
| --- | --- |
| Legacy command admission | The ordinary command IPC rejects while `AgentController.isRunning()` is true. Read-only workflow runs use a separate admission check that rejects an active agent, active execution, busy/voice/review state or observation lease; normal workflow execution also remains controller-owned. `npm run smoke` passed the active-controller overlap case and verified that a competing scroll did not dispatch. No separate renderer channel for arbitrary desktop input was found in the main-process IPC surface. |
| Native cancellation/drainage | `Access` passes `awaitDrain` for a native press and does not replace a pending press with a snapshot. macOS cancellation waits for worker exit; Windows cancellation waits for helper close. The controller/lifecycle suite passed 45/45, including uncertain effects holding admission, cancelled press leases, worker/helper drainage, late observations and no replay after recovery. |
| Browser egress | Both production injection points use `browserCdp: null`; direct `navigate`/`open_url` actions fail closed. The executor now also refuses to launch or send native click/key/text/scroll/select input to recognized browser applications without enforced egress. Regression tests cover public, localhost, loopback, private-address, link-local metadata and redirect-path URLs, browser launch, and native browser input; no navigation or input dispatch occurs. Existing BrowserCDP local-server tests, including redirect and in-page interaction fixtures, passed 19/19 as component tests, not as evidence of an egress firewall. VEX-managed browser navigation and interaction remain unavailable. This closes the agent's direct-URL and recognized-native-browser-input paths; it is not an OS-level egress firewall and does not filter user-driven browsing or every unidentified browser-like application. Restoring managed browsing requires an independently reviewed boundary that controls redirects and subsequent requests, not merely a URL precheck or loopback CDP. |

### Formatting baseline

`npm run check` was rerun and stops at repository-wide Prettier before its Node test step. The exact failures remain the ten files listed in section 12: `app/agent/action-lifecycle.js`, `app/agent/agent.js`, `app/agent/native-fixture-contract.js`, `app/agent/outcome-monitor.js`, `app/controls/native-fixture-preflight.js`, `app/controls/windows.js`, `test/stage91.test.js`, `test/stage92-m3-contract.test.js`, `test/stage92-m3-lifecycle.test.js`, and `test/stage92-m3-native.test.js`. None is changed from the integration checkpoint; the follow-up's changed JavaScript files pass targeted Prettier. The script explicitly runs `prettier --check app scripts test package.json && node --test`, so these repository-wide baseline failures prevent the script from reaching tests. The full Node suite was run independently. Historical files were not reformatted.

### Windows validation availability and reproducible offline checklist

The current host is Darwin arm64. `pwsh`, `powershell`, `dotnet`, `cl.exe` and `msbuild` are all unavailable. No Windows native build, PowerShell harness, staging-map validation, Windows package build or Windows test was run here; macOS builds are not evidence of Windows compilation. On an enrolled Windows development host, run the following offline checks in a PowerShell session and an x64 Visual Studio Developer shell. Keep all outputs outside the checkout:

```powershell
$out = Join-Path $env:TEMP 'vex-stage9-offline'
New-Item -ItemType Directory -Force $out | Out-Null
dotnet build .\test\fixtures\native-m3\windows\VexNativeTestFixture.csproj -c Release -warnaserror -o (Join-Path $out 'fixture')
dotnet build .\test\fixtures\native-m3\windows-probe\VexFixtureUiaProbe.csproj -c Release -warnaserror -o (Join-Path $out 'uia-probe')
cl /nologo /std:c++20 /W4 /WX /O2 /MT /EHsc /Fo"$out\" /Fe"$out\VexFixtureWindowSurface.exe" .\test\fixtures\native-m3\windows-surface\main.cpp d3d11.lib dwmapi.lib bcrypt.lib windowsapp.lib user32.lib
pwsh -NoLogo -NoProfile -File .\test\fixtures\native-m3\windows-surface\harness.test.ps1
node --test
npm run check
```

Before any use of the staging template, independently review updated source-overlay and binary pins; then run `stage.ps1` in its default mapping-only mode with the reviewed candidate/baseline/Node digests and artifact root. Do not pass `-Apply`, do not invoke `collector.ps1 -CaptureWindowSurface`, and do not launch the physical fixture as part of this offline checklist. The template's mapping-only invocation is:

```powershell
pwsh -NoLogo -NoProfile -File .\test\fixtures\native-m3\windows-surface\stage.ps1 `
  -CandidateSha256 <reviewed-candidate-sha256> `
  -BaselineSha256 <reviewed-baseline-sha256> `
  -NodeSha256 <reviewed-node-sha256> `
  -ArtifactRoot <reviewed-artifact-directory>
```

### Follow-up verification

| Check | Result |
| --- | --- |
| `node --test` | **641 tests: 638 passed, 0 failed, 3 skipped.** The skips remain platform-specific and are not Windows qualification. |
| Focused window-surface, process-gate and command tests | **21/21 passed**, including transport-phase timeout diagnostics, the synthetic macOS identity policy, and browser launch/native-input refusal. |
| Shared controller, contract, recovery and drainage tests | **45/45 passed.** |
| Browser CDP and agent workflow tests | **19/19 passed** against the existing local test fixtures. No production egress boundary was exercised. |
| `npm run smoke` | **Passed**, including active-controller admission, read-only workflows, cancellation and renderer paths. |
| `npm run check` | **Failed at Prettier** on the same ten unchanged checkpoint files listed above; Node tests are therefore not invoked by this command. |
| Changed-file Prettier | **Passed** for changed JavaScript. |
| Swift 6 warnings-as-errors builds | **Passed** for the macOS probe and fixture; both outputs were arm64 Mach-O and were not launched. |
| `npm run pack -- --config.directories.output=/tmp/vex-stage9-remaining-blockers-pack` | **Passed** for macOS arm64; signing was skipped because no valid Developer ID identity was available. |
| Windows validation matrix | **Not run**; required toolchain is unavailable on this host. |
| Physical qualification | **Not performed**, as required. |

### Remaining physical evidence and readiness

The Windows timeout still requires evidence that distinguishes helper startup, WGC item/device/session initialization, frame acquisition, digest/map work, teardown and helper close. The current JS diagnostic narrows only transport-level timing; native phase instrumentation and a newly reviewed/pinned build are prerequisites before any future attempt. The macOS saved output cannot identify the old refusal predicate; the new distinct codes are synthetic-policy-tested but have no live OS observation. Windows native builds and PowerShell offline checks also remain pending on a Windows host. Managed browser navigation remains disabled pending enforced egress and redirect containment. Repository-wide Prettier remains blocked by the ten unchanged paths.

**Decision: B — implementation stable for offline integration; physical qualification remains blocked by identified prerequisites.** The available offline fixes and regression suites pass, but Windows validation is unrun and both physical failures lack sufficient contemporaneous evidence. Before separately authorized physical review, require the Windows offline build/harness and pin checks, same-run phase diagnostics for WGC, and per-predicate macOS refusal evidence. Native activation and Stage 9.3 remain disabled.
