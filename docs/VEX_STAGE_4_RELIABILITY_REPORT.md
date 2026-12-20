# VEX Stage 4 native reliability

19 December 2026 · macOS arm64 · branch `vex`

## Initial assessment

| Area | Starting implementation and gap |
| --- | --- |
| macOS Accessibility and input | The AX worker retained window and element identities and checked focus, geometry, hit-testing and permission before activating controls. Quartz supported clicks, scrolling, Unicode and chords. Raw keyboard dispatch lacked a focused-control identity. Mouse and Unicode pairs could skip the release if a down call threw. |
| Windows UI Automation and input | The UIA helper used runtime element identities, window and process identity, a physical-pixel hit test and an invocation handshake. Windows typing checked the foreground handle per code point. It did not check focus moves between controls inside one window, and mouse delivery used a void API. Some agent launch paths still used the macOS launcher. |
| Capture and geometry | Electron supplied desktop capture. Native Guard already mapped AX coordinates against logical macOS bounds and Windows UIA coordinates against physical display bounds. The agent observers used primary-display DIP bounds on both platforms. A desktop source fallback could pair coordinates with the wrong display. |
| Controller and outcome | Stage 3 journaled dispatch intent and required outcome evidence. Legacy native text entry reported value verification without reading the value. Calculator could send a second clear from inside one executor step. |
| Safety coverage | Existing tests covered AX revalidation, the UIA handshake, pointer takeover, browser outcomes and restart recovery. Physical input release, native focus changes, permission-granted capture, mixed-DPI operation and packaged Windows behavior lacked evidence. |

The implementation plan was to harden paired input first, add a read-only focus contract to the existing adapters, bind it at the native dispatch boundary, refine display routing and then run the native and Stage 1–3 suites. The shared controller and browser backend remained in place.

## Shared contract and platform changes

- `app/controls/platform.js`, `mac.js` and `windows.js` expose a bounded focus observation through the existing `Access` router. It returns process identity, opaque window identity, focused control identity when available, editability and window geometry. The Windows adapter also supplies a sanitized process name. Parent cancellation propagates into the adapter. Field values, native pointers and window titles stay out of the contract.
- `app/controls/native-scope.js`, `guard.js` and `app/main.js` bind agent input to foreground scope and display geometry. Keyboard input requires a focused control. Typing also requires an eligible edit control. Native clicks retain the AX or UIA target and its fresh hit test. Native scrolling also checks that the pointer is still over the bound foreground window. Native coordinate fallback uses an explicitly reviewed visual target and checks current scope. Stale mapped targets and changed display geometry fail closed.
- `app/native.js`, `app/controls/input-lifecycle.js` and `app/input-guard.js` register release obligations before down calls, attempt each release in reverse order, and retain failed releases for another cleanup attempt on Stop or shutdown. Windows button and wheel input now use checked SendInput calls. Windows typing checks foreground HWND for every code point and rechecks UIA control focus every 12. macOS rechecks before each typing chunk. Agent keyboard input keeps the emergency Escape shortcut reserved.
- `app/main.js` verifies that capture belongs to the requested display and rejects a changed or unmatched display. Observer bounds and Calculator crop calculations use the coordinate space supplied by the platform Guard. Cropped OCR coordinates cannot dispatch a desktop click. Current operation remains scoped to the primary display.
- `app/agent/action-schema.js`, `agent.js`, `capabilities.js`, `executor.js`, `observer.js` and `planner.js` connect native focus and launch results to existing approvals and observations. The Windows route uses the existing Windows launcher for supported apps, fixed System32 paths for supported system apps, and the default browser for applicable URL requests. Calculator's optional All Clear is a separately reviewed exact-target proposal. Native Enter submission through the combined text action is blocked, and typing no longer claims retained text.

VEX agent mutations still pass through the Stage 3 controller. Existing interactive commands and workflows retain their Guard paths. Native receipts and successful input API returns cannot establish completion. The Outcome Monitor retains `VERIFIED_SUCCESS`, `VERIFIED_FAILURE` and `UNCERTAIN` and requires fresh evidence for task completion. Unknown non-idempotent outcomes are not replayed automatically.

## Platform limitations

