# VEX Stage 9.1-PV controlled physical and packaged validation

## Decision

The unsigned macOS package built successfully. **Packaged physical and offline qualification are blocked.** Under the validated isolation policy the main executable started far enough to expose DevTools, but Chromium renderers failed sandbox initialization. The Quick Bar and workspace did not become available for supervised testing. The launcher stopped at that boundary and retained the Chromium and isolation protections. Windows was not tested. Autonomous execution remains NO-GO.

## Preflight and package

Host reported Apple M4, Mac16,12, arm64, 17,179,869,184 bytes RAM, macOS 27.2.1 build 26B131. Built VEX 0.7.0, bundle ID `app.opensky.desktop`, Electron 45.7.0, unsigned Darwin arm64. `app.asar` SHA-256 was `29d8e6a0cd5e7a41319c545ec6e74b7c58fa4f0bef2180531dbe37a38c711e3c`. [Build log](<temporary-directory>/pack.log)

Reviewed AGENTS, the Stage 9 and 9.1 reports, the command/controller entry, guarded CDP and option paths, readback, Downloads implementation, and macOS/Windows adapter boundaries. Package output and a separate home, Downloads directory and Electron profile were created under `<temporary-directory>`. The packaged process was launched with a cleared environment, explicit temporary `HOME` and `--user-data-dir`, denied reads/writes under the personal home, and a deny-network sandbox with a localhost DevTools listener exception. The managed browser profile would resolve under the isolated Electron user data path. No personal Downloads was inspected. A separate Node preflight confirmed the temporary home resolution and an outbound connect to the test Ollama endpoint failed with `EPERM`. Installed host model inventory and normal host Ollama availability were not inspected. The tested process could not use that endpoint or a personal model directory. The application did not reach a state where inference/download attempt counters could be verified. [Isolation preflight](<temporary-directory>/isolation.log)

## Physical matrix

Counts use the test groups below as units. The sandbox parser retry is harness setup and does not count as an application test. Approval and readback are unavailable for every unexecuted group.

| ID | Preconditions and action | Expected | Observed / evidence | Result |
| --- | --- | --- | --- | --- |
| MAC-01 | Start package binary with isolated HOME/profile and outbound deny. Observe only test DevTools endpoint. | Ready Quick Bar and workspace without model dependency | Main process printed DevTools endpoint. Renderer sandbox initialization and process-singleton socket binding reported operation not permitted. No ready renderer, approval or skill readback. [Startup log](<temporary-directory>/startup-v2.log) | BLOCKED |
| MAC-02 | Ready package and dedicated local fixture. Navigate valid HTTP/HTTPS and test malformed/scheme, redirects, timeout, stale tab/document and browser unavailability. | Scoped approval, exact fresh URL or fail-closed status, no replay | Startup prerequisite unavailable. No browser input. | NOT TESTED |
| MAC-03 | Ready package and dedicated select fixture. Exercise unique, duplicate, disabled, changed or reverted options and unavailable readback. | Only independently retained selection is verified | Startup prerequisite unavailable. | NOT TESTED |
| MAC-04 | Ready package and synthetic Downloads. Exercise empty, populated, missing, denied, bounded and replaced directories, hidden/symlink entries and cancellation. | Scoped read-only listing from synthetic root | Synthetic directory prepared. No listing submitted. | NOT TESTED |
| MAC-05 | Ready package with dedicated permission and interruption scenarios. Exercise AX, recording, managed browser denial, Stop, Take Over, interruption and restart. | Approval invalidation, input release and unresolved recovery | No permissions changed or physical input sent. | NOT TESTED |
| OFF-01 | Ready package with external network blocked and Ollama inaccessible. Use Quick Bar and Downloads, discover the skills, and attempt disconnected navigation. | Local behavior works and no provider fallback | Network deny verified separately. Package did not reach ready state; no skill was invoked. | NOT TESTED |
| WIN-01 | Physical Windows host or authorized remote environment, native packaged build, isolated profile/home, managed browser and permission fixtures. Run Windows startup, browser, option, Downloads and safety groups. | Platform-specific independent verification and safe denial | No authorized Windows host, no Windows package built and no Windows execution. | NOT TESTED |

**Physical groups: 7 total, 0 PASS, 0 FAIL, 1 BLOCKED, 6 NOT TESTED.** One application launch reached the blocked environment boundary. There were zero physical skill attempts. The earlier launcher invocation failed because the local sandbox address syntax requires `localhost` rather than a numeric host. That harness setup error was corrected without touching VEX. [Initial setup error](<temporary-directory>/startup.log)

### Blocker and performance

Packaging completed. The blocking failure is at the boundary between the validation isolation wrapper and Chromium process isolation. It was observed once with the corrected policy. It blocks all dependent checks and does not establish a defect in ordinary packaged startup or a controller failure. The validation stopped with security controls in place. For a separate rerun, provision a disposable OS account or isolated VM with network isolation outside Electron's per-process sandbox, a synthetic Downloads root, and an installed managed browser. First reproduce normal renderer startup with Chromium's sandbox enabled. Re-run the matrix only after isolation and readiness are independently established. Windows additionally needs a real authorized host, platform package, UIA/capture and mixed-DPI fixtures, plus safe elevated and secure-desktop denial cases.

Ready startup time, steady idle RSS, packaged workload memory, navigation/selection/list latency, cancellation responsiveness and fresh-readback latency are unavailable. A DevTools listener is insufficient as a readiness or performance endpoint. No screenshot was captured.

## Automated safety regressions

- `node --test test/{stage1,stage3,stage4,stage83,stage91}.test.js` passed **33/33**. Covers controller approval, uncertain delivery, guard behavior, outcome mismatch, and Stage 9.1 no-model skill boundaries. [Focused log](<temporary-directory>/focused.log)
- `node scripts/stage1.cjs 30` passed **870/870** local fixture trials. [Trial ledger](<temporary-directory>/stage1.json)
- `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` passed **five browser fixture rounds**. The harness groups all five rounds into one test case. [Browser log](<temporary-directory>/stage2.log)

These checks use mocks or local synthetic pages and do not substitute for physical device and packaged evidence. No production sources or tests were changed.

## Gates and preservation

| Gate | Decision |
| --- | --- |
| A — macOS packaged physical | NO-GO. Blocked at controlled packaged cold startup. |
| B — Windows packaged physical | NOT TESTED. No authorized Windows environment. |
| C — Packaged offline operation | NO-GO. Environment deny confirmed; product usability unverified. |
| D — Supervised capability | NO-GO for qualification on either platform. |
| E — Autonomous execution | NO-GO. |

Branch `vex` stayed at `a0eab1ae52380d5a20ff2f8cadf282f932c38510`. Baseline had 45 unstaged tracked modifications, 113 untracked files and no staged changes. Final inventory has 45 unstaged tracked modifications, 114 untracked files and no staged changes. The tracked diff hash is unchanged and pre-existing untracked file checksums were verified. This report is the only repository addition. No model, prompt, default, dependency, schema, production behavior or normal account permissions were changed. No commits or pushes. Stage 9.2 was not begun.
