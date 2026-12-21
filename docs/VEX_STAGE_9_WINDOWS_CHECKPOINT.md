# Windows Stage 9 qualification checkpoint

> Current integrated status and the source-bounded analysis of the WGC timeout are in the [Stage 9 cross-platform integration report](VEX_STAGE_9_CROSS_PLATFORM_INTEGRATION_REPORT.md). This historical checkpoint remains partial and the physical timeout was not retried.

**Windows is partially qualified. Stage 9 is incomplete.** A prior approved physical read-only run verified the enrolled fixture's process and foreground window, read the exact UIA target and Ready baseline, and confirmed post-run process cleanup. Protected staging later passed independent verification of 491 payloads and 518 ownership and access checks. The subsequent one-shot surface attempt passed the collector's fixture and UIA scope checks, then reported a window-surface helper timeout. It returned no digest or capture timestamp. The collector drained the runner pipes and postchecks found no fixture, probe or helper processes. No retry or input occurred.

| Evidence or gate | Status |
| --- | --- |
| Earlier physical Windows UIA-only observation | Passed for the enrolled fixture and sample |
| Protected Windows staging | Passed artifact hash, enrollment, ownership and ACL checks |
| Physical HWND-bound window-surface digest | Timed out. No digest was recorded |
| Independent Ready/session corroboration | Unverified. UIA evidence alone is insufficient |
| Desktop visibility and continuous scope | Unverified. An HWND surface can differ from visible desktop pixels |
| Loaded-image attestation | False. Protected staging and disk hashes establish file provenance |
| Cancellation and drainage | Offline cancellation and close semantics tested. On the physical timeout the processes and pipes drained. Orderly WGC teardown and user-initiated cancellation remain unqualified |
| Production activation and Stage 9.3 | Disabled and gated |
| macOS physical qualification | Pending. Existing build and synthetic coverage remain separate |

## Implementation

The Windows UIA probe validates process image and creation time, exact UIA IDs and sampled foreground ownership, Windows session, monitor, and physical bounds. The native C++/WinRT helper binds a single Windows Graphics Capture item to the expected foreground fixture HWND. It checks the protected fixture path and disk pins, the process/session and enrolled monitor and bounds, and refuses hidden, minimized, cloaked, replaced, or out-of-scope windows where those changes are detectable. It returns the digest of at most one size-bounded BGRA surface with a system-relative timestamp. There is no raw pixel export, monitor capture fallback, control invocation, or input path. Same-process HWND reuse and changes between samples remain limitations.

The fixture-only Node reader sends a bounded stdin request to the pinned helper with no native target arguments or shell. It validates one UTF-8 JSON frame, holds ownership through child close, and refuses replay or failed drainage. The separate diagnostic bridge only accepts evidence under its own scope and freshness checks. A window-surface digest cannot satisfy its composed-display or independent Ready requirements. The shared controller, approval, journal, recovery, and production routes are unchanged.

The [qualification source templates](../test/fixtures/native-m3/windows-surface/) provide an offline mapping verifier, a separately gated staging path, a one-shot collector, and synthetic harness tests. The published templates accept explicit artifact and SHA-256 inputs in place of workstation-specific pins and locations. They were tested offline. The physical outcomes above refer to the separately reviewed local package. The private deployment manifest, raw transcripts and build outputs are kept out of Git.

## Reproduction and safety gates

Build the Windows UIA probe in Release with the .NET 10 Windows Desktop SDK and warnings as errors. Build `windows-surface/main.cpp` from an x64 Visual Studio tools shell using C++20, `/W4 /WX /O2 /MT`, and the Windows system libraries `d3d11.lib`, `dwmapi.lib`, `bcrypt.lib`, `windowsapp.lib` and `user32.lib`. Keep binaries and intermediate outputs outside the checkout. A new build needs an independently reviewed native helper pin and fixture pin match before use.

The staging template requires an already enrolled protected baseline. Supply the reviewed baseline, candidate and Node SHA-256 pins plus an explicit artifact root. Its `candidate.csv` must contain the 491 destination paths and hashes, including the source overlays in `stage.ps1`. Place the built surface EXE and UIA DLL in the artifact root. Default staging-script mode checks the mapping only. Apply requires a separate approval and an Administrator token under the enrolled account. One controlled physical launch, UIA read and HWND-bound capture require separate explicit approval and the staged collector's mandatory capture switch. A refusal or uncertain teardown ends the attempt without a retry.

## Verification

The physical WGC timeout and the pre-existing Downloads file-symlink `EPERM` remain open. The synthetic redirect and entry-filter test covers the security refusal without changing the original OS-link assertion. Known default-discovery baseline failures also include two platform-specific assertions, two missing Stage 6 data suites, and auto-discovery of the argument-requiring probe CLI. No synthetic result is counted as physical evidence.

Publication checkpoint verification on Windows x64 passed 65 focused Node tests and the offline PowerShell harness. The broad Stage 9, workflow, adapter and guard regression passed 173 of 174 tests, with the unchanged Downloads symlink EPERM as the sole failure and zero skips. Both native Release builds passed with warnings as errors. JavaScript and PowerShell static checks and Git whitespace checks passed. No native fixture, physical probe or surface capture was run for this checkpoint.
