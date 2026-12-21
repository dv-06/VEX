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
