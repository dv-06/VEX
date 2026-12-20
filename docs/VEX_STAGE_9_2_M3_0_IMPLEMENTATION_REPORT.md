# VEX Stage 9.2 M3.0 implementation report

## Scope and result

M3.0 adds a versioned data contract for one dedicated native test fixture action, plus deterministic validation tests. The contract is isolated from the controller, executor, workflows, Guard, journal and native adapters. M1/M2 routing, production dispatch and model action schemas were untouched. The fixture was neither built nor launched.

## Contract

Version 1 supports only `record_test_marker` for fixture `vex-native-test-marker`. Its fixed target is the **Record test marker** control with role **Button** and automation ID `vex.native-fixture.record-test-marker`. The manifest pins separate macOS and Windows build labels and the exact executable names `VexNativeTestFixture` and `VexNativeTestFixture.exe`. These are contract constants for the future fixture, with OS-level identity attestation still to be qualified.

The CommonJS module validates requests, fixture identities and baseline observations independently. The prepared action binds them to the same fixture session and derives its only semantic argument, the marker, from the baseline. It requires the exact `Ready · <marker> · 0` state and describes `Recorded · <marker> · 1` as the expected state. An already-recorded baseline is refused.

The validators require positive PID, adapter generation and capture sequence, ordered nonnegative integer capture bounds in monotonic microseconds, and bounded lowercase ASCII identifiers. Requests, correlation references and runtime identities have explicit length bounds. Duplicate IDs are refused within a record and across assembled records, with the repeated fixture-session field required to match. Unknown fields, unsupported versions, accessors, proxies, non-plain records and executable values are rejected. The public records contain fresh frozen data copies, including nested records. No live handles, approval tokens or callbacks enter the values. [Contract](../app/agent/native-fixture-contract.js)

Read-only observation, pure preparation, approval references, durable intent references, delivery receipts and independent readback have distinct data shapes. Approval and intent shapes are documentation for later stages and convey no authority. The only operations exported are validators and pure preparation. The tripwire compiles and executes the actual contract source with every import except `node:util` denied and throws on access to guard, native, execution, browser or input capabilities. [Contract tests](../test/stage92-m3-contract.test.js)

## Verification

Executed on the macOS development host with Node v24.23.0.

| Command | Result |
| --- | --- |
| `node --test test/stage92-m3-contract.test.js` | 10 passed, 0 failed, 0 skipped |
| `node --test test/{stage92,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` | 58 passed, 0 failed, 0 skipped. Matches the post-remediation baseline. |
| `node --check app/agent/native-fixture-contract.js` and `node --check test/stage92-m3-contract.test.js` | Passed |
| `git diff --check` | Passed |

The tests prove data validation and isolation. They do not establish native target identification, observation freshness, approval, persistence, activation, readback, causal verification, packaged integration or physical qualification on either OS. No browser trial, application launch or native interaction was performed.

## Repository preservation

Preflight confirmed `<repo>`, branch `vex`, HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, 46 unstaged tracked paths, 2,606 insertions and 446 deletions in the tracked diff, 125 untracked paths and an empty staged diff. Captured the complete status, tracked diff statistics and digest, staged diff and baseline untracked checksums.

Final branch, HEAD, tracked diff, staged state and all 125 baseline untracked file checksums matched preflight. The status adds exactly these three untracked files, for 128 untracked paths total.

- `app/agent/native-fixture-contract.js`
- `test/stage92-m3-contract.test.js`
- `docs/VEX_STAGE_9_2_M3_0_IMPLEMENTATION_REPORT.md`

Existing work was preserved. Nothing was staged, committed or pushed. M3.1 and later milestones await separate authorization.
