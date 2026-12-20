# VEX Stage 9.2 M3.1 implementation report

## Scope and status

M3.1 implements a pure fixture preflight and an isolated read-only Access entry. The validator and lease behavior passed fixture tests. Live fixture preflight is blocked on both macOS and Windows because the existing adapters cannot attest the required identity and baseline. Neither adapter starts a worker or helper when asked for the unavailable fixture read. Other platforms remain ineligible.

The scope ends before approval, journal, durable intent, activation, post-action readback and qualification. Nothing routes user commands, saved workflows or model actions to this boundary.

## Guard audit

Legacy `execute → Guard.before` can review a step, capture frames, consult callbacks and activate a centered control via `Access.run("press")`. macOS reaches AXPress after checking the saved element and live foreground. The Windows helper reaches UIA Invoke after a host commitment and live rechecks. The controlled executor records intent before this delegation, while legacy Guard calls can reach activation without controller intent. Main can park VEX, align or move the pointer, click, type or send a key in adjacent delivery branches. Guard also manages mutable observation state and can show a label overlay. Stop can release previously held native input. None of these paths is needed by the new preflight. Existing Guard and delivery behavior was preserved. [Guard](../app/controls/guard.js#L168) · [Main batch](../app/main.js#L790) · [Controller](../app/agent/agent.js#L453) · [AX activation](../app/controls/mac.js#L400) · [UIA activation](../app/controls/windows.js#L222)

## Boundary and identity checks

`preflightNativeFixture(request, observation, trustedScope)` is a standalone, synchronous, data-only Guard boundary with no reader or executor dependency. It reuses M3.0 request, identity and baseline validation. The host scope independently supplies the expected exact identity, foreground display ID, adapter generation, sequence floor, earliest eligible capture and current monotonic time. Prepared evidence binds version and fixed fixture/action, process PID and process-start instance ID, window instance, session, target ID/name/role, platform, display, observation ID/generation/sequence and exact Ready baseline.

The provider envelope must represent a complete exact-ID search in the foreground window, with exactly one visible, enabled match. It rejects missing or ambiguous evidence, changed identity or display, unknown fields, handles, coordinate fields and callback-bearing records. It rejects captures from another generation, at or below the sequence floor, before the eligible interval, from the future, or more than 500 ms old from capture start. The 500 ms limit is a conservative fixture-only validation choice. The caller must use the same host monotonic time domain for both scope and capture metadata. Frozen successful values contain only validated copies. Frozen rejections use fixed reason codes. A success indicates valid supplied evidence and carries no approval or dispatch authority. [Preflight](../app/controls/native-fixture-preflight.js) · [M3.0 contract](../app/agent/native-fixture-contract.js)

`Access.observeFixture(signal)` selects only the dedicated `fixtureSnapshot` method on an adapter configured for drainage. It uses the existing F3 cancellation and exclusive observation lease. A late response after abort is discarded and competing observation or delivery remains blocked until the adapter promise settles. Generic snapshots are never substituted. The standalone validator is deliberately disconnected from main and controller; a future qualified reader must attest data before supplying it. [Access](../app/controls/platform.js)

## Platform limits

- **macOS.** The existing worker can read current AX window and controls and performs ownership and foreground checks internally. Its returned snapshot lacks pinned executable/build and process-start attestation, fixture session and status, and completeness for an exact stable fixture ID. No fixture command was added to the worker. The current adapter rejects before starting it. Existing mocked worker-exit drainage tests still pass. [AX snapshot](../app/controls/mac.js#L432) · [Worker](../app/controls/worker.js)
- **Windows.** The existing helper checks foreground ownership and returns control metadata. Generic UIA traversal and the geometry probe cannot establish the dedicated fixture's build/process-start identity, exact Automation ID uniqueness or session-bound baseline. The helper's protected press path was left intact and is unreachable here. No fixture helper command was added. Existing mocked helper-close drainage tests still pass. [UIA traversal and probe](../app/controls/windows.js#L175) · [Helper lifecycle](../app/controls/windows.js#L377)

The new mocked Access tests show cancellation and retention of admission until settlement for both fixture shapes. The provider claims of completeness, identity and freshness used in these tests are synthetic. Actual OS identity binding, stable control IDs, capture-clock mapping and physical AX/UIA drainage remain unqualified. No package, fixture application, browser or native interaction was run.

## Verification

| Command | Result |
| --- | --- |
| `node --test test/stage92-m3-native.test.js` | 10 passed, 0 failed, 0 skipped |
| `node --test test/stage92-m3-contract.test.js` | 10 passed, 0 failed, 0 skipped |
| `node --test test/{stage92,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` | 58 passed, 0 failed, 0 skipped |
| `node --check` on the three touched JavaScript files and `git diff --check` | Passed |

The effect tripwire loads the actual validator with an import allowlist and throwing Guard, AX/UIA, pointer, keyboard, executor, CDP, approval and journal stubs. Both accepted and rejected evidence produced zero calls. Access tests prove the live adapters refuse without spawning and mock readers do not fall back or permit overlapping delivery during cancellation. M3.0 and M1/M2 tests passed without changes to existing tests. [M3.1 tests](../test/stage92-m3-native.test.js)

## Repository state

Preflight confirmed `<repo>`, branch `vex`, HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, 46 unstaged tracked paths, 2,606 insertions and 446 deletions, 128 untracked paths and an empty staged diff. All three M3.0 files were present. Captured the full status, tracked and staged diff statistics, and untracked checksums.

The only existing file edited was `app/controls/platform.js`, already unstaged at preflight. A before/after comparison confirms the scoped fixture observation entry and timeout selection. Added `app/controls/native-fixture-preflight.js`, `test/stage92-m3-native.test.js` and this report. The final status added exactly those three untracked paths. All 128 pre-existing untracked checksums matched. Branch, HEAD and the empty index diff matched preflight. Existing work was preserved, and nothing was staged, committed or pushed. M3.2 awaits separate authorization.
