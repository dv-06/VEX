# VEX Stage 9.1-PV.3 supervised physical validation

## Result

**The packaged read-only Downloads skill passed three cases on the existing Mac.** Packaged browser navigation and option selection were blocked before dispatch. The full PV.3 skill set remains unqualified. No browser actions, native inputs, model calls, autonomous workflows or Windows tests were performed.

## Preflight and environment

- macOS 27.2.1, build 26B131, Apple M4 Mac16,12, 16 GiB. Existing unsigned VEX 0.7.0 arm64 package, Electron 45.7.0 and Chromium 156.0.8078.129. Reused the PV.2 package with `app.asar` SHA-256 `29d8e6a0cd5e7a41319c545ec6e74b7c58fa4f0bef2180531dbe37a38c711e3c`.
- Reviewed the implementation, physical validation and PV.1 remediation reports. Traced `skills.js`, `AgentController`, approval, CDP launch/target binding, `OutcomeMonitor`, the existing fixture harness and Stage 9.1 tests.
- Checked process inventory before launch and after cleanup. No pre-existing VEX process was found. The Git status digest and tracked diff digest matched PV.2.
- Used the package binary directly with Chromium sandboxing enabled, a nonforwarding localhost proxy, explicit temporary user-data/cache flags, and a minimal environment. No permission, network, firewall or login settings changed. A matching Electron preflight verified `os.homedir()`, Electron app data, userData and Downloads inside the temporary root. The fixture root was `<temporary-directory>/home/Downloads`.
- The packaged workspace received only its supported `agentRunTask` IPC with `{goal:"skill list Downloads", ephemeral:true}`. No approval was fabricated. Read-only listing is classified as approval not required. Packaged startup was measured from process spawn through both renderer targets being present and the workspace being DOM-ready with its preload bridge, at 520 ms and 477 ms on the two launches. Process exit was via normal VEX quit IPC, code 0 both times.

## Packaged skill evidence

Times are UTC from the run. The harness compared the synthetic directory entries and fixture content/metadata before and after each operation. Returned metadata was checked separately from controller completion. The test harness verified synthetic file contents to detect changes. The VEX skill uses directory enumeration and returns file names/types.

| Test | Command and fixture | Expected | Observed | Result |
| --- | --- | --- | --- | --- |
| FILE-01 | `skill list Downloads`, empty synthetic directory, 2026-12-20 03:00:07.222 | 0 files, no truncation | COMPLETED, 0 files, truncation false, unchanged fixture | PASS |
| FILE-02 | Same command, two ordinary synthetic files, a subdirectory, a hidden file, a symlink and synthetic `credentials` and `.key` names, 03:00:07.232 | Only two ordinary files | COMPLETED, 2 files, only those names, truncation false, unchanged fixture | PASS |
| FILE-03 | Same command after adding 110 ordinary synthetic files, 03:00:07.257 | Cap at 100 unique file entries, flag truncation | COMPLETED, 100 unique synthetic files, truncation true, unchanged fixture | PASS |
| NAV-01 | Planned `skill navigate <loopback fixture>/ready` and denial/cancellation variants | Attempt-scoped approval, exact URL and fresh observation | Managed browser launch withheld due to egress isolation blocker. No approval or dispatch. | BLOCKED |
| OPT-01 | Planned `skill select {"control":"Period","option":"Annual"}` on unique, duplicate, disabled, changed-option and changed-document fixture routes | Exact option readback or fail-closed denial | Managed browser launch withheld. No approval or dispatch. | BLOCKED |
| REC-01 | Quit and relaunch with a fresh temporary profile, observe and quit | No replay in the new profile | Both exits code 0. New profile attempt journal empty. | PASS within fresh-profile scope |
| REC-02 | Stop/Take Over and restart with unresolved mutation | Pending authorization invalidated, no replay | No safely eligible mutation was started. | NOT TESTED |

Sanitized SQLite evidence from the disposable first profile after shutdown showed exactly three `list_directory` attempts, each `phase=settled`, `approvalState=not_required`, `dispatchState=read_only`, `verificationState=VERIFIED_SUCCESS`. A fresh profile had zero attempts. A fresh profile cannot establish recovery of an unresolved attempt from an older profile.

The managed browser is a separate Brave process. `BrowserCDPBackend.ensureStarted` supplies a distinct user-data directory and disables background networking/sync, but does not propagate the parent Electron proxy flag. Startup flags do not establish an outbound deny for Brave. There was no verified supported local-only policy for that separate process on this account under the brief's constraints. The existing HTTP fixture harness was inspected; its navigation and select fixtures did not need to be served once dispatch was blocked. In the Electron-only run the local proxy refused six requests without forwarding them, and the test local-provider endpoint recorded zero requests. This is not system-wide offline qualification. No wrong target, stale-target dispatch or false success was observed in the executed read-only cases. Browser verification was not exercised.

## Gate decisions and cleanup

| Gate | Decision |
| --- | --- |
| Read-only file listing | PASS for synthetic empty, filtered and bounded cases. No actual Downloads access. |
| Browser navigation | BLOCKED |
| Browser selection | BLOCKED |
| Browser approval enforcement | BLOCKED. Read-only journal correctly required no approval. |
| Fresh readback | PASS for observed read-only directory result. Browser readback BLOCKED. |
| Stop / Take Over | NOT TESTED |
| Restart recovery | Fresh-profile non-replay observed. Unresolved-attempt recovery NOT TESTED. |
| Overall PV.3 | PARTIAL. Full supervised physical qualification remains NO-GO. |

Both test launches quit normally. Post-run process inventory found no VEX test process/helper. The temporary root and raw logs were deleted following verification. Only this sanitized report is retained. Normal profile and Downloads paths were not used. No fixture HTTP server or managed browser process was started.

Branch `vex` and HEAD `a0eab1ae52380d5a20ff2f8cadf282f932c38510` were unchanged. Git status hash before and after execution was `02114f6adc896e91b95e357858b9ce0967c3f0dcad4f5b6fe9fb62bab3e23620`. The tracked diff hash remained `8eb51368a5ee80c590acb999914ee3ec6ab63d9f46faa64a7c254cdb252e4f0b`. After adding the requested report, the inventory remained at 45 unstaged tracked modifications and increased from 116 to 117 untracked paths. No staged changes, commits or pushes. Stage 9.2 was not started.
