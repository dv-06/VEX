# VEX Stage 9.2 remediation report

## Result

F1–F3 passed fixture verification. The requested suite recorded **58 passed, 0 failed, 0 skipped** on Node v24.23.0, compared with the historical baseline of 50 passing tests. The separate Windows adapter suite recorded **11 passed, 0 failed, 1 skipped**. The skipped case would compile the UI Automation helper on Windows.

## Findings and changes

| Finding | Root cause | Change |
| --- | --- | --- |
| F1 | `runTask` acquired ownership before task initialization, but its cleanup only covered work after initialization. A synchronous task-state update listener could throw and leave the controller active. | `app/agent/agent.js` puts initialization inside the ownership cleanup path and rethrows the original initialization error. Escape cleanup runs only if Escape setup was attempted, and ownership remains held through cleanup. A task-state listener that throws after inserting a state entry can still leave that entry in history. Existing task-state semantics are preserved. |
| F2 | Quick Bar captured an epoch before awaiting the cursor, then admitted work without checking it again. The observation checkpoint checked scope before awaiting the cursor, and an old result could overwrite a later status. | `app/main.js` and `app/workflows.js` check the epoch and scope after the cursor await and guard status publication with both the epoch and the most recent status revision. `app/agent/agent.js` rechecks admission immediately before acquiring ownership and checks cancellation and scope before advancing or reporting success. Sender validation and the read-only route remain in place. |
| F3 | Read and match callbacks omitted the task signal. The native adapter deadline could trigger cancellation while native work was still active. | `app/workflows.js`, `app/main.js` and `app/controls/guard.js` pass the task signal to native snapshot and match calls. `app/controls/platform.js` holds a separate observation lease through adapter settlement and declines competing native Access operations, including replacement snapshots. `app/main.js` also checks that lease at Quick Bar command, local batch and controller entry points. `app/controls/platform.js` and `app/controls/windows.js` add drainage handling for these observations. |

## Ownership and cancellation

Stop before admission invalidates the request without creating a controller task. Stop after admission aborts the owned task. Late native results cannot advance the cancelled task, and stale Quick Bar results cannot replace a newer status.

The controller still bounds each read-only step at four seconds and releases controller ownership when the run ends. The adapter timers request cancellation separately. Native Access remains blocked while an observation is outstanding, even after the controller and Quick Bar request return. No timer is taken as evidence that native work stopped. If the adapter never confirms settlement, native Access fails closed while the application stays responsive.

| Platform | Cancellation and drainage |
| --- | --- |
| macOS | Snapshot and matching keep their 310 ms and 520 ms adapter limits. A cancellation sets the worker's shared abort flag, requests worker shutdown and retains the existing 500 ms forced termination request. Late messages are discarded after cancellation. An uncancelled response confirms the read completed, and a cancelled observation keeps the lease until worker exit. A mocked worker verified that a late response did not release it. |
| Windows | The Access limit remains 2,000 ms with an existing 1,850 ms helper timeout. Cancellation requests helper termination and ignores late data. The lease stays held until the child emits `close`, which also covers closure of the helper's stdio. A mocked child verified that a kill request and an `exit` event did not release the lease before `close`. |
| Linux and other adapters | Read-only native observation through this route is unavailable because drainage was not established. The workflow cannot verify a native expectation on those adapters. |

The macOS and Windows claims describe the implemented, fixture-tested adapter contracts. No packaged validation, real AX or UIA provider interruption, physical input, Brave or other browser launch was performed. Guard input delivery, native activation, voice and workspace workflow routing, M3 and Stage 9.3 are outside this change.

## Verification

- Added eight focused regressions in `test/stage92.test.js` and strengthened the slow-observation fixture. They cover synchronous initialization failure, error identity, competing admission, Stop and recovery, pre- and post-admission cancellation, epoch changes, stale status suppression, signal propagation, controller and adapter deadlines, native lease release, and mocked macOS and Windows drainage.
- `node --test test/{stage92,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` — 58 passed.
- `node --test test/windows-controls.test.js` — 11 passed, 1 Windows-only check skipped on macOS.
- `node --check` passed for all seven touched JavaScript files. `git diff --check` passed and `git diff --cached --quiet` confirmed an empty index diff.

## Repository state

Repository `<repo>` remained on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. The initial status showed 46 tracked files with unstaged changes and 123 untracked files. The initial tracked diff summary showed 2,486 insertions and 424 deletions.

Existing work was preserved. The final `git status --short -uall` retains all initial entries and adds only this report, for 46 tracked files with unstaged changes and 124 untracked files. The seven JavaScript files named above were already present in the initial inventory. No dependency or existing report was edited. Nothing was staged, committed or pushed.
