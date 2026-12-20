# VEX Stage 9.2 M1 and M2

**Completed M1 and M2 in the fixture-qualified scope. M3 was untouched.** No physical dispatch, model inference or browser execution was performed. The Quick Bar saved-run route supports the approved read-only subset. Existing non-migrated entry points retain their current behavior.

## Baseline and scope

Preflight confirmed `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`, 45 unstaged tracked files (2,324 insertions, 419 deletions), 120 untracked paths and no staged changes. Captured the path inventory and tracked diff digest before editing. Reviewed AGENTS, the [convergence plan](VEX_STAGE_9_2_WORKFLOW_CONVERGENCE_PLAN.md), workflow and controller paths, the Guard map matcher and the relevant existing tests.

## M1 compiler

`app/workflows.js` reuses legacy compilation and binding. It produces an in-memory v1 plan with source version 0, normalized name, parser/adapter versions, SHA-256 digest of the definition name and raw saved lines, stable digest/index IDs, and typed action/payload objects. Parameter values do not change definition identity. The legacy runner still receives its original bound steps. The new plan is compiled alongside that path. Compilation writes no storage and dispatches nothing.

The existing v0 load, listing, normalized names, accepted legacy binding syntax, literal values, parser restrictions and eight-step maximum remain. Tests verified unchanged v0 bytes and rejection of malformed or unsupported commands, excess steps and extra inputs.

## M2 Quick Bar ownership and safety

The Quick Bar recognizes saved-run requests before regular command handling, checks the sender and rejects competing desktop work. It validates the entire plan for `wait`, `wait for` and `expect` before controller submission. Unsupported plans are rejected with no legacy or model fallback. Legacy definition management and voice, workspace, provider, numbered and direct shortcut routes were not migrated. Competing legacy batches are denied while a read-only run owns admission.

`AgentController.runTask` owns task state, abort and the existing Escape lifecycle. Pending mutation recovery blocks this route before execution, without opening CDP to observe a previous browser attempt. There is no effect adapter, intent record or approval request for a read-only observation. Existing controller task-state persistence remains.

The capabilities passed to the controller are limited to native observation map, target match and takeover checks. No call to `Guard.before`, AgentExecutor or browser adapters is needed. The route does not send AX/UIA activation, pointer, key, form, clipboard, file or shell mutations, open apps, record, scroll, run chords or type. A plain wait preserves the 400 ms wait and frequent cancellation checks. `expect` performs one observation. `wait for` retains 150 ms pauses and a four-second deadline that covers slow adapter calls. Current window scope and exact unique matches remain mandatory. Insufficient evidence and deadlines produce partial outcomes. Stop and takeover prevent continuation. A late observation cannot publish verified completion.

## Verification and limits

- `node --test test/{stage92,workflows,stage1,stage3,stage4,stage83,stage91}.test.js` passed **50 tests**, including **7 new** Stage 9.2 cases. The suite exercises actual legacy v0 loading, controller ownership, immediate expectation, elapsed wait, ambiguous/stale/missing evidence, wrong-window rejection, duplicate admission, slow observation deadline, Stop, takeover and no fallback.
- `node --check app/main.js`, `node --check app/workflows.js`, `node --check app/agent/agent.js` and `git diff --check` passed.
- The full suite and browser trial runners were skipped to avoid launching managed Brave. Historical regression counts are not new results. Packaged Quick Bar interaction, physical native observation and Windows host behavior were not exercised. A slow underlying read can still finish after the controller deadline, but its result cannot advance the run.

Changed `app/workflows.js`, `app/agent/agent.js` and `app/main.js`. Added `test/stage92.test.js` and this report. No dependencies, data schema or existing tests changed. No named activation, Guard delivery refactor, browser execution, legacy effectful route retirement or Stage 9.2 M3 work was performed.

Final branch and HEAD matched preflight. The final inventory has 46 unstaged tracked modifications and 122 untracked paths, with no staged changes. The status delta is the newly modified workflow source and the two new files above. The controller and main entry were already dirty at preflight and received only the scoped edits described here. Final tracked diff summary is 46 files, 2,486 insertions and 424 deletions. No existing work was discarded, and nothing was staged, committed or pushed.