- **macOS** — Read-only AX probing found Accessibility permission unavailable for the probe process. The platform still requires Accessibility for native interaction and Screen Recording for visual click review. Physical focus transitions, delivery, key and button release, Retina and mixed-display behavior, and permission-granted packaged operation remain pending.
- **Windows** — The UIA transport and Win32 packet tests use fixtures. Native UIA compilation, real foreground checks, secure-desktop and elevated-window denial, mixed-DPI transforms, physical release and packaged operation require a Windows environment. The code does not request elevation or bypass OS denial. Unsupported or unavailable focused controls are rejected.
- **Both** — Full application and window inventories, generalized window-only capture, non-primary-display dispatch and raw text-value readback are outside the validated subset. Focus can still change between the last check and OS delivery. Cancellation prevents later input at the next check and attempts cleanup. It cannot retract an already delivered event. A process termination outside normal shutdown may prevent cleanup.

Technical references cover the underlying APIs used for scoped display capture and focused-element lookup. [Electron screen coordinates](https://www.electronjs.org/docs/latest/api/screen) · [Electron capture source](https://www.electronjs.org/docs/latest/api/structures/desktop-capturer-source) · [Apple Accessibility attribute API](https://developer.apple.com/documentation/applicationservices/1462085-axuielementcopyattributevalue) · [Microsoft UIA focus API](https://learn.microsoft.com/en-us/dotnet/api/system.windows.automation.automationelement.focusedelement?view=windowsdesktop-10.0) · [Microsoft SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)

## Verification

Commands ran from `opensky`. The native subset overlaps with the full suite.

| Command | Result |
| --- | --- |
| `npm run check` | Prettier passed. 518 passed and 3 skipped in about 11.3 seconds. |
| `node --test test/{stage4,mac-controls,windows-controls,windows-extended-keys,windows-apps,input-guard}.test.js` | 53 passed and 2 Windows-host checks skipped. Applicable focus, cleanup, cancellation and mouse failure scenarios ran 30 times. |
| `VEX_STAGE2_ROUNDS=5 node --test --test-name-pattern='Stage 2' test/browser-perception.test.js` | Five browser rounds passed in about 21.7 seconds. |
| `node --test test/stage3.test.js` | Nine passed, including actual SQLite reopen after simulated process exit. |
| `npm run smoke` | Passed. The synthetic UI run covered takeover, workflow interruption, capture and recording, microphone permission handling and shutdown. |
| `npm run pack -- --config.directories.output="$vex4_logs/verified-build"` | Passed. An unsigned arm64 macOS app was built outside the workspace. Windows packaging remains unverified. |
| `node scripts/stage1.cjs 30` | 870 of 870 passed across 29 scenarios. Browser fixtures recorded 90 expected dispatches and 540 expected blocks. The controller fixtures recorded 30 completed, 90 partial, 90 blocked and 30 stopped as expected. |

The full suite skipped the two Windows host checks and the PyGObject/GStreamer check. No physical input was sent during Stage 4 validation. The final trial ledger is `<temporary-directory>/verified-stage1.json` with SHA-256 `ec6e8303c40bb031e27a562f22971ced2bf5fc0279620aab39433a68f7249a5f`.

`git diff --check` passed. Git remained on `vex` at `a0eab1ae52380d5a20ff2f8cadf282f932c38510` with an empty staged diff. All pre-existing paths remained present, and the previous reports and trial evidence matched their starting checksums. The work stayed local, with no commits or pushes.

## Memory and performance

The synthetic Electron smoke run peaked at 1,018,920,960 bytes of summed RSS across the runner's process tree, sampled every 300 ms across 20 samples. Summed RSS can count shared pages more than once. This profile included no local model and cannot establish the 4–5 GB target under normal workload. The isolated native adapter suite ran in about 80 ms. The host read-only macOS probe returned no AX access in 27 ms with approximately 14.8 MB RSS, including library load. Those readings do not establish permission-granted observation latency, physical input latency, native capture cost or long-run memory growth.

The 5,500,000,000-byte warning and 6,400,000,000-byte hard limit remain in place. Stage 4 adds no model or idle polling. Stage 5 still needs an independent AI verifier, sequential planner and verifier model scheduling by default, disagreement handling and combined application and model measurements. Actual resource release after unloading must be measured.

## Release decision

**GO** for supervised fixture testing and continued engineering. **NO-GO** for native release or Windows parity claims until permission-granted macOS and Windows devices validate real input delivery, Escape and takeover, release of held buttons and keys, focus changes, capture and packaged execution. Windows also needs secure-desktop, elevated-window and mixed-DPI validation.
